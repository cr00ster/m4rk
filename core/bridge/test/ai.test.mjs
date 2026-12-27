import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { partner } from "./flows.mjs";
import { specToElements } from "../elements.mjs";
import { askAi, boardContext, extractSceneGraph } from "../ai.mjs";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** Model stub: pops one canned reply per request. */
async function modelStub(replies) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        /* keep empty */
      }
      calls.push(body);
      const reply = replies.length > 1 ? replies.shift() : replies[0] || {};
      res.writeHead(reply.status || 200, { "content-type": "application/json" });
      if (reply.status && reply.status >= 400) {
        res.end(reply.raw || "upstream exploded");
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { content: reply.content } }] }));
    });
  });
  const port = await listen(server);
  return { server, calls, url: `http://127.0.0.1:${port}` };
}

async function withStub(replies, fn) {
  const stub = await modelStub(replies);
  const previous = process.env.M4RK_AI_URL;
  const priorModel = process.env.M4RK_AI_MODEL;
  const priorKey = process.env.M4RK_AI_KEY;
  delete process.env.M4RK_AI_KEY;
  process.env.M4RK_AI_MODEL = "fixture-model";
  process.env.M4RK_AI_URL = stub.url;
  try {
    return await fn(stub);
  } finally {
    if (priorModel === undefined) delete process.env.M4RK_AI_MODEL;
    else process.env.M4RK_AI_MODEL = priorModel;
    if (priorKey === undefined) delete process.env.M4RK_AI_KEY;
    else process.env.M4RK_AI_KEY = priorKey;
    if (previous === undefined) delete process.env.M4RK_AI_URL;
    else process.env.M4RK_AI_URL = previous;
    await close(stub.server);
  }
}

test("strict JSON is retried once and fences are stripped", async () => {
  await withStub(
    [
      { content: "Sure! Here is some prose that is not JSON at all." },
      { content: '```json\n{"notes":[{"text":"recovered note","color":"green"}]}\n```' },
    ],
    async (stub) => {
      const result = await askAi({ task: "notes", scene: { elements: [] } });
      assert.equal(result.ok, true);
      assert.equal(result.spec.notes[0].text, "recovered note");
      assert.equal(result.spec.notes[0].color, "green");
      assert.match(result.text, /recovered note/);
      assert.equal(stub.calls.length, 2, "one retry after invalid JSON");
      assert.match(stub.calls[1].messages.at(-1).content, /Return ONLY valid JSON/);
      assert.equal(stub.calls[0].model, "fixture-model");
      assert.equal(stub.calls[0].temperature, 0.25);
      assert.equal(stub.calls[0].max_tokens, 1800);
    },
  );
});

test("flow JSON is validated against node ids", async () => {
  await withStub(
    [
      {
        content: JSON.stringify({
          nodes: [
            { id: "n1", label: "Order accepted", kind: "step" },
            { id: "n2", label: "Settle?" },
            { id: "n3", label: "Ledger", kind: "system" },
          ],
          edges: [
            { from: "n1", to: "n2", label: "submit" },
            { from: "n9", to: "n2" },
            { from: "n2", to: "n3" },
          ],
        }),
      },
    ],
    async () => {
      const result = await askAi({ task: "flow", prompt: "onboarding" });
      assert.equal(result.ok, true);
      assert.equal(result.spec.nodes.length, 3);
      assert.equal(result.spec.edges.length, 2, "edges to unknown ids dropped");
      assert.match(result.text, /Order accepted/);
    },
  );
});

test("invalid JSON twice returns ok:false, never throws", async () => {
  await withStub([{ content: "still not json" }], async (stub) => {
    const result = await askAi({ task: "notes", scene: { elements: [] } });
    assert.equal(result.ok, false);
    assert.match(result.error, /valid JSON/);
    assert.equal(stub.calls.length, 2);
  });
});

test("model HTTP errors and unknown tasks return ok:false", async () => {
  await withStub([{ status: 500, raw: "boom" }], async () => {
    const result = await askAi({ task: "ask", prompt: "why?", scene: { elements: [] } });
    assert.equal(result.ok, false);
    assert.match(result.error, /HTTP 500/);
  });
  const unknown = await askAi({ task: "teleport" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /unknown task/);
});

test("boardContext names bound labels and marks selections", () => {
  const scene = {
    title: "DCO",
    elements: [
      { id: "n1", type: "rectangle", x: 0, y: 0, width: 200, height: 80, boundElements: [{ type: "text", id: "t1" }] },
      { id: "t1", type: "text", containerId: "n1", text: "Order accepted" },
      { id: "s1", type: "stickynote", x: 300, y: 0, text: "", boundElements: [{ type: "text", id: "t2" }] },
      { id: "t2", type: "text", containerId: "s1", text: "risk: retries" },
    ],
  };
  const text = boardContext(scene, ["n1"]);
  assert.match(text, /Board title: DCO/);
  assert.match(text, /rectangle: Order accepted @\(0,0\) \[selected\]/);
  assert.match(text, /stickynote: risk: retries/);
  assert.equal(text.includes("text: Order accepted"), false, "bound labels are not duplicated");
  assert.match(boardContext({ elements: [] }, []), /empty board/);
});

test("boardContext renders bound arrows without crashing", () => {
  const scene = {
    elements: [
      { id: "r1", type: "rectangle", x: 0, y: 0, width: 200, height: 80, boundElements: [{ type: "text", id: "t1" }] },
      { id: "t1", type: "text", containerId: "r1", text: "Auth" },
      { id: "r2", type: "rectangle", x: 300, y: 0, width: 200, height: 80, boundElements: [{ type: "text", id: "t2" }] },
      { id: "t2", type: "text", containerId: "r2", text: "Product" },
      {
        id: "a1",
        type: "arrow",
        startBinding: { elementId: "r1" },
        endBinding: { elementId: "r2" },
        boundElements: [{ type: "text", id: "t3" }],
      },
      { id: "t3", type: "text", containerId: "a1", text: "verified" },
    ],
  };
  const text = boardContext(scene, ["r2"]);
  assert.match(text, /arrow: Auth -> Product \(verified\)/);
  assert.match(text, /rectangle: Product @\(300,0\) \[selected\]/);
});

test("extractSceneGraph and revise task support swapping and collapsing phases", async () => {
  const scene = {
    title: "App flow",
    elements: [
      { id: "x1", type: "rectangle", x: 0, y: 0, boundElements: [{ type: "text", id: "tx1" }] },
      { id: "tx1", type: "text", containerId: "x1", text: "Auth" },
      { id: "x2", type: "rectangle", x: 300, y: 0, boundElements: [{ type: "text", id: "tx2" }] },
      { id: "tx2", type: "text", containerId: "x2", text: "KYB" },
      { id: "x3", type: "rectangle", x: 600, y: 0, boundElements: [{ type: "text", id: "tx3" }] },
      { id: "tx3", type: "text", containerId: "x3", text: "Mint" },
      { id: "ar1", type: "arrow", startBinding: { elementId: "x1" }, endBinding: { elementId: "x2" } },
      { id: "ar2", type: "arrow", startBinding: { elementId: "x2" }, endBinding: { elementId: "x3" } },
    ],
  };
  const graph = extractSceneGraph(scene, ["x2", "x3"]);
  assert.equal(graph.nodes.length, 3);
  assert.equal(graph.nodes[0].id, "n1");
  assert.equal(graph.nodes[1].selected, true);
  assert.equal(graph.nodes[2].selected, true);
  assert.deepEqual(graph.edges, [
    { from: "n1", to: "n2" },
    { from: "n2", to: "n3" },
  ]);

  await withStub(
    [
      {
        content: JSON.stringify({
          summary: "Collapsed KYB and Mint into Verify & Mint.",
          nodes: [
            { id: "n1", label: "Auth", kind: "step" },
            { id: "n2", label: "Verify & Mint", kind: "system" },
          ],
          edges: [{ from: "n1", to: "n2" }],
        }),
      },
    ],
    async (stub) => {
      const result = await askAi({
        task: "revise",
        prompt: "collapse these two into Verify & Mint",
        scene,
        selection: ["x2", "x3"],
      });
      assert.equal(result.ok, true);
      assert.equal(result.task, "revise");
      assert.equal(result.summary, "Collapsed KYB and Mint into Verify & Mint.");
      assert.equal(result.spec.nodes.length, 2);
      assert.match(stub.calls[0].messages[1].content, /n2 \[step\] "KYB" \[selected\]/);
      assert.match(stub.calls[0].messages[1].content, /n1 -> n2/);
    },
  );
});
test("Revise sends the semantic graph and retries invalid ownership with feedback", async ()=>{
  const scene={elements:specToElements(partner)};
  const bad=structuredClone(partner);
  bad.nodes[0].lane="missing";
  await withStub([{content:JSON.stringify(bad)},{content:JSON.stringify(partner)}],async stub=>{
    const result=await askAi({task:"revise",scene,prompt:"keep the callback"});
    assert.equal(result.ok,true);
    assert.deepEqual(result.spec.lanes,partner.lanes);
    assert.equal(result.spec.nodes[0].subtitle,"Investment amount");
    assert.equal(result.spec.edges.at(-1).style,"async");
    const prompt=stub.calls[0].messages[1].content;
    assert.match(prompt,/lane=wealth/);
    assert.match(prompt,/style=error/);
    assert.match(prompt,/Tokenization & Clearing/);
    assert.match(stub.calls[1].messages.at(-1).content,/declared lane/);
  });
});

test("an over-limit revision fails instead of truncating the diagram",async()=>{
  const graph={nodes:Array.from({length:15},(_,i)=>({id:String(i),label:"Step "+i})),edges:[{from:"1",to:"14"}]};
  await withStub([{content:JSON.stringify(graph)}],async()=>{
    const result=await askAi({task:"revise",scene:{elements:[]}});
    assert.equal(result.ok,false);
    assert.match(result.error,/14 nodes/);
  });
});
