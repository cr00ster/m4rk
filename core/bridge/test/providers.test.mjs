import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { discoverLocal, providerStore, isAdmin } from "../providers.mjs";
import { askAi } from "../ai.mjs";
import { start } from "../server.mjs";

const key = randomUUID();
const flow = {
  nodes: [{ id: "a", label: "Request" }, { id: "b", label: "Response" }],
  edges: [{ from: "a", to: "b" }],
};

test("settings require the local bridge origin and a direct loopback socket", () => {
  const socket = { remoteAddress: "127.0.0.1", localPort: 8470 };
  const headers = { host: "localhost:8470", origin: "http://localhost:8470" };
  assert.ok(isAdmin({ socket, headers }));
  assert.ok(!isAdmin({ socket: { ...socket, remoteAddress: "192.0.2.1" }, headers }));
  for (const patch of [{host:"example.invalid:8470"}, {origin:"https://example.invalid"},
    {"x-forwarded-for":"127.0.0.1"}, {"cf-connecting-ip":"127.0.0.1"}, {"sec-fetch-site":"cross-site"}]) {
    assert.ok(!isAdmin({ socket, headers: { ...headers, ...patch } }));
  }
});

test("private settings survive restart, key stays scoped, disabling overrides environment", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "m4rk-settings-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "nested", "ai.json");
  const store = providerStore(file);
  const input = { provider: "openrouter", key, model: "test/model", revision: store.status(true).revision };
  const saved = store.save(input);
  assert.ok(saved.hasKey && !JSON.stringify(saved).includes(key));
  assert.equal(saved.endpoint, "https://openrouter.ai/api/v1");
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700);
  const again = providerStore(file);
  const revision = again.status(true).revision;
  assert.ok(again.active().key === key);
  assert.throws(() => again.save(input), /changed/);
  assert.ok(again.draft({ ...input, revision, key:"", keepKey:true }).key === key);
  assert.throws(() => again.draft({ ...input, revision, provider:"openai", key:"", keepKey:true }), /key/);
  const draft = { ...input, revision, provider: "custom", endpoint: "https://example.org/gateway/v1/" };
  const next = again.save(draft);
  assert.equal(next.endpoint, "https://example.org/gateway/v1");
  const other = { ...draft, revision: next.revision, key: "", keepKey: true, endpoint: "https://example.org/other" };
  assert.ok(!again.draft(other).key);
  assert.ok(!again.status(false).endpoint && !again.status(false).hasKey);
  assert.throws(() => again.draft({ ...other, key, endpoint: "http://example.org/" }), /HTTPS/);
  for (const endpoint of ["file:///tmp/model", "https://test@example.org/", "https://example.org/?x=1"]) {
    assert.throws(() => again.draft({ ...other, endpoint }), /URL/);
  }
  again.save({ provider:"off", revision:next.revision });
  assert.ok(!(await fs.readFile(file,"utf8")).includes(key));
  assert.throws(() => providerStore(file).active(), /off/);
  await fs.writeFile(file, "{");
  assert.equal(providerStore(file).status(true).invalid, true);
});

test("cloud preset sends credentials only to the selected provider and never exposes them", async (t) => {
  const store = providerStore(null);
  const provider = store.draft({
    provider: "openai", key, model: "fixture", endpoint: "https://example.invalid",
    revision: store.status(true).revision,
  });
  let called = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    called = true;
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.ok(init.headers.authorization === "Bearer " + key);
    const payload = JSON.parse(init.body);
    assert.ok(payload.max_completion_tokens && !payload.temperature);
    return Response.json({choices:[{message:{content:"safe reply"}}]});
  });
  const result = await askAi({task:"ask", provider, prompt:"hello"});
  assert.ok(called && result.ok && result.text === "safe reply");
  assert.ok(!JSON.stringify(result).includes(key));
});

test("provider API discovers models, tests a synthetic diagram and rejects stale destinations", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "m4rk-provider-"));
  const calls = [];
  let mode = "good";
  const stub = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls.push({ url: req.url, authenticated: req.headers.authorization === "Bearer " + key, raw });
    if (mode === "error") { res.writeHead(401); res.end(key); return; }
    if (mode === "redirect") { res.writeHead(307, {location:"/other"}); res.end(); return; }
    const body = req.url === "/v1/models"
      ? {data:[{id:"sample"},{id:"sample"}]}
      : {choices:[{message:{content:mode === "bad" ? "hello" : JSON.stringify(flow)}}]};
    res.end(JSON.stringify(body));
  });
  await new Promise(resolve => stub.listen(0,"127.0.0.1",resolve));
  const endpoint = "http://127.0.0.1:" + stub.address().port;
  const file = path.join(dir, "ai.json");
  await fs.writeFile(file, JSON.stringify({provider:"off"}));
  const bridge = await start({root:path.join(dir,"boards"), port:0, host:"127.0.0.1", aiFile:file});
  t.after(async () => {
    for (const server of [bridge.server,stub]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await fs.rm(dir,{recursive:true,force:true});
  });
  const request = async (route, data, extra = {}) => {
    const response = await fetch(bridge.url + "/api/" + route, {
      method: data ? "POST" : "GET",
      headers: { "content-type":"application/json", "x-m4rk-settings":"1", ...extra },
      body: data ? JSON.stringify(data) : undefined,
    });
    const raw = await response.text();
    assert.ok(!raw.includes(key));
    return {status:response.status, body:JSON.parse(raw)};
  };
  const initial = (await request("ai/settings")).body;
  assert.equal(initial.provider,"off");
  const scene = { task:"flow", scene:{elements:[]} };
  assert.equal((await request("ai",scene)).status,409);
  const input = {provider:"local",endpoint,model:"sample",key,revision:initial.revision};
  const remote = {"x-forwarded-host":"example.org"};
  assert.equal((await request("ai/settings",null,remote)).body.admin,false);
  for (const name of ["settings","models","discover","test"]) {
    assert.equal((await request("ai/"+name,input,remote)).status,403);
    assert.equal((await request("ai/"+name,input,{"x-m4rk-settings":"0"})).status,403);
  }
  assert.equal(calls.length,0);
  const found = await discoverLocal([["test",endpoint+"/v1"]]);
  assert.deepEqual(found[0].models,["sample"]);
  assert.equal(calls[0].authenticated,false);
  assert.deepEqual((await request("ai/models",input)).body.models,["sample"]);
  const result = await request("ai/test",{...input,scene:"private-board"});
  assert.equal(result.body.edges,1);
  assert.equal(calls.at(-1).url,"/v1/chat/completions");
  assert.ok(!calls.at(-1).raw.includes("private-board") && calls.at(-1).authenticated);
  assert.equal((await request("ai/settings")).body.provider,"off");
  mode = "bad";
  assert.equal((await request("ai/test",input)).status,400);
  mode = "error";
  assert.match((await request("ai/test",input)).body.error,/401/);
  mode = "redirect";
  assert.equal((await request("ai/test",input)).status,400);
  assert.ok(!calls.some(c=>c.url==="/other"));
  mode = "good";
  const saved = (await request("ai/settings",input)).body;
  const count = calls.length;
  assert.equal((await request("ai",{...scene,providerRevision:input.revision})).status,409);
  assert.equal(calls.length,count);
  assert.equal((await request("ai",{...scene,providerRevision:saved.revision})).body.ok,true);
  assert.equal(calls.at(-1).authenticated,true);
  assert.equal((await request("ai/settings", {provider:"off",revision:saved.revision})).body.provider,"off");
});
