import { fileURLToPath } from "node:url";
// Provider configuration belongs to this bridge, outside the board store and app bundle.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const CLOUD = {
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
};
const LOCAL = [
  ["Ollama", "http://127.0.0.1:11434/v1"],
  ["LM Studio", "http://127.0.0.1:1234/v1"],
  ["OpenAI-compatible", "http://127.0.0.1:8000/v1"],
];
const OFF = { provider: "off", endpoint: "", model: "", key: "" };
const loopback = (host) => ["localhost", "127.0.0.1", "[::1]"].includes(host);
export function isAdmin(req) {
  const { headers, socket } = req;
  if (!["::1", "::ffff:127.0.0.1", "127.0.0.1"].includes(socket.remoteAddress)) return false;
  if (Object.keys(headers).some((h) => /^(forwarded$|x-forwarded-|x-real-ip$|cf-)/.test(h))) return false;
  const host = headers.host;
  if (!["localhost", "127.0.0.1", "[::1]"].some((h) => host === h + ":" + socket.localPort)) return false;
  if (headers["sec-fetch-site"] && headers["sec-fetch-site"] !== "same-origin") return false;
  return !headers.origin || headers.origin === "http://" + host;
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function clean(input, max = 256) {
  if (typeof input !== "string" || /[\x00-\x1f\x7f]/.test(input) || input.length > max) return "";
  return input.trim();
}

function endpointFor(provider, raw) {
  if (Object.hasOwn(CLOUD, provider)) return CLOUD[provider];
  if (!["local", "custom"].includes(provider)) fail("Choose a provider.");
  let url;
  try {
    url = new URL(clean(raw, 1024));
  } catch {
    fail("Enter a valid server URL, including http:// or https://.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    fail("Use an HTTP or HTTPS base URL without credentials, query or fragment.");
  if (provider === "local" && !loopback(url.hostname)) fail("Use Custom for a server on another machine.");
  const base = url.href.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  return base.endsWith("/v1") ? base : base + "/v1";
}

function config(input, previous = OFF, listing = false) {
  const provider = input.provider;
  if (provider === "off" && !listing) return OFF;
  const endpoint = endpointFor(provider, input.endpoint);
  const model = clean(input.model);
  if (!listing && !model) fail("Enter a model ID.");
  const key = input.keepKey && previous.provider === provider && previous.endpoint === endpoint
    ? previous.key : clean(input.key, 8192);
  if ((input.key && !key) || /[^!-~]/.test(key)) fail("Check the API key.");
  if (Object.hasOwn(CLOUD, provider) && !key) fail("An API key is required for this provider.");
  const url = new URL(endpoint);
  if (key && url.protocol !== "https:" && !loopback(url.hostname))
    fail("Use HTTPS to send an API key to a remote server.");
  return { provider, endpoint, model, key };
}

export function environmentProvider() {
  if (!process.env.M4RK_AI_URL) return OFF;
  return config({
    provider: "custom", endpoint: process.env.M4RK_AI_URL,
    model: process.env.M4RK_AI_MODEL, key: process.env.M4RK_AI_KEY,
  });
}

export function providerStore(file = fileURLToPath(new URL("../../local/ai.json",import.meta.url))) {
  let current = OFF;
  let invalid = false;
  let revision = randomUUID();
  try {
    current = file && fs.existsSync(file)
      ? config(JSON.parse(fs.readFileSync(file, "utf8")))
      : environmentProvider();
  } catch {
    invalid = true; // Fail closed. Keep drawing and allow local repair.
  }
  const check = (id) => {
    if (id !== revision) fail("AI settings changed. Review the destination and try again.", 409);
  };
  return {
    status(admin) {
      return {
        admin, revision, invalid, provider: current.provider, model: current.model,
        destination: current.endpoint ? new URL(current.endpoint).origin : "",
        ...(admin ? { endpoint: current.endpoint, hasKey: Boolean(current.key) } : {}),
      };
    },
    active(id) {
      if (id !== undefined) check(id);
      if (current.provider === "off") fail("AI is off. Open AI settings on the bridge computer.", 409);
      return current;
    },
    draft(input, listing = false) {
      check(input.revision);
      return config(input, current, listing);
    },
    save(input) {
      const next = this.draft(input);
      if (!file) fail("Settings storage is unavailable.");
      const temp = file + "." + randomUUID();
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(temp, JSON.stringify(next) + "\n", { mode: 0o600, flag: "wx" });
        fs.renameSync(temp, file);
      } catch {
        try { fs.unlinkSync(temp); } catch { /* no temporary file */ }
        fail("Could not write AI settings. Check permissions on the bridge computer.");
      }
      current = next;
      invalid = false;
      revision = randomUUID();
      return this.status(true);
    },
  };
}

export function authHeaders(provider) {
  return provider.key ? { authorization: "Bearer " + provider.key } : {};
}

export async function listModels(provider, timeout = 10000) {
  let reply;
  try {
    reply = await fetch(provider.endpoint + "/models", {
      signal: AbortSignal.timeout(timeout), headers: authHeaders(provider), redirect: "error",
    });
  } catch {
    fail("Cannot reach the model server. Check the URL and that it is running.");
  }
  if (!reply.ok) {
    await reply.body?.cancel();
    fail("Model list returned HTTP " + reply.status + ". Check access or enter the model ID manually.");
  }
  const body = await reply.json().catch(() => null);
  if (!Array.isArray(body?.data)) fail("No model list available. Enter the model ID manually.");
  const ids = body.data.map((item) => clean(item?.id));
  return [...new Set(ids.filter((id) => id && !(provider.key && id.includes(provider.key))))].sort();
}

export async function discoverLocal(targets = LOCAL) {
  const replies = await Promise.all(targets.map(async ([name, endpoint]) => {
    try {
      return { name, endpoint, models: await listModels({ endpoint }, 2000) };
    } catch {
      return null;
    }
  }));
  return replies.filter(Boolean);
}
