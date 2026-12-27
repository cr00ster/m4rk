import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { workspaceStore } from "../../starter/workspace.mjs";

function fresh(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m4rk-starter-"));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const store = workspaceStore(dir);
  return { dir, store };
}

test("workspace seeds empty preferences once and rejects stale windows", t => {
  const { dir, store } = fresh(t);
  const first = store.read();
  assert.equal(first.ready, false);
  assert.equal(first.profile, "");
  assert.deepEqual(first.warnings, []);
  assert.ok(first.templates.length && first.presets.length);
  const saved = store.save({ ...first, name:"Demo", profile:"Example", unrecognized:true });
  assert.equal(saved.ready, true);
  assert.equal(saved.unrecognized, undefined);
  assert.throws(() => store.save(first), /another window/);
  assert.deepEqual(workspaceStore(dir).read(), saved);
  assert.equal(fresh(t).store.read().profile, "");
});

test("invalid entries are skipped without losing good diagrams or preferences", t => {
  const { dir, store } = fresh(t);
  const first = store.read();
  fs.writeFileSync(path.join(dir,"templates/bad.json"),'{');
  fs.writeFileSync(path.join(dir,"symbols/bad.json"),'{"label":"Thing","symbol":"unknown"}');
  fs.writeFileSync(path.join(dir,"prompts/large.md"),"x".repeat(3001));
  const next = store.read();
  assert.deepEqual(next.warnings, ["templates/bad.json","symbols/bad.json","prompts/large.md"]);
  assert.deepEqual(next.templates, first.templates);
  assert.throws(() => store.save({ ...first, logo:"https://example.org/logo.png" }), /logo/);
  assert.throws(() => store.save({ ...first, accent:"white" }), /color/);
  assert.throws(() => store.save({ ...first, profile:"x".repeat(16001) }), /size/);
  assert.equal(store.read().revision, first.revision);
});
