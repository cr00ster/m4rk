import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { partner } from "./flows.mjs";
import { start } from "../server.mjs";

const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** Stub model: strict-JSON requests get fenced JSON, everything else prose. */
async function stubAi() {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      let requested = "";
      try {
        const body = JSON.parse(raw);
        requested = (body.messages || []).map((message) => message.content).join("\n");
      } catch {
        /* keep empty */
      }
      const content = /STRICT JSON/.test(requested)
        ? '```json\n{"notes":[{"text":"stub note from the model","color":"amber"}]}\n```'
        : "Stub explanation: the board shows an accepted order and a reserved ledger entry, but the US Bank gate is unproven.";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  const port = await listen(server);
  return { server, url: `http://127.0.0.1:${port}` };
}

async function makeDist() {
  const dist = await fs.mkdtemp(path.join(os.tmpdir(), "m4rk-dist-"));
  await fs.mkdir(path.join(dist, "assets"), { recursive: true });
  await fs.writeFile(path.join(dist, "index.html"), "<!doctype html><title>m4rk test</title><div id=root></div>\n");
  await fs.writeFile(path.join(dist, "assets", "app-abc123.js"), "console.log('m4rk');\n");
  return dist;
}

test("bridge over HTTP: boards, notes, flows, AI stub, errors", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "m4rk-http-"));
  const dist = await makeDist();
  const ai = await stubAi();
  const previousAiUrl = process.env.M4RK_AI_URL;
  const priorModel = process.env.M4RK_AI_MODEL;
  const priorKey = process.env.M4RK_AI_KEY;
  delete process.env.M4RK_AI_KEY;
  process.env.M4RK_AI_MODEL = "fixture-model";
  process.env.M4RK_AI_URL = ai.url;

  const bridge = await start({ root, dist, aiFile: null, port: 0, host: "127.0.0.1" });
  t.after(async () => {
    await close(bridge.server);
    await close(ai.server);
    if (priorModel === undefined) delete process.env.M4RK_AI_MODEL;
    else process.env.M4RK_AI_MODEL = priorModel;
    if (priorKey === undefined) delete process.env.M4RK_AI_KEY;
    else process.env.M4RK_AI_KEY = priorKey;
    if (previousAiUrl === undefined) delete process.env.M4RK_AI_URL;
    else process.env.M4RK_AI_URL = previousAiUrl;
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(dist, { recursive: true, force: true });
  });

  const base = bridge.url;
  const call = async (pathname, options = {}) => {
    const response = await fetch(`${base}${pathname}`, {
      method: options.method || "GET",
      ...(options.body !== undefined
        ? {
            headers: { "content-type": "application/json" },
            body: typeof options.body === "string" ? options.body : JSON.stringify(options.body),
          }
        : {}),
    });
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, headers: response.headers, text, json };
  };

  let boardId = "";

  await t.test("health reports the bridge, boards and model", async () => {
    const { status, json } = await call("/api/health");
    assert.equal(status, 200);
    assert.equal(json.ok, true);
    assert.equal(json.version, "0.1.1");
    assert.equal(json.boards, 0);
    assert.equal(json.model, "fixture-model");
    assert.equal(json.dist, dist);
  });

  await t.test("static app is served with the strict CSP", async () => {
    const page = await call("/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.match(page.headers.get("content-security-policy"), /default-src 'self'/);
    assert.match(page.headers.get("content-security-policy"), /connect-src 'self'/);
    assert.match(page.headers.get("content-security-policy"), /object-src 'none'/);
    assert.equal(page.headers.get("cache-control"), "no-cache");
    assert.match(page.text, /m4rk test/);

    const asset = await call("/assets/app-abc123.js");
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("cache-control"), /max-age=3600/);
    assert.equal((await call("/nope.png")).status, 404);
  });

  await t.test("create, list and fetch a board", async () => {
    const created = await call("/api/boards", { method: "POST", body: { title: "DCO cutover" } });
    assert.equal(created.status, 200);
    assert.match(created.json.board.id, /^dco-cutover-[0-9a-f]{6}$/);
    assert.equal(created.json.board.title, "DCO cutover");
    boardId = created.json.board.id;

    const list = await call("/api/boards");
    assert.equal(list.status, 200);
    assert.equal(list.json.boards.length, 1);
    assert.equal(list.json.boards[0].id, boardId);

    const fetched = await call(`/api/boards/${boardId}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.scene.type, "excalidraw");
    assert.equal(fetched.json.scene.version, 2);
    assert.equal(fetched.json.scene.source, "m4rk");
    assert.deepEqual(fetched.json.scene.elements, []);
  });

  await t.test("append a note and read its digest", async () => {
    const text = "Owner: Saman. Gate: US Bank sandbox returns 200.";
    const noted = await call(`/api/boards/${boardId}/note`, { method: "POST", body: { text } });
    assert.equal(noted.status, 200);
    assert.ok(noted.json.added >= 1);
    assert.equal(noted.json.board.id, boardId);

    const digest = await call(`/api/boards/${boardId}/digest`);
    assert.equal(digest.status, 200);
    assert.match(digest.headers.get("content-type"), /text\/markdown/);
    assert.ok(digest.text.includes(text), "digest contains the note text");
    assert.match(digest.text, /## Notes/);

    const missing = await call(`/api/boards/${boardId}/note`, { method: "POST", body: { text: "" } });
    assert.equal(missing.status, 400);
    assert.match(missing.json.error, /text/);
  });

  await t.test("append a flow produces bound arrows", async () => {
    const flow = await call(`/api/boards/${boardId}/flow`, {
      method: "POST",
      body: {
        nodes: [
          { id: "a", label: "Order accepted" },
          { id: "b", label: "Ledger reserve", kind: "system" },
        ],
        edges: [{ from: "a", to: "b", label: "DvP" }],
      },
    });
    assert.equal(flow.status, 200);
    assert.ok(flow.json.added >= 3);

    const { json } = await call(`/api/boards/${boardId}`);
    const nodes = json.scene.elements.filter((el) => ["rectangle", "diamond", "ellipse"].includes(el.type));
    const arrows = json.scene.elements.filter((el) => el.type === "arrow");
    assert.ok(arrows.length >= 1);
    const nodeIds = new Set(nodes.map((node) => node.id));
    assert.ok(arrows.every((arrow) => nodeIds.has(arrow.startBinding?.elementId)));
    assert.ok(arrows.every((arrow) => nodeIds.has(arrow.endBinding?.elementId)));

    const digest = await call(`/api/boards/${boardId}/digest`);
    assert.match(digest.text, /DvP: Order accepted -> Ledger reserve/);
  });

  await t.test("lane metadata survives CLI flow, storage and the agent digest", async () => {
    const path = `/api/boards/${boardId}`;
    const res = await call(path+"/flow",{method:"POST",body:partner});
    assert.equal(res.status,200);
    const {json}=await call(path);
    const frames=json.scene.elements.filter(el=>el.type==="frame");
    assert.equal(frames.length,2);
    const digest=await call(path+"/digest");
    assert.match(digest.text,/Partner A · Wealth App/);
    assert.match(digest.text,/\[async\] Settled webhook/);
    const bad=await call(path+"/flow",{method:"POST",body:{...partner,lanes:[]}});
    assert.equal(bad.status,400);
  });

  await t.test("AI uses the board digest and parses fenced JSON", async () => {
    const aiResult = await call("/api/ai", { method: "POST", body: { task: "notes", boardId } });
    assert.equal(aiResult.status, 200);
    assert.equal(aiResult.json.ok, true);
    assert.equal(aiResult.json.spec.notes[0].text, "stub note from the model");
    assert.match(aiResult.json.text, /stub note from the model/);

    const explain = await call("/api/ai", { method: "POST", body: { task: "explain", scene: { elements: [] } } });
    assert.equal(explain.status, 200);
    assert.equal(explain.json.ok, true);
    assert.match(explain.json.text, /Stub explanation/);

    const badTask = await call("/api/ai", { method: "POST", body: { task: "drop-table" } });
    assert.equal(badTask.status, 400);
  });

  await t.test("render accepts only PNG data URLs, serve it back", async () => {
    const bad = await call(`/api/boards/${boardId}/render`, { method: "POST", body: { dataURL: "data:image/jpeg;base64,AAAA" } });
    assert.equal(bad.status, 400);

    const uploaded = await call(`/api/boards/${boardId}/render`, { method: "POST", body: { dataURL: PNG_1PX } });
    assert.equal(uploaded.status, 200);
    assert.equal(uploaded.json.ok, true);

    const png = await fetch(`${base}/api/boards/${boardId}.png`);
    assert.equal(png.status, 200);
    assert.equal(png.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await png.arrayBuffer()).subarray(0, 4).toString("hex"), "89504e47");
  });

  await t.test("errors are JSON with the right status", async () => {
    const missing = await call("/api/boards/does-not-exist-000000");
    assert.equal(missing.status, 404);
    assert.match(missing.json.error, /not found/);

    const malformed = await call("/api/boards", { method: "POST", body: "{oops" });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.json.ok, false);

    const emptyFlow = await call(`/api/boards/${boardId}/flow`, { method: "POST", body: { nodes: [] } });
    assert.equal(emptyFlow.status, 400);

    const unknown = await call("/api/nope");
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.ok, false);

    const badScheme = await call("/api/markup", { method: "POST", body: { url: "ftp://example.com/x" } });
    assert.equal(badScheme.status, 400);
    assert.match(badScheme.json.error, /http/);

    const noUrl = await call("/api/markup", { method: "POST", body: {} });
    assert.equal(noUrl.status, 400);
  });

  await t.test("delete removes the board", async () => {
    const deleted = await call(`/api/boards/${boardId}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.ok, true);
    const gone = await call(`/api/boards/${boardId}`);
    assert.equal(gone.status, 404);
    const list = await call("/api/boards");
    assert.equal(list.json.boards.length, 0);
  });
});
