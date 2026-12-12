const { test } = require("node:test");
const assert = require("node:assert/strict");
const scanner = require("./camera");

test("reads OCR with split footer lines, missing rarity, and confused digits", () => {
  assert.deepEqual(
    scanner.readPrinting("Interceptor Mechan\nU O220\n2/2\nEOE + EN"),
    ["eoe", "220", "en"],
  );
  assert.deepEqual(scanner.readPrinting("Sol Ring\nU 0259\nCMM\nEN"), [
    "cmm",
    "259",
    "en",
  ]);
  assert.deepEqual(scanner.readPrinting("Arcane Signet\n331/361 C\nCLB • EN"), [
    "clb",
    "331",
    "en",
  ]);
  assert.deepEqual(scanner.readFooter("Sol Ring").numbers, []);
  assert.deepEqual(scanner.readPrinting("Test Card\nU 1\nEOE EN"), [
    "eoe",
    "1",
    "en",
  ]);
  assert.deepEqual(scanner.readPrinting("Test Card\nR 2020\nSLD EN"), [
    "sld",
    "2020",
    "en",
  ]);
  assert.deepEqual(
    scanner.readPrinting(
      "23\nInterceptor Mechan\nad\nextra\nart\nnoise\nU 0220\n2/2\nEOE EN",
    ),
    ["eoe", "220", "en"],
  );
});

test("tolerates small title OCR mistakes without matching unrelated cards", () => {
  assert.ok(
    scanner.matchesTitle("Intercepter Mechan\nEOE EN", {
      name: "Interceptor Mechan",
    }),
  );
  assert.ok(scanner.matchesTitle("Sol Ring 1", { name: "Sol Ring" }));
  assert.ok(!scanner.matchesTitle("Arcane Signet", { name: "Sol Ring" }));
});

test("recognises the Forest footer's EN/IN OCR confusion without treating Mountain as a set code", () => {
  assert.deepEqual(
    scanner.readPrinting("| Forest\nL 0193\nHOB + IN Kamila Stutenberg"),
    ["hob", "193", "en"],
  );
  assert.equal(scanner.readFooter("Mountain").set, "");
  assert.deepEqual(scanner.readPrinting("Forest\nL 0193\nMOB « IN Kamila"), [
    "mob",
    "193",
    "en",
  ]);
  assert.equal(scanner.readFooter("Kraken").set, "");
});

test("reads printing details from noisy phone photographs", () => {
  const vanguard = "Jawnstrike Vanguard\npo——\nVU 0010\nEOE *EN ARIF Winva";
  const vault = "Memorial Vault\n————EEEEE\nR 0145\nEOE + EN Nw lwvitr CHARRD";
  assert.deepEqual(scanner.readPrinting(vanguard), ["eoe", "10", "en"]);
  assert.deepEqual(scanner.readPrinting(vault), ["eoe", "145", "en"]);
  assert.ok(scanner.matchesTitle(vanguard, { name: "Dawnstrike Vanguard" }));
  assert.ok(scanner.matchesTitle(vault, { name: "Memorial Vault" }));
});

test("requires evidence that distinguishes the printing", () => {
  const first = {
    id: "a",
    name: "Sol Ring",
    set: "cmm",
    collector_number: "396",
    lang: "en",
    games: ["paper"],
  };
  const variant = { ...first, id: "b", collector_number: "672" };
  const reprint = { ...first, id: "c", set: "clb", collector_number: "339" };
  const cards = [first, variant, reprint];
  assert.equal(scanner.choosePrinting("Sol Ring", cards), null);
  assert.equal(scanner.choosePrinting("Sol Ring\nCMM EN", cards), null);
  assert.equal(
    scanner.choosePrinting("Sol Ring\nU 0396\nCMM EN", cards)?.id,
    "a",
  );
  assert.equal(scanner.choosePrinting("Sol Ring\n339/361 U", cards)?.id, "c");
  const starter = {
    ...first,
    id: "starter",
    set: "clb",
    collector_number: "871",
  };
  assert.equal(
    scanner.choosePrinting("Sol Ring\n87\nCLB EN", [...cards, starter]),
    null,
  );
  assert.equal(
    scanner.choosePrinting("Sol Ring\n87\nCLB EN", [
      ...cards,
      starter,
      { ...starter, id: "other", collector_number: "872" },
    ]),
    null,
  );
});

test("card removal re-arms quickly without a stored background", () => {
  const gate = scanner.createScanGate();
  assert.ok(gate.observe(true, 0));
  gate.lock(0);
  for (const time of [50, 100, 200, 400])
    assert.equal(gate.observe(true, time), false);
  assert.equal(gate.observe(false, 450), false);
  assert.ok(gate.observe(false, 580));
  assert.ok(gate.observe(true, 590));
});

test("a partial card resets the removal timer", () => {
  const gate = scanner.createScanGate();
  gate.lock(0);
  gate.observe(false, 200);
  assert.equal(gate.observe(true, 300), false);
  assert.equal(gate.observe(false, 400), false);
  assert.equal(gate.observe(false, 480), false);
  assert.ok(gate.observe(false, 540));
});

test("manual recovery is explicit and does not count a card", () => {
  const gate = scanner.createScanGate();
  gate.lock(0);
  gate.reset();
  assert.equal(gate.locked, false);
  assert.ok(gate.observe(true, 10));
});

test("scene comparison rejects a different card and accepts exposure changes", () => {
  const image = Array.from({ length: 384 }, (_, i) => (i * 17) % 180);
  assert.ok(
    scanner.similarity(
      image,
      image.map((value) => value + 20),
    ) > 0.99,
  );
  assert.ok(scanner.similarity(image, [...image].reverse()) < 0.86);
});
