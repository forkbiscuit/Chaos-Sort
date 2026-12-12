const CameraScan = (() => {
  const normalise = (value) =>
    value
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const collector = (value) => value.toLowerCase().replace(/^0+(?=\d)/, "");

  function readFooter(text) {
    const lines = text
      .toUpperCase()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const readings = [];
    let set = "",
      language = "",
      codeLine = -1;
    for (let i = 0; i < lines.length; i++) {
      const code = lines[i].match(
        /\b([A-Z0-9]{3,6})(?:\s*[•·★*+#.:|«»—-]\s*|\s+)(EN|IN|FR|DE|IT|ES|PT|JA|KO|RU|ZHS|ZHT)\b/,
      );
      const split = lines[i].match(/^([A-Z0-9]{3,6})\s*[•·★*+#.:|«»—-]?$/);
      const next = lines[i + 1]?.match(
        /^(EN|IN|FR|DE|IT|ES|PT|JA|KO|RU|ZHS|ZHT)\b/,
      );
      if (code) {
        set = code[1].toLowerCase();
        language = code[2] === "IN" ? "en" : code[2].toLowerCase();
        codeLine = i;
      } else if (split && next) {
        set = split[1].toLowerCase();
        language = next[1] === "IN" ? "en" : next[1].toLowerCase();
        codeLine = i;
      }
      const number = lines[i].match(
        /^(?:[CMRULPST]\s*|[A-Z]{1,3}\s+)?([0-9OIL|]{1,5}[A-Z]?)\s*(?:\/\s*\d{1,5})?\b/,
      );
      // A creature's power/toughness can sit between the collector line and
      // the set code in full-card OCR. It is not another collector number.
      const stats = lines[i].match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/);
      if (number && !stats && /\d/.test(number[1])) {
        const digits = number[1].replace(/O/g, "0").replace(/[IL|]/g, "1");
        if (!/[©™]|WIZARDS|COPYRIGHT/.test(lines[i]))
          readings.push({ number: collector(digits), line: i });
      }
    }
    const nearby =
      codeLine < 0
        ? readings
        : readings.filter(
            (reading) =>
              reading.line <= codeLine && codeLine - reading.line <= 4,
          );
    return {
      set,
      language,
      numbers: [...new Set(nearby.map((reading) => reading.number))],
    };
  }

  function readPrinting(text) {
    const footer = readFooter(text);
    return footer.set && footer.numbers.length === 1
      ? [footer.set, footer.numbers[0], footer.language || "en"]
      : null;
  }

  function editDistance(a, b) {
    const costs = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let previous = costs[0];
      costs[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const old = costs[j];
        costs[j] = Math.min(
          costs[j] + 1,
          costs[j - 1] + 1,
          previous + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
        previous = old;
      }
    }
    return costs[b.length];
  }

  function matchesTitle(text, card) {
    const lines = text
      .split("\n")
      .map(normalise)
      .filter((line) => line.length >= 3);
    const names = [
      card.printed_name,
      card.name,
      ...(card.card_faces || []).flatMap((face) => [
        face.printed_name,
        face.name,
      ]),
    ];
    return names.filter(Boolean).some((name) => {
      const title = normalise(name);
      return lines.some((line) => {
        if (line.startsWith(title) && line.length - title.length <= 5)
          return true;
        return (
          title.length >= 7 &&
          editDistance(line, title) <= Math.floor(title.length * 0.2)
        );
      });
    });
  }

  function choosePrinting(text, printings) {
    const footer = readFooter(text);
    let candidates = printings.filter(
      (card) => !card.digital && card.games?.includes("paper"),
    );
    if (footer.language)
      candidates = candidates.filter((card) => card.lang === footer.language);
    if (footer.set)
      candidates = candidates.filter((card) => card.set === footer.set);
    if (footer.numbers.length) {
      const exact = candidates.filter((card) =>
        footer.numbers.includes(collector(card.collector_number)),
      );
      candidates = exact;
    }
    if (!footer.set && !footer.numbers.length && printings.length > 1)
      return null;
    return candidates.length === 1 ? candidates[0] : null;
  }

  function sampleCard(image) {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 24;
    canvas.getContext("2d").drawImage(image, 0, 0, 16, 24);
    return canvas
      .getContext("2d")
      .getImageData(0, 0, 16, 24)
      .data.filter((_, i) => i % 4 !== 3);
  }

  function similarity(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    const mean = (values) =>
      values.reduce((sum, value) => sum + value, 0) / values.length;
    const ma = mean(a),
      mb = mean(b);
    let covariance = 0,
      va = 0,
      vb = 0,
      difference = 0;
    for (let i = 0; i < a.length; i++) {
      covariance += (a[i] - ma) * (b[i] - mb);
      va += (a[i] - ma) ** 2;
      vb += (b[i] - mb) ** 2;
      difference += Math.abs(a[i] - b[i]);
    }
    return va && vb
      ? covariance / Math.sqrt(va * vb)
      : difference / a.length < 5
        ? 1
        : 0;
  }

  function prepareText(
    card,
    canvas = document.createElement("canvas"),
    extended = false,
  ) {
    canvas.width = 900;
    canvas.height = extended ? 700 : 520;
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(card, 45, 46, 610, 57, 0, 0, 900, 100);
    function strip(
      x,
      y,
      width,
      height,
      targetY,
      targetWidth,
      targetHeight,
      clean = true,
    ) {
      const crop = document.createElement("canvas");
      crop.width = targetWidth;
      crop.height = targetHeight;
      const ctx = crop.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(card, x, y, width, height, 0, 0, targetWidth, targetHeight);
      if (!clean) {
        context.drawImage(crop, 20, targetY);
        return;
      }
      const pixels = ctx.getImageData(0, 0, targetWidth, targetHeight);
      const histogram = new Array(256).fill(0),
        gray = [];
      for (let i = 0; i < pixels.data.length; i += 4) {
        const value = Math.round(
          pixels.data[i] * 0.299 +
            pixels.data[i + 1] * 0.587 +
            pixels.data[i + 2] * 0.114,
        );
        gray.push(value);
        histogram[value]++;
      }
      const total = gray.length,
        sum = histogram.reduce((n, count, value) => n + count * value, 0);
      let count = 0,
        partial = 0,
        best = -1,
        threshold = 127;
      for (let value = 0; value < 255; value++) {
        count += histogram[value];
        partial += histogram[value] * value;
        if (!count || count === total) continue;
        const difference = partial / count - (sum - partial) / (total - count);
        const variance = count * (total - count) * difference * difference;
        if (variance > best) {
          best = variance;
          threshold = value;
        }
      }
      const invert =
        gray.filter((value) => value <= threshold).length > total / 2;
      for (let i = 0; i < gray.length; i++) {
        const white = gray[i] > threshold !== invert;
        pixels.data[i * 4] =
          pixels.data[i * 4 + 1] =
          pixels.data[i * 4 + 2] =
            white ? 255 : 0;
        pixels.data[i * 4 + 3] = 255;
      }
      // Rules and frame lines crossing the strip are not letters.
      for (let row = 0; row < targetHeight; row++) {
        let longest = 0,
          run = 0;
        for (let col = 0; col < targetWidth; col++) {
          run = pixels.data[(row * targetWidth + col) * 4] === 0 ? run + 1 : 0;
          longest = Math.max(longest, run);
        }
        if (longest > targetWidth * 0.65)
          for (let col = 0; col < targetWidth; col++) {
            const i = (row * targetWidth + col) * 4;
            pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255;
          }
      }
      ctx.putImageData(pixels, 0, 0);
      context.drawImage(crop, 20, targetY);
    }
    strip(35, 40, 600, 44, 145, 860, 70);
    // Isolate and enlarge the collector information. Copyright dates and rules
    // text otherwise get interleaved with the collector number by the OCR engine.
    if (extended)
      strip(
        5,
        980,
        360,
        Math.min(140, card.height - 980),
        300,
        860,
        335,
        false,
      );
    else context.drawImage(card, 15, 905, 330, 70, 0, 300, 900, 190);
    return canvas;
  }

  function createScanGate() {
    let locked = false,
      clearSince = null,
      observations = 0,
      lockedAt = 0;
    function observe(present, now = performance.now()) {
      if (!locked) return true;
      if (present) {
        clearSince = null;
        observations = 0;
        return false;
      }
      if (clearSince === null) clearSince = now;
      observations++;
      if (observations < 2 || now - clearSince < 120 || now - lockedAt < 150)
        return false;
      locked = false;
      return true;
    }
    return {
      observe,
      lock(now = performance.now()) {
        locked = true;
        lockedAt = now;
        clearSince = null;
        observations = 0;
      },
      reset() {
        locked = false;
        clearSince = null;
        observations = 0;
      },
      get locked() {
        return locked;
      },
    };
  }

  return {
    readFooter,
    readPrinting,
    matchesTitle,
    choosePrinting,
    sampleCard,
    similarity,
    prepareText,
    createScanGate,
  };
})();

if (typeof module !== "undefined") module.exports = CameraScan;
