import test from "node:test";
import assert from "node:assert/strict";
import { assignSymbols } from "../symbols.mjs";
import { symbols, isStroke } from "../../shared/symbols.mjs";
import { normalizeGraph, meta } from "../../shared/graph.mjs";
import { partitionFlowElements, reconcileFlow } from "../../shared/flow.mjs";
import { sessionSnapshot, selectionElements } from "../../shared/meeting.mjs";
import { specToElements } from "../elements.mjs";
import { askAi, extractSceneGraph, boardContext } from "../ai.mjs";

const infra = symbol => ({
  lanes:[{id:"lane",label:"Infra"}],
  nodes:[{id:"a",label:"Orders",lane:"lane",kind:"system",symbol,subtitle:"Order history"},
    {id:"b",label:"Done?",lane:"lane",kind:"decision"}],
  edges:[{from:"a",to:"b"}],
});

test("all infrastructure symbols are native grouped strokes inside their host, clear of labels and arrows",()=>{
  for (const key of Object.keys(symbols)) {
    const els = specToElements(normalizeGraph(infra(key)));
    const strokes = els.filter(isStroke);
    const box = els.find(el=>meta(el)?.symbol===key);
    const label = els.find(el=>el.containerId===box.id);
    assert.ok(strokes.length && box.groupIds.length===1,key);
    assert.deepEqual(label.groupIds,box.groupIds);
    assert.equal(els.find(el=>el.type==="arrow").startBinding.elementId,box.id);
    for(const line of strokes) {
      assert.equal(line.type,"line");
      assert.equal(line.frameId,box.frameId);
      assert.deepEqual(line.groupIds,box.groupIds);
      assert.ok(line.width || line.height);
      for(const [dx,dy] of line.points) {
        assert.ok(line.x+dx>box.x && line.x+dx<box.x+box.width,key);
        assert.ok(line.y+dy>box.y && line.y+dy+3<label.y,key+" label "+label.y);
      }
    }
    assert.equal(sessionSnapshot(els).size,4);
    assert.equal(selectionElements(els,[box.id,...strokes.map(e=>e.id)]).length,2);
    assert.match(boardContext(els),new RegExp(key+": "));
    assert.equal(extractSceneGraph(els).nodes[0].symbol,key);
  }
  assert.throws(()=>normalizeGraph(infra("constructor")),/Unknown/);
});

test("AI matches by component role with conservative fallback, even for a weak or wrong model hint",()=>{
  const cases = {
    PostgreSQL:"database", Redis:"cache", "Orders API":"api", "Kafka broker":"stream",
    "S3 bucket":"storage", "K8s cluster":"cluster", "AWS ALB":"balancer",
    "RabbitMQ":"queue", "Queue Worker":"service", "Redis queue":"queue",
    "Kafka consumer":"service", "Orders service":"service", "Vector DB":"vector",
    "Auth0":"identity", "GPU":"gpu", "Ethereum":"chain", "Bank API":"api",
    "Write to database":undefined, "Verify identity":undefined, "Submit order":undefined,
    "Redis available?":undefined, "Research":undefined, "Bankruptcy":undefined,
  };
  for(const [label,expected] of Object.entries(cases)) {
    const raw = {nodes:[{id:"a",label,symbol:expected ? "server":"unknown"}]};
    const spec = assignSymbols(normalizeGraph({nodes:raw.nodes.map(({id,label})=>({id,label}))}),raw);
    assert.equal(spec.nodes[0].symbol,expected,label);
  }
  for (const key of Object.keys(symbols)) {
    const raw = {nodes:[{id:"a",label:symbols[key][0],kind:"system"}]};
    assert.equal(assignSymbols(normalizeGraph(raw),raw).nodes[0].symbol,key);
  }
  const step = {nodes:[{id:"s",label:"Queue order",kind:"step"}]};
  assert.equal(assignSymbols(normalizeGraph(step),step).nodes[0].symbol,undefined);
  for(const kind of ["decision","person","note"]) {
    const raw = {nodes:[{id:"a",label:"Database",kind,symbol:"database"}]};
    assert.equal(assignSymbols(normalizeGraph(raw),raw).nodes[0].symbol,undefined);
  }
});

test("adding, changing and removing symbols preserves native bindings with no orphan strokes",()=>{
  let current=specToElements(infra(undefined));
  const host=current[0].id;
  for(const key of ["cache","model","database",undefined]) {
    const result=reconcileFlow(current,specToElements(infra(key)));
    current=result.filter(el=>!el.isDeleted);
    const box=current.find(el=>el.id===host);
    assert.equal(box.groupIds.length,key?1:0);
    assert.equal(current.find(el=>el.type==="arrow").startBinding.elementId,host);
    assert.equal(current.filter(isStroke).length,key ? symbols[key].length-1 : 0);
    for(const el of current.filter(e=>isStroke(e) || e.containerId===host))
      assert.deepEqual(el.groupIds,box.groupIds);
    assert.deepEqual(partitionFlowElements(current,[host]).flow,current);
  }
});

test("Revise supplies symbol context, preserves omitted hints and honors removal",async t=>{
  const elements=specToElements(infra("wallet"));
  let request;
  t.mock.method(globalThis,"fetch",async (_,options)=>{
    request=JSON.parse(options.body).messages[1].content;
    return Response.json({choices:[{message:{content:JSON.stringify(infra(undefined))}}]});
  });
  const revise=prompt=>askAi({task:"revise",provider:{provider:"custom",endpoint:"http://127.0.0.1:1/v1",model:"test"},scene:{elements},prompt});
  assert.equal((await revise("Keep the flow")).spec.nodes[0].symbol,"wallet");
  assert.match(request,/symbol=wallet/);
  assert.equal((await revise("Remove all symbols")).spec.nodes[0].symbol,undefined);
});
