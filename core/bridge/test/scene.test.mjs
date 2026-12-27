import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  addNote,
  appendSpec,
  boardPaths,
  createBoard,
  deleteBoard,
  getBoard,
  listBoards,
  readDigest,
  readRender,
  readScene,
  updateBoard,
  writeRender,
} from "../scene.mjs";

// A 1x1 transparent PNG.
const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function tempRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "m4rk-scene-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("board lifecycle: create, note, digest, flow, list, index", async (t) => {
  const root = await tempRoot(t);
  const noteText = "Owner: Saman. Gate: US Bank sandbox returns 200.";

  const created = await createBoard("DCO cutover", root);
  assert.match(created.board.id, /^dco-cutover-[0-9a-f]{6}$/);
  assert.equal(created.board.title, "DCO cutover");
  assert.equal(created.board.elements, 0);
  assert.equal(created.scene.type, "excalidraw");
  assert.equal(created.scene.version, 2);
  assert.equal(created.scene.source, "m4rk");
  assert.deepEqual(created.scene.elements, []);
  assert.equal(typeof created.scene.appState, "object");
  assert.equal(typeof created.scene.files, "object");

  const noted = await addNote(created.board.id, { text: noteText }, root);
  assert.ok(noted.added >= 1);
  assert.equal(noted.board.id, created.board.id);

  const digest = await readDigest(created.board.id, root);
  assert.ok(digest.startsWith("# DCO cutover"), "digest title");
  assert.ok(digest.includes(noteText), "digest must contain the full note text");
  assert.match(digest, /## What is on it[\s\S]*- \[note\] Owner: Saman/, "notes appear in reading order");
  assert.match(digest, /## Notes/);
  assert.match(digest, /## Open it/);
  assert.match(digest, new RegExp(`\\?board=${created.board.id}`));

  const saved = await readScene(created.board.id, root);
  assert.ok(saved.elements.some((el) => el.type === "stickynote"), "sticky note element");
  assert.ok(
    saved.elements.some(
      (el) => el.type === "text" && String(el.text || "").replace(/\s+/g, " ").trim() === noteText,
    ),
    "the note text is stored in the scene",
  );

  const listed = await listBoards(root);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.board.id);
  assert.equal(listed[0].title, "DCO cutover");
  assert.ok(listed[0].md.endsWith(`${created.board.id}.md`));

  const index = JSON.parse(await fs.readFile(path.join(root, "index.json"), "utf8"));
  assert.equal(index.length, 1);
  assert.equal(index[0].id, created.board.id);
  assert.equal(index[0].elements, listed[0].elements);

  const flowed = await appendSpec(
    created.board.id,
    {
      nodes: [
        { id: "a", label: "Order accepted", kind: "step" },
        { id: "b", label: "Ledger reserve", kind: "system" },
      ],
      edges: [{ from: "a", to: "b", label: "DvP" }],
    },
    root,
  );
  assert.ok(flowed.added >= 3);

  const after = await readScene(created.board.id, root);
  const nodes = after.elements.filter((el) => ["rectangle", "diamond", "ellipse"].includes(el.type));
  const arrows = after.elements.filter((el) => el.type === "arrow");
  assert.ok(arrows.length >= 1, "flow appended an arrow");
  assert.ok(
    arrows.some((arrow) => nodes.some((node) => node.id === arrow.startBinding?.elementId)),
    "arrow startBinding points at a node element id",
  );
  assert.ok(arrows.some((arrow) => nodes.some((node) => node.id === arrow.endBinding?.elementId)));

  const flowDigest = await readDigest(created.board.id, root);
  assert.match(flowDigest, /Order accepted -> Ledger reserve/);
  assert.match(flowDigest, /DvP: Order accepted -> Ledger reserve/);
});

test("appState and files survive agent appends; title updates keep elements", async (t) => {
  const root = await tempRoot(t);
  const created = await createBoard("Keep state", root);
  const appState = { theme: "dark", viewBackgroundColor: "#0d0d0e", zoom: { value: 1 } };
  await updateBoard(
    created.board.id,
    {
      title: "Keep state",
      scene: { type: "excalidraw", version: 2, source: "local", elements: [], appState, files: { f1: { id: "f1" } } },
    },
    root,
  );

  await addNote(created.board.id, { text: "after the save", color: "green" }, root);
  const saved = await readScene(created.board.id, root);
  assert.equal(saved.appState.theme, "dark");
  assert.equal(saved.appState.viewBackgroundColor, "#0d0d0e");
  assert.deepEqual(saved.appState.zoom, { value: 1 });
  assert.equal(saved.appState.m4rkTitle, "Keep state");
  assert.equal(saved.source, "m4rk");
  assert.ok(saved.files.f1, "embedded files preserved");

  await updateBoard(created.board.id, { title: "Renamed board" }, root);
  const renamed = await readScene(created.board.id, root);
  assert.equal(renamed.appState.m4rkTitle, "Renamed board");
  assert.ok(renamed.elements.length >= 2, "elements survive a title-only update");
  const { board } = await getBoard(created.board.id, root);
  assert.equal(board.title, "Renamed board");
});

test("render round-trip and delete", async (t) => {
  const root = await tempRoot(t);
  const created = await createBoard("Render board", root);
  await writeRender(created.board.id, PNG_1PX, root);

  const png = await readRender(created.board.id, root);
  assert.ok(Buffer.isBuffer(png));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

  const listed = await listBoards(root);
  assert.equal(listed[0].png, boardPaths(created.board.id, root).png);

  await assert.rejects(() => writeRender(created.board.id, "data:image/jpeg;base64,AAAA", root), /image\/png/);

  await deleteBoard(created.board.id, root);
  const after = await listBoards(root);
  assert.equal(after.length, 0);
  for (const file of [boardPaths(created.board.id, root).scene, boardPaths(created.board.id, root).md, boardPaths(created.board.id, root).png]) {
    await assert.rejects(() => fs.stat(file), { code: "ENOENT" });
  }
});

test("digest stays within the 12k cap on a huge board", async (t) => {
  const root = await tempRoot(t);
  const created = await createBoard("Huge board", root);
  const notes = Array.from({ length: 18 }, (_, i) => ({
    text: `note ${i} ${"detail ".repeat(100)}`,
    color: i % 2 ? "green" : "amber",
  }));
  await appendSpec(created.board.id, { notes }, root);
  const digest = await readDigest(created.board.id, root);
  assert.ok(digest.length <= 12000, `digest length ${digest.length}`);
  assert.ok(digest.includes("note 0"), "first note survives trimming");
  assert.match(digest, /## Notes/);
});

test("slug and title fallbacks", async (t) => {
  const root = await tempRoot(t);
  const unnamed = await createBoard("", root);
  assert.match(unnamed.board.id, /^untitled-[0-9a-f]{6}$/);
  assert.equal(unnamed.board.title, "untitled");

  const accent = await createBoard("Café → Ledger — cutover", root);
  assert.match(accent.board.id, /^cafe-ledger-cutover-[0-9a-f]{6}$/);

  const long = await createBoard("a".repeat(80), root);
  const slug = long.board.id.slice(0, -7);
  assert.ok(slug.length <= 44, `slug length ${slug.length}`);
});