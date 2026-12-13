const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('./cloud.js');
const Core = require('./core.js');
const empty = () => ({ locations: [], imports: [] });
const collection = name => ({ locations: [{ id: name, name, kind: 'bag', cards: [] }], imports: [] });
function setup(initial = empty(), remote = null, metadata = null) {
  let local = Core.validateCollection(initial), meta = metadata, revision = remote ? 'r1' : null, online = true, applying = true, writes = 0;
  const options = {
    getLocal: () => local, validate: Core.validateCollection,
    readMeta: () => meta, writeMeta: next => meta = next,
    canApply: () => applying,
    applyRemote: value => local = value,
    onState() {},
    getRemote: async () => { if (!online) throw Error('Offline'); return { account: 'robert', revision, payload: remote }; },
    putRemote: async (value, expected) => {
      if (expected !== revision) throw Object.assign(Error('Conflict'), { status: 409 });
      writes++; remote = value; revision = 'r' + (writes + 1); return { revision };
    }, debounce: 60000,
  };
  const sync = create(options);
  return { sync, options, get local() { return local; }, get remote() { return remote; }, get writes() { return writes; }, get meta() { return meta; }, edit(value) { local = Core.validateCollection(value); sync.changed(); }, setRemote(value) { remote = value; revision += 'new'; }, offline() { online = false; }, online() { online = true; }, blockApply() { applying = false; } };
}
test('first device uploads and a clean second device downloads the same collection', async () => {
  const first = setup(collection('Bag 001')); await first.sync.sync();
  assert.deepEqual(first.remote, first.local); assert.equal(first.sync.getState().status, 'synced');
  const second = setup(empty(), first.remote); await second.sync.sync();
  assert.deepEqual(second.local, first.local); assert.equal(second.writes, 0);
});
test('offline edits remain local and sync on reconnect', async () => {
  const s = setup(); await s.sync.sync(); s.offline(); s.edit(collection('Offline cards')); await s.sync.sync();
  assert.equal(s.sync.getState().status, 'offline'); assert.equal(s.remote, null);
  s.online(); await s.sync.sync(); assert.deepEqual(s.remote,s.local); assert.equal(s.sync.getState().status,'synced');
});
test('changes on both devices are preserved until explicit resolution', async () => {
  const s = setup(empty(), collection('Original')); await s.sync.sync();
  s.edit(collection('Phone')); s.setRemote(collection('Desktop')); await s.sync.sync();
  assert.equal(s.sync.getState().status,'conflict'); assert.equal(s.local.locations[0].name,'Phone'); assert.equal(s.remote.locations[0].name,'Desktop');
  await s.sync.sync('upload'); assert.deepEqual(s.remote,s.local);
});
test('explicit download replaces a conflicting local copy only after selection', async () => {
  const s=setup(empty(),collection('Original'));await s.sync.sync();s.edit(collection('Phone'));s.setRemote(collection('Desktop'));
  await s.sync.sync();await s.sync.sync('download');assert.deepEqual(s.local,s.remote);assert.equal(s.writes,0);
});
test('existing local data and an unknown remote never silently replace one another', async () => {
  const s=setup(collection('Local'),collection('Cloud'));await s.sync.sync();assert.equal(s.sync.getState().status,'conflict');assert.equal(s.writes,0);
});
test('remote changes wait while a scanner or entry screen is open', async () => {
  const s=setup(empty(),collection('Cloud'));s.blockApply();await s.sync.sync();assert.equal(s.local.locations.length,0);assert.equal(s.sync.getState().status,'pending');
});
test('edits during an in-flight save stay pending and are included by the next save', async () => {
  const s=setup();await s.sync.sync();let release,started;
  const start=new Promise(r=>started=r),gate=new Promise(r=>release=r);const put=s.options.putRemote;
  s.options.putRemote=async (...args)=>{started();await gate;return put(...args)};
  s.edit(collection('First'));const saving=s.sync.sync();await start;s.edit(collection('Second'));release();await saving;
  assert.equal(s.sync.getState().status,'pending');assert.equal(s.remote.locations[0].name,'First');
  await s.sync.sync();assert.equal(s.remote.locations[0].name,'Second');s.sync.stop();
});
test('server race conflicts and malformed payloads do not overwrite either collection',async()=>{
  const s=setup(collection('Local'));s.options.putRemote=async()=>{throw Object.assign(Error('Conflict'),{status:409})};await s.sync.sync();assert.equal(s.sync.getState().status,'conflict');assert.equal(s.local.locations[0].name,'Local');
  const bad=setup(empty(),{locations:'bad'});await bad.sync.sync();assert.equal(bad.sync.getState().status,'offline');assert.equal(bad.local.locations.length,0);
});
test('an expired login keeps local data and asks for sign-in',async()=>{
 const s=setup(collection('Local'));s.options.getRemote=async()=>{throw Object.assign(Error('Sign in'),{status:401})};await s.sync.sync();assert.equal(s.sync.getState().status,'auth');assert.equal(s.local.locations[0].name,'Local');
});
test('invalid local storage cannot be uploaded, but an explicit cloud download can repair it',async()=>{
 const s=setup(empty(),collection('Cloud'));s.options.getLocal=()=>{throw Error('Unreadable local data')};await s.sync.sync();assert.equal(s.sync.getState().status,'offline');assert.equal(s.writes,0);
 s.options.getLocal=()=>s.local;await s.sync.sync('download');assert.equal(s.local.locations[0].name,'Cloud');assert.equal(s.writes,0);
});
test('a failed local metadata write does not mark unsaved changes as synced',async()=>{
 const s=setup(collection('Local'));s.options.writeMeta=()=>{throw Error('Storage full')};await s.sync.sync();assert.equal(s.sync.getState().status,'offline');assert.equal(s.local.locations[0].name,'Local');assert.equal(s.remote.locations[0].name,'Local');
 s.options.writeMeta=()=>{};await s.sync.sync();assert.equal(s.sync.getState().status,'synced');assert.equal(s.writes,1);
});
