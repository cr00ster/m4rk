import assert from "node:assert/strict";
import test from "node:test";
import { askAi } from "../ai.mjs";
import { specToElements } from "../elements.mjs";
import { meetingRecords, selectionElements, sessionSnapshot, sessionChanges } from "../../shared/meeting.mjs";
import { partner, fixtures } from "./flows.mjs";

const elements = specToElements(partner);
const node = id => elements.find(el => el.customData?.m4rk?.nodeId === id);
const ids = [node("submit").id, node("check").id];

function model(t, ...answers) {
  const prompts = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    prompts.push(JSON.parse(options.body).messages[1].content);
    return Response.json({choices:[{message:{content:answers.shift()}}]});
  });
  return {
    prompts,
    run: (task, extra = {}) => askAi({
      provider: { provider:"custom", endpoint:"http://127.0.0.1:1/v1", model:"test" },
      scene: {elements, title:"Private board name"}, task, ...extra,
    }),
  };
}

test("selected nodes include their labels and connecting arrow, excluding unrelated board content", async t => {
  const selected = selectionElements(elements,ids);
  assert.equal(selected.filter(el=>el.type==="arrow").length,1);
  assert.ok(selected.some(el=>el.text==="Validate order"));
  assert.ok(!selected.includes(node("clear")));
  const { run, prompts } = model(t,"Submit calls Validate");
  const response = await run("selection",{selection:ids,boardDigest:"unrelated digest"});
  assert.equal(response.ok,true);
  assert.match(prompts[0],/Submit order/);
  assert.match(prompts[0],/Validate order/);
  assert.match(prompts[0],/POST \/orders/);
  assert.doesNotMatch(prompts[0],/Private board|Tokenize|Update holdings|unrelated digest/);
  assert.equal((await run("selection",{selection:[]})).ok,false);
  assert.equal(prompts.length,1);
});

test("recap compares copied values and includes additions, edits, removals and confirmed log",async t=>{
  const scene = [{id:"a",type:"text",text:"A"},{id:"b",type:"text",text:"B"}];
  const start = sessionSnapshot(scene);
  assert.deepEqual(sessionChanges(start,scene),[]);
  scene[0].text = "Revised";
  scene.pop();
  scene.push({id:"note",type:"stickynote",customData:{m4rkRecord:"decision"}},
    {id:"label",containerId:"note",type:"text",text:"Decision · Queue events\nWhy · Retries"});
  const changes = sessionChanges(start,scene);
  assert.ok(changes.includes("Removed: B"));
  assert.ok(changes.includes("Changed: A → Revised"));
  assert.ok(changes.some(s=>s.includes("Added: Decision")));
  assert.equal(meetingRecords(scene).length,1);
  const {run,prompts}=model(t,"Recap","# Implementation brief","Review");
  await run("summary",{changes,scene:{elements:scene}});
  assert.match(prompts[0],/Removed: B/);
  assert.match(prompts[0],/Queue events/);
  const brief=await run("handoff",{scene:{elements:scene}});
  assert.match(brief.text,/## Board log[\s\S]*Retries/);
  assert.match(prompts[1],/interfaces/);
  await run("review");
  assert.match(prompts[2],/single points of failure/);
});

test("meeting suggestions are editable drafts, empty evidence is allowed, invalid JSON retries",async t=>{
  const {run}=model(t,'{"items":[{}]}','{"items":[{"text":"Test webhook","detail":"Rail team"}]}','{"items":[]}');
  const items=await run("actions");
  assert.deepEqual(items.items,[{text:"Test webhook",detail:"Rail team"}]);
  assert.equal(items.spec,undefined);
  assert.deepEqual((await run("decisions")).items,[]);
});

test("comparison validates both graphs and rejects duplicate alternatives",async t=>{
  const a={...partner,tradeoff:"Fast response"};
  const b={...fixtures.webhook,title:"Queued callback",tradeoff:"Tolerates delays"};
  const {run,prompts}=model(t,JSON.stringify({designs:[a,a]}),JSON.stringify({designs:[a,b]}));
  const result=await run("compare");
  assert.equal(result.ok,true);
  assert.equal(prompts.length,2);
  assert.equal(result.designs.length,2);
  for(const {spec} of result.designs)
    assert.ok(specToElements(spec).some(el=>el.type==="arrow" && el.startBinding && el.endBinding));
});
