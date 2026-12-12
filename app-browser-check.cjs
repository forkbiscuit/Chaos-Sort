const { webkit, devices } = require(
  process.env.PLAYWRIGHT_MODULE || "playwright",
);
const fs = require("node:fs"),
  http = require("node:http"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const STORAGE = "chaos-sort-v1",
  root = __dirname;
const card = (name = "Sol Ring", quantity = 2) => ({
  id: name.toLowerCase().replaceAll(" ", "-"),
  name,
  set: "cmm",
  setName: "Commander Masters",
  number: "1",
  foil: "normal",
  rarity: "uncommon",
  condition: "near_mint",
  language: "en",
  quantity,
  price: "",
  currency: "CAD",
  misprint: "false",
  altered: "false",
  signed: "false",
});
const location = (id, name, cards = [], kind = "bag") => ({
  id,
  name,
  kind,
  cards,
});
const base = () => ({
  locations: [
    location("one", "Bag 001", [card()]),
    location("two", "Bag 002"),
    location("deck", "Commander", [], "deck"),
  ],
  imports: [],
});
const csv = (name = "Forest", quantity = 2, id = "forest") =>
  `Name,Quantity,Scryfall ID,Proxy,Binder Type\n${name},${quantity},${id},false,binder`;
const fixture = (
  name = "Sol Ring",
  id = "sol-ring",
  finishes = ["nonfoil", "foil"],
) => ({
  id,
  name,
  set: "cmm",
  set_name: "Commander Masters",
  collector_number: "1",
  lang: "en",
  rarity: "uncommon",
  games: ["paper"],
  digital: false,
  finishes,
  prints_search_uri:
    "https://api.scryfall.com/cards/search?q=" + encodeURIComponent(name),
});
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost"),
    file = path.join(root, url.pathname === "/" ? "index.html" : url.pathname);
  fs.readFile(file, (error, bytes) => {
    if (error) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader(
      "Content-Type",
      file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : "text/html",
    );
    res.end(bytes);
  });
});
let browser,
  url,
  passed = 0;
async function setup(
  value = base(),
  { raw, cloud = false, route, blocked = false } = {},
) {
  const context = await browser.newContext({
    ...devices["iPhone 13"],
    viewport: { width: 390, height: 844 },
    acceptDownloads: true,
  });
  await context.addInitScript(
    ({ value, raw, cloud, storage, blocked }) => {
      localStorage.setItem(storage, raw ?? JSON.stringify(value));
      if (cloud) {
        window.CHAOS_CONFIG = {
          supabaseUrl: "https://sync.example",
          supabaseKey: "test-public",
        };
        localStorage.setItem(
          storage + "-session",
          JSON.stringify({
            access_token: "test-token",
            user: { id: "test-user" },
          }),
        );
      }
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (window.failWrites && key === storage)
          throw new DOMException("Full", "QuotaExceededError");
        return set.call(this, key, value);
      };
      if (blocked) {
        const get = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
          if (key === storage)
            throw new DOMException("Blocked", "SecurityError");
          return get.call(this, key);
        };
      }
    },
    { value, raw, cloud, storage: STORAGE, blocked },
  );
  const page = await context.newPage(),
    errors = [];
  if (cloud)
    await page.route(/\/config\.js(?:\?|$)/, (request) =>
      request.fulfill({
        contentType: "text/javascript",
        body: 'window.CHAOS_CONFIG={supabaseUrl:"https://sync.example",supabaseKey:"test-public"};',
      }),
    );
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (dialog) =>
    page.denyDuplicate && dialog.message().includes("exact CSV")
      ? dialog.dismiss()
      : dialog.accept(),
  );
  await page.route("https://api.scryfall.com/**", async (request) => {
    if (route && (await route(request, page))) return;
    const target = new URL(request.request().url());
    if (target.pathname === "/cards/named") {
      const name = target.searchParams.get("fuzzy");
      if (name.startsWith("Bad"))
        return request.fulfill({ status: 404, json: { object: "error" } });
      return request.fulfill({
        json: fixture(name, name.toLowerCase().replaceAll(" ", "-")),
      });
    }
    const name = target.searchParams.get("q");
    await request.fulfill({
      json: {
        data: [
          fixture(name, name.toLowerCase().replaceAll(" ", "-")),
          fixture(name, "foil-print", ["foil"]),
          { ...fixture(name, "arena-only"), games: ["arena"] },
        ],
        has_more: false,
      },
    });
  });
  await page.goto(url);
  return { page, context, errors };
}
const read = (page) =>
  page.evaluate(
    (storage) => JSON.parse(localStorage.getItem(storage)),
    STORAGE,
  );
const memory = (page) => page.evaluate(() => structuredClone(data));
const total = (value) =>
  value.locations.reduce(
    (n, l) => n + l.cards.reduce((n, c) => n + c.quantity, 0),
    0,
  );
const file = (content) => ({
  name: "batch.csv",
  mimeType: "text/csv",
  buffer: Buffer.from(content),
});
async function nav(page, name) {
  await page.locator(`nav [data-view="${name}"]`).click();
}
async function close(page) {
  await page.getByRole("button", { name: "Close", exact: true }).click();
}
async function upload(page, content) {
  await page
    .locator("#file")
    .setInputFiles(typeof content === "string" ? file(content) : content);
  await page.waitForFunction(
    () =>
      !document.querySelector("#preview").textContent.startsWith("Reading CSV"),
  );
}
async function run(name, test, seed = base(), options = {}) {
  if (
    process.env.APP_CHECK_FILTER &&
    !name.includes(process.env.APP_CHECK_FILTER)
  )
    return;
  const state = await setup(seed, options);
  try {
    await test(state.page);
    assert.deepEqual(state.errors, [], "Uncaught browser error");
    console.log("PASS", name);
    passed++;
  } finally {
    await state.context.close();
  }
}
(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = "http://127.0.0.1:" + server.address().port;
  browser = await webkit.launch();
  try {
    await run(
      "location creation and rename roll back failed writes and can retry",
      async (page) => {
        await nav(page, "storage");
        await page.getByRole("button", { name: "New location" }).click();
        await page.locator("#name").fill("New bag");
        await page.evaluate(() => (window.failWrites = true));
        await page.getByRole("button", { name: "Save location" }).click();
        assert.equal((await read(page)).locations.length, 3);
        assert.equal((await memory(page)).locations.length, 3);
        await page.evaluate(() => (window.failWrites = false));
        await page.getByRole("button", { name: "Save location" }).click();
        await page.getByRole("button", { name: "Rename", exact: true }).click();
        await page.locator("#name").fill("Renamed");
        await page.evaluate(() => (window.failWrites = true));
        await page.getByRole("button", { name: "Save location" }).click();
        assert.equal((await memory(page)).locations.at(-1).name, "New bag");
        await page.evaluate(() => (window.failWrites = false));
        await page.getByRole("button", { name: "Save location" }).click();
        assert.equal((await read(page)).locations.at(-1).name, "Renamed");
      },
    );
    await run(
      "moves and removals remain atomic across storage failure",
      async (page) => {
        await page
          .getByRole("button", { name: "Edit Sol Ring", exact: true })
          .click();
        await page.locator("#destination").selectOption("two");
        await page.evaluate(() => (window.failWrites = true));
        await page
          .getByRole("button", { name: "Move cards", exact: true })
          .click();
        assert.equal((await memory(page)).locations[0].cards[0].quantity, 2);
        assert.equal((await read(page)).locations[1].cards.length, 0);
        await page.evaluate(() => (window.failWrites = false));
        await page
          .getByRole("button", { name: "Move cards", exact: true })
          .click();
        assert.equal((await read(page)).locations[0].cards[0].quantity, 1);
        assert.equal((await read(page)).locations[1].cards[0].quantity, 1);
        await page
          .getByRole("button", { name: "Edit Sol Ring", exact: true })
          .first()
          .click();
        await page.evaluate(() => (window.failWrites = true));
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        assert.equal(total(await memory(page)), 2);
        await page.evaluate(() => (window.failWrites = false));
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        assert.equal(total(await read(page)), 1);
      },
    );
    await run(
      "moving into a full 30-card bag is rejected",
      async (page) => {
        await page
          .getByRole("button", { name: "Edit Sol Ring", exact: true })
          .click();
        await page.locator("#destination").selectOption("two");
        await page.getByRole("button", { name: "Move cards" }).click();
        assert.equal(total(await read(page)), 32);
      },
      {
        locations: [
          location("one", "Bag 001", [card()]),
          location("two", "Bag 002", [card("Forest", 30)]),
        ],
        imports: [],
      },
    );
    await run(
      "CSV skips proxy rows without IDs, respects capacity and prevents duplicate double-clicks",
      async (page) => {
        await page.locator("#import-open").click();
        await upload(page, csv("Forest", 2) + "\nProxy,3,,true,binder");
        assert.match(
          await page.locator("#preview").textContent(),
          /2 cards.*3 skipped/,
        );
        await page.locator("#confirm").check();
        await page
          .getByRole("button", { name: "Import batch", exact: true })
          .click();
        assert.equal(total(await read(page)), 4);
        await page.locator("#import-open").click();
        await upload(page, csv("Forest", 31));
        assert.match(await page.locator("#preview").textContent(), /exceeds/);
        assert.equal(await page.locator("#commit-import").isDisabled(), true);
      },
    );
    await run(
      "slow CSV previews cannot replace a newer file or destination",
      async (page) => {
        await page.evaluate(() => {
          const read = File.prototype.text;
          File.prototype.text = async function () {
            const value = await read.call(this);
            if (this.name === "slow.csv") {
              window.slowStarted = true;
              await new Promise((resolve) => (window.releaseSlow = resolve));
            }
            return value;
          };
        });
        await page.locator("#import-open").click();
        await page.locator("#file").setInputFiles({
          ...file(csv("Slow card", 1, "slow")),
          name: "slow.csv",
        });
        await page.waitForFunction(() => window.slowStarted);
        await upload(page, csv("Fast card", 2, "fast"));
        await page.locator("#target").selectOption("two");
        await page.waitForFunction(() =>
          document.querySelector("#preview").textContent.startsWith("2 cards"),
        );
        await page.evaluate(() => window.releaseSlow());
        await page.waitForTimeout(100);
        assert.match(await page.locator("#preview").textContent(), /^2 cards/);
        await page.locator("#confirm").check();
        await page.locator("#commit-import").click();
        const saved = await read(page);
        assert.equal(saved.locations[1].cards[0].id, "fast");
        assert.equal(
          saved.locations.flatMap((l) => l.cards).some((c) => c.id === "slow"),
          false,
        );
      },
    );
    await run(
      "re-imported files still require explicit duplicate confirmation",
      async (page) => {
        const content = csv("Forest", 1);
        await page.locator("#import-open").click();
        await upload(page, content);
        await page.locator("#confirm").check();
        await page.locator("#commit-import").click();
        page.denyDuplicate = true;
        await page.locator("#import-open").click();
        await upload(page, content);
        assert.equal(await page.locator("#commit-import").isDisabled(), true);
        assert.equal(total(await read(page)), 3);
      },
    );
    await run(
      "failed imports do not create phantom bags or import-history entries",
      async (page) => {
        await page.locator("#import-open").click();
        await upload(page, csv());
        await page.locator("#confirm").check();
        await page.evaluate(() => (window.failWrites = true));
        await page.locator("#commit-import").click();
        assert.equal((await memory(page)).locations.length, 3);
        assert.equal((await memory(page)).imports.length, 0);
        await page.evaluate(() => (window.failWrites = false));
        await page.locator("#commit-import").click();
        assert.equal(total(await read(page)), 4);
        assert.equal((await read(page)).imports.length, 1);
      },
    );
    await run(
      "backup validation and failed restore preserve the current collection",
      async (page) => {
        await nav(page, "settings");
        await page.getByRole("button", { name: "Restore backup" }).click();
        const invalid = base();
        invalid.locations.push(invalid.locations[0]);
        await page.locator("#backup-file").setInputFiles({
          name: "invalid.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(invalid)),
        });
        await page
          .getByRole("button", { name: "Replace local collection" })
          .click();
        assert.equal(total(await read(page)), 2);
        const legacy = {
          locations: [
            location("legacy", "Legacy", [
              { id: "card", name: "Legacy card", quantity: 3 },
            ]),
          ],
          imports: [],
        };
        await page.locator("#backup-file").setInputFiles({
          name: "valid.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(legacy)),
        });
        await page.evaluate(() => (window.failWrites = true));
        await page
          .getByRole("button", { name: "Replace local collection" })
          .click();
        assert.equal(total(await memory(page)), 2);
        await page.evaluate(() => (window.failWrites = false));
        await page
          .getByRole("button", { name: "Replace local collection" })
          .click();
        await page.waitForFunction(() => data.locations[0].id === "legacy");
        assert.equal(total(await read(page)), 3);
        assert.equal((await read(page)).locations[0].cards[0].foil, "normal");
      },
    );
    await run(
      "corrupt saved data is recoverable and is never silently overwritten",
      async (page) => {
        assert.match(
          await page.getByRole("alert").textContent(),
          /could not be read/,
        );
        assert.equal(
          await page.evaluate((key) => localStorage.getItem(key), STORAGE),
          "{broken",
        );
        await nav(page, "settings");
        const event = page.waitForEvent("download");
        await page.getByRole("button", { name: "Backup JSON" }).click();
        const download = await event;
        assert.equal(fs.readFileSync(await download.path(), "utf8"), "{broken");
        await page.getByRole("button", { name: "Restore backup" }).click();
        await page.locator("#backup-file").setInputFiles({
          name: "valid.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(base())),
        });
        await page
          .getByRole("button", { name: "Replace local collection" })
          .click();
        await page.waitForFunction(
          () => !document.querySelector('[role="alert"]'),
        );
        assert.equal(total(await read(page)), 2);
      },
      base(),
      { raw: "{broken" },
    );
    await run(
      "another tab's updates are not overwritten by a stale editor",
      async (page) => {
        await nav(page, "storage");
        await page.getByRole("button", { name: "New location" }).click();
        await page.locator("#name").fill("Local new bag");
        await page.evaluate((storage) => {
          const other = JSON.parse(localStorage.getItem(storage));
          other.locations.push({
            id: "external",
            name: "External",
            kind: "bag",
            cards: [],
          });
          localStorage.setItem(storage, JSON.stringify(other));
        }, STORAGE);
        await page.getByRole("button", { name: "Save location" }).click();
        assert.match(await page.locator("#toast").textContent(), /another tab/);
        assert.equal((await read(page)).locations.at(-1).id, "external");
        assert.equal((await memory(page)).locations.length, 3);
      },
    );
    await run(
      "restored IDs and names cannot create injected markup",
      async (page) => {
        assert.equal(await page.locator("img[data-injected]").count(), 0);
        await nav(page, "storage");
        await page.locator(".bag").first().click();
        assert.equal(
          await page.locator("h1").textContent(),
          "<img data-injected src=x>",
        );
        assert.equal(await page.locator("img[data-injected]").count(), 0);
      },
      {
        locations: [
          location('x" data-injected="yes', "<img data-injected src=x>", [
            card(),
          ]),
        ],
        imports: [],
      },
    );
    await run(
      "deck lookup refreshes after edits and an invalid list cannot break navigation",
      async (page) => {
        await nav(page, "lookup");
        await page.locator("#decklist").fill("1 Sol Ring");
        await page
          .getByRole("button", { name: "Find cards", exact: true })
          .click();
        await page.locator("#decklist").fill("0 Forest");
        await page
          .getByRole("button", { name: "Find cards", exact: true })
          .click();
        await nav(page, "collection");
        await page
          .getByRole("button", { name: "Edit Sol Ring", exact: true })
          .click();
        await page.locator("#qty").fill("2");
        await page.locator("#destination").selectOption("deck");
        await page.getByRole("button", { name: "Move cards" }).click();
        await nav(page, "lookup");
        assert.match(
          await page.locator("#view").textContent(),
          /0 of 1 cards available in bags/,
        );
      },
    );
    await run(
      "voice review filters non-paper printings and saves only after verification",
      async (page) => {
        await page
          .getByRole("button", { name: "Voice / search entry", exact: true })
          .click();
        await page.locator("#card-name").fill("Sol Ring");
        await page.getByRole("button", { name: "Review batch" }).click();
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-voice-print="0"] option')
              .length === 2,
        );
        assert.equal(await page.locator("#commit-voice").isDisabled(), true);
        await page.locator("#verified").check();
        await page.locator('[data-voice-print="0"]').selectOption("1");
        assert.equal(await page.locator("#verified").isChecked(), false);
        await page.locator('[data-voice-qty="0"]').fill("2");
        await page.locator('[data-voice-qty="0"]').press("Tab");
        await page.locator("#verified").check();
        await page.evaluate(() => (window.failWrites = true));
        await page.locator("#commit-voice").click();
        assert.equal(total(await memory(page)), 2);
        assert.match(
          await page.locator("#voice-status").textContent(),
          /storage is full/,
        );
        await page.evaluate(() => (window.failWrites = false));
        await page.locator("#commit-voice").click();
        assert.equal(total(await read(page)), 4);
        assert.equal((await read(page)).locations.at(-1).cards[0].foil, "foil");
      },
    );
    await run(
      "replacing an open voice dialog cannot leave stale requests attached",
      async (page) => {
        await page.evaluate(() => {
          voice();
          close();
          voice();
        });
        await page.locator("#card-name").fill("Forest");
        await page.locator("#queue-names").click();
        await page.waitForFunction(() => document.querySelector(".voice-set"));
        assert.equal(await page.locator(".voice-entry").count(), 1);
        await close(page);
        assert.equal(total(await read(page)), 2);
      },
    );
    let hold, start, release;
    const resetHold = () => {
      hold = new Promise((resolve) => (release = resolve));
      return new Promise((resolve) => (start = resolve));
    };
    const heldRoute = async (request) => {
      const target = new URL(request.request().url());
      if (
        target.pathname !== "/cards/named" ||
        target.searchParams.get("fuzzy") !== "Held card"
      )
        return false;
      const wait = hold;
      start();
      await wait;
      await request
        .fulfill({ json: fixture("Held card", "held") })
        .catch(() => {});
      return true;
    };
    await run(
      "voice closing and removing entries cancel pending work without blocking the next card",
      async (page) => {
        let began = resetHold();
        await page
          .getByRole("button", { name: "Voice / search entry", exact: true })
          .click();
        await page.locator("#card-name").fill("Held card");
        await page.locator("#queue-names").click();
        await began;
        await close(page);
        await page
          .getByRole("button", { name: "Voice / search entry", exact: true })
          .click();
        release();
        await page.locator("#card-name").fill("Sol Ring");
        await page.locator("#queue-names").click();
        await page.waitForFunction(() => document.querySelector(".voice-set"));
        assert.equal(await page.locator(".voice-entry").count(), 1);
        began = resetHold();
        await page.locator("#card-name").fill("Held card");
        await page.locator("#queue-names").click();
        await began;
        await page
          .getByRole("button", { name: "Remove Held card", exact: true })
          .click();
        await page.waitForFunction(
          () => !document.querySelector("#review-voice").disabled,
        );
        release();
        await page.waitForTimeout(100);
        assert.equal(await page.locator(".voice-entry").count(), 1);
        assert.equal(total(await read(page)), 2);
        await close(page);
      },
      base(),
      { route: heldRoute },
    );
    let resolveForest, forestStarted;
    const forestWait = new Promise((resolve) => (resolveForest = resolve)),
      forestBegan = new Promise((resolve) => (forestStarted = resolve));
    await run(
      "asynchronous lookups preserve a typed correction and its focus",
      async (page) => {
        await page
          .getByRole("button", { name: "Voice / search entry", exact: true })
          .click();
        await page.locator("#card-name").fill("Bad name\nForest");
        await page.locator("#queue-names").click();
        await forestBegan;
        await page.locator('[data-voice-name="0"]').fill("Sol Ring");
        resolveForest();
        await page.waitForFunction(() => document.querySelector(".voice-set"));
        assert.equal(
          await page.locator('[data-voice-name="0"]').inputValue(),
          "Sol Ring",
        );
        assert.equal(
          await page
            .locator('[data-voice-name="0"]')
            .evaluate((el) => el === document.activeElement),
          true,
        );
        await page.locator('[data-voice-retry="0"]').click();
        await page.waitForFunction(
          () => document.querySelectorAll(".voice-set").length === 2,
        );
        await close(page);
      },
      base(),
      {
        route: async (request) => {
          const target = new URL(request.request().url());
          if (
            target.pathname !== "/cards/named" ||
            target.searchParams.get("fuzzy") !== "Forest"
          )
            return false;
          forestStarted();
          await forestWait;
          await request.fulfill({ json: fixture("Forest", "forest") });
          return true;
        },
      },
    );
    let finishLookup, lookupBegan;
    const lookupWait = new Promise((resolve) => (finishLookup = resolve)),
      lookupStarted = new Promise((resolve) => (lookupBegan = resolve));
    await run(
      "verification checked before a lookup finishes must be checked again afterwards",
      async (page) => {
        await page
          .getByRole("button", { name: "Voice / search entry", exact: true })
          .click();
        await page.locator("#card-name").fill("Sol Ring");
        await page.getByRole("button", { name: "Review batch" }).click();
        await lookupStarted;
        await page.locator("#verified").check();
        assert.equal(await page.locator("#commit-voice").isDisabled(), true);
        finishLookup();
        await page.waitForFunction(() =>
          document.querySelector('[data-voice-print="0"]'),
        );
        assert.equal(await page.locator("#verified").isChecked(), false);
        assert.equal(await page.locator("#commit-voice").isDisabled(), true);
        await close(page);
      },
      base(),
      {
        route: async (request) => {
          if (!request.request().url().includes("/named?")) return false;
          lookupBegan();
          await lookupWait;
          await request.fulfill({ json: fixture() });
          return true;
        },
      },
    );
    let remote = { revision: "r1", payload: base() },
      patches = 0,
      loseCAS = false;
    await run(
      "manual cloud sync validates payloads and keeps failed pulls and conflicts atomic",
      async (page) => {
        await page.route("https://sync.example/**", async (request) => {
          if (request.request().method() === "GET")
            return request.fulfill({ json: [remote] });
          patches++;
          assert.ok(request.request().url().includes("revision=eq."));
          if (loseCAS) return request.fulfill({ json: [] });
          const payload = request.request().postDataJSON();
          remote = { ...remote, ...payload };
          await request.fulfill({ json: [remote] });
        });
        await nav(page, "settings");
        await page
          .getByRole("button", { name: "Save to cloud", exact: true })
          .click();
        await page.waitForFunction(() =>
          document
            .querySelector("#toast")
            .textContent.includes("Cloud collection has changed"),
        );
        assert.equal(patches, 0);
        remote = {
          revision: "r2",
          payload: { locations: [null], imports: [] },
        };
        await page
          .getByRole("button", { name: "Download cloud collection" })
          .click();
        await page.waitForFunction(() => !cloudBusy);
        assert.equal(total(await read(page)), 2);
        remote = {
          revision: "r2",
          payload: {
            locations: [location("remote", "Remote bag", [card("Forest", 3)])],
            imports: [],
          },
        };
        await page.evaluate(() => (window.failWrites = true));
        await page
          .getByRole("button", { name: "Download cloud collection" })
          .click();
        await page.waitForFunction(() => !cloudBusy);
        assert.equal(total(await memory(page)), 2);
        assert.equal(await page.evaluate(() => revision), null);
        await page.evaluate(() => (window.failWrites = false));
        await page
          .getByRole("button", { name: "Download cloud collection" })
          .click();
        await page.waitForFunction(() => !cloudBusy);
        assert.equal(total(await read(page)), 3);
        assert.equal(await page.evaluate(() => revision), "r2");
        loseCAS = true;
        await page
          .getByRole("button", { name: "Save to cloud", exact: true })
          .click();
        await page.waitForFunction(() => !cloudBusy);
        assert.equal(total(await read(page)), 3);
        assert.equal(await page.evaluate(() => revision), "r2");
        loseCAS = false;
        await page
          .getByRole("button", { name: "Save to cloud", exact: true })
          .click();
        await page.waitForFunction(() => !cloudBusy);
        assert.equal(patches, 2);
        assert.notEqual(await page.evaluate(() => revision), "r2");
      },
      base(),
      { cloud: true },
    );
    let releaseCloud;
    await run(
      "a timed-out cloud request releases controls and cannot apply a late response",
      async (page) => {
        let calls = 0;
        await page.route("https://sync.example/**", async (request) => {
          if (++calls === 1) {
            await new Promise((resolve) => (releaseCloud = resolve));
            await request
              .fulfill({
                json: [
                  { revision: "late", payload: { locations: [], imports: [] } },
                ],
              })
              .catch(() => {});
          } else await request.fulfill({ json: [] });
        });
        await page.evaluate(() => {
          const timer = window.setTimeout;
          window.setTimeout = (fn, ms, ...args) =>
            timer(fn, ms === 20000 ? 40 : ms, ...args);
        });
        await nav(page, "settings");
        await page
          .getByRole("button", { name: "Download cloud collection" })
          .click();
        await page.waitForFunction(() =>
          document.querySelector("#toast").textContent.includes("timed out"),
        );
        assert.equal(total(await read(page)), 2);
        assert.equal(await page.evaluate(() => cloudBusy), false);
        releaseCloud();
        await page
          .getByRole("button", { name: "Download cloud collection" })
          .click();
        await page.waitForFunction(() => !cloudBusy);
        assert.equal(total(await read(page)), 2);
        assert.equal(calls, 2);
      },
      base(),
      { cloud: true },
    );
    await run(
      "blocked storage cannot trap the full-screen scanner or start an unsaveable scan",
      async (page) => {
        assert.match(
          await page.getByRole("alert").textContent(),
          /storage is unavailable/,
        );
        await page
          .getByRole("button", { name: "Scan with camera", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Start camera", exact: true })
          .click();
        assert.match(
          await page.locator("#scan-status").textContent(),
          /storage is unavailable/,
        );
        assert.equal(
          await page.locator("video").evaluate((video) => video.srcObject),
          null,
        );
        await close(page);
        assert.equal(await page.locator("#scan-screen").count(), 0);
        assert.equal(
          await page.locator("main").evaluate((el) => el.inert),
          false,
        );
      },
      base(),
      { blocked: true },
    );
    await run(
      "a verified cloud backup can repair corrupt local saved data",
      async (page) => {
        await page.route("https://sync.example/**", (request) =>
          request.fulfill({
            json: [{ revision: "repaired", payload: base() }],
          }),
        );
        await nav(page, "settings");
        await page
          .getByRole("button", { name: "Download cloud collection" })
          .click();
        await page.waitForFunction(() => !cloudBusy);
        assert.equal(total(await read(page)), 2);
        assert.equal(await page.locator('[role="alert"]').count(), 0);
        assert.equal(await page.evaluate(() => revision), "repaired");
      },
      base(),
      { raw: "{broken", cloud: true },
    );
    console.log("APP BROWSER CHECKS PASSED", passed);
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  server.close();
  process.exitCode = 1;
});
