// Exercise setup without touching the user's bridge, credentials, boards or model.
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { start } from "../bridge/server.mjs";

const dir = await mkdtemp(path.join(tmpdir(), "m4rk-setup-"));
const aiFile = path.join(dir, "ai.json");
await writeFile(aiFile, JSON.stringify({provider:"off"}));
const calls = [];
const stub = http.createServer(async (req,res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  calls.push(body);
  const flow = {nodes:[{id:"1",label:"Draft"},{id:"2",label:"Approve"}],edges:[{from:"1",to:"2"}]};
  res.end(JSON.stringify(req.url.endsWith("/models")
    ? {data:[{id:"local-model"}]}
    : {choices:[{message:{content:JSON.stringify(flow)}}]}));
});
await new Promise(resolve => stub.listen(0,"127.0.0.1",resolve));
const endpoint = "http://127.0.0.1:" + stub.address().port + "/v1";
const {server,url} = await start({root:path.join(dir,"boards"),aiFile,port:0,host:"127.0.0.1"});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
  args:["--disable-gpu","--disable-software-rasterizer","--disable-accelerated-2d-canvas"]});
const page = await browser.newPage({viewport:{width:1360,height:820}});
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror",e=>errors.push(e.name));
const button = name => page.getByRole("button",{name,exact:true}).first();
const modal = page.getByRole("dialog",{name:"AI settings"});
const option = name => modal.getByRole("button",{name,exact:true});
console.log("settings QA",dir);
try {
  await page.route("**/api/ai/discover",route=>route.fulfill({json:{servers:[
    {name:"Local server",endpoint,models:["local-model","second-model"]},
  ]}}));
  await page.goto(url);
  const network = await browser.newPage();
  await network.route("**/api/ai/settings", route => route.continue({
    headers: { ...route.request().headers(), "x-forwarded-for": "192.0.2.1" },
  }));
  await network.goto(url + "/?settings=ai");
  const readOnly = network.getByRole("dialog", {name:"AI settings"});
  await readOnly.getByText(/network view is read-only/).waitFor();
  assert.equal(await readOnly.locator("input").count(), 0);
  const localTab = network.waitForEvent("popup");
  await readOnly.getByRole("link", {name:/Open local AI settings/}).click();
  const local = await localTab;
  const editable = local.getByRole("dialog", {name:"AI settings"});
  await editable.getByRole("button", {name:"Custom"}).click();
  await editable.getByLabel("Server URL").waitFor();
  assert.equal(new URL(local.url()).hostname, "localhost");
  assert.ok(await readOnly.isVisible());
  await local.close();
  await network.close();
  await page.bringToFront();
  console.log("read-only settings link opened editable localhost tab and preserved original tab");
  await button("Start drawing").click();
  await page.waitForFunction(()=>!!window.__m4rk);
  await page.mouse.click(430,270);
  await page.keyboard.press("r");
  await page.waitForFunction(()=>window.__m4rk.getAppState().activeTool.type==="rectangle");
  await page.mouse.move(500,300);
  await page.mouse.down();
  await page.mouse.move(740,400,{steps:6});
  await page.mouse.up();
  await page.waitForFunction(()=>window.__m4rk.getSceneElements().some(e=>e.type==="rectangle"));
  await page.locator(".m4rk-saved.is-saved").waitFor();
  assert.equal(calls.length,0);
  console.log("drawing and saving with AI off passed");
  await page.locator(".m4rk-btn.ai").click();
  await option("OpenAI").click();
  await option("Save settings").click();
  await modal.getByText(/Enter a model ID/).waitFor();
  await option("Local AI").click();
  await modal.getByLabel("Detected servers").waitFor();
  assert.equal(await page.getByLabel("Model ID",{exact:true}).inputValue(),"local-model");
  await option("List models").click();
  await modal.getByText(/Choose a model from/).waitFor();
  await option("Test connection").click();
  await modal.getByText(/Diagram verified/).waitFor();
  assert.equal(JSON.parse(await readFile(aiFile,"utf8")).provider,"off");
  assert.equal(calls.length,2);
  assert.ok(!calls[1].includes("rectangle"));
  await page.screenshot({path:path.join(dir,"setup.png")});
  await page.setViewportSize({width:375,height:720});
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.setViewportSize({width:1360,height:820});
  await option("Save settings").click();
  await page.locator(".m4rk-destination").waitFor();
  await page.reload();
  assert.ok((await page.locator(".m4rk-destination").innerText()).includes(endpoint.slice(0,-3)));
  await page.locator(".m4rk-compose textarea").fill("Show approval");
  await page.locator(".m4rk-compose .primary").click();
  await page.waitForFunction(()=>window.__m4rk.getSceneElements().some(e=>e.type==="arrow"));
  await page.locator(".m4rk-destination").click();
  await option("No AI").click();
  await option("Save settings").click();
  await modal.waitFor({state:"hidden"});
  assert.equal(JSON.parse(await readFile(aiFile,"utf8")).provider,"off");
  assert.ok(await page.evaluate(()=>window.__m4rk.getSceneElements().some(e=>e.type==="arrow")));
  assert.deepEqual(errors,[]);
  console.log("setup, model list, test, reload, Flow, disable passed");
} catch (err) {
  await page.screenshot({path:path.join(dir,"failure.png")});
  throw err;
} finally {
  await browser.close();
  for (const target of [stub,server]) {
    target.closeAllConnections();
    target.close();
  }
}
