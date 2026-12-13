// Local preview only. Production identity comes from Sites dispatch.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite');
(async()=>{
 const {createApi}=await import('../worker/api.mjs');const api=createApi(require('../core.js'));
 fs.mkdirSync('.sites-runtime',{recursive:true});const db=new DatabaseSync('.sites-runtime/preview.sqlite');
 if(!db.prepare("SELECT name FROM sqlite_master WHERE name='collections'").get()) db.exec(fs.readFileSync('drizzle/0000_collections.sql','utf8'));
 const env={DB:{prepare(sql){let values=[];return{bind(...v){values=v;return this},async first(){return db.prepare(sql).get(...values)},async run(){const r=db.prepare(sql).run(...values);return{meta:{changes:Number(r.changes)}}}}}}};
 http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://'+req.headers.host);let response;
   if(url.pathname.startsWith('/api/')){
    const chunks=[];for await(const c of req)chunks.push(c);const headers=new Headers(req.headers);headers.set('oai-authenticated-user-id','preview-robert');
    if(req.method!=='GET')headers.set('Origin',url.origin);
    response=await api(new Request(url,{method:req.method,headers,body:req.method==='GET'?undefined:Buffer.concat(chunks)}),env);
   }else{
    const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
    const allowed=['index.html','style.css','core.js','config.js','cloud.js','app.js','voice.js','card-vision.js','camera.js','scan-lookup.js','camera-ui.js'];
    if(!allowed.includes(name))response=new Response('Not found',{status:404});
    else response=new Response(name==='config.js'?'window.CHAOS_CONFIG={cloudSync:true};':fs.readFileSync(path.join(process.cwd(),name)),{headers:{'Content-Type':name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html'}});
   }
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch(e){res.writeHead(500);res.end('Preview error');console.error(e.message)}
 }).listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('Preview ready'));
})();
