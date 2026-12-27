// capture.mjs — read a public page as text, and render it as a PNG when a
// browser is available. Both halves degrade instead of throwing: markup can
// still annotate the page (and place the screenshot when Playwright works).
import dns from "node:dns/promises";

const UA = "m4rk/0.1 (+localhost)";
const FETCH_TIMEOUT_MS = 15000;
const MAX_BYTES = 2.5 * 1024 * 1024;
const MAX_TEXT = 6000;
const MAX_SHOT_HEIGHT = 2600;

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  rarr: "→",
  larr: "←",
  uarr: "↑",
  darr: "↓",
  agrave: "à",
  aacute: "á",
  acirc: "â",
  atilde: "ã",
  auml: "ä",
  aring: "å",
  aelig: "æ",
  ccedil: "ç",
  egrave: "è",
  eacute: "é",
  ecirc: "ê",
  euml: "ë",
  igrave: "ì",
  iacute: "í",
  icirc: "î",
  iuml: "ï",
  ntilde: "ñ",
  ograve: "ò",
  oacute: "ó",
  ocirc: "ô",
  otilde: "õ",
  ouml: "ö",
  oslash: "ø",
  ugrave: "ù",
  uacute: "ú",
  ucirc: "û",
  uuml: "ü",
  yacute: "ý",
  yuml: "ÿ",
  szlig: "ß",
  divide: "÷",
  plusmn: "±",
  deg: "°",
  micro: "µ",
  para: "¶",
  sect: "§",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  laquo: "«",
  raquo: "»",
  dagger: "†",
  Dagger: "‡",
  permil: "‰",
};

export function decodeEntities(text) {
  return String(text ?? "").replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (whole, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return whole;
        }
      }
      return whole;
    }
    const value = ENTITIES[name.toLowerCase()];
    return value === undefined ? whole : value;
  });
}

/** HTML -> title + visible text (scripts/styles/svg stripped, whitespace collapsed). */
export function htmlToText(html) {
  const source = String(html ?? "");
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  const title = titleMatch ? collapseText(decodeEntities(titleMatch[1].replace(/<[^>]*>/g, " "))) : "";
  let body = source
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<!doctype[^>]*>/gi, " ")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*\/?>/gi, " ")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ");
  body = body.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre)>/gi, "\n");
  body = body.replace(/<[^>]+>/g, " ");
  body = decodeEntities(body);
  return { title, text: collapseText(body).slice(0, MAX_TEXT) };
}

function collapseText(text) {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}


// --- SSRF guard -----------------------------------------------------------------
// When exposed behind Cloudflare Tunnel, /api/markup must not be able to reach
// loopback, cloud metadata, or private LAN services (RFC1918 / ULA / .local).
// M4RK_MARKUP_ALLOW_LAN=1 allows private LAN hosts; M4RK_MARKUP_ALLOW_LOCAL=1
// lifts all restrictions (tests / local-only use).
const ALLOW_LOCAL = () => process.env.M4RK_MARKUP_ALLOW_LOCAL === "1";
const ALLOW_LAN = () => process.env.M4RK_MARKUP_ALLOW_LAN === "1" || ALLOW_LOCAL();

function isPrivateIp(rawIp, allowLan) {
  let ip = String(rawIp || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip === "::1" || ip === "::" || ip === "0.0.0.0") return true;
  if (!allowLan && (ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80:"))) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  if (a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local + metadata
  if (!allowLan) {
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  }
  return false;
}

export function isBlockedHost(hostname, { allowLan = ALLOW_LAN() } = {}) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (["localhost", "localhost.localdomain", "metadata.google.internal", "metadata"].includes(host)) return true;
  if (!allowLan && (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan"))) return true;
  return isPrivateIp(host, allowLan);
}

async function blockedReason(parsed) {
  if (ALLOW_LOCAL()) return null;
  if (isBlockedHost(parsed.hostname)) return "url host is private, loopback or link-local";
  try {
    const records = await dns.lookup(parsed.hostname, { all: true });
    for (const rec of records) {
      if (isPrivateIp(rec.address, ALLOW_LAN())) {
        return "url resolves to a private, loopback or link-local IP";
      }
    }
  } catch {
    /* DNS failures surface naturally on fetch */
  }
  return null;
}

function parseUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url;
}

/** Read a page as {ok,url,title,text} or {ok:false,error}. Never throws. */
export async function fetchPage(url) {
  let parsed = parseUrl(url);
  if (!parsed) return { ok: false, url: String(url ?? ""), error: "url must be http or https" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let response;
    for (let hop = 0; hop < 6; hop += 1) {
      const blocked = await blockedReason(parsed);
      if (blocked) return { ok: false, url: parsed.href, error: blocked };
      response = await fetch(parsed, {
        redirect: "manual",
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5" },
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
        const next = parseUrl(new URL(response.headers.get("location"), parsed).href);
        if (!next) return { ok: false, url: parsed.href, error: "invalid redirect target" };
        parsed = next;
        continue;
      }
      break;
    }
    if (!response) return { ok: false, url: parsed.href, error: "too many redirects" };
    if (!response.ok) {
      return { ok: false, url: parsed.href, error: `page returned HTTP ${response.status}`, status: response.status };
    }
    const length = Number(response.headers.get("content-length") || 0);
    if (length > MAX_BYTES) {
      return { ok: false, url: parsed.href, error: `page is larger than ${Math.round(MAX_BYTES / 1024 / 1024)}MB` };
    }
    const chunks = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) {
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(Buffer.from(value));
      }
    } else {
      chunks.push(Buffer.from(await response.arrayBuffer()));
    }
    const type = String(response.headers.get("content-type") || "");
    if (type && !/text\/|html|xml|json/i.test(type)) {
      return { ok: true, url: response.url || parsed.href, title: parsed.href, text: "" };
    }
    const html = Buffer.concat(chunks).toString("utf8");
    const { title, text } = htmlToText(html);
    return { ok: true, url: response.url || parsed.href, title: title || parsed.href, text };
  } catch (err) {
    const reason = err?.name === "AbortError" ? `page timed out after ${FETCH_TIMEOUT_MS / 1000}s` : err?.message || "page fetch failed";
    return { ok: false, url: parsed.href, error: reason };
  } finally {
    clearTimeout(timer);
  }
}

/** Screenshot the top of a page as a PNG dataURL, or null on any failure. */
async function shotOnce(url) {
  const parsed = parseUrl(url);
  if (!parsed || (await blockedReason(parsed))) return null;
  let browser;
  try {
    const { chromium } = await import("playwright");
    // `channel: chrome` uses the installed Google Chrome: the bundled headless
    // shell revision in the Playwright cache is not guaranteed to match.
    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 1800 },
      deviceScaleFactor: 1,
      userAgent: UA,
    });
    const page = await context.newPage();
    await page.goto(parsed.href, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForTimeout(800);
    const scrollHeight = await page
      .evaluate(() => Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0))
      .catch(() => 0);
    const height = Math.min(MAX_SHOT_HEIGHT, Math.max(1800, Number(scrollHeight) || 0));
    const buffer = await page.screenshot({
      type: "png",
      clip: { x: 0, y: 0, width: 1280, height },
      captureBeyondViewport: true,
    });
    return `data:image/png;base64,${Buffer.from(buffer).toString("base64")}`;
  } catch (err) {
    if (process.env.M4RK_DEBUG) console.warn("screenshot failed:", err?.message || err);
    return null;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

// One Chrome at a time: concurrent markup requests would otherwise spawn a
// browser each and starve the box. Each shot is also bounded end-to-end.
let shotQueue = Promise.resolve();
export function screenshot(url) {
  const run = shotQueue.then(() => withTimeout(shotOnce(url), 45000), () => withTimeout(shotOnce(url), 45000));
  shotQueue = run.then(
    () => {},
    () => {},
  );
  return run;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}