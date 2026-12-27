// Two real editors, synthetic model replies, isolated boards. No live board writes.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { start } from "../bridge/server.mjs";
import { extractSceneGraph } from "../bridge/ai.mjs";

const root = await mkdtemp(path.join(tmpdir(), "m4rk-symbols-"));
const aiFile = path.join(root, "settings.json");
await writeFile(aiFile,JSON.stringify({provider:"local",endpoint:"http://127.0.0.1:1",model:"test"}));
const {server,url}=await start({root:path.join(root,"boards"),aiFile,host:"127.0.0.1",port:0});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
  args:["--disable-gpu","--disable-software-rasterizer","--disable-accelerated-2d-canvas"]});
const page=await browser.newPage({viewport:{width:1440,height:900}});
const peer=await browser.newPage({viewport:{width:1440,height:900}});
const errors=[];
for(const tab of [page,peer]){
  tab.setDefaultTimeout(15000);
  tab.on("pageerror",error=>errors.push(error.message));
}
const read=tab=>tab.evaluate(()=>window.__m4rk.getSceneElements());
const button=name=>page.getByRole("button",{name,exact:true}).last();
const waitText=(tab,text)=>tab.waitForFunction(text=>window.__m4rk?.getSceneElements().some(el=>el.text===text),text);

console.log("Symbol QA",root);
const names = ["Mobile app","API Gateway","Load balancer","Kubernetes","PostgreSQL","Redis","Kafka","S3 receipts"];
const keys = ["mobile","api","balancer","cluster","database","cache","stream","storage"];
const nodes = names.map((label,i) => ({id:"n"+i,kind:"system",symbol:keys[i],label}));
const edges = [[0,1],[1,2],[2,3],[3,4],[3,5],[3,6],[6,7]].map(([i,j])=>({from:"n"+i,to:"n"+j}));
try {
  await page.goto(url);
  await button("Symbols").click();
  await page.getByLabel("Search symbols").waitFor();
  assert.equal(await page.locator(".symbol-pick").count(),32);
  await page.screenshot({path:path.join(root,"picker.png")});
  await page.getByLabel("Search symbols").fill("redis");
  await button("Favorite Cache").click();
  await button("Cache").click();
  await waitText(page,"Cache");
  const icon=await read(page);
  assert.ok(icon.every(e=>e.groupIds[0] && e.groupIds[0]===icon[0].groupIds[0]));
  assert.equal(icon[0].customData.m4rkSymbol,"cache");
  await page.locator(".m4rk-saved.is-saved").waitFor();
  await page.evaluate(async elements=>{
    await window.__m4rk.updateLibrary({libraryItems:[{id:"cache01",status:"unpublished",created:Date.now(),name:"Test cache",elements}]});
  },icon);
  await page.reload();
  await waitText(page,"Cache");
  await button("Symbols").click();
  assert.equal(await page.locator(".symbol-pick").first().innerText(),"Cache");
  await button("Open library").click();
  await page.waitForFunction(()=>window.__m4rk.getAppState().openSidebar?.tab==="library");
  const restored=await page.evaluate(async ()=> (await window.__m4rk.updateLibrary({libraryItems:items=>items})).map(i=>i.name));
  assert.deepEqual(restored,["Test cache"]);
  await page.evaluate(()=>window.__m4rk.toggleSidebar({name:null}));
  await page.getByTitle("New board").click();
  await page.waitForFunction(()=>!window.__m4rk.getSceneElements().length);
  console.log("manual grouped insert, favorite, library restore passed");
  await page.route("**/api/ai",route=>route.fulfill({json:{ok:true,text:"Ready",spec:{nodes,edges}}}));
  await page.locator(".m4rk-chip",{hasText:"Flow"}).click();
  await page.locator(".m4rk-compose textarea").fill("Infrastructure");
  await page.locator(".m4rk-compose .primary").click();
  await waitText(page,"PostgreSQL");
  await page.locator(".m4rk-saved.is-saved").waitFor();
  await page.waitForTimeout(700);
  const scene=await read(page);
  assert.deepEqual(extractSceneGraph(scene).nodes.map(n=>n.symbol),keys);
  await page.screenshot({path:path.join(root,"flow.png")});
  await peer.goto(page.url());
  await waitText(peer,"PostgreSQL");
  assert.deepEqual(extractSceneGraph(await read(peer)).nodes.map(n=>n.symbol),keys);
  const download=page.waitForEvent("download");
  await button("SVG").click();
  const svg=await readFile(await (await download).path(),"utf8");
  assert.match(svg,/PostgreSQL/);
  assert.doesNotMatch(svg,/<image\b/);
  await button("Symbols").click();
  await button("Firewall").click();
  await waitText(peer,"Firewall");
  const remote=(await read(peer)).filter(e=>e.customData?.m4rkSymbol==="firewall");
  assert.equal(remote.length,1);
  const parts=(await read(peer)).filter(e=>e.groupIds[0]===remote[0].groupIds[0]);
  assert.equal(parts.length,9);
  assert.ok(await page.evaluate(()=>document.activeElement?.closest(".excalidraw") != null), "canvas refocused");
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForFunction(n=>window.__m4rk.getSceneElements().length===n,scene.length);
  await peer.waitForFunction(n=>window.__m4rk.getSceneElements().length===n,scene.length);
  assert.deepEqual(errors,[]);
  console.log("flow graph, SVG, peer symbol delivery and single undo passed");
} catch(err) {
  await page.screenshot({path:path.join(root,"failure.png")});
  console.error("browser errors",errors);
  throw err;
} finally {
  await browser.close();
  server.close();
}
