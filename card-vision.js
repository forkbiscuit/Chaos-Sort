/* Card boundaries and perspective correction for the live scanner. */
const CardVision = (() => {
  let libraries;

  function loadScript(url, name) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const timeout = setTimeout(
        () =>
          reject(
            Error(
              `Downloading ${name} timed out. Check your connection and try again.`,
            ),
          ),
        45000,
      );
      script.src = url;
      script.onload = () => {
        clearTimeout(timeout);
        resolve();
      };
      script.onerror = () => {
        clearTimeout(timeout);
        reject(
          Error(
            `Could not download ${name}. Check your connection and try again.`,
          ),
        );
      };
      document.head.append(script);
    });
  }

  async function load() {
    if (!libraries) {
      let timeout;
      const loading = Promise.all([
        window.cv?.Mat
          ? undefined
          : loadScript(
              "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.11.0-release.1/dist/opencv.js",
              "card detection",
            ),
        window.Tesseract
          ? undefined
          : loadScript(
              "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js",
              "text recognition",
            ),
      ]).then(async () => {
        const cv = await window.cv;
        if (!cv?.Mat || !window.Tesseract)
          throw Error("The scanner could not start. Reload and try again.");
        return { cv, OCR: window.Tesseract };
      });
      libraries = Promise.race([
        loading,
        new Promise((_, reject) => {
          timeout = setTimeout(
            () =>
              reject(
                Error("Scanner loading timed out. Tap Start camera to retry."),
              ),
            45000,
          );
        }),
      ])
        .finally(() => clearTimeout(timeout))
        .catch((error) => {
          libraries = null;
          throw error;
        });
    }
    return libraries;
  }

  function corners(points) {
    return [
      points.reduce((a, b) => (a.x + a.y < b.x + b.y ? a : b)),
      points.reduce((a, b) => (a.x - a.y > b.x - b.y ? a : b)),
      points.reduce((a, b) => (a.x + a.y > b.x + b.y ? a : b)),
      points.reduce((a, b) => (a.x - a.y < b.x - b.y ? a : b)),
    ];
  }

  function viewRect(video) {
    const width = video.videoWidth,
      height = video.videoHeight;
    const box = video.getBoundingClientRect?.();
    if (
      !box?.width ||
      !box?.height ||
      getComputedStyle(video).objectFit !== "cover"
    )
      return { x: 0, y: 0, width, height };
    const scale = Math.max(box.width / width, box.height / height);
    const visibleWidth = box.width / scale,
      visibleHeight = box.height / scale;
    return {
      x: (width - visibleWidth) / 2,
      y: (height - visibleHeight) / 2,
      width: visibleWidth,
      height: visibleHeight,
    };
  }

  function create(cv) {
    const frame = document.createElement("canvas");
    const context = frame.getContext("2d", { willReadFrequently: true });
    const card = document.createElement("canvas");
    const full = document.createElement("canvas");
    const fullContext = full.getContext("2d");
    card.width = 700;
    card.height = 1120;
    const sample = document.createElement("canvas");
    sample.width = 32;
    sample.height = 48;
    const sampleContext = sample.getContext("2d", { willReadFrequently: true });
    let bounds = null,
      cardCorners = null;
    let cardPresent = false;
    let descriptors = null,
      referencePoints = null,
      disposed = false;
    const orb = new cv.ORB();
    orb.setMaxFeatures?.(1000);
    const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);

    function capture(video) {
      cardPresent = false;
      const visible = viewRect(video);
      const scale = Math.min(1, 800 / Math.max(visible.width, visible.height));
      frame.width = Math.round(visible.width * scale);
      frame.height = Math.round(visible.height * scale);
      context.drawImage(
        video,
        visible.x,
        visible.y,
        visible.width,
        visible.height,
        0,
        0,
        frame.width,
        frame.height,
      );
      const source = cv.imread(frame);
      const gray = new cv.Mat(),
        edges = new cv.Mat();
      const contours = new cv.MatVector(),
        hierarchy = new cv.Mat();
      const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
      let best = null;
      try {
        cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
        cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
        // Camera noise and reflections can break a thin edge. Also look for the
        // solid dark border, which remains a closed outline in those frames.
        for (const method of ["edges", "dark-border", "adaptive-dark"]) {
          if (method === "edges") cv.Canny(gray, edges, 25, 75);
          else if (method === "adaptive-dark")
            cv.threshold(
              gray,
              edges,
              0,
              255,
              cv.THRESH_BINARY_INV | cv.THRESH_OTSU,
            );
          else cv.threshold(gray, edges, 60, 255, cv.THRESH_BINARY_INV);
          cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kernel);
          cv.findContours(
            edges,
            contours,
            hierarchy,
            cv.RETR_LIST,
            cv.CHAIN_APPROX_SIMPLE,
          );
          for (let index = 0; index < contours.size(); index++) {
            const contour = contours.get(index),
              polygon = new cv.Mat(),
              hull = new cv.Mat();
            try {
              const area = cv.contourArea(contour);
              if (area < frame.width * frame.height * 0.025) continue;
              cv.approxPolyDP(
                contour,
                polygon,
                cv.arcLength(contour, true) * 0.035,
                true,
              );
              // Preserve clean outlines. Reflections can also open a border
              // into a long concave contour; only then recover its outside edge.
              if (polygon.rows !== 4 || !cv.isContourConvex(polygon)) {
                cv.convexHull(contour, hull);
                cv.approxPolyDP(
                  hull,
                  polygon,
                  cv.arcLength(hull, true) * 0.035,
                  true,
                );
              }
              if (polygon.rows !== 4 || !cv.isContourConvex(polygon)) continue;
              const points = [];
              for (let i = 0; i < 8; i += 2)
                points.push({
                  x: polygon.data32S[i],
                  y: polygon.data32S[i + 1],
                });
              const ordered = corners(points);
              if (new Set(ordered).size !== 4) continue;
              const length = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
              const width =
                (length(ordered[0], ordered[1]) +
                  length(ordered[3], ordered[2])) /
                2;
              const height =
                (length(ordered[0], ordered[3]) +
                  length(ordered[1], ordered[2])) /
                2;
              const cardRatio = width / height;
              if (cardRatio < 0.52 || cardRatio > 0.83) continue;
              if (
                points.some(
                  (point) =>
                    point.x < 3 ||
                    point.y < 3 ||
                    point.x > frame.width - 4 ||
                    point.y > frame.height - 4,
                )
              )
                continue;
              if (!best || area > best.area) best = { points: ordered, area };
            } finally {
              contour.delete();
              polygon.delete();
              hull.delete();
            }
          }
          if (best) break;
        }
        if (!best) {
          bounds = null;
          cardCorners = null;
          return null;
        }
        cardPresent = true;
        cardCorners = best.points;
        const xs = best.points.map((point) => point.x / scale),
          ys = best.points.map((point) => point.y / scale);
        bounds = {
          x: Math.min(...xs) + visible.x,
          y: Math.min(...ys) + visible.y,
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        };
        const from = cv.matFromArray(
          4,
          1,
          cv.CV_32FC2,
          best.points.flatMap((point) => [point.x / scale, point.y / scale]),
        );
        const to = cv.matFromArray(
          4,
          1,
          cv.CV_32FC2,
          [0, 0, 699, 0, 699, 979, 0, 979],
        );
        const transform = cv.getPerspectiveTransform(from, to);
        // Use original camera resolution for the tiny collector text.
        full.width = Math.round(visible.width);
        full.height = Math.round(visible.height);
        fullContext.drawImage(
          video,
          visible.x,
          visible.y,
          visible.width,
          visible.height,
          0,
          0,
          full.width,
          full.height,
        );
        const original = cv.imread(full),
          output = new cv.Mat();
        try {
          cv.warpPerspective(
            original,
            output,
            transform,
            // Keep a small region beyond the outline. On borderless cards or
            // reflective sleeves, the closed contour may end at the text box
            // while the printed collector footer lies just underneath it.
            new cv.Size(700, 1120),
          );
          cv.imshow(card, output);
        } finally {
          from.delete();
          to.delete();
          transform.delete();
          original.delete();
          output.delete();
        }
        return card;
      } finally {
        source.delete();
        gray.delete();
        edges.delete();
        contours.delete();
        hierarchy.delete();
        kernel.delete();
      }
    }

    function remember() {
      descriptors?.delete();
      referencePoints?.delete();
      descriptors = referencePoints = null;
      // Save features at the camera's scale and perspective. A mask excludes
      // the table, so background texture cannot keep the duplicate lock shut.
      const input = cv.imread(frame),
        gray = new cv.Mat(),
        mask = cv.Mat.zeros(frame.height, frame.width, cv.CV_8UC1);
      const centre = cardCorners.reduce(
        (point, corner) => ({
          x: point.x + corner.x / 4,
          y: point.y + corner.y / 4,
        }),
        { x: 0, y: 0 },
      );
      const polygon = cv.matFromArray(
        4,
        1,
        cv.CV_32SC2,
        cardCorners.flatMap((point) => [
          Math.round(point.x * 0.96 + centre.x * 0.04),
          Math.round(point.y * 0.96 + centre.y * 0.04),
        ]),
      );
      descriptors = new cv.Mat();
      referencePoints = new cv.KeyPointVector();
      try {
        cv.cvtColor(input, gray, cv.COLOR_RGBA2GRAY);
        cv.fillConvexPoly(mask, polygon, new cv.Scalar(255));
        orb.detectAndCompute(gray, mask, referencePoints, descriptors);
      } finally {
        input.delete();
        gray.delete();
        mask.delete();
        polygon.delete();
      }
    }

    function hasTrackedCard() {
      if (!descriptors || descriptors.empty()) return false;
      const input = cv.imread(frame),
        gray = new cv.Mat(),
        mask = new cv.Mat();
      const points = new cv.KeyPointVector(),
        current = new cv.Mat(),
        matches = new cv.DMatchVectorVector();
      let from, to, homography, inliers;
      try {
        cv.cvtColor(input, gray, cv.COLOR_RGBA2GRAY);
        orb.detectAndCompute(gray, mask, points, current);
        if (current.rows < 2) return false;
        matcher.knnMatch(descriptors, current, matches, 2);
        const pairs = [];
        const used = new Set();
        for (let i = 0; i < matches.size(); i++) {
          const pair = matches.get(i);
          try {
            if (pair.size() < 2) continue;
            const first = pair.get(0),
              second = pair.get(1);
            if (
              first.distance >= second.distance * 0.68 ||
              used.has(first.trainIdx)
            )
              continue;
            used.add(first.trainIdx);
            pairs.push([
              referencePoints.get(first.queryIdx).pt,
              points.get(first.trainIdx).pt,
            ]);
          } finally {
            pair.delete();
          }
        }
        if (pairs.length < 6) return false;
        from = cv.matFromArray(
          pairs.length,
          1,
          cv.CV_32FC2,
          pairs.flatMap((pair) => [pair[0].x, pair[0].y]),
        );
        to = cv.matFromArray(
          pairs.length,
          1,
          cv.CV_32FC2,
          pairs.flatMap((pair) => [pair[1].x, pair[1].y]),
        );
        inliers = new cv.Mat();
        homography = cv.findHomography(from, to, cv.RANSAC, 4, inliers);
        return (
          !homography.empty() && [...inliers.data].filter(Boolean).length >= 5
        );
      } finally {
        input.delete();
        gray.delete();
        mask.delete();
        points.delete();
        current.delete();
        matches.delete();
        from?.delete();
        to?.delete();
        homography?.delete();
        inliers?.delete();
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      descriptors?.delete();
      referencePoints?.delete();
      orb.delete();
      matcher.delete();
      descriptors = referencePoints = null;
    }

    function sceneSample(video) {
      if (!bounds) return null;
      sampleContext.drawImage(
        video,
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        0,
        0,
        32,
        48,
      );
      return sampleContext
        .getImageData(0, 0, 32, 48)
        .data.filter((_, i) => i % 4 !== 3);
    }

    return {
      capture,
      sceneSample,
      remember,
      hasTrackedCard,
      dispose,
      get cardPresent() {
        return cardPresent;
      },
    };
  }

  return { load, create, viewRect };
})();
