const { chromium, webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");
const download = promisify(require("node:child_process").execFile);
const hash = require("node:crypto").createHash;
const root = __dirname;
process.env.SCAN_ENGINE ||= "webkit";
process.env.PHOTO_FLOW ||= "1";
process.env.FLOW_ONLY ||= "1";
const photos = process.argv.slice(2);
if (photos.length < 2) {
  console.error(
    "Usage: node scanner-browser-check.cjs <dawnstrike-photo.jpeg> <memorial-photo.jpeg> [forest-screenshot.webp] [mountain-screenshot.png]",
  );
  process.exit(1);
}
const fixtures = [
  { file: path.resolve(photos[0]), name: "Dawnstrike Vanguard", number: "10" },
  { file: path.resolve(photos[1]), name: "Memorial Vault", number: "145" },
];
const regressions = photos.slice(2).map((file) => path.resolve(file));
if (
  (process.env.REGRESSION_FLOW === "1" || process.env.DETECTION_ONLY === "1") &&
  !regressions.length
)
  throw Error(
    "Supply the failing Forest screenshot as the third image argument.",
  );
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const file = url.pathname.startsWith("/regression-")
    ? regressions[Number(url.pathname.match(/regression-(\d)/)[1])]
    : url.pathname.startsWith("/fixture-")
      ? fixtures[Number(url.pathname.match(/fixture-(\d)/)[1])].file
      : path.join(root, url.pathname === "/" ? "index.html" : url.pathname);
  fs.readFile(file, (error, data) => {
    if (error) {
      res.writeHead(404);
      res.end();
      return;
    }
    const extension = path.extname(file);
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".jpeg": "image/jpeg",
      }[extension] || "application/octet-stream",
    );
    res.end(data);
  });
});
(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const proxy = {
    server: process.env.HTTPS_PROXY,
    bypass: "127.0.0.1,localhost",
  };
  let browser;
  if (process.env.SCAN_ENGINE === "webkit")
    browser = await webkit.launch({ proxy });
  else browser = await chromium.launch({ proxy });
  console.log("Browser", await browser.version());
  try {
    const page = await browser.newPage({
      ...devices["iPhone 13"],
      viewport: { width: 390, height: 844 },
    });
    page.setDefaultTimeout(15000);
    const resources = new Map();
    let heldLookup = null;
    fs.mkdirSync("/tmp/chaos-photo-resources", { recursive: true });
    await page.route(
      /^https:\/\/(cdn\.jsdelivr\.net|api\.scryfall\.com|cards\.scryfall\.io)\//,
      async (route) => {
        const url = route.request().url();
        if (heldLookup && new URL(url).hostname === "api.scryfall.com") {
          const hold = heldLookup;
          heldLookup = null;
          hold.started();
          await hold.wait;
          if (route.request().failure()) return;
        }
        if (new URL(url).hostname === "cards.scryfall.io") {
          await route.abort();
          return;
        }
        if (!resources.has(url))
          resources.set(
            url,
            (async () => {
              const filename =
                "/tmp/chaos-photo-resources/" +
                hash("sha256").update(url).digest("hex");
              if (fs.existsSync(filename))
                return { stdout: fs.readFileSync(filename) };
              const result = await download(
                "curl",
                ["-fsSL", "--max-time", "40", url],
                { encoding: "buffer", maxBuffer: 40 * 1024 * 1024 },
              );
              fs.writeFileSync(filename, result.stdout);
              return result;
            })(),
          );
        try {
          const { stdout } = await resources.get(url),
            pathname = new URL(url).pathname;
          await route
            .fulfill({
              status: 200,
              body: stdout,
              headers: {
                "Access-Control-Allow-Origin": "*",
                "Content-Type": pathname.endsWith(".wasm")
                  ? "application/wasm"
                  : pathname.endsWith(".js")
                    ? "text/javascript"
                    : "application/octet-stream",
              },
            })
            .catch(() => {});
        } catch (error) {
          console.log("HTTP error", url);
          await route.fulfill({
            status: 404,
            body: "Not found",
            headers: { "Access-Control-Allow-Origin": "*" },
          });
        }
      },
    );
    page.on("pageerror", (error) => console.log("PAGE ERROR", error.message));
    page.on("console", (message) => {
      if (message.type() === "error" || message.text().startsWith("MEDIA"))
        console.log("CONSOLE", message.text());
    });
    await page.addInitScript(() => {
      const frame = document.createElement("canvas");
      frame.width = 1080;
      frame.height = 1440;
      const context = frame.getContext("2d");
      let image,
        mode = "empty",
        background,
        moved = false,
        regression = null;
      function draw() {
        if (regression) {
          const [x, y, width, height] = regression;
          context.drawImage(
            image,
            0,
            350,
            70,
            400,
            0,
            0,
            frame.width,
            frame.height,
          );
          if (mode !== "empty")
            context.drawImage(
              image,
              x,
              y,
              width,
              height,
              mode === "partial" ? 200 : 0,
              0,
              frame.width,
              frame.height,
            );
          requestAnimationFrame(draw);
          return;
        }
        context.fillStyle = "#827f77";
        context.fillRect(0, 0, 1080, 1440);
        if (background)
          context.drawImage(
            background,
            0,
            moved ? 180 : 0,
            230,
            moved ? 1100 : 1440,
            0,
            0,
            1080,
            1440,
          );
        if (image && mode !== "empty")
          context.drawImage(
            image,
            mode === "partial" ? 500 : mode === "left" ? -700 : 0,
            mode === "top" ? -900 : 0,
            1080,
            1440,
          );
        requestAnimationFrame(draw);
      }
      requestAnimationFrame(draw);
      window.photoFrame = async (next, index = 0) => {
        regression = null;
        if (frame.width !== 1080) frame.width = 1080;
        if (frame.height !== 1440) frame.height = 1440;
        image = new Image();
        image.src = "/fixture-" + index + ".jpeg";
        await image.decode();
        mode = next;
        if (!background) background = image;
      };
      window.regressionFrame = async (next, index = 0) => {
        image = new Image();
        image.src = "/regression-" + index;
        await image.decode();
        regression = index === 0 ? [0, 270, 707, 810] : [532, 751, 256, 456];
        if (frame.width !== regression[2]) frame.width = regression[2];
        if (frame.height !== regression[3]) frame.height = regression[3];
        mode = next;
      };
      window.movePhone = () => {
        moved = !moved;
      };
      const media = async () => {
        console.log("MEDIA captureStream", typeof frame.captureStream);
        const stream = frame.captureStream(12);
        console.log("MEDIA stream ready");
        return stream;
      };
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia: media },
      });
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        console.log("MEDIA play", this.muted, this.defaultMuted);
        return play.call(this).catch((error) => {
          console.log("MEDIA play error", error.name, error.message);
          throw error;
        });
      };
    });
    await page.goto("http://127.0.0.1:" + server.address().port);
    console.log(
      "MEDIA MOCK",
      await page.evaluate(() => navigator.mediaDevices.getUserMedia.toString()),
    );
    console.log("Loading scanner");
    if (process.env.REGRESSION_FLOW === "1") {
      await page.evaluate(() => window.regressionFrame("card", 0));
      await page.getByRole("button", { name: "Scan with camera" }).click();
      await page.getByRole("button", { name: "Start camera" }).click();
      const progress = setInterval(
        async () =>
          console.log(
            "REGRESSION STATUS",
            await page
              .locator("#scan-status")
              .textContent()
              .catch(() => ""),
          ),
        2000,
      );
      const total = () =>
        page.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem("chaos-sort-v1"),
            )?.locations?.reduce(
              (n, l) => n + l.cards.reduce((n, c) => n + c.quantity, 0),
              0,
            ) || 0,
        );
      try {
        await page.waitForFunction(
          () =>
            JSON.parse(
              localStorage.getItem("chaos-sort-v1"),
            )?.locations?.[0]?.cards?.some(
              (c) => c.id === "c3e84b42-5423-4d4d-b8fc-cfbb2c53a4ca",
            ),
          null,
          { timeout: 60000 },
        );
        console.log(
          "PASS actual Forest screenshot automatically saved as HOB #193",
          await page.locator("#scan-ocr").textContent(),
        );
        await page.waitForTimeout(2500);
        if ((await total()) !== 1)
          throw Error("Held Forest counted more than once");
        await page.evaluate(() => window.regressionFrame("partial", 0));
        await page.waitForTimeout(1500);
        await page.evaluate(() => window.regressionFrame("card", 0));
        await page.waitForTimeout(2500);
        if ((await total()) !== 1)
          throw Error("Partial Forest release counted twice");
        await page.evaluate(() => window.regressionFrame("empty", 0));
        await page.waitForFunction(
          () =>
            document
              .querySelector("#scan-status")
              .textContent.startsWith("Ready"),
          null,
          { timeout: 5000 },
        );
        await page.getByRole("radio", { name: "Foil", exact: true }).check();
        await page.evaluate(() => window.regressionFrame("card", 0));
        await page.waitForFunction(
          () =>
            JSON.parse(
              localStorage.getItem("chaos-sort-v1"),
            ).locations[0].cards.reduce((n, c) => n + c.quantity, 0) === 2,
          null,
          { timeout: 30000 },
        );
        const saved = await page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("chaos-sort-v1")).locations[0]
              .cards,
        );
        if (
          saved.length !== 2 ||
          !saved.some((c) => c.foil === "foil") ||
          !saved.every(
            (c) =>
              c.id === "c3e84b42-5423-4d4d-b8fc-cfbb2c53a4ca" &&
              c.condition === "near_mint",
          )
        )
          throw Error("Forest reentry finish/printing mismatch");
        console.log(
          "PASS Forest duplicate re-entry, partial removal, NM, foil toggle",
        );
        await page.screenshot({ path: "/tmp/forest-regression-saved.png" });
        await page.getByRole("button", { name: "Close", exact: true }).click();
      } finally {
        clearInterval(progress);
      }
      return;
    }
    if (process.env.DETECTION_ONLY === "1") {
      for (let index = 0; index < regressions.length; index++) {
        const result = await page.evaluate(async (index) => {
          const { cv, OCR } = await CardVision.load();
          const image = new Image();
          image.src = "/regression-" + index;
          await image.decode();
          const frame = document.createElement("canvas");
          const crop = index === 0 ? [0, 270, 707, 810] : [532, 751, 256, 456];
          frame.width = crop[2];
          frame.height = crop[3];
          frame.videoWidth = frame.width;
          frame.videoHeight = frame.height;
          frame
            .getContext("2d")
            .drawImage(image, ...crop, 0, 0, frame.width, frame.height);
          const vision = CardVision.create(cv);
          const card = vision.capture(frame);
          let text = "",
            match = {},
            montageImage = "";
          if (card) {
            if (!window.regressionWorker) {
              window.regressionWorker = await OCR.createWorker("eng", 1, {
                cacheMethod: "none",
                workerPath:
                  "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js",
                corePath:
                  "https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0",
                langPath:
                  "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int",
              });
              await window.regressionWorker.setParameters({
                tessedit_pageseg_mode: "11",
              });
            }
            text = (
              await window.regressionWorker.recognize(
                CameraScan.prepareText(card),
              )
            ).data.text;
            if (!CameraScan.readPrinting(text)) {
              text +=
                "\n" +
                (
                  await window.regressionWorker.recognize(
                    CameraScan.prepareText(card, undefined, true),
                  )
                ).data.text;
            }
            const reader = ScanLookup.reader(ScanLookup.create(), CameraScan);
            match = await reader.resolve(text, undefined, { exactOnly: true });
            if (!match.card) {
              text +=
                "\n" +
                (await window.regressionWorker.recognize(card)).data.text;
              match = await reader.resolve(text, undefined, {
                exactOnly: true,
              });
            }
            montageImage = CameraScan.prepareText(card).toDataURL();
          }
          const result = {
            detected: !!card,
            text,
            printing: CameraScan.readPrinting(text),
            matchedId: match.card?.id,
            titleMatches: CameraScan.matchesTitle(text, {
              name: index === 0 ? "Forest" : "Mountain",
            }),
            source: frame.toDataURL(),
            card: card?.toDataURL(),
            montage: montageImage,
          };
          vision.dispose();
          return result;
        }, index);
        for (const key of ["source", "card", "montage"])
          if (result[key]) {
            fs.writeFileSync(
              "/tmp/regression-" + index + "-" + key + ".png",
              Buffer.from(result[key].split(",")[1], "base64"),
            );
            delete result[key];
          }
        console.log("REGRESSION", index, JSON.stringify(result));
        if (
          !result.detected ||
          !result.titleMatches ||
          (index === 0 &&
            result.matchedId !== "c3e84b42-5423-4d4d-b8fc-cfbb2c53a4ca")
        )
          throw Error("Screenshot recognition regression failed");
      }
      await page.evaluate(() => window.regressionWorker?.terminate());
      return;
    }
    if (process.env.FLOW_ONLY !== "1") {
      if (process.env.AUDIT_DIAG === "1") {
        console.log(
          await page.evaluate(async () => {
            const { cv } = await CardVision.load();
            return Object.fromEntries(
              [
                "ORB",
                "BFMatcher",
                "AKAZE",
                "goodFeaturesToTrack",
                "calcOpticalFlowPyrLK",
              ].map((key) => [key, typeof cv[key]]),
            );
          }),
        );
        return;
      }
      await page.evaluate(async () => {
        const { cv, OCR } = await CardVision.load();
        window.testVision = CardVision.create(cv);
        window.testWorker = await OCR.createWorker("eng", 1, {
          cacheMethod: "none",
          workerPath:
            "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js",
          corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0",
          langPath:
            "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int",
        });
        await window.testWorker.setParameters({ tessedit_pageseg_mode: "11" });
      });
      for (let index = 0; index < fixtures.length; index++) {
        const result = await page.evaluate(
          async ({ index, expected }) => {
            const image = new Image();
            image.src = "/fixture-" + index + ".jpeg";
            await image.decode();
            const frame = document.createElement("canvas");
            frame.width = image.width;
            frame.height = image.height;
            frame.videoWidth = frame.width;
            frame.videoHeight = frame.height;
            frame.getContext("2d").drawImage(image, 0, 0);
            const card = window.testVision.capture(frame);
            if (!card) return { detected: false };
            const montage = CameraScan.prepareText(card);
            const result = await window.testWorker.recognize(montage);
            const response = await fetch(
              "https://api.scryfall.com/cards/eoe/" + expected + "/en",
            );
            const record = await response.json();
            return {
              detected: true,
              text: result.data.text,
              printing: CameraScan.readPrinting(result.data.text),
              titleMatches: CameraScan.matchesTitle(result.data.text, record),
              card: card.toDataURL(),
              montage: montage.toDataURL(),
              expected: { name: record.name, number: record.collector_number },
            };
          },
          { index, expected: fixtures[index].number },
        );
        for (const type of ["card", "montage"])
          if (result[type]) {
            fs.writeFileSync(
              "/tmp/photo-" + index + "-" + type + ".png",
              Buffer.from(result[type].split(",")[1], "base64"),
            );
            delete result[type];
          }
        console.log(fixtures[index].name, JSON.stringify(result));
      }
      await page.evaluate(() => window.testWorker.terminate());
    }
    if (process.env.PHOTO_FLOW !== "1") return;
    let previous;
    const progress = setInterval(async () => {
      const value = await page
        .evaluate(
          () => document.querySelector("#scan-status")?.textContent || "",
        )
        .catch(() => "");
      if (value !== previous) console.log("FLOW STATUS", (previous = value));
    }, 1000);
    try {
      await page.evaluate(() => window.photoFrame("card", 1));
      await page.getByRole("button", { name: "Scan with camera" }).click();
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 430, height: 932 },
        { width: 844, height: 390 },
        { width: 1440, height: 900 },
      ]) {
        await page.setViewportSize(viewport);
        const layout = await page.evaluate(() => {
          const screen = document.querySelector("#scan-screen"),
            video = screen.querySelector("video"),
            preview = video.parentElement;
          const frame = screen.getBoundingClientRect(),
            camera = preview.getBoundingClientRect();
          const controls = [
            ...screen.querySelectorAll(
              "#scan-close, #scan-bag, .finish-toggle, .scan-controls",
            ),
          ].map((el) => el.getBoundingClientRect());
          return {
            width: frame.width,
            height: frame.height,
            cameraArea:
              (camera.width * camera.height) / (innerWidth * innerHeight),
            controlsInside: controls.every(
              (r) =>
                r.left >= 0 &&
                r.top >= 0 &&
                r.right <= innerWidth + 1 &&
                r.bottom <= innerHeight + 1,
            ),
            modalOpen: document.querySelector("#modal").open,
            finishes: [
              ...screen.querySelectorAll("input[name=scan-finish]"),
            ].map((el) => el.value),
            condition: screen.querySelector(".scan-condition-chip").textContent,
            conditionSelect: !!screen.querySelector("#scan-condition"),
            fit: getComputedStyle(video).objectFit,
          };
        });
        if (
          Math.abs(layout.width - viewport.width) > 1 ||
          Math.abs(layout.height - viewport.height) > 1 ||
          !layout.controlsInside ||
          layout.modalOpen ||
          layout.cameraArea < 0.55 ||
          layout.fit !== "cover" ||
          layout.condition !== "NM" ||
          layout.conditionSelect ||
          layout.finishes.join() !== "nonfoil,foil"
        )
          throw Error(
            "Fullscreen layout failed " + JSON.stringify({ viewport, layout }),
          );
        console.log(
          "PASS fullscreen layout",
          JSON.stringify({ viewport, cameraArea: layout.cameraArea }),
        );
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Start camera" }).click();
      const total = () =>
        page.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem("chaos-sort-v1"),
            )?.locations?.[0]?.cards.reduce(
              (sum, card) => sum + card.quantity,
              0,
            ) || 0,
        );
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem("chaos-sort-v1"))?.locations?.[0]
            ?.cards?.length,
        null,
        { timeout: 90000 },
      );
      console.log(
        "PHOTO ADDED",
        await page.locator("#scan-notice").textContent(),
      );
      await page.screenshot({ path: "/tmp/chaos-fullscreen-scanner.png" });
      if (
        !(await page.evaluate(() =>
          JSON.parse(
            localStorage.getItem("chaos-sort-v1"),
          ).locations[0].cards.every((c) => c.condition === "near_mint"),
        ))
      )
        throw Error("Scanner did not default condition to NM");
      await page.waitForTimeout(2000);
      if ((await total()) !== 1) throw Error("Held card was counted twice");
      await page.evaluate(() => window.photoFrame("partial", 1));
      await page.waitForTimeout(1200);
      await page.evaluate(() => window.photoFrame("card", 1));
      await page.waitForTimeout(2000);
      if ((await total()) !== 1)
        throw Error("Partly removed card re-armed the scanner");
      for (const mode of ["left", "top"]) {
        await page.evaluate((mode) => window.photoFrame(mode, 1), mode);
        await page.waitForTimeout(1500);
        const partialStatus = await page.locator("#scan-status").textContent();
        if (
          partialStatus.startsWith("Ready") ||
          partialStatus.startsWith("Reading")
        )
          throw Error("Partial " + mode + " card released the duplicate lock");
        await page.evaluate(() => window.photoFrame("card", 1));
        await page.waitForTimeout(2500);
        if ((await total()) !== 1)
          throw Error("Partial " + mode + " card re-armed the scanner");
      }
      await page.evaluate(() => window.movePhone());
      await page.evaluate(() => window.photoFrame("empty"));
      await page.waitForFunction(
        () =>
          document
            .querySelector("#scan-status")
            .textContent.includes("Ready for the next"),
        null,
        { timeout: 10000 },
      );
      await page.evaluate(() => window.photoFrame("card", 1));
      await page.waitForFunction(
        () =>
          JSON.parse(
            localStorage.getItem("chaos-sort-v1"),
          ).locations[0].cards.reduce((sum, card) => sum + card.quantity, 0) ===
          2,
        null,
        { timeout: 30000 },
      );
      console.log(
        "DUPLICATE AFTER REMOVAL",
        await page.locator("#scan-count").textContent(),
      );
      await page.evaluate(() => window.photoFrame("empty"));
      await page.waitForFunction(
        () =>
          document
            .querySelector("#scan-status")
            .textContent.includes("Ready for the next"),
        null,
        { timeout: 10000 },
      );
      await page.getByRole("radio", { name: "Foil", exact: true }).check();
      await page.evaluate(() => window.photoFrame("card", 0));
      await page.waitForFunction(
        () =>
          JSON.parse(
            localStorage.getItem("chaos-sort-v1"),
          ).locations[0].cards.reduce((sum, card) => sum + card.quantity, 0) ===
          3,
        null,
        { timeout: 30000 },
      );
      console.log(
        "PHOTO ADDED",
        await page.locator("#scan-notice").textContent(),
      );
      const saved = await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("chaos-sort-v1")).locations[0].cards,
      );
      if (
        saved[0].name !== "Memorial Vault" ||
        saved[0].number !== "145" ||
        saved[0].foil !== "normal" ||
        saved[0].quantity !== 2
      )
        throw Error("Memorial printing/quantity/finish mismatch");
      if (
        saved[1].name !== "Dawnstrike Vanguard" ||
        saved[1].number !== "10" ||
        saved[1].foil !== "foil"
      )
        throw Error("Dawnstrike printing/finish mismatch");
      console.log(
        "SAVED CARDS",
        saved.map((card) => ({
          name: card.name,
          set: card.set,
          number: card.number,
          foil: card.foil,
          quantity: card.quantity,
        })),
      );
      await page
        .getByLabel("Last card finish", { exact: true })
        .selectOption("nonfoil");
      if (
        (
          await page.evaluate(() =>
            JSON.parse(
              localStorage.getItem("chaos-sort-v1"),
            ).locations[0].cards.find(
              (card) => card.name === "Dawnstrike Vanguard",
            ),
          )
        ).foil !== "normal"
      )
        throw Error("Finish correction failed");
      await page.getByRole("button", { name: "Undo last scan" }).click();
      if ((await total()) !== 2)
        throw Error("Undo after finish correction failed");
      const durations = [],
        removals = [];
      const limit = Number(process.env.FLOW_CARD_LIMIT || 30);
      for (let target = 3; target <= limit; target++) {
        await page.evaluate(() => {
          window.movePhone();
          return window.photoFrame("empty");
        });
        const removedAt = Date.now();
        await page.waitForFunction(
          () =>
            document
              .querySelector("#scan-status")
              .textContent.startsWith("Ready"),
          null,
          { timeout: 2500 },
        );
        removals.push(Date.now() - removedAt);
        if (removals.at(-1) > 2000) throw Error("Slow removal rearm");
        const index = target % 2;
        await page.evaluate((index) => window.photoFrame("card", index), index);
        await page.waitForFunction(
          (target) =>
            JSON.parse(
              localStorage.getItem("chaos-sort-v1"),
            ).locations[0].cards.reduce(
              (sum, card) => sum + card.quantity,
              0,
            ) === target,
          target,
          { timeout: 10000 },
        );
        durations.push(
          Number(
            await page.locator("#scan-notice").getAttribute("data-duration-ms"),
          ),
        );
        console.log("CONTINUOUS", target, "duration", durations.at(-1));
      }
      if (limit === 30)
        await page.waitForFunction(
          () =>
            document
              .querySelector("#scan-status")
              .textContent.includes("full at 30"),
          null,
          { timeout: 3000 },
        );
      else await page.getByRole("button", { name: "Stop camera" }).click();
      if (
        await page
          .locator("video")
          .evaluate((video) => video.srcObject !== null)
      )
        throw Error("Camera did not stop at 30");
      console.log(
        "SPEED",
        JSON.stringify({
          min: Math.min(...durations),
          median: [...durations].sort((a, b) => a - b)[
            Math.floor(durations.length / 2)
          ],
          max: Math.max(...durations),
          removalMedian: [...removals].sort((a, b) => a - b)[
            Math.floor(removals.length / 2)
          ],
          removalMax: Math.max(...removals),
        }),
      );
      const allCount = () =>
        page.evaluate(() =>
          JSON.parse(localStorage.getItem("chaos-sort-v1")).locations.reduce(
            (sum, location) =>
              sum + location.cards.reduce((n, card) => n + card.quantity, 0),
            0,
          ),
        );
      if (process.env.QUICK_FLOW === "1") {
        await page.getByRole("button", { name: "Close", exact: true }).click();
        return;
      }
      await page.getByRole("button", { name: "Close", exact: true }).click();
      function holdNext() {
        let signal, release;
        const began = new Promise((resolve) => (signal = resolve)),
          wait = new Promise((resolve) => (release = resolve));
        heldLookup = { started: signal, wait };
        return {
          began: Promise.race([
            began,
            new Promise((_, reject) => {
              const timer = setTimeout(
                () => reject(Error("Expected lookup did not start")),
                40000,
              );
              began.then(() => clearTimeout(timer));
            }),
          ]),
          release,
        };
      }
      async function openOnVault() {
        await page.evaluate(() => window.photoFrame("card", 1));
        await page
          .getByRole("button", { name: "Scan with camera" })
          .first()
          .click();
        await page.locator("#scan-bag").selectOption("new");
        await page.getByRole("button", { name: "Start camera" }).click();
      }
      let hold = holdNext();
      await openOnVault();
      await hold.began;
      await page.evaluate(() => window.photoFrame("empty"));
      await page.waitForTimeout(400);
      await page.evaluate(() => window.photoFrame("card", 0));
      hold.release();
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem("chaos-sort-v1")).locations.length ===
          2,
        null,
        { timeout: 15000 },
      );
      const second = await page.evaluate(
        () => JSON.parse(localStorage.getItem("chaos-sort-v1")).locations[1],
      );
      if (
        second.cards.length !== 1 ||
        second.cards[0].name !== "Dawnstrike Vanguard"
      )
        throw Error("Delayed response saved the previous card");
      console.log("PASS stale lookup discarded and next card scanned");
      await page.getByRole("button", { name: "Close", exact: true }).click();
      const before = await allCount();
      hold = holdNext();
      await openOnVault();
      await hold.began;
      await page.getByRole("button", { name: "Stop camera" }).click();
      hold.release();
      await page.waitForTimeout(500);
      if ((await allCount()) !== before)
        throw Error("Stopped lookup saved a card");
      if (
        await page
          .locator("video")
          .evaluate((video) => video.srcObject !== null)
      )
        throw Error("Stop left camera active");
      console.log("PASS stop during lookup");
      await page.getByRole("button", { name: "Close", exact: true }).click();
      hold = holdNext();
      await openOnVault();
      await hold.began;
      await page.getByRole("button", { name: "Close", exact: true }).click();
      hold.release();
      await page.waitForTimeout(500);
      if ((await allCount()) !== before)
        throw Error("Closed lookup saved a card");
      console.log("PASS close during lookup");
      await page.evaluate(async () => {
        const { OCR } = await CardVision.load();
        window.normalWorker = OCR.createWorker;
        OCR.createWorker = async (...args) => {
          const worker = await window.normalWorker(...args);
          worker.recognize = () => new Promise(() => {});
          return worker;
        };
      });
      await openOnVault();
      await page.waitForFunction(
        () =>
          document
            .querySelector("#scan-status")
            .textContent.includes("recognition stalled"),
        null,
        { timeout: 25000 },
      );
      if ((await allCount()) !== before)
        throw Error("Stalled OCR changed collection");
      console.log("PASS OCR watchdog and restart control");
      await page.evaluate(() => {
        Tesseract.createWorker = window.normalWorker;
      });
      await page.getByRole("button", { name: "Close", exact: true }).click();
      const unchanged = await allCount();
      await page.evaluate(() => {
        window.saveItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === "chaos-sort-v1")
            throw new DOMException("Full", "QuotaExceededError");
          return window.saveItem.call(this, key, value);
        };
      });
      await openOnVault();
      await page.waitForFunction(
        () =>
          document
            .querySelector("#scan-status")
            .textContent.includes("storage is full"),
        null,
        { timeout: 15000 },
      );
      if ((await allCount()) !== unchanged)
        throw Error("Failed storage write changed the collection");
      if (
        (await page.evaluate(() =>
          data.locations.reduce((n, l) => n + Core.total(l.cards), 0),
        )) !== unchanged
      )
        throw Error("Failed storage write changed in-memory collection");
      await page.evaluate(() => (Storage.prototype.setItem = window.saveItem));
      await page.getByRole("button", { name: "Close", exact: true }).click();
      console.log("PASS storage quota failure is atomic");
      hold = holdNext();
      await openOnVault();
      await hold.began;
      await page.evaluate(() => {
        const otherTab = JSON.parse(localStorage.getItem("chaos-sort-v1"));
        otherTab.imports.push({ hash: "other-tab-test" });
        localStorage.setItem("chaos-sort-v1", JSON.stringify(otherTab));
      });
      hold.release();
      await page.waitForFunction(
        () =>
          document
            .querySelector("#scan-status")
            .textContent.includes("another tab"),
        null,
        { timeout: 15000 },
      );
      if ((await allCount()) !== unchanged)
        throw Error("Concurrent change added an unwanted card");
      if (
        !(await page.evaluate(() =>
          JSON.parse(localStorage.getItem("chaos-sort-v1")).imports.some(
            (i) => i.hash === "other-tab-test",
          ),
        ))
      )
        throw Error("Concurrent collection change was overwritten");
      console.log("PASS concurrent collection change preserved");
      await page.reload();
      hold = holdNext();
      await openOnVault();
      await hold.began;
      await page.getByRole("radio", { name: "Foil", exact: true }).check();
      hold.release();
      await page.waitForFunction(
        (expected) =>
          JSON.parse(localStorage.getItem("chaos-sort-v1")).locations.reduce(
            (n, l) => n + l.cards.reduce((n, c) => n + c.quantity, 0),
            0,
          ) === expected,
        unchanged + 1,
        { timeout: 15000 },
      );
      if (
        (await page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("chaos-sort-v1")).locations.at(-1)
              .cards[0].foil,
        )) !== "normal"
      )
        throw Error("Toggle changed the finish of an in-flight card");
      console.log(
        "PASS finish captured before lookup, next toggle independent",
      );
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      if (
        await page
          .locator("video")
          .evaluate((video) => video.srcObject !== null)
      )
        throw Error("Hidden tab left camera running");
      if (
        !(await page.locator("#scan-status").textContent()).includes("paused")
      )
        throw Error("No visibility pause recovery message");
      await page.evaluate(() => delete document.hidden);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      console.log("PASS background tab pauses camera with restart control");
      await page.evaluate(() => {
        window.normalPlay = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = () => new Promise(() => {});
      });
      await openOnVault();
      await page.waitForFunction(
        () =>
          document
            .querySelector("#scan-status")
            .textContent.includes("preview did not start"),
        null,
        { timeout: 15000 },
      );
      if (
        await page
          .locator("video")
          .evaluate((video) => video.srcObject !== null)
      )
        throw Error("Preview timeout left camera active");
      if (
        !(await page.getByRole("button", { name: "Start camera" }).isVisible())
      )
        throw Error("Preview timeout has no restart control");
      await page.evaluate(
        () => (HTMLMediaElement.prototype.play = window.normalPlay),
      );
      await page.getByRole("button", { name: "Close", exact: true }).click();
      console.log("PASS preview startup deadline and restart control");
      await page.screenshot({ path: "/tmp/phone-photo-flow.png" });
      console.log(
        "PASS both original phone photos, automatic adds, notification, finish toggles, duplicate gating",
      );
    } finally {
      clearInterval(progress);
      console.log(
        "LAST STATUS",
        await page
          .evaluate(
            () => document.querySelector("#scan-status")?.textContent || "",
          )
          .catch(() => ""),
      );
    }
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  server.close();
  process.exitCode = 1;
});
