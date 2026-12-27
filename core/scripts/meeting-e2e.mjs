// Two real editors, synthetic model replies, isolated boards. No live board writes.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { start } from "../bridge/server.mjs";
import { partner, fixtures } from "../bridge/test/flows.mjs";
import { meetingRecords } from "../shared/meeting.mjs";

const root = await mkdtemp(path.join(tmpdir(), "m4rk-meeting-"));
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
const modes=page.getByLabel("Meeting tools");
const requests=[];
const run=async(task,prompt="")=>{
  if(["flow","revise"].includes(task)) await page.locator(".m4rk-chip",{hasText:task==="flow"?"Flow":"Revise"}).click();
  else await modes.selectOption(task);
  await page.locator(".m4rk-compose textarea").fill(prompt);
  const response=page.waitForResponse("**/api/ai");
  await page.locator(".m4rk-compose .primary").click();
  await response;
};
const diagram=structuredClone(partner);
diagram.nodes[1].label="Verify account";
const responses={
  flow:{spec:partner},
  revise:{spec:diagram,summary:"Verify the account first."},
  actions:{items:[{text:"Test webhook",detail:""}]},
  decisions:{items:[{text:"Use signed events",detail:"Prevent spoofing"}]},
  compare:{designs:[{spec:partner,tradeoff:"Direct calls"},{spec:{...fixtures.webhook,title:"Queue"},tradeoff:"Async delivery"}]},
  plan:{plan:{title:"Partner pilot",goal:"Submit and reconcile",complexity:"Medium",elapsed:[7,11],
    labor:[11,18],work:[],services:[{}],connections:[{}],gaps:[{}]},text:"# Pilot\n\n## Gaps\nUnconfirmed access"},
  handoff:{text:"# Implementation brief\n\n## Interfaces\nWebhook"},
};
console.log("meeting QA",root);
try{
  await page.route("**/api/ai",async route=>{
    const data=route.request().postDataJSON();
    requests.push(data);
    await route.fulfill({json:{ok:true,text:data.task+" response",...responses[data.task]}});
  });
  await page.goto(url);
  await run("flow","Order flow");
  await waitText(page,"Validate order");
  await page.locator(".m4rk-saved.is-saved").waitFor();
  const initial=await read(page);
  const id=initial.find(el=>el.customData?.m4rk?.nodeId==="submit").id;
  await page.evaluate(id=>window.__m4rk.updateScene({appState:{selectedElementIds:{[id]:true}}}),id);
  await run("selection","What is this?");
  const selected=requests.at(-1).scene.elements;
  assert.ok(selected.some(e=>e.id===id));
  assert.ok(!selected.some(e=>e.text==="Validate order"));
  await run("summary");
  assert.ok(requests.at(-1).changes.some(c=>c.includes("Validate order")));
  await button("Reset start").click();
  await run("summary");
  assert.deepEqual(requests.at(-1).changes,[]);
  console.log("selection scope and session reset passed");
  await peer.goto(page.url());
  await waitText(peer,"Validate order");
  for(const tab of [page,peer]) await tab.waitForFunction(()=>window.__m4rk.getAppState().collaborators.size===1);
  await page.bringToFront();
  const laser=page.locator(".m4rk-laser");
  await laser.click();
  await page.waitForFunction(()=>window.__m4rk.getAppState().activeTool.type==="laser");
  await page.mouse.move(270,300);
  await page.mouse.down();
  const trail=()=>Array.from(document.querySelectorAll(".SVGLayer path")).some(p=>p.getAttribute("d"));
  const visible=peer.waitForFunction(trail,null,{polling:15,timeout:6000});
  for(let i=0;i<22;i++) {
    await page.mouse.move(270+i*12,300+Math.sin(i/5)*70);
    await page.waitForTimeout(14);
  }
  await page.mouse.up();
  await visible;
  await peer.waitForFunction(()=>!Array.from(document.querySelectorAll(".SVGLayer path")).some(p=>p.getAttribute("d")));
  assert.deepEqual((await read(page)).map(e=>e.id),initial.map(e=>e.id));
  assert.equal((await read(peer)).length,initial.length);
  await laser.click();
  console.log("remote laser visible then faded without scene edits");
  await run("revise","Verify account");
  const dialog=page.locator("dialog.m4rk-preview");
  await dialog.locator("img").nth(1).waitFor();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll(".m4rk-preview img")).every(img=>img.naturalWidth>0));
  await dialog.getByText("Verify the account first.").waitFor();
  await page.screenshot({path:path.join(root,"revision.png")});
  for(const tab of [page,peer]) {
    assert.ok(!(await read(tab)).some(e=>e.text==="Verify account"));
  }
  await button("Apply revision").click();
  await waitText(peer,"Verify account");
  console.log("private revision published only after approval");
  await run("decisions","Use signed events");
  await button("Log decision to board").click();
  await run("actions","Test webhook");
  await page.locator(".m4rk-msg").getByLabel("Owner",{exact:true}).fill("Rail team");
  await button("Add action to board").click();
  await page.getByText("Board log (2)").waitFor();
  await peer.getByText("Board log (2)").waitFor();
  await page.locator(".m4rk-saved.is-saved").waitFor();
  const boardId=new URL(page.url()).searchParams.get("board");
  const stored=await (await page.request.get(url+"/api/boards/"+boardId)).json();
  const records=meetingRecords(stored.scene.elements);
  assert.equal(records.length,2);
  assert.ok(records.some(r=>r.text.includes("Rail team")));
  assert.ok(records.some(r=>r.text.includes("Prevent spoofing")));
  await run("review");
  await run("handoff");
  const downloaded=page.waitForEvent("download");
  await page.getByRole("heading",{name:"Implementation brief"}).waitFor();
  await button("Download Markdown").click();
  const file=await downloaded;
  assert.match(file.suggestedFilename(),/handoff\.md$/);
  assert.match(await readFile(await file.path(),"utf8"),/Implementation brief/);
  console.log("shared decisions, ownership and handoff passed");
  await modes.selectOption("plan");
  await button("Insert my Flow & Revise prompts").click();
  assert.match(await page.locator(".m4rk-compose textarea").inputValue(),/Order flow[\s\S]*Verify account/);
  await run("plan","Sandbox only");
  await button("View plan").click();
  const plan=page.locator("dialog.m4rk-plan");
  await plan.getByText("11–18").waitFor();
  assert.equal(meetingRecords(requests.at(-1).scene.elements).length,2);
  assert.ok(requests.at(-1).changes.length);
  assert.equal(await peer.locator(".m4rk-plan-summary").count(),0);
  const json=page.waitForEvent("download");
  await plan.getByText("Download JSON").click();
  assert.deepEqual(JSON.parse(await readFile(await (await json).path(),"utf8")).elapsed,[7,11]);
  const md=page.waitForEvent("download");
  await plan.getByText("Download Markdown").click();
  assert.match(await readFile(await (await md).path(),"utf8"),/Unconfirmed access/);
  await peer.getByLabel("Meeting tools").selectOption("actions");
  await peer.getByText("Add manually").click();
  await peer.getByLabel("Action",{exact:true}).fill("Recheck access");
  await peer.getByText("Add action to board").click();
  await plan.getByRole("status").waitFor();
  assert.ok(await plan.getByText("Download Markdown").isDisabled());
  const refreshed=page.waitForResponse("**/api/ai");
  await plan.getByText("Refresh plan").click();
  await refreshed;
  assert.equal(requests.at(-1).prompt,"Sandbox only");
  assert.equal(meetingRecords(requests.at(-1).scene.elements).length,3);
  await button("View plan").click();
  assert.ok(await plan.getByText("Download Markdown").isEnabled());
  await plan.getByText("Close",{exact:true}).click();
  console.log("private plan, exports, stale peer detection and refresh passed");
  await run("compare","Sync vs async");
  await dialog.locator("img").nth(1).waitFor();
  await page.screenshot({path:path.join(root,"comparison.png")});
  const count=(await read(peer)).length;
  await button("Place both side by side").click();
  await peer.waitForFunction(n=>window.__m4rk.getSceneElements().length>n,count);
  const groups=new Set((await read(peer)).map(e=>e.customData?.m4rk?.flowId).filter(Boolean));
  assert.equal(groups.size,3);
  await page.locator(".m4rk-saved.is-saved").waitFor();
  await page.getByTitle("New board").click();
  await page.waitForFunction(()=>window.__m4rk.getSceneElements().length===0);
  assert.equal(await page.locator(".m4rk-msg").count(),0);
  assert.equal(await page.getByText(/Board log/).count(),0);
  assert.deepEqual(errors,[]);
  console.log("compare, publish both and session isolation passed");
} catch(error){
  console.log("browser errors",errors);
  for (const tab of [page,peer]) console.log("record counts",meetingRecords(await read(tab)).length,await tab.locator(".m4rk-meeting").innerText());
  await page.screenshot({path:path.join(root,"failure.png")});
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
