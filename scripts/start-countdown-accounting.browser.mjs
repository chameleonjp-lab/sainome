import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const req=createRequire(import.meta.url);
const {chromium,webkit}=req(process.env.PLAYWRIGHT_PACKAGE||'playwright');
const engine=process.env.BROWSER_ENGINE==='webkit'?webkit:chromium;
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const origin='https://chameleonjp-lab.github.io', base='/sainome/';
const threePrefix='https://cdn.jsdelivr.net/npm/three@0.185.1/';
const types={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const browser=await engine.launch(engine===chromium?{
  executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader'],
}:{});
const named=[],common=[],unexpected=[];
try{
 const context=await browser.newContext({viewport:{width:402,height:700},locale:'ja-JP',serviceWorkers:'block'});
 await context.exposeFunction('fixtureCommonStart',(slug,o)=>{common.push({slug,...o});return true;});
 await context.routeWebSocket('**/*',socket=>socket.close());
 await context.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin.endsWith('.supabase.co')&&url.pathname.startsWith('/rest/v1/rpc/')){
     const rpc=url.pathname.split('/').at(-1);
     const headers={'access-control-allow-origin':origin,'access-control-allow-methods':'GET,POST,OPTIONS',
       'access-control-allow-headers':'content-type,apikey,authorization,x-client-info'};
     if(request.method()==='OPTIONS')return route.fulfill({status:204,headers});
     if(rpc==='get_best_score_ranking')return route.fulfill({headers,json:[]});
     if(rpc==='record_game_play'){
       const body=request.postDataJSON();named.push(body);
       return route.fulfill({headers,json:{accepted:true,display_name:body.p_display_name,game_slug:body.p_game_slug,result_type:'play'}});
     }
     unexpected.push(rpc);
     return route.fulfill({headers,status:404,json:{error:'unexpected fixture endpoint'}});
   }
   if(url.origin===origin&&url.pathname==='/chameleonjp_lab/play-start.js'){
     return route.fulfill({contentType:'text/javascript',body:'export const recordPlayStart = Object.assign(fixtureCommonStart,{batchOnlyProtocol:1,durable:fixtureCommonStart});'});
   }
   let tree,relative;
   if(request.url().startsWith(threePrefix)){tree=resolve(root,'node_modules/three');relative=request.url().slice(threePrefix.length);}
   else if(url.origin===origin&&url.pathname.startsWith(base)){tree=root;relative=url.pathname.slice(base.length)||'index.html';}
   else return route.abort();
   const path=resolve(tree,relative);
   if(!path.startsWith(tree+sep))return route.abort();
   const body=await readFile(path).catch(()=>null);
   if(!body)return route.fulfill({status:404});
   await route.fulfill({body,contentType:types[extname(path)]||'application/octet-stream'});
 });
 async function countdown({rejectSession=false}={}){
   const p=await context.newPage();
   await p.goto(origin+base);
   if(rejectSession)await p.evaluate(async path=>{
     const {WebGLSainome}=await import(path);
     WebGLSainome.prototype.startSession=()=>false;
   },base+'js/webgl-game.js');
   await p.locator('#player-name-input').fill('計測テスト');
   await p.locator('#start-button').click();
   await p.locator('#countdown-screen').waitFor();
   return p;
 }
 const early=await countdown();
 await early.waitForTimeout(200);
 assert.equal(named.length,0,'leaving during countdown must not record a named start');
 assert.equal(common.length,0);
 await early.close();
 assert.equal(named.length,0);assert.equal(common.length,0);
 const failed=await countdown({rejectSession:true});
 await failed.locator('#home-error').waitFor({state:'visible'});
 await failed.waitForTimeout(150);
 assert.equal(named.length,0,'renderer rejecting the session must not record a named start');
 assert.equal(common.length,0,'renderer rejecting the session must not record a common start');
 await failed.close();
 const real=await countdown();
 assert.equal(named.length,0);assert.equal(common.length,0);
 await real.locator('#pause-button').waitFor({state:'visible'});
 for(let i=0;i<60&&(named.length!==1||common.length!==1);i++)await new Promise(r=>setTimeout(r,50));
 assert.deepEqual(named.map(x=>[x.p_display_name,x.p_game_slug]),[['計測テスト','sainome_300_seconds']]);
 assert.equal(common.length,1);assert.equal(common[0].slug,'sainome_300_seconds');assert.equal(common[0].legacyOwned,true);
 await real.locator('#pause-button').click();
 await real.waitForTimeout(200);
 assert.equal(named.length,1);assert.equal(common.length,1);
 assert.deepEqual(unexpected,[]);
 console.log(engine.name()+': actual 300-second game: cancel during countdown records zero; renderer rejection records zero; successful gameplay sends one named and one legacy handoff; pause adds zero');
}finally{await browser.close();}
