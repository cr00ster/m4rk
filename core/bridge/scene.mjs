import { fileURLToPath } from "node:url";
import { symbolOf } from "../shared/symbols.mjs";
// scene.mjs — the board store. A board is native Excalidraw JSON renamed .m4rk,
// with a .md digest next to it for agents and an optional .png render.
// Every write is atomic (tmp + rename) and regenerates the digest and index.
import crypto from "node:crypto";
import nodeFs from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { meta, edgeStyle } from "../shared/graph.mjs";
import { appendToScene, sceneBounds } from "./elements.mjs";

export const VERSION = "0.1.1";
export const EXT = ".m4rk";
export const APP_URL = () => process.env.M4RK_APP_URL || "http://127.0.0.1:8471";
export const MAX_DIGEST = 12000;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,120}$/;
const TITLE_KEY = "m4rkTitle";

/** An API-facing error with the HTTP status the bridge should answer with. */
export class BoardError extends Error {
  constructor(message, status = 400, code = "BAD_REQUEST") {
    super(message);
    this.name = "BoardError";
    this.status = status;
    this.code = code;
  }
}

export const notFound = (id) => new BoardError(`board not found: ${id}`, 404, "NOT_FOUND");

/** Root of the board store. Explicit root wins; env then ~/m4rk/boards. */
export function boardsDir(root) {
  if (root) return path.resolve(root);
  if (process.env.M4RK_BOARDS) return path.resolve(process.env.M4RK_BOARDS);
  return fileURLToPath(new URL("../../boards",import.meta.url));
}

export async function ensureBoardsDir(root) {
  const dir = boardsDir(root);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export function isValidId(id) {
  return typeof id === "string" && ID_RE.test(id);
}

export function assertId(id) {
  if (!isValidId(id)) throw notFound(id);
  return id;
}

export function boardPaths(id, root) {
  const dir = boardsDir(root);
  return {
    dir,
    scene: path.join(dir, `${id}${EXT}`),
    md: path.join(dir, `${id}.md`),
    png: path.join(dir, `${id}.png`),
  };
}

/** kebab-slug, ASCII, at most `max` chars. */
export function slugify(title, max = 44) {
  const slug = String(title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return slug || "board";
}

export function titleFromId(id) {
  return String(id).replace(/-[0-9a-f]{6}$/, "").replace(/-/g, " ") || "untitled";
}

export function boardTitle(scene, id) {
  const title = scene?.appState?.[TITLE_KEY];
  if (typeof title === "string" && title.trim()) return title.trim();
  return titleFromId(id);
}

export function emptyScene(title = "untitled") {
  return {
    type: "excalidraw",
    version: 2,
    source: "m4rk",
    elements: [],
    appState: { [TITLE_KEY]: String(title || "untitled") },
    files: {},
  };
}

/** Coerce anything browser- or CLI-shaped into the one scene shape we store. */
export function normalizeScene(input, title) {
  const scene = input && typeof input === "object" ? input : {};
  if (scene.elements !== undefined && !Array.isArray(scene.elements)) {
    throw new BoardError("scene.elements must be an array", 400, "BAD_SCENE");
  }
  if (scene.appState !== undefined && (scene.appState === null || typeof scene.appState !== "object")) {
    throw new BoardError("scene.appState must be an object", 400, "BAD_SCENE");
  }
  if (scene.files !== undefined && (scene.files === null || typeof scene.files !== "object")) {
    throw new BoardError("scene.files must be an object", 400, "BAD_SCENE");
  }
  const appState = { ...(scene.appState || {}) };
  if (title !== undefined && String(title).trim()) appState[TITLE_KEY] = String(title).trim();
  return {
    type: "excalidraw",
    version: 2,
    source: "m4rk",
    elements: Array.isArray(scene.elements) ? scene.elements : [],
    appState,
    files: scene.files && typeof scene.files === "object" ? scene.files : {},
  };
}

async function atomicWrite(file, data) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`);
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

// --- per-board write serialisation -----------------------------------------
const locks = new Map();
function withLock(key, fn) {
  const previous = locks.get(key) || Promise.resolve();
  const run = previous.then(fn, fn);
  const settled = run.then(
    () => {},
    () => {},
  );
  locks.set(key, settled);
  settled.finally(() => {
    if (locks.get(key) === settled) locks.delete(key);
  });
  return run;
}

export async function sceneExists(id, root) {
  if (!isValidId(id)) return false;
  try {
    const stat = await fs.stat(boardPaths(id, root).scene);
    return stat.isFile();
  } catch {
    return false;
  }
}

export async function readScene(id, root) {
  assertId(id);
  const file = boardPaths(id, root).scene;
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") throw notFound(id);
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BoardError(`board file is not valid JSON: ${id}`, 500, "CORRUPT_BOARD");
  }
  return normalizeScene(parsed, boardTitle(parsed, id));
}

async function statUpdated(file) {
  try {
    return (await fs.stat(file)).mtime.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

export async function boardMeta(id, root, scene) {
  const paths = boardPaths(id, root);
  const data = scene || (await readScene(id, root));
  const png = await fs
    .stat(paths.png)
    .then((s) => (s.isFile() ? paths.png : null))
    .catch(() => null);
  return {
    id,
    title: boardTitle(data, id),
    updated: await statUpdated(paths.scene),
    elements: (data.elements || []).filter((el) => el && !el.isDeleted).length,
    md: paths.md,
    png,
  };
}

export async function rebuildIndex(root) {
  const dir = await ensureBoardsDir(root);
  const entries = await fs.readdir(dir).catch(() => []);
  const boards = [];
  for (const name of entries) {
    if (!name.endsWith(EXT) || name.startsWith(".")) continue;
    const id = name.slice(0, -EXT.length);
    if (!isValidId(id)) continue;
    try {
      const scene = await readScene(id, dir);
      boards.push(await boardMeta(id, dir, scene));
    } catch {
      // a corrupt board must not hide the rest of the store
    }
  }
  boards.sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id.localeCompare(b.id)));
  await atomicWrite(path.join(dir, "index.json"), `${JSON.stringify(boards, null, 2)}\n`);
  return boards;
}

export async function listBoards(root) {
  return rebuildIndex(root);
}

// --- digest -----------------------------------------------------------------

const collapse = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const clip = (text, max) => {
  const value = collapse(text);
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

function boundText(element, byId) {
  for (const bound of element?.boundElements || []) {
    if (!bound || bound.type !== "text") continue;
    const text = byId.get(bound.id);
    if (text && !text.isDeleted && typeof text.text === "string") return text.text;
  }
  if (element?.type === "text" && typeof element.text === "string") return element.text;
  if (typeof element?.label?.text === "string") return element.label.text;
  return "";
}

function kindOf(element) {
  if (meta(element)?.kind) return meta(element).kind;
  if (element.type === "stickynote") return "note";
  if (element.type === "diamond") return "decision";
  if (element.type === "ellipse") return "person";
  if (element.type === "image") return "image";
  if (element.type === "frame") return "frame";
  if (element.type === "text") return "text";
  if (element.type === "rectangle") {
    const stroke = String(element.strokeColor || "").toLowerCase();
    const fill = String(element.backgroundColor || "").toLowerCase();
    // stored colors may be authored for light or dark canvases; the editor's dark
    // filter inverts them at render time, so accept both palettes.
    if (stroke === "#7aa7d8" || stroke === "#3f6d9e") return "system";
    if (fill === "#1a1710" || fill === "#f7edc8") return "note";
    return "step";
  }
  return element.type || "element";
}

function noteColor(element) {
  switch (String(element.backgroundColor || "").toUpperCase()) {
    case "#17240F":
    case "#EEF7E8":
      return "green";
    case "#2A1212":
    case "#FBE9E9":
      return "red";
    case "#151516":
    case "#F4F4F4":
      return "ink";
    default:
      return "amber";
  }
}

function noteBody(element, byId) {
  return boundText(element, byId).replace(/\r\n/g, "\n").trim();
}

function arrowLabel(arrow, byId) {
  for (const [id, element] of byId) {
    if (element?.type === "text" && element.containerId === arrow.id && !element.isDeleted) {
      return collapse(element.text);
    }
  }
  return "";
}

function elementName(element, byId) {
  if (!element) return "?";
  const text = boundText(element, byId);
  return clip(text || kindOf(element), 60);
}

/**
 * Deterministic markdown digest. Full note text and every bound connection are
 * preserved; the overview is trimmed first if the 12k cap is reached.
 */
export function buildDigest(id, scene, opts = {}) {
  const root = opts.root;
  const paths = boardPaths(id, root);
  const elements = (scene?.elements || []).filter((el) => el && !el.isDeleted);
  const byId = new Map(elements.map((el) => [el.id, el]));
  const title = opts.title || boardTitle(scene, id);
  const updated = opts.updated || new Date().toISOString();
  const count = elements.length;

  const sorted = [...elements].sort((a, b) => {
    const ay = Number(a.y) || 0;
    const by = Number(b.y) || 0;
    if (ay !== by) return ay - by;
    return (Number(a.x) || 0) - (Number(b.x) || 0);
  });

  // --- What is on it --------------------------------------------------------
  const overview = [];
  for (const element of sorted) {
    if (element.type === "arrow") continue;
    if (element.type === "text" && element.containerId && byId.has(element.containerId)) {
      const container = byId.get(element.containerId);
      if (container?.type === "arrow") continue; // labels belong in Connections
      continue; // container labels are printed with their container
    }
    const kind = symbolOf(element) || kindOf(element);
    const text = kind === "frame" ? element.name : boundText(element, byId);
    if (kind === "image") {
      overview.push(`- [image] ${Math.round(element.width || 0)}×${Math.round(element.height || 0)}`);
      continue;
    }
    if (!text) {
      if (["step", "decision", "person", "system", "note", "frame"].includes(kind)) {
        overview.push(`- [${kind}] (empty)`);
      }
      continue;
    }
    const owner = byId.get(element.frameId)?.name;
    const first = (owner ? "[" + owner + "] " : "") + clip(collapse(text), 180);
    overview.push(kind === "text" ? `- ${first}` : `- [${kind}] ${first}`);
  }
  const shownOverview = overview.slice(0, 200);

  // --- Notes ----------------------------------------------------------------
  const notes = sorted.filter((el) => el.type === "stickynote");
  const noteLines = [];
  for (const note of notes) {
    // Sticky-note text is auto-wrapped by the editor, so collapse the visual
    // line breaks: the digest must contain the note's complete text as written.
    const body = collapse(noteBody(note, byId)) || "(empty note)";
    noteLines.push(`- [${noteColor(note)}] ${body}`);
  }

  // --- Connections ----------------------------------------------------------
  const arrows = sorted.filter((el) => el.type === "arrow");
  const connections = [];
  let unboundArrows = 0;
  for (const arrow of arrows) {
    const start = arrow.startBinding?.elementId;
    const end = arrow.endBinding?.elementId;
    if (!start && !end) {
      unboundArrows += 1;
      continue;
    }
    const label = arrowLabel(arrow, byId);
    const from = start ? elementName(byId.get(start), byId) : "?";
    const to = end ? elementName(byId.get(end), byId) : "?";
    const style = edgeStyle(arrow);
    connections.push(`- ${style ? `[${style}] ` : ""}${label ? `${clip(label, 60)}: ` : ""}${from} -> ${to}`);
  }
  if (unboundArrows) connections.push(`- (${unboundArrows} unbound arrow${unboundArrows === 1 ? "" : "s"})`);

  // --- Files ----------------------------------------------------------------
  const images = elements.filter((el) => el.type === "image").length;
  const fileCount = Object.keys(scene?.files || {}).length;
  const files = [`- ${images} image element${images === 1 ? "" : "s"}, ${fileCount} embedded file${fileCount === 1 ? "" : "s"}`];

  // --- Open it --------------------------------------------------------------
  const open = [`- app: ${APP_URL()}/?board=${id}`, `- scene: ${paths.scene}`, `- digest: ${paths.md}`];
  if (opts.png) open.push(`- render: ${paths.png}`);

  const header = `# ${title}\n\nboard: ${id} · updated ${updated} · ${count} element${count === 1 ? "" : "s"}`;
  const render = (overviewLines, connectionLines) => {
    const sections = [];
    sections.push(`${header}`);
    sections.push(`## What is on it\n${overviewLines.length ? overviewLines.join("\n") : "- (empty board)"}`);
    if (notes.length) sections.push(`## Notes\n${noteLines.join("\n")}`);
    if (connections.length) sections.push(`## Connections\n${connectionLines.join("\n")}`);
    sections.push(`## Files\n${files.join("\n")}`);
    sections.push(`## Open it\n${open.join("\n")}`);
    return `${sections.join("\n\n")}\n`;
  };

  let overviewLines = [...shownOverview];
  if (overview.length > shownOverview.length) {
    overviewLines.push(`- (${overview.length - shownOverview.length} more elements not listed)`);
  }
  let connectionLines = [...connections];
  let digest = render(overviewLines, connectionLines);

  while (digest.length > MAX_DIGEST && overviewLines.length) {
    overviewLines.pop();
    digest = render(overviewLines, connectionLines);
  }
  if (overview.length > shownOverview.length) {
    // the "more elements" marker was popped along with the lines; drop the count
  }
  while (digest.length > MAX_DIGEST && connectionLines.length) {
    connectionLines.pop();
    digest = render(overviewLines, connectionLines);
  }
  if (digest.length > MAX_DIGEST) {
    const marker = "\n… (digest truncated)\n";
    digest = `${digest.slice(0, MAX_DIGEST - marker.length).trimEnd()}${marker}`;
  }
  return digest;
}

export async function writeDigest(id, scene, root) {
  const paths = boardPaths(id, root);
  const png = await fs
    .stat(paths.png)
    .then((s) => (s.isFile() ? true : false))
    .catch(() => false);
  const updated = await statUpdated(paths.scene);
  const markdown = buildDigest(id, scene, { root, updated, png });
  await atomicWrite(paths.md, markdown);
  return markdown;
}

async function persist(id, scene, root) {
  const paths = boardPaths(id, root);
  await atomicWrite(paths.scene, `${JSON.stringify(scene, null, 2)}\n`);
  await writeDigest(id, scene, root);
  const boards = await rebuildIndex(root);
  return boards.find((board) => board.id === id) || (await boardMeta(id, root, scene));
}

// --- CRUD -------------------------------------------------------------------

function randomId(title, root) {
  const slug = slugify(title);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = `${slug}-${crypto.randomBytes(3).toString("hex")}`;
    if (!nodeFs.existsSync(boardPaths(id, root).scene)) return id;
  }
  return `${slug}-${crypto.randomBytes(6).toString("hex")}`;
}

export async function createBoard(title, root) {
  await ensureBoardsDir(root);
  const cleanTitle = String(title ?? "").trim() || "untitled";
  const id = randomId(cleanTitle, root);
  const scene = emptyScene(cleanTitle);
  const board = await withLock(id, () => persist(id, scene, root));
  return { board, scene };
}

export async function getBoard(id, root) {
  const scene = await readScene(id, root);
  return { board: await boardMeta(id, root, scene), scene };
}

export async function updateBoard(id, patch, root) {
  return withLock(id, async () => {
    const current = await readScene(id, root);
    const merged = { ...current };
    if (patch && typeof patch === "object" && "scene" in patch) {
      if (!patch.scene || typeof patch.scene !== "object" || Array.isArray(patch.scene)) {
        throw new BoardError("scene must be an object", 400, "BAD_SCENE");
      }
      const title =
        patch.title !== undefined ? patch.title : boardTitle(current, id);
      merged.type = "excalidraw";
      merged.version = 2;
      merged.source = "m4rk";
      merged.elements = Array.isArray(patch.scene.elements) ? patch.scene.elements : [];
      merged.appState = { ...(patch.scene.appState || {}) };
      merged.files = patch.scene.files && typeof patch.scene.files === "object" ? patch.scene.files : {};
      return { board: await persist(id, normalizeScene(merged, title), root) };
    }
    if (patch && typeof patch === "object" && patch.title !== undefined) {
      const scene = normalizeScene(merged, patch.title);
      return { board: await persist(id, scene, root) };
    }
    return { board: await boardMeta(id, root, current) };
  });
}

export async function deleteBoard(id, root) {
  assertId(id);
  const paths = boardPaths(id, root);
  let existed = false;
  for (const file of [paths.scene, paths.md, paths.png]) {
    try {
      await fs.unlink(file);
      existed = true;
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  if (!existed) throw notFound(id);
  await rebuildIndex(root);
  return { ok: true };
}

export async function readDigest(id, root) {
  assertId(id);
  const paths = boardPaths(id, root);
  try {
    return await fs.readFile(paths.md, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const scene = await readScene(id, root);
  return writeDigest(id, scene, root);
}

export async function appendElements(id, elements, root) {
  return withLock(id, async () => {
    const scene = await readScene(id, root);
    scene.elements = [...(scene.elements || []), ...elements];
    return persist(id, scene, root);
  });
}

/** Append a spec (nodes/edges/notes) to a board. */
export async function appendSpec(id, spec, root, opts = {}) {
  return withLock(id, async () => {
    const current = await readScene(id, root);
    const result = appendToScene(current, spec, opts);
    const board = await persist(id, normalizeScene(result.scene), root);
    return { board, added: result.added };
  });
}

/** Add one sticky note; without x/y it lands to the right of the content. */
export async function addNote(id, note, root) {
  if (!note || typeof note.text !== "string" || !note.text.trim()) {
    throw new BoardError("note text is required", 400, "BAD_NOTE");
  }
  return withLock(id, async () => {
    const current = await readScene(id, root);
    const explicit = Number.isFinite(note.x) && Number.isFinite(note.y);
    const result = appendToScene(
      current,
      { notes: [{ text: note.text, x: note.x, y: note.y, w: note.w, h: note.h, color: note.color }] },
      { place: explicit ? "exact" : "auto" },
    );
    const board = await persist(id, normalizeScene(result.scene), root);
    const created = result.elements.find((el) => el.type === "stickynote");
    return { board, added: result.added, element: created || null };
  });
}

/** Decode + store a browser PNG export. Never deletes an existing render. */
export async function writeRender(id, dataURL, root) {
  assertId(id);
  const paths = boardPaths(id, root);
  if (!(await sceneExists(id, root))) throw notFound(id);
  if (typeof dataURL !== "string") throw new BoardError("dataURL is required", 400, "BAD_RENDER");
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataURL.trim());
  if (!match) throw new BoardError("dataURL must be a base64 image/png", 400, "BAD_RENDER");
  const buffer = Buffer.from(match[1], "base64");
  if (!buffer.length) throw new BoardError("empty PNG", 400, "BAD_RENDER");
  if (buffer.length > 12 * 1024 * 1024) throw new BoardError("PNG larger than 12MB", 400, "BAD_RENDER");
  const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buffer.subarray(0, 8).equals(PNG_MAGIC)) throw new BoardError("data is not a PNG", 400, "BAD_RENDER");
  await atomicWrite(paths.png, buffer);
  // keep <id>.md truthful about the render, not just the index
  await writeDigest(id, await readScene(id, root), root);
  await rebuildIndex(root);
  return { ok: true, board: await boardMeta(id, root) };
}

export async function readRender(id, root) {
  assertId(id);
  const paths = boardPaths(id, root);
  try {
    return await fs.readFile(paths.png);
  } catch (err) {
    if (err.code === "ENOENT") throw new BoardError(`no render for board: ${id}`, 404, "NO_RENDER");
    throw err;
  }
}

export { sceneBounds };
