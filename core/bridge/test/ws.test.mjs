import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { start } from "../server.mjs";

function waitMessage(ws, predicate = () => true, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for ws message")), timeoutMs);
    const onMsg = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.removeEventListener("message", onMsg);
        resolve(msg);
      }
    };
    ws.addEventListener("message", onMsg);
  });
}

test("bridge WebSocket rooms relay hello, sync, pointer, and bye", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "m4rk-ws-"));
  const bridge = await start({ root, port: 0, host: "127.0.0.1" });
  t.after(async () => {
    bridge.server.bridgeWs?.closeAll?.();
    await new Promise((r) => bridge.server.close(() => r()));
    await fs.rm(root, { recursive: true, force: true });
  });

  const wsUrl = `${bridge.url.replace("http://", "ws://")}/api/ws?board=demo-board-123456`;
  const a = new WebSocket(`${wsUrl}&name=Alice`);
  const welcomeA = await waitMessage(a, (m) => m.type === "welcome");
  assert.equal(welcomeA.name, "Alice");
  assert.deepEqual(welcomeA.peers, []);

  const helloOnA = waitMessage(a, (m) => m.type === "hello");
  const b = new WebSocket(`${wsUrl}&name=Bob`);
  const welcomeB = await waitMessage(b, (m) => m.type === "welcome");
  assert.equal(welcomeB.name, "Bob");
  assert.equal(welcomeB.peers.length, 1);
  assert.equal(welcomeB.peers[0].name, "Alice");

  const hello = await helloOnA;
  assert.equal(hello.name, "Bob");

  // Pointer + element sync from A -> B
  const ptrOnB = waitMessage(b, (m) => m.type === "pointer");
  a.send(JSON.stringify({ type: "pointer", pointer: { x: 42, y: 84 }, button: "up" }));
  const ptr = await ptrOnB;
  assert.equal(ptr.pointer.x, 42);
  assert.equal(ptr.name, "Alice");

  const syncOnB = waitMessage(b, (m) => m.type === "sync");
  a.send(JSON.stringify({ type: "sync", elements: [{ id: "e1", version: 2 }] }));
  const sync = await syncOnB;
  assert.equal(sync.elements[0].id, "e1");

  // Disconnect notifies peer
  const byeOnB = waitMessage(b, (m) => m.type === "bye");
  a.close();
  const bye = await byeOnB;
  assert.equal(bye.clientId, welcomeA.clientId);
  b.close();

  // /api/me reads Cf-Access-Authenticated-User-Email
  const me = await fetch(`${bridge.url}/api/me`, {
    headers: { "cf-access-authenticated-user-email": "alex.example@example.org" },
  }).then((r) => r.json());
  assert.equal(me.email, "alex.example@example.org");
  assert.equal(me.name, "Alex Example");
  assert.equal(me.relayUrl, "");
});
