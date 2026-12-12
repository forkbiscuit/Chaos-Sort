const { test } = require("node:test");
const assert = require("node:assert/strict");
const C = require("./core");
test("CSV handles quotes, commas and CRLF", () =>
  assert.deepEqual(C.parseCSV('a,b\r\n"x,y","a""b"\r\n'), [
    ["a", "b"],
    ["x,y", 'a"b'],
  ]));
test("imports quantities, ignores lists and proxies", () => {
  const x = C.importCSV(
    "Name,Quantity,Scryfall ID,Proxy,Binder Type\nSol Ring,2,id,false,binder\nForest,4,f,false,list\nPlains,3,p,true,binder",
  );
  assert.equal(C.total(x.cards), 2);
  assert.equal(x.skipped, 7);
});
test("merges matching copies only", () => {
  const c = { id: "a", foil: "normal", quantity: 2 };
  assert.deepEqual(
    C.add(
      [c],
      [
        { ...c, quantity: 3 },
        { ...c, foil: "foil" },
      ],
    ).map((x) => x.quantity),
    [5, 2],
  );
  assert.equal(c.quantity, 2);
});
test("decklist aggregates quantities and strips set suffix", () =>
  assert.deepEqual(
    C.decklist("Commander\n1 Sol Ring (CMM) 392\n2 Sol Ring\n4 Forest"),
    [
      { name: "Sol Ring", quantity: 3 },
      { name: "Forest", quantity: 4 },
    ],
  ));
test("bag naming uses available sequence", () =>
  assert.equal(
    C.nextBag([{ name: "Bag 001" }, { name: "Bag 003" }]),
    "Bag 002",
  ));

test("excluded proxy/list rows may have no card ID", () => {
  const result = C.importCSV(
    "Name,Quantity,Scryfall ID,Proxy,Binder Type\nPrinted proxy,2,,TRUE,binder\nDeck row,3,,, LIST \nSol Ring,1,real,false,binder",
  );
  assert.equal(C.total(result.cards), 1);
  assert.equal(result.skipped, 5);
});
test("CSV header/finish casing is accepted and duplicate columns rejected", () => {
  const result = C.importCSV(
    " name , quantity , scryfall id ,foil\nSol Ring,1,id,NONFOIL",
  );
  assert.equal(result.cards[0].foil, "normal");
  assert.throws(
    () => C.importCSV("Name,Name,Quantity,Scryfall ID\na,b,1,id"),
    /Duplicate/,
  );
});
test("malformed quotation cannot silently change imported names", () => {
  assert.throws(() => C.parseCSV('Name\na"b"'), /quotation/);
  assert.throws(() => C.parseCSV('Name\n"a"b'), /quoted/);
  assert.deepEqual(C.parseCSV('Name\n"a" \n   \n'), [["Name"], ["a"]]);
});
test("bag names are unique without case sensitivity and decklist counts stay valid", () => {
  assert.equal(
    C.nextBag([{ name: "bag 001" }, { name: "Bag 002" }]),
    "Bag 003",
  );
  assert.deepEqual(C.decklist("2 Sol Ring (cmm) 392"), [
    { name: "Sol Ring", quantity: 2 },
  ]);
  assert.throws(() => C.decklist("0 Forest"), /quantity/);
  assert.throws(
    () =>
      C.add(
        [{ id: "a", quantity: Number.MAX_SAFE_INTEGER }],
        [{ id: "a", quantity: 1 }],
      ),
    /large/,
  );
});
const backup = () => ({
  locations: [
    {
      id: "bag",
      name: "Bag 001",
      kind: "bag",
      cards: [{ id: "card", name: "Sol Ring", quantity: 2 }],
    },
  ],
  imports: [],
});
test("older backups get safe defaults without losing copies", () => {
  const value = backup();
  value.locations[0].cards.push({
    ...value.locations[0].cards[0],
    quantity: 3,
  });
  const read = C.validateCollection(value);
  assert.equal(read.locations[0].cards[0].quantity, 5);
  assert.equal(read.locations[0].cards[0].foil, "normal");
  assert.equal(read.locations[0].cards[0].condition, "");
  assert.equal(value.locations[0].cards[0].quantity, 2);
});
test("invalid or duplicated backup locations and unsafe totals are rejected", () => {
  const value = backup();
  value.locations.push({ ...value.locations[0] });
  assert.throws(() => C.validateCollection(value), /duplicate/);
  assert.throws(
    () => C.validateCollection({ locations: [null], imports: [] }),
    /location/,
  );
  const total = backup();
  total.locations[0].cards[0].quantity = Number.MAX_SAFE_INTEGER;
  total.locations.push({
    id: "other",
    kind: "deck",
    name: "Deck",
    cards: [{ id: "c", name: "Forest", quantity: 1 }],
  });
  assert.throws(() => C.validateCollection(total), /quantity/);
});
