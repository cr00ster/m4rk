import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { decodeEntities, fetchPage, htmlToText, isBlockedHost } from "../capture.mjs";

// The loopback guard is the product behaviour; these fixture servers need it off.
process.env.M4RK_MARKUP_ALLOW_LOCAL = "1";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("loopback, link-local, and private LAN hosts are blocked by default", () => {
  const savedLocal = process.env.M4RK_MARKUP_ALLOW_LOCAL;
  const savedLan = process.env.M4RK_MARKUP_ALLOW_LAN;
  delete process.env.M4RK_MARKUP_ALLOW_LOCAL;
  delete process.env.M4RK_MARKUP_ALLOW_LAN;
  try {
    assert.equal(isBlockedHost("127.0.0.1"), true);
    assert.equal(isBlockedHost("localhost"), true);
    assert.equal(isBlockedHost("169.254.169.254"), true);
    assert.equal(isBlockedHost("[::1]"), true);
    assert.equal(isBlockedHost("192.168.1.20"), true);
    assert.equal(isBlockedHost("10.0.0.5"), true);
    assert.equal(isBlockedHost("workstation.local"), true);
    assert.equal(isBlockedHost("example.com"), false);
    assert.equal(isBlockedHost("192.168.1.20", { allowLan: true }), false);
  } finally {
    if (savedLocal === undefined) delete process.env.M4RK_MARKUP_ALLOW_LOCAL;
    else process.env.M4RK_MARKUP_ALLOW_LOCAL = savedLocal;
    if (savedLan === undefined) delete process.env.M4RK_MARKUP_ALLOW_LAN;
    else process.env.M4RK_MARKUP_ALLOW_LAN = savedLan;
  }
});

test("htmlToText extracts a title and visible text only", () => {
  const html = `<!doctype html>
    <html><head>
      <title>US Bank &amp; DCO</title>
      <style>.x { color: red }</style>
      <script>window.secret = "do not read";</script>
    </head>
    <body>
      <!-- comment -->
      <h1>Cutover</h1>
      <p>US Bank returns&nbsp;200 in the sandbox.</p>
      <svg><text>inline svg</text></svg>
      <noscript>noscript text</noscript>
      <p>Caf&eacute; &mdash; T+1 &#8594; settle.</p>
    </body></html>`;
  const { title, text } = htmlToText(html);
  assert.equal(title, "US Bank & DCO");
  assert.match(text, /Cutover/);
  assert.match(text, /US Bank returns 200 in the sandbox\./);
  assert.match(text, /Café — T\+1 → settle\./);
  assert.equal(text.includes("do not read"), false);
  assert.equal(text.includes("inline svg"), false);
  assert.equal(text.includes("noscript text"), false);
  assert.equal(text.includes("color: red"), false);
  assert.ok(text.length <= 6000);
});

test("decodeEntities handles named, decimal and hex entities", () => {
  assert.equal(decodeEntities("a &amp; b &lt;c&gt; &#39;d&#39; &#x2192; e"), "a & b <c> 'd' → e");
  assert.equal(decodeEntities("&unknown;"), "&unknown;");
});

test("htmlToText caps long pages at 6000 chars", () => {
  const { text } = htmlToText(`<title>long</title><body>${"word ".repeat(4000)}</body>`);
  assert.equal(text.length, 6000);
});

test("fetchPage reads a local page and rejects non-http schemes", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/big") {
      res.writeHead(200, { "content-type": "text/html", "content-length": String(4 * 1024 * 1024) });
      res.end("<title>big</title>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<title>Local &amp; page</title><body><p>hello agent</p></body>");
  });
  const port = await listen(server);
  try {
    const page = await fetchPage(`http://127.0.0.1:${port}/`);
    assert.equal(page.ok, true);
    assert.equal(page.title, "Local & page");
    assert.match(page.text, /hello agent/);

    const big = await fetchPage(`http://127.0.0.1:${port}/big`);
    assert.equal(big.ok, false);
    assert.match(big.error, /larger/);

    const ftp = await fetchPage("ftp://example.com/file");
    assert.equal(ftp.ok, false);
    assert.match(ftp.error, /http/);
  } finally {
    await close(server);
  }
});

test("fetchPage reports an unreachable host without throwing", async () => {
  const page = await fetchPage("http://127.0.0.1:9/nothing");
  assert.equal(page.ok, false);
  assert.ok(page.error.length > 0);
});