const { test } = require("node:test");
const assert = require("node:assert/strict");
const Lookup = require("./scan-lookup");
const parser = require("./camera");
const url = "https://api.scryfall.com/cards/eoe/145/en";
const card = {
  id: "vault",
  name: "Memorial Vault",
  set: "eoe",
  collector_number: "145",
  lang: "en",
  games: ["paper"],
  prints_search_uri: "https://api.scryfall.com/cards/search?q=oracleid:test",
};

test("metadata is cached and recognition makes no artwork requests", async () => {
  const requests = [];
  const api = Lookup.create(async (target) => {
    requests.push(target);
    return { ok: true, status: 200, json: async () => card };
  });
  const reader = Lookup.reader(api, parser);
  assert.equal(
    (await reader.resolve("Memorial Vault\nR 0145\nEOE EN")).card.id,
    "vault",
  );
  await reader.resolve("Memorial Vault\nR 0145\nEOE EN");
  assert.deepEqual(requests, [url]);
});

test("transient server failures retry and can then succeed", async () => {
  let attempts = 0;
  const api = Lookup.create(async () =>
    ++attempts === 1
      ? { ok: false, status: 503 }
      : { ok: true, status: 200, json: async () => card },
  );
  assert.equal((await api.get(url)).id, "vault");
  assert.equal(attempts, 2);
});

test("cancelling an in-flight lookup rejects without caching a result", async () => {
  const controller = new AbortController();
  const api = Lookup.create(
    (_, options) =>
      new Promise((resolve, reject) =>
        options.signal.addEventListener("abort", () =>
          reject(new DOMException("Cancelled", "AbortError")),
        ),
      ),
  );
  const request = api.get(url, controller.signal);
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(request, { name: "AbortError" });
});

test("ambiguous printing choices require manual verification", async () => {
  const variants = [card, { ...card, id: "variant", collector_number: "999" }];
  const reader = Lookup.reader(
    {
      get: async (target) =>
        target.includes("/named?") ? card : { data: variants, has_more: false },
    },
    parser,
  );
  const result = await reader.resolve("Memorial Vault\nEOE EN");
  assert.equal(result.card, undefined);
  assert.equal(result.choices.length, 2);
});

test("defers fuzzy and reprint searches until fallback OCR has read the footer", async () => {
  const requests = [];
  const reader = Lookup.reader(
    {
      get: async (target) => {
        requests.push(target);
        return card;
      },
    },
    parser,
  );
  const result = await reader.resolve("Memorial Vault", undefined, {
    exactOnly: true,
  });
  assert.equal(result.card, undefined);
  assert.equal(requests.length, 0);
});

test("uses a unique verified printing quickly when only its collector number is unreadable", async () => {
  const reader = Lookup.reader(
    {
      get: async (target) =>
        target.includes("/named?") ? card : { data: [card], has_more: false },
    },
    parser,
  );
  assert.equal(
    (
      await reader.resolve("Memorial Vault\nEOE EN", undefined, {
        deferOnMiss: true,
      })
    ).card.id,
    "vault",
  );
});

test("an invalid exact printing proceeds to OCR fallback instead of searching all basic-land reprints", async () => {
  const requests = [];
  const reader = Lookup.reader(
    {
      get: async (target) => {
        requests.push(target);
        return null;
      },
    },
    parser,
  );
  assert.deepEqual(
    await reader.resolve("Forest\nL 0193\nMOB IN", undefined, {
      deferOnMiss: true,
    }),
    {},
  );
  assert.equal(requests.length, 1);
});

test("cyclic print-search pages stop and can be fetched again after recovery", async () => {
  let broken = true,
    pages = 0;
  const api = Lookup.create(async (target) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (target.includes("/named?")) return card;
      pages++;
      return { data: [card], has_more: broken, next_page: target };
    },
  }));
  const reader = Lookup.reader(api, parser);
  await assert.rejects(
    reader.resolve("Memorial Vault\nEOE EN"),
    /repeated page/,
  );
  broken = false;
  assert.equal(
    (await reader.resolve("Memorial Vault\nEOE EN")).card.id,
    "vault",
  );
  assert.equal(pages, 2);
});
