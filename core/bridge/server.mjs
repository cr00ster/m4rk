// server.mjs — one origin for the m4rk app and its agent API.
// Static files from apps/m4rk/dist, JSON under /api, strict same-origin CSP.
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeGraph } from "../shared/graph.mjs";
import { AI_TASKS, askAi } from "./ai.mjs";
import { discoverLocal, isAdmin, listModels, providerStore } from "./providers.mjs";
import { specToElements } from "./elements.mjs";
import { fetchPage, screenshot } from "./capture.mjs";
import { attachCollabWs, identityFromHeaders } from "./ws.mjs";
import {
  APP_URL,
  BoardError,
  VERSION,
  addNote,
  appendSpec,
  boardsDir,
  buildDigest,
  createBoard,
  deleteBoard,
  ensureBoardsDir,
  getBoard,
  isValidId,
  listBoards,
  readDigest,
  readRender,
  readScene,
  updateBoard,
  writeRender,
} from "./scene.mjs";

const DEFAULT_RELAY = "";
const relayUrl = () => (process.env.M4RK_RELAY_URL ?? DEFAULT_RELAY).replace(/\/+$/, "");

function cspHeader() {
  const relay = relayUrl();
  const connectSrc = relay ? `connect-src 'self' ${relay}` : "connect-src 'self'";
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data: blob:",
    connectSrc,
    "worker-src 'self' blob:",
    "frame-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

export const CSP = cspHeader();

const BODY_LIMIT = 25 * 1024 * 1024;
const RENDER_LIMIT = 12 * 1024 * 1024;
const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_DIST = path.join(REPO_ROOT, "apps", "m4rk", "dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function securityHeaders(res) {
  res.setHeader("Content-Security-Policy", cspHeader());
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
}

function send(res, status, body, headers = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, headers);
  res.end(body);
}

function sendJson(res, status, value) {
  const body = `${JSON.stringify(value)}\n`;
  send(res, status, body, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
}

function sendText(res, status, body, type = "text/plain; charset=utf-8") {
  send(res, status, body, { "content-type": type, "cache-control": "no-store" });
}

/** Read a JSON body. Empty bodies are {}; malformed or oversized bodies are 400/413. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > BODY_LIMIT) {
        tooLarge = true;
        chunks.length = 0;
      } else {
        chunks.push(chunk);
      }
    });
    req.on("error", reject);
    req.on("end", () => {
      if (tooLarge) {
        reject(new BoardError("request body larger than 25MB", 413, "BODY_TOO_LARGE"));
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const value = JSON.parse(raw);
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          reject(new BoardError("request body must be a JSON object", 400, "BAD_JSON"));
          return;
        }
        resolve(value);
      } catch {
        reject(new BoardError("request body is not valid JSON", 400, "BAD_JSON"));
      }
    });
  });
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function specFromBody(body) {
  const spec = body.spec !== undefined ? body.spec : body;
  if (!isObject(spec)) throw new BoardError("spec must be an object", 400, "BAD_SPEC");
  for (const key of ["nodes", "edges", "notes", "lanes"]) {
    if (spec[key] !== undefined && !Array.isArray(spec[key])) {
      throw new BoardError(`spec.${key} must be an array`, 400, "BAD_SPEC");
    }
  }
  return spec;
}

function flowFromBody(body) {
  if (!Array.isArray(body.nodes) || !body.nodes.length) {
    throw new BoardError("flow nodes are required", 400, "BAD_FLOW");
  }
  if (body.edges !== undefined && !Array.isArray(body.edges)) {
    throw new BoardError("flow edges must be an array", 400, "BAD_FLOW");
  }
  if (body.notes !== undefined && !Array.isArray(body.notes)) {
    throw new BoardError("flow notes must be an array", 400, "BAD_FLOW");
  }
  let graph;
  try {
    graph = normalizeGraph(body);
  } catch (err) {
    throw new BoardError(err.message, 400, "BAD_FLOW");
  }
  const notes = (body.notes || []).map((note) => {
    if (!isObject(note)) throw new BoardError("each flow note must be an object", 400, "BAD_FLOW");
    return {
      text: String(note.text ?? ""),
      ...(note.color ? { color: note.color } : {}),
      ...(Number.isFinite(note.x) ? { x: note.x } : {}),
      ...(Number.isFinite(note.y) ? { y: note.y } : {}),
    };
  });
  return { ...graph, notes };
}

async function serveStatic(req, res, pathname) {
  const dist = res.bridgeDist;
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "method not allowed\n");
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, "bad path\n");
    return;
  }
  if (decoded.includes("\0")) {
    sendText(res, 400, "bad path\n");
    return;
  }
  let relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  if (relative.endsWith("/")) relative += "index.html";
  const target = path.resolve(dist, relative);
  if (target !== dist && !target.startsWith(`${dist}${path.sep}`)) {
    sendText(res, 404, "not found\n");
    return;
  }
  let file = target;
  try {
    const stat = await fs.stat(file);
    if (stat.isDirectory()) {
      file = path.join(file, "index.html");
      await fs.stat(file);
    }
  } catch {
    if (decoded === "/" || decoded === "/index.html" || decoded.startsWith("/join/")) {
      file = path.join(dist, "index.html");
    } else {
      sendText(res, 404, "not found\n");
      return;
    }
  }
  let data;
  try {
    data = await fs.readFile(file);
  } catch {
    sendText(res, decoded === "/" ? 500 : 404, decoded === "/" ? "app build missing: run pnpm build\n" : "not found\n");
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const hashed = /[.-][A-Za-z0-9_-]{6,}\.(js|css|woff2?|png|svg)$/.test(path.basename(file));
  const headers = {
    "content-type": MIME[ext] || "application/octet-stream",
    "content-length": data.length,
    "cache-control": ext === ".html" ? "no-cache" : hashed ? "public, max-age=3600" : "public, max-age=300",
  };
  if (req.method === "HEAD") {
    send(res, 200, "", headers);
    return;
  }
  send(res, 200, data, headers);
}

/** Read the index the writers maintain; rebuild only when it is missing/broken. */
async function currentBoards(root) {
  try {
    const raw = await fs.readFile(path.join(root, "index.json"), "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    /* fall through */
  }
  return listBoards(root);
}

async function routeApi(req, res, pathname, searchParams) {
  const url = pathname;
  const method = req.method || "GET";

  if (url === "/api/workspace" && res.workspace) {
    if (!isAdmin(req) || req.headers["x-m4rk-settings"] !== "1")
      throw new BoardError("Open Workspace on this computer.", 403);
    if (method === "GET") return sendJson(res, 200, res.workspace.read());
    if (method !== "POST") throw new BoardError("method not allowed", 405);
    const input = await readJsonBody(req);
    try { return sendJson(res, 200, res.workspace.save(input)); }
    catch (err) { throw new BoardError(err.message, 400); }
  }

  if (url === "/api/ai/settings" && method === "GET") {
    sendJson(res, 200, res.providers.status(isAdmin(req)));
    return;
  }

  if (url.startsWith("/api/ai/")) {
    if (!isAdmin(req) || req.headers["x-m4rk-settings"] !== "1" ||
        !/^application\/json\b/i.test(req.headers["content-type"] || "")) {
      throw new BoardError("Manage AI on localhost at the bridge computer.", 403);
    }
    if (method !== "POST") throw new BoardError("method not allowed", 405);
    const input = await readJsonBody(req);
    if (url === "/api/ai/settings") {
      sendJson(res, 200, res.providers.save(input));
    } else if (url === "/api/ai/discover") {
      sendJson(res, 200, { servers: await discoverLocal() });
    } else if (url === "/api/ai/models") {
      sendJson(res, 200, { models: await listModels(res.providers.draft(input, true)) });
    } else if (url === "/api/ai/test") {
      const provider = res.providers.draft(input);
      const started = Date.now();
      const result = await askAi({
        provider, task: "flow", scene: { elements: [] },
        prompt: "Draw a simple two-step flow from Request to Response with one arrow.",
      });
      if (!result.ok) throw new BoardError(result.error, 400);
      const elements = specToElements(result.spec);
      if (!elements.some((e) => e.type === "arrow" && e.startBinding && e.endBinding &&
          e.startBinding.elementId !== e.endBinding.elementId)) {
        throw new BoardError("Model returned a diagram without a valid connection.", 400);
      }
      sendJson(res, 200, { nodes: result.spec.nodes.length, edges: result.spec.edges.length, ms: Date.now() - started });
    } else {
      throw new BoardError("not found", 404);
    }
    return;
  }

  if (url === "/api/me") {
    if (method !== "GET") throw new BoardError("method not allowed", 405);
    const id = identityFromHeaders(req.headers);
    sendJson(res, 200, {
      email: id.email,
      name: id.name,
      relayUrl: relayUrl(),
      appUrl: APP_URL(),
      ...(res.workspace && isAdmin(req) ? { workspace:true } : {}),
    });
    return;
  }

  if (url === "/api/health") {
    if (method !== "GET") throw new BoardError("method not allowed", 405);
    const boards = await currentBoards(res.bridgeRoot);
    let dist = null;
    try {
      const stat = await fs.stat(path.join(res.bridgeDist, "index.html"));
      if (stat.isFile()) dist = res.bridgeDist;
    } catch {
      /* dist missing: health still answers */
    }
    sendJson(res, 200, { ok: true, version: VERSION, boards: boards.length, model: res.providers.status(false).model, dist });
    return;
  }

  if (url === "/api/events") {
    if (method !== "GET") throw new BoardError("method not allowed", 405);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 2000\n\n");
    const clients = res.bridgeClients;
    clients.add(res);
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* client gone */
      }
    }, 20000);
    ping.unref?.();
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }

  if (url === "/api/boards") {
    if (method === "GET") {
      sendJson(res, 200, { boards: await currentBoards(res.bridgeRoot) });
      return;
    }
    if (method === "POST") {
      const body = await readJsonBody(req);
      const title = body.title === undefined ? undefined : String(body.title);
      const created = await createBoard(title, res.bridgeRoot);
      sendJson(res, 200, { board: created.board });
      return;
    }
    throw new BoardError("method not allowed", 405);
  }

  if (url === "/api/ai") {
    if (method !== "POST") throw new BoardError("method not allowed", 405);
    const body = await readJsonBody(req);
    const task = String(body.task || "");
    if (!AI_TASKS.includes(task)) {
      throw new BoardError("task must be one of " + AI_TASKS.join(", "), 400, "BAD_TASK");
    }
    if (body.scene !== undefined && !isObject(body.scene)) {
      throw new BoardError("scene must be an object", 400, "BAD_SCENE");
    }
    let boardDigest;
    let loadedScene = body.scene;
    if (body.boardId && !body.scene) {
      const id = String(body.boardId);
      const scene = await readScene(id, res.bridgeRoot);
      loadedScene = scene;
      const stat = await fs.stat(path.join(res.bridgeRoot, `${id}.m4rk`)).catch(() => null);
      boardDigest = buildDigest(id, scene, {
        root: res.bridgeRoot,
        updated: stat ? stat.mtime.toISOString() : new Date().toISOString(),
      });
    }
    if (!loadedScene && !boardDigest) {
      throw new BoardError("scene or boardId is required", 400, "NO_CONTEXT");
    }
    const result = await askAi({
      provider: res.providers.active(body.providerRevision),
      task,
      prompt: body.prompt === undefined ? "" : String(body.prompt),
      scene: loadedScene,
      selection: body.selection,
      changes: body.changes,
      boardDigest,
    });
    sendJson(res, 200, result);
    return;
  }

  if (url === "/api/markup") {
    if (method !== "POST") throw new BoardError("method not allowed", 405);
    const body = await readJsonBody(req);
    const rawUrl = String(body.url ?? "").trim();
    if (!rawUrl) throw new BoardError("url is required", 400, "BAD_URL");
    let target;
    try {
      target = new URL(rawUrl);
    } catch {
      throw new BoardError("url is not a valid URL", 400, "BAD_URL");
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      throw new BoardError("url must be http or https", 400, "BAD_URL");
    }
    const provider = res.providers.active(body.providerRevision);
    const [page, image] = await Promise.all([fetchPage(target.href), screenshot(target.href)]);
    if (!page.ok) throw new BoardError(page.error || "could not read page", 502, "PAGE_FAILED");
    const prompt = body.prompt === undefined ? "" : String(body.prompt);
    const result = await askAi({
      provider,
      task: "markup",
      prompt,
      page: { title: page.title, text: page.text, url: page.url },
    });
    const text = result.ok
      ? result.text
      : `Captured “${page.title}” but the model did not annotate it${result.error ? `: ${result.error}` : ""}.`;
    sendJson(res, 200, {
      ok: true,
      url: page.url,
      title: page.title,
      text,
      pageText: page.text,
      image: image || null,
      ...(result.spec ? { spec: result.spec } : {}),
      ...(result.error ? { error: result.error } : {}),
    });
    return;
  }

  let match = /^\/api\/boards\/([^/]+)\.png$/.exec(url);
  if (match) {
    if (method !== "GET") throw new BoardError("method not allowed", 405);
    const id = safeId(match[1]);
    const buffer = await readRender(id, res.bridgeRoot);
    send(res, 200, buffer, { "content-type": "image/png", "cache-control": "no-cache" });
    return;
  }

  match = /^\/api\/boards\/([^/]+)\/(digest|render|append|note|flow)$/.exec(url);
  if (match) {
    const id = safeId(match[1]);
    const action = match[2];
    if (action === "digest") {
      if (method !== "GET") throw new BoardError("method not allowed", 405);
      const markdown = await readDigest(id, res.bridgeRoot);
      sendText(res, 200, markdown, "text/markdown; charset=utf-8");
      return;
    }
    if (method !== "POST") throw new BoardError("method not allowed", 405);
    const body = await readJsonBody(req);
    if (action === "render") {
      if (typeof body.dataURL !== "string" || body.dataURL.length > RENDER_LIMIT * 1.4) {
        throw new BoardError("dataURL must be a base64 image/png under 12MB", 400, "BAD_RENDER");
      }
      const result = await writeRender(id, body.dataURL, res.bridgeRoot);
      sendJson(res, 200, { ok: true, board: result.board });
      return;
    }
    if (action === "append") {
      const spec = specFromBody(body);
      const result = await appendSpec(id, spec, res.bridgeRoot);
      sendJson(res, 200, { ok: true, added: result.added, board: result.board });
      return;
    }
    if (action === "note") {
      if (typeof body.text !== "string" || !body.text.trim()) {
        throw new BoardError("note text is required", 400, "BAD_NOTE");
      }
      const note = {
        text: body.text,
        ...(Number.isFinite(body.x) ? { x: body.x } : {}),
        ...(Number.isFinite(body.y) ? { y: body.y } : {}),
        ...(Number.isFinite(body.w) ? { w: body.w } : {}),
        ...(Number.isFinite(body.h) ? { h: body.h } : {}),
        ...(typeof body.color === "string" ? { color: body.color } : {}),
      };
      const result = await addNote(id, note, res.bridgeRoot);
      sendJson(res, 200, { ok: true, added: result.added, board: result.board });
      return;
    }
    if (action === "flow") {
      const spec = flowFromBody(body);
      const result = await appendSpec(id, spec, res.bridgeRoot);
      sendJson(res, 200, { ok: true, added: result.added, board: result.board });
      return;
    }
  }

  match = /^\/api\/boards\/([^/]+)$/.exec(url);
  if (match) {
    const id = safeId(match[1]);
    if (method === "GET") {
      const { board, scene } = await getBoard(id, res.bridgeRoot);
      sendJson(res, 200, { board, scene });
      return;
    }
    if (method === "PUT") {
      const body = await readJsonBody(req);
      if (body.scene === undefined && body.title === undefined) {
        throw new BoardError("scene or title is required", 400, "BAD_BODY");
      }
      if (body.scene !== undefined && !isObject(body.scene)) {
        throw new BoardError("scene must be an object", 400, "BAD_SCENE");
      }
      const result = await updateBoard(
        id,
        { ...(body.title !== undefined ? { title: String(body.title) } : {}), ...(body.scene !== undefined ? { scene: body.scene } : {}) },
        res.bridgeRoot,
      );
      sendJson(res, 200, { board: result.board });
      return;
    }
    if (method === "DELETE") {
      await deleteBoard(id, res.bridgeRoot);
      sendJson(res, 200, { ok: true });
      return;
    }
    throw new BoardError("method not allowed", 405);
  }

  throw new BoardError("not found", 404, "NOT_FOUND");
}

function safeId(raw) {
  let id;
  try {
    id = decodeURIComponent(raw);
  } catch {
    throw new BoardError("bad board id", 400, "BAD_ID");
  }
  if (!isValidId(id)) throw new BoardError(`board not found: ${id}`, 404, "NOT_FOUND");
  return id;
}

/**
 * Build the bridge HTTP server. `root` overrides the board store (tests);
 * `dist` overrides the app build directory.
 */
export function createBridge(options = {}) {
  const root = boardsDir(options.root);
  const dist = options.dist || process.env.M4RK_DIST || DEFAULT_DIST;
  const providers = providerStore(options.aiFile);
  const clients = new Set();
  const broadcast = (payload) => {
    const frame = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) {
      try {
        client.write(frame);
      } catch {
        clients.delete(client);
      }
    }
  };
  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    res.bridgeRoot = root;
    res.bridgeDist = dist;
    res.bridgeClients = clients;
    res.providers = providers;
    res.workspace = options.workspace;
    securityHeaders(res);
    res.on("finish", () => {
      const ms = Date.now() - started;
      console.log(`${req.method || "GET"} ${(req.url || "/").split("?")[0]} ${res.statusCode} ${ms}ms`);
      // any successful board write is an event for open browsers and agents
      if (res.statusCode < 400 && (req.method || "GET") !== "GET" && (req.url || "").startsWith("/api/boards")) {
        broadcast({ type: "boards", at: Date.now() });
      }
    });
    try {
      let parsed;
      try {
        parsed = new URL(req.url || "/", "http://127.0.0.1");
      } catch {
        sendText(res, 400, "bad request\n");
        return;
      }
      if (parsed.pathname.startsWith("/api/")) {
        if (options.localOnly && !isAdmin(req)) throw new BoardError("Use this app's local address.", 403);
        await routeApi(req, res, parsed.pathname, parsed.searchParams);
        return;
      }
      if (parsed.pathname === "/api") {
        sendJson(res, 404, { error: "not found" });
        return;
      }
      await serveStatic(req, res, parsed.pathname);
    } catch (err) {
      const status = Number(err?.status) >= 400 && Number(err?.status) <= 599 ? Number(err.status) : 500;
      if (status >= 500) console.error(`m4rk: ${err?.stack || err}`);
      if (!res.headersSent) {
        sendJson(res, status, { ok: false, error: err?.message || "internal error", ...(err?.code ? { code: err.code } : {}) });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });
  const ws = attachCollabWs(server, options.localOnly ? isAdmin : undefined);
  server.bridgeClients = clients;
  server.bridgeBroadcast = broadcast;
  server.bridgeWs = ws;
  server.on("clientError", (err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });
  return server;
}

/** Listen and resolve with the bound port/url (port 0 works for tests). */
export async function start(options = {}) {
  const root = boardsDir(options.root);
  await ensureBoardsDir(root);
  const server = createBridge({ ...options, root });
  const host = options.host || process.env.M4RK_HOST || "127.0.0.1";
  const port = options.port ?? Number(process.env.M4RK_PORT || 8471);
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : port;
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return {
    server,
    root,
    port: boundPort,
    url: `http://${displayHost}:${boundPort}`,
    appUrl: `${APP_URL()}/?board=`,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  start()
    .then(({ server, url, root }) => {
      console.log(`m4rk bridge ${VERSION} on ${url} — boards: ${root}`);
      console.log(`app: ${APP_URL()}`);
      let closing = false;
      const shutdown = (signal) => {
        if (closing) return;
        closing = true;
        console.log(`\nm4rk bridge: ${signal.toLowerCase()}, closing`);
        for (const client of server.bridgeClients || []) {
          try {
            client.end();
          } catch {}
        }
        server.bridgeWs?.closeAll?.();
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 1500).unref();
      };
      for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => shutdown(signal));
    })
    .catch((err) => {
      console.error(`m4rk bridge failed to start: ${err?.message || err}`);
      process.exit(1);
    });
}
