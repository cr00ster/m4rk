// Run against the fresh dist on an ephemeral bridge with an isolated board store.
import assert from "node:assert/strict";
import { mkdtemp, stat, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { start } from "../bridge/server.mjs";
import { fixtures, partner } from "../bridge/test/flows.mjs";
import { extractSceneGraph } from "../bridge/ai.mjs";
import { specToElements } from "../bridge/elements.mjs";

const root = await mkdtemp(path.join(tmpdir(), "m4rk-flow-"));
const aiFile = path.join(root, "test-settings.json");
await writeFile(aiFile, JSON.stringify({ provider: "local", endpoint: "http://127.0.0.1:1", model: "fixture" }));
const { server, url } = await start({ root, aiFile, port: 0, host: "127.0.0.1" });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  // Avoid waiting for a GPU process on the headless WSL worker.
  args: ["--disable-gpu", "--disable-software-rasterizer", "--disable-accelerated-2d-canvas"],
});
console.log("QA directory", root);
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("Permissions policy violation")) {
      errors.push(message.text());
    }
  });
  const until = async (target, fn, arg) => {
    for (let i = 0; i < 80; i++) {
      if (await target.evaluate(fn, arg)) return;
      await target.waitForTimeout(100);
    }
    await target.screenshot({ path: path.join(root, "timeout.png") });
    throw Error(
      "Timed out waiting for " +
        fn +
        " " +
        JSON.stringify(errors) +
        " " +
        (await target.locator("body").innerText()).slice(0, 300)
    );
  };
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.log("error", error.message);
  });
  let reply = partner;
  let hold;
  await page.route("**/api/ai", async (route) => {
    if (hold) await hold;
    await route.fulfill({ json: { ok: true, text: "Diagram ready", spec: reply } });
  });
  const read = () => page.evaluate(() => window.__m4rk.getSceneElements());
  const run = async (mode) => {
    await page.locator(".m4rk-chip", { hasText: mode }).click();
    await page.locator(".m4rk-compose textarea").fill("Partner settlement");
    await page.locator(".m4rk-compose .primary").click();
  };
  console.log("Chromium", browser.version());
  await page.goto(url);

  await until(page, () => !!window.__m4rk);
  await run("Flow");
  await until(page, () => window.__m4rk.getSceneElements().some((e) => e.type === "frame"));
  await page.waitForTimeout(1200);
  const initial = await read();
  const graph = extractSceneGraph(initial);
  assert.deepEqual(graph, extractSceneGraph(specToElements(partner)));
  console.log("browser graph matches CLI", graph.nodes.length, graph.edges.length);
  await page.screenshot({ path: path.join(root, "partner.png") });
  console.log("partner zoom", await page.evaluate(() => window.__m4rk.getAppState().zoom.value));
  await page.getByTitle("Toggle dark / paper canvas").click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(root, "paper.png") });
  for (const format of ["PNG", "SVG"]) {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: format, exact: true }).click();
    const file = path.join(root, "export." + format.toLowerCase());
    await (await download).saveAs(file);
    const info = await stat(file);
    assert.ok(info.size > 1000);
    console.log(format, info.size, info.mtime.toISOString());
  }
  const svg = await readFile(path.join(root, "export.svg"), "utf8");
  const preview = await browser.newPage({ viewport: { width: 920, height: 730 } });
  await preview.setContent(
    '<img alt="SVG export" src="data:image/svg+xml;base64,' + Buffer.from(svg).toString("base64") + '">'
  );
  await preview.locator("img").screenshot({ path: path.join(root, "svg.png") });
  await preview.close();
  const id = initial.find((e) => e.customData?.m4rk?.nodeId === "check").id;
  reply = structuredClone(partner);
  reply.nodes[1].label = "Verify account";
  await run("Revise");
  await until(page, () => window.__m4rk.getSceneElements().some((e) => e.text === "Verify account"));
  assert.equal((await read()).find((e) => e.text === "Verify account").containerId, id);
  await page.keyboard.press("ControlOrMeta+z");
  await until(page, () => window.__m4rk.getSceneElements().some((e) => e.text === "Validate order"));
  assert.deepEqual(extractSceneGraph(await read()), graph);
  console.log("one-step undo restored graph");
  await page.waitForURL(/board=/);
  // Let the undo reach disk before the second tab reads its initial snapshot.
  await page.locator(".m4rk-saved.is-saved").waitFor();
  const peer = await browser.newPage();
  await peer.goto(page.url());
  await until(peer, () => window.__m4rk?.getSceneElements().some((e) => e.type === "frame"));
  for (const tab of [page, peer]) {
    await until(tab, () => window.__m4rk.getAppState().collaborators.size > 0);
    await until(tab, () => window.__m4rk.getSceneElements().some((e) => e.text === "Validate order"));
  }
  let finish;
  hold = new Promise((resolve) => {
    finish = resolve;
  });
  const request = page.waitForRequest("**/api/ai");
  await run("Revise");
  await request;
  await peer.evaluate((id) => {
    const api = window.__m4rk;
    api.updateScene({
      elements: api
        .getSceneElements()
        .map((el) =>
          el.id === id ? { ...el, strokeWidth: 4, version: el.version + 5, versionNonce: 12345 } : el
        ),
    });
  }, id);
  await until(page, (id) => window.__m4rk.getSceneElements().find((e) => e.id === id)?.strokeWidth === 4, id);
  finish();
  await page.getByText(/Diagram changed while revising/).waitFor();
  assert.ok(!(await read()).some((e) => e.text === "Verify account"));
  console.log("peer edit blocked stale revision");
  await peer.close();
  for (const name of ["webhook", "onboarding", "settlement", "opposing", "branch", "approval"]) {
    await page.getByTitle("New board").click();
    await until(page, () => window.__m4rk.getSceneElements().length === 0);
    reply = fixtures[name];
    await run("Flow");
    await until(page, () => window.__m4rk.getSceneElements().some((e) => e.type === "arrow"));
    await page.waitForTimeout(850);
    const zoom = await page.evaluate(() => window.__m4rk.getAppState().zoom.value);
    const elements = await read();
    assert.deepEqual(extractSceneGraph(elements), extractSceneGraph(specToElements(reply)));
    const titles = elements.filter(
      (e) =>
        e.type === "text" && elements.some((n) => n.id === e.containerId && n.customData?.m4rk?.role === "node")
    );
    const px = Math.min(...titles.map((e) => e.fontSize)) * zoom;
    console.log(name, "zoom", zoom, "title pixels", px);
    assert.ok(px >= 14);
    await page.screenshot({ path: path.join(root, name + ".png") });
  }
  // Switching away from an unsaved canvas must create and flush it first.
  await page.getByTitle("New board").click();
  await until(page, () => window.__m4rk.getSceneElements().length === 0);
  reply = fixtures.webhook;
  const put = (req) => req.method() === "PUT" && /\/api\/boards\/[^/]+$/.test(req.url());
  const firstSave = page.waitForResponse((res) => put(res.request()));
  await run("Flow");
  await until(page, () => window.__m4rk.getSceneElements().some((e) => e.type === "arrow"));
  await page.getByTitle("New board").click();
  await until(page, () => window.__m4rk.getSceneElements().length === 0);
  const persisted = await (await page.request.get((await firstSave).url())).json();
  assert.deepEqual(extractSceneGraph(persisted.scene.elements), extractSceneGraph(specToElements(reply)));

  // Hold a write beyond the debounce and verify the later edit reaches disk.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let fail = false;
  await page.route("**/api/boards/*", async (route) => {
    if (!put(route.request())) return route.continue();
    if (fail) return route.fulfill({ status: 503, json: { error: "offline" } });
    await gate;
    await route.continue();
  });
  const title = page.getByLabel("board title");
  const pending = page.waitForRequest(put);
  await title.fill("Draft");
  await title.blur();
  const boardUrl = (await pending).url();
  await title.fill("Latest edit");
  await page.waitForTimeout(1250);
  release();
  await page.locator(".m4rk-saved.is-saved").waitFor();
  assert.equal((await (await page.request.get(boardUrl)).json()).board.title, "Latest edit");
  fail = true;
  await title.fill("Keep on failure");
  await page.getByTitle("New board").click();
  await page.locator(".m4rk-saved.is-error").waitFor();
  assert.equal(await title.inputValue(), "Keep on failure");
  fail = false;
  await page.getByTitle("New board").click();
  await page.locator(".m4rk-saved.is-new").waitFor();
  assert.equal((await (await page.request.get(boardUrl)).json()).board.title, "Keep on failure");
  console.log("new board flush, slow save, failure recovery passed");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
