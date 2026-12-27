import test from "node:test";
import assert from "node:assert/strict";
import { askAi, boardContext } from "../ai.mjs";
import { adjustEstimate, buildPlan, planMarkdown } from "../../shared/estimate.mjs";

const task = (id, roles, days, after = []) => ({
  id, roles, days, after, complexity:"Low", task:"Deliver " + id, done:"Prove " + id,
});
const input = {
  goal:"Sandbox pilot", scope:"Order receipt", complexity:"Medium", reason:"Contract pending",
  next:"Check scope", services:[{ name:"Orders", role:"Save intent", work:"Mock" }],
  gaps:[{ issue:"Access", resolve:"Run allowed read", blocks:"Live test" }],
  assumptions:["One per role"], waits:["Approval"], checks:["ACK pending","Duplicate ignored"],
  connections:[],
  work:[task("W1",["Backend"],[2,3]), task("W2",["App"],[1,2]), task("W3",["Provider"],[1,2]),
    task("W4",["Backend"],[3,5],["W1","W3"]), task("W5",["Backend","Provider"],[2,3],["W4"])],
};
const make = work => buildPlan({...input,work},[],[],"Example");

test("separates effort, shared roles, parallel teams and waits", () => {
  const p=make(input.work);
  assert.deepEqual(p.elapsed,[7,11]);
  assert.deepEqual(p.labor,[11,18]);
  assert.deepEqual(p.work[4].predecessors,["W4","W3"]);
  assert.match(planMarkdown(p),/7–11 working days.*11–18 engineer-days/);
  assert.match(planMarkdown(p),/External wait — Approval/);
  const joint=adjustEstimate(p,p.work.map(w=>w.id==="W4"?{...w,roles:["Backend","Provider"]}:w));
  assert.deepEqual(joint.plan.labor,[14,23]);
  assert.deepEqual(joint.plan.elapsed,[7,11]);
  assert.match(joint.text,/14–23 engineer-days/);
  assert.deepEqual(p.labor,[11,18]);
  assert.equal(p.gaps[0].issue,"No boundary links identified");
  assert.deepEqual(make([task("W1",["Team"],[2,2]),task("W2",["team"],[3,3])]).elapsed,[5,5]);
});

test("unknowns suppress totals and invalid dependency graphs or estimates fail", () => {
  const p=make([task("W1",["Team"],null),task("W2",["Team"],[3,5])]);
  assert.equal(p.elapsed,null);
  assert.equal(p.labor,null);
  assert.equal(p.work[1].finish,null);
  assert.throws(()=>make([task("W1",["A"],[2,3],["W1"])]),/earlier/);
  assert.throws(()=>make([task("W1",["A"],[3,1])]),/positive whole/);
  assert.throws(()=>make([task("W1",["A","a"],[1,3])]),/distinct/);
});

test("plan repairs missing links, preserves board direction and uses only the real log", async t=>{
  const elements=[
    {id:"a",type:"rectangle",boundElements:[{type:"text",id:"label"}]},
    {id:"label",type:"text",containerId:"a",text:"Submit"},
    {id:"b",type:"rectangle",text:"Receive"},
    {id:"c",type:"arrow",startBinding:{elementId:"a"},endBinding:{elementId:"b"}},
    {id:"d",type:"text",text:"Decision · Sandbox",customData:{m4rkRecord:"decision"}},
  ];
  assert.doesNotMatch(boardContext(elements),/more elements/);
  const outputs=[input,{...input,records:[{kind:"decision",text:"Production approved"}],
    connections:[{id:"C1",from:"Fake",contract:"HTTPS",proof:"receipt",recovery:"hold",missing:"scope"}]}];
  let calls=0;
  t.mock.method(globalThis,"fetch",async (_,opts)=>{
    const messages=JSON.parse(opts.body).messages;
    assert.match(messages[1].content,/Changed: read/);
    assert.match(messages[1].content,/Decision · Sandbox/);
    assert.match(messages[1].content,/Sprint 1/);
    return Response.json({choices:[{message:{content:JSON.stringify(outputs[calls++])}}]});
  });
  const run=scene=>askAi({scene,task:"plan",prompt:"Sprint 1",changes:["Changed: read"],
    provider:{provider:"custom",model:"test",endpoint:"http://127.0.0.1:1/v1"}});
  const out=await run({elements});
  assert.ok(out.ok,out.error);
  assert.equal(calls,2);
  assert.match(out.text,/Submit → Receive/);
  assert.match(out.text,/Decision · Sandbox/);
  assert.doesNotMatch(out.text,/Production approved|Fake/);
  assert.equal(out.plan.status,"draft");
});
