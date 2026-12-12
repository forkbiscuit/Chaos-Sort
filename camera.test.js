const {test} = require('node:test');
const assert = require('node:assert/strict');
const scanner = require('./camera');

test('reads OCR with split footer lines, missing rarity, and confused digits', () => {
  assert.deepEqual(scanner.readPrinting('Interceptor Mechan\nU O220\n2/2\nEOE + EN'), ['eoe','220','en']);
  assert.deepEqual(scanner.readPrinting('Sol Ring\nU 0259\nCMM\nEN'), ['cmm','259','en']);
  assert.deepEqual(scanner.readPrinting('Arcane Signet\n331/361 C\nCLB • EN'), ['clb','331','en']);
  assert.deepEqual(scanner.readFooter('Sol Ring').numbers, []);
  assert.deepEqual(scanner.readPrinting('23\nInterceptor Mechan\nad\nextra\nart\nnoise\nU 0220\n2/2\nEOE EN'), ['eoe','220','en']);
});

test('tolerates small title OCR mistakes without matching unrelated cards', () => {
  assert.ok(scanner.matchesTitle('Intercepter Mechan\nEOE EN', {name:'Interceptor Mechan'}));
  assert.ok(scanner.matchesTitle('Sol Ring 1', {name:'Sol Ring'}));
  assert.ok(!scanner.matchesTitle('Arcane Signet', {name:'Sol Ring'}));
});

test('reads printing details from noisy phone photographs', () => {
  const vanguard = 'Jawnstrike Vanguard\npo——\nVU 0010\nEOE *EN ARIF Winva';
  const vault = 'Memorial Vault\n————EEEEE\nR 0145\nEOE + EN Nw lwvitr CHARRD';
  assert.deepEqual(scanner.readPrinting(vanguard), ['eoe','10','en']);
  assert.deepEqual(scanner.readPrinting(vault), ['eoe','145','en']);
  assert.ok(scanner.matchesTitle(vanguard, {name:'Dawnstrike Vanguard'}));
  assert.ok(scanner.matchesTitle(vault, {name:'Memorial Vault'}));
});

test('requires evidence that distinguishes the printing', () => {
  const first = {id:'a',name:'Sol Ring',set:'cmm',collector_number:'396',lang:'en',games:['paper']};
  const variant = {...first,id:'b',collector_number:'672'};
  const reprint = {...first,id:'c',set:'clb',collector_number:'339'};
  const cards = [first, variant, reprint];
  assert.equal(scanner.choosePrinting('Sol Ring', cards), null);
  assert.equal(scanner.choosePrinting('Sol Ring\nCMM EN', cards), null);
  assert.equal(scanner.choosePrinting('Sol Ring\nU 0396\nCMM EN', cards)?.id, 'a');
  assert.equal(scanner.choosePrinting('Sol Ring\n339/361 U', cards)?.id, 'c');
  const starter = {...first,id:'starter',set:'clb',collector_number:'871'};
  assert.equal(scanner.choosePrinting('Sol Ring\n87\nCLB EN', [...cards,starter])?.id, 'starter');
  assert.equal(scanner.choosePrinting('Sol Ring\n87\nCLB EN', [...cards,starter,{...starter,id:'other',collector_number:'872'}]), null);
});

test('a card at the edge of the image prevents re-arming', () => {
  const background = new Uint8Array(32 * 48 * 3).fill(80);
  const partialCard = background.slice();
  for (let row = 12; row < 30; row++) partialCard.fill(220, (row * 32 + 28) * 3, (row * 32 + 32) * 3);
  assert.ok(scanner.frameIsEmpty(background, background, 32, 48));
  assert.ok(scanner.frameIsEmpty(background.map(value => value + 15), background, 32, 48));
  assert.ok(!scanner.frameIsEmpty(partialCard, background, 32, 48));
});

test('the first card scans without an empty-camera calibration', () => {
  const gate = scanner.createScanGate(32, 48);
  const background = new Uint8Array(32 * 48 * 3).fill(80);
  const card = background.map((value, i) => i % 5 === 0 ? 220 : value);
  assert.ok(gate.observe(true, card, true));
  gate.lock();
  for (let i = 0; i < 5; i++) assert.equal(gate.observe(true, card, true), false);
  for (let i = 0; i < 5; i++) assert.equal(gate.observe(false, card, true), false);
  assert.equal(gate.observe(false, background, false), false);
  assert.equal(gate.observe(false, background, false), false);
  assert.equal(gate.observe(false, background, false), false);
  assert.ok(gate.observe(false, background, false));
  assert.ok(gate.observe(true, card, true));
});

test('the learned background protects against a missed partial-card detection', () => {
  const gate = scanner.createScanGate(32, 48);
  const background = new Uint8Array(32 * 48 * 3).fill(80);
  for (let i = 0; i < 4; i++) gate.observe(false, background, false);
  gate.lock();
  const partial = background.slice();
  for (let row = 10; row < 35; row++) partial.fill(220, (row * 32 + 28) * 3, (row * 32 + 32) * 3);
  for (let i = 0; i < 5; i++) assert.equal(gate.observe(false, partial, false), false);
  for (let i = 0; i < 4; i++) gate.observe(false, background, false);
  assert.equal(gate.locked, false);
});
