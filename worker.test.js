const {test}=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite'),fs=require('node:fs');
const Core=require('./core.js');
const empty={locations:[],imports:[]};
function database() {
 const sqlite=new DatabaseSync(':memory:');sqlite.exec(fs.readFileSync('drizzle/0000_collections.sql','utf8'));
 return {DB:{prepare(sql){let values=[];return {bind(...args){values=args;return this},async first(){return sqlite.prepare(sql).get(...values)},async run(){const result=sqlite.prepare(sql).run(...values);return {meta:{changes:Number(result.changes)}}}}}}};
}
function req(method='GET',body,user='robert',origin='https://chaos.test'){
 const headers={'Content-Type':'application/json','Origin':origin};if(user)headers['oai-authenticated-user-id']=user;
 return new Request('https://chaos.test/api/collection',{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
}
test('database persists validated collections and keeps accounts isolated',async()=>{
 const {createApi}=await import('./worker/api.mjs');const api=createApi(Core),env=database();
 assert.equal((await api(req('GET',undefined,null),env)).status,401);
 assert.equal((await api(req(),env)).status,200);
 const saved=await api(req('PUT',{payload:empty,revision:null}),env);assert.equal(saved.status,200);const {revision}=await saved.json();
 const result=await (await api(req(),env)).json();assert.equal(result.revision,revision);assert.deepEqual(result.payload,empty);
 const other=await (await api(req('GET',undefined,'sarah'),env)).json();assert.equal(other.payload,null);
});
test('conditional writes reject stale revisions and simultaneous initial uploads',async()=>{
 const {createApi}=await import('./worker/api.mjs');const api=createApi(Core),env=database();
 const first=await (await api(req('PUT',{payload:empty,revision:null}),env)).json();
 assert.equal((await api(req('PUT',{payload:empty,revision:null}),env)).status,409);
 const changed={locations:[{id:'bag',name:'Bag 001',kind:'bag',cards:[]}],imports:[]};
 assert.equal((await api(req('PUT',{payload:changed,revision:first.revision}),env)).status,200);
 assert.equal((await api(req('PUT',{payload:empty,revision:first.revision}),env)).status,409);
 assert.equal((await (await api(req(),env)).json()).payload.locations.length,1);
});
test('cross-origin, invalid and unsupported writes leave cloud data unchanged',async()=>{
 const {createApi}=await import('./worker/api.mjs');const api=createApi(Core),env=database();
 assert.equal((await api(req('PUT',{payload:empty,revision:null},'robert','https://evil.test'),env)).status,403);
 assert.equal((await api(req('PUT',{payload:{locations:'bad'},revision:null}),env)).status,400);
 assert.equal((await api(req('PUT',{payload:empty,revision:'bad'}),env)).status,400);
 assert.equal((await api(req('DELETE'),env)).status,405);
 assert.equal((await (await api(req(),env)).json()).payload,null);
});
