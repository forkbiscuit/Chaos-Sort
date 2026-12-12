/* Card boundaries and perspective correction for the live scanner. */
const CardVision = (() => {
  let libraries;
  const referenceImages = new Map();

  function loadScript(url, name) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const timeout = setTimeout(() => reject(Error(`Downloading ${name} timed out. Check your connection and try again.`)), 45000);
      script.src = url;
      script.onload = () => { clearTimeout(timeout); resolve(); };
      script.onerror = () => { clearTimeout(timeout); reject(Error(`Could not download ${name}. Check your connection and try again.`)); };
      document.head.append(script);
    });
  }

  async function load() {
    if (!libraries) {
      libraries = Promise.all([
        window.cv ? undefined : loadScript('https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.11.0-release.1/dist/opencv.js', 'card detection'),
        window.Tesseract ? undefined : loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js', 'text recognition')
      ]).then(async () => {
        const cv = await window.cv;
        if (!cv?.Mat || !window.Tesseract) throw Error('The scanner could not start. Reload and try again.');
        return { cv, OCR: window.Tesseract };
      }).catch(error => { libraries = null; throw error; });
    }
    return libraries;
  }

  function corners(points) {
    return [
      points.reduce((a, b) => a.x + a.y < b.x + b.y ? a : b),
      points.reduce((a, b) => a.x - a.y > b.x - b.y ? a : b),
      points.reduce((a, b) => a.x + a.y > b.x + b.y ? a : b),
      points.reduce((a, b) => a.x - a.y < b.x - b.y ? a : b)
    ];
  }

  function create(cv) {
    const frame = document.createElement('canvas');
    const context = frame.getContext('2d', { willReadFrequently: true });
    const card = document.createElement('canvas');
    const full = document.createElement('canvas');
    const fullContext = full.getContext('2d');
    card.width = 700;
    card.height = 980;
    let cardPresent = false;

    function capture(video) {
      cardPresent = false;
      const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
      frame.width = Math.round(video.videoWidth * scale);
      frame.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, frame.width, frame.height);
      const source = cv.imread(frame);
      const gray = new cv.Mat(), edges = new cv.Mat();
      const contours = new cv.MatVector(), hierarchy = new cv.Mat();
      const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
      let best = null;
      try {
        cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
        cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
        // Camera noise and reflections can break a thin edge. Also look for the
        // solid dark border, which remains a closed outline in those frames.
        for (const method of ['edges', 'adaptive-dark', 'dark-border']) {
          if (method === 'edges') cv.Canny(gray, edges, 25, 75);
          else if (method === 'adaptive-dark') cv.threshold(gray, edges, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
          else cv.threshold(gray, edges, 85, 255, cv.THRESH_BINARY_INV);
          cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kernel);
          cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
          for (let index = 0; index < contours.size(); index++) {
            const contour = contours.get(index), polygon = new cv.Mat();
            try {
              const area = cv.contourArea(contour);
              const bounds = cv.boundingRect(contour);
              const touchesSide = bounds.x <= 2 || bounds.x + bounds.width >= frame.width - 2;
              const touchesTopOrBottom = bounds.y <= 2 || bounds.y + bounds.height >= frame.height - 2;
              const clippedSide = touchesSide && bounds.height > frame.height * .18 && bounds.height < frame.height * .98 && bounds.width > frame.width * .015 && bounds.width < frame.width * .75;
              const clippedTop = touchesTopOrBottom && bounds.width > frame.width * .18 && bounds.width < frame.width * .98 && bounds.height > frame.height * .015 && bounds.height < frame.height * .75;
              const ratio = bounds.width / bounds.height;
              const darkCardShape = method === 'dark-border' && area > frame.width * frame.height * .025 && area < frame.width * frame.height * .8 && ratio > .25 && ratio < 1.7;
              if (clippedSide || clippedTop || darkCardShape) cardPresent = true;
              if (area < frame.width * frame.height * .025) continue;
              cv.approxPolyDP(contour, polygon, cv.arcLength(contour, true) * .035, true);
              if (polygon.rows !== 4 || !cv.isContourConvex(polygon)) continue;
              const points = [];
              for (let i = 0; i < 8; i += 2) points.push({ x: polygon.data32S[i], y: polygon.data32S[i + 1] });
              const ordered = corners(points);
              if (new Set(ordered).size !== 4) continue;
              const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
              const width = (length(ordered[0], ordered[1]) + length(ordered[3], ordered[2])) / 2;
              const height = (length(ordered[0], ordered[3]) + length(ordered[1], ordered[2])) / 2;
              const cardRatio = width / height;
              if (cardRatio < .52 || cardRatio > .83) continue;
              if (points.some(point => point.x < 3 || point.y < 3 || point.x > frame.width - 4 || point.y > frame.height - 4)) continue;
              if (!best || area > best.area) best = { points: ordered, area };
            } finally {
              contour.delete();
              polygon.delete();
            }
          }
        }
        if (!best) return null;
        cardPresent = true;
        const from = cv.matFromArray(4, 1, cv.CV_32FC2, best.points.flatMap(point => [point.x / scale, point.y / scale]));
        const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, 699, 0, 699, 979, 0, 979]);
        const transform = cv.getPerspectiveTransform(from, to);
        // Use original camera resolution for the tiny collector text.
        full.width = video.videoWidth;
        full.height = video.videoHeight;
        fullContext.drawImage(video, 0, 0);
        const original = cv.imread(full), output = new cv.Mat();
        try {
          cv.warpPerspective(original, output, transform, new cv.Size(700, 980));
          cv.imshow(card, output);
        } finally {
          from.delete(); to.delete(); transform.delete(); original.delete(); output.delete();
        }
        return card;
      } finally {
        source.delete(); gray.delete(); edges.delete(); contours.delete(); hierarchy.delete(); kernel.delete();
      }
    }

    return { capture, get cardPresent() { return cardPresent; } };
  }

  async function matchesArtwork(captured, card) {
    const url = card.image_uris?.normal || card.card_faces?.[0]?.image_uris?.normal;
    if (!url?.startsWith('https://cards.scryfall.io/')) return false;
    if (!referenceImages.has(url)) {
      referenceImages.set(url, new Promise((resolve, reject) => {
        const image = new Image();
        const timeout = setTimeout(() => { referenceImages.delete(url); reject(Error('Could not download card artwork. Hold the card to retry.')); }, 10000);
        image.crossOrigin = 'anonymous';
        image.onload = () => { clearTimeout(timeout); resolve(image); };
        image.onerror = () => { clearTimeout(timeout); referenceImages.delete(url); reject(Error('Could not download card artwork. Hold the card to retry.')); };
        image.src = url;
      }));
    }
    const reference = await referenceImages.get(url);
    const sample = document.createElement('canvas');
    sample.width = 24; sample.height = 24;
    const context = sample.getContext('2d', {willReadFrequently:true});
    function pixels(image) {
      const width = image.width, height = image.height;
      context.drawImage(image, width * .1, height * .18, width * .8, height * .33, 0, 0, 24, 24);
      return context.getImageData(0, 0, 24, 24).data.filter((_, i) => i % 4 !== 3);
    }
    const actual = pixels(captured), expected = pixels(reference);
    const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
    const actualMean = average(actual), expectedMean = average(expected);
    let covariance = 0, actualVariance = 0, expectedVariance = 0;
    for (let i = 0; i < actual.length; i++) {
      const a = actual[i] - actualMean, b = expected[i] - expectedMean;
      covariance += a * b;
      actualVariance += a * a;
      expectedVariance += b * b;
    }
    return covariance / Math.sqrt(actualVariance * expectedVariance) >= .90;
  }

  return { load, create, matchesArtwork };
})();
