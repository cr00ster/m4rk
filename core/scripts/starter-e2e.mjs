// Run from a built source tree against an unused extracted starter, never a live copy.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const kit = path.resolve(process.argv[2]);
for (const name of ["local","boards","custom"]) assert(!fs.existsSync(path.join(kit,name)));
const calls = [];
const stub = http.createServer(async (req,res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  calls.push(body);
  res.end(JSON.stringify({choices:[{message:{content:"Sample response " + calls.length}}]}));
});
stub.listen(0,"127.0.0.1");
await once(stub,"listening");
let child, browser, page;
const base = "http://127.0.0.1:8471";
const json = async url => (await fetch(base+url)).json();
async function launch() {
  child = spawn(process.platform==="darwin"?"./Start m4rk.command":"./Start m4rk.sh",["--no-open"],{
    cwd:kit, env:{...process.env,M4RK_AI_URL:"http://127.0.0.1:1",M4RK_AI_MODEL:"ignored"},
    stdio:["ignore","pipe","inherit"]
  });
  let ready = false;
  child.stdout.on("data",buf=>{ if(buf.toString().includes("m4rk is ready")) ready=true; });
  for(let i=0;i<300 && !ready && child.exitCode===null;i++) await delay(100);
  assert(ready,"launcher did not start");
}
async function stop() {
  if(child && child.exitCode===null && !child.killed) {
    const done = once(child,"exit");
    child.kill();
    await done;
  }
}
try {
  await launch();
  assert.equal((await json("/api/health")).boards,0);
  assert.equal((await json("/api/ai/settings")).provider,"off");
  assert.equal((await json("/api/me")).relayUrl,"");
  assert.equal((await fetch(base+"/api/workspace")).status,403);
  assert.equal((await fetch(base+"/api/boards",{headers:{origin:"https://example.org"}})).status,403);
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:["--disable-gpu","--disable-accelerated-2d-canvas"]});
  page = await browser.newPage({viewport:{width:1360,height:820}});
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror",e=>errors.push(e.name));
  const button = name=>page.getByRole("button",{name,exact:true}).first();
  const dialog=page.getByRole("dialog",{name:"Workspace setup"});
  await page.goto(base);
  await dialog.waitFor();
  await page.waitForFunction(()=>!!window.__m4rk);
  await page.screenshot({path:path.join(kit,"../setup.png")});
  await page.setViewportSize({width:375,height:720});
  assert(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth),"mobile overflow");
  await page.setViewportSize({width:1360,height:820});
  await page.getByLabel("Workspace name").fill("Design team");
  await button("Next →").click();
  await button("Use example.md").click();
  await button("Next →").click();
  const download=page.waitForEvent("download");
  await button("Download partner-intake.md").click();
  assert.equal((await download).suggestedFilename(),"partner-intake.md");
  await button("Save & insert").click();
  await page.waitForFunction(()=>window.__m4rk.getSceneElements().some(e=>e.type==="arrow"));
  await button("Symbols").click();
  await button("Order journal").click();
  await page.waitForFunction(()=>window.__m4rk.getSceneElements().some(e=>e.text==="Order journal"));
  await page.locator(".m4rk-saved.is-saved").waitFor();
  assert.equal(calls.length,0);
  await page.getByTestId("main-menu-trigger").click();
  await page.getByText("About m4rk",{exact:true}).click();
  const about=page.getByRole("dialog",{name:"About m4rk"});
  await about.getByText("Created by Chris Russell.",{exact:true}).waitFor();
  await about.getByText("Supported by the h1ve.",{exact:true}).waitFor();
  assert.equal(await about.locator("a").count(),5);
  for(const [name, fragment] of [
    ["Excalidraw license","Copyright (c) 2020 Excalidraw"],
    ["Project credits","Supported by the h1ve."],
    ["Font licenses","Liberation Sans 2.1.5"],
    ["Software licenses","react-dom@19.0.0"],
  ]) {
    const link=await about.getByRole("link",{name}).getAttribute("href");
    assert(link.startsWith("/licenses/"));
    const res=await fetch(base+link);
    assert(res.ok && res.headers.get("content-type").includes("text/plain"));
    assert((await res.text()).includes(fragment));
  }
  await page.screenshot({path:path.join(kit,"../about.png")});
  await page.keyboard.press("Escape");
  await about.waitFor({state:"detached"});
  console.log("About credits and four local license links passed");
  const savedURL=page.url();
  assert(new URL(savedURL).searchParams.has("board"));
  const peer=await browser.newPage();
  await peer.goto(savedURL);
  await peer.waitForFunction(()=>window.__m4rk?.getSceneElements().some(e=>e.type==="arrow"));
  await page.getByText("Live (2)",{exact:true}).waitFor();
  await peer.close();
  console.log("New copy, workspace, questionnaire, template, symbols and offline save passed");
  await button("Workspace").click();
  await button("Save & set up AI").click();
  await button("Custom").click();
  await page.getByLabel("Server URL").fill("http://127.0.0.1:"+stub.address().port+"/v1");
  await page.getByLabel("Model ID",{exact:true}).fill("sandbox");
  await button("Save settings").click();
  await page.locator(".m4rk-chip").filter({hasText:/^Ask$/}).first().click();
  const check=page.getByLabel(/Include workspace context/);
  for(const use of [false,true,false]){
    assert.equal(await check.isChecked(),false);
    if(use) await check.check();
    const count=calls.length+1;
    await page.locator(".m4rk-compose textarea").fill("Describe the board");
    await page.locator(".m4rk-compose .primary").click();
    await page.getByText("Sample response "+count,{exact:true}).waitFor();
    assert.equal(calls.at(-1).includes("Northwind Studio"),use);
  }
  await page.close();
  await stop();
  await launch();
  assert.equal((await json("/api/health")).boards,1);
  assert.equal((await json("/api/ai/settings")).provider,"custom");
  page=await browser.newPage();
  await page.goto(savedURL);
  await page.waitForFunction(()=>window.__m4rk?.getSceneElements().some(e=>e.text==="Order journal"));
  await page.locator(".kit-name").filter({hasText:"Design team"}).waitFor();
  assert.equal(await page.locator(".kit-window").count(),0);
  assert.deepEqual(errors,[]);
  console.log("Single-request AI consent and persistence across restart passed");
} finally {
  await browser?.close();
  await stop();
  stub.close();
}
