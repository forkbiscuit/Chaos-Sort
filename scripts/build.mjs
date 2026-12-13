import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
const files = ['index.html','style.css','core.js','config.js','cloud.js','app.js','voice.js','card-vision.js','camera.js','scan-lookup.js','camera-ui.js'];
const assets = Object.fromEntries(await Promise.all(files.map(async name => ['/' + name, await readFile(name, 'utf8')])));
assets['/config.js'] = 'window.CHAOS_CONFIG = { cloudSync: true };';
const core = await readFile('core.js','utf8'), api = await readFile('worker/api.mjs','utf8');
const worker = `${core}\n${api.replace('export function','function')}\nconst assets = ${JSON.stringify(assets)};
const api = createApi(globalThis.Core);
export default { async fetch(request, env) {
  try {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return await api(request, env);
    const name = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!Object.hasOwn(assets,name)) return new Response('Not found',{status:404});
    const mime = name.endsWith('.js') ? 'application/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
    return new Response(assets[name],{headers:{'Content-Type':mime+'; charset=utf-8','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'}});
  } catch { return new Response(JSON.stringify({error:'Cloud is temporarily unavailable. Your local cards are unchanged.'}),{status:503,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}}); }
}};`;
await rm('dist',{recursive:true,force:true});
await mkdir('dist/server',{recursive:true});await mkdir('dist/.openai',{recursive:true});
await writeFile('dist/server/index.js',worker);
await cp('.openai/hosting.json','dist/.openai/hosting.json');
await cp('drizzle','dist/drizzle',{recursive:true});
console.log('Built cloud app, API and database migration');
