import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { workspaceStore } from "./workspace.mjs";

process.umask(0o077);
const core = fileURLToPath(new URL("../", import.meta.url));
const home = path.basename(path.resolve(core)) === "core" ? path.dirname(path.resolve(core)) : core;
const local = path.join(home, "local");
const custom = path.join(home, "custom");
const dist = path.join(core, "apps/m4rk/dist");
if (!fs.existsSync(path.join(dist,"index.html"))) throw Error("Build the source with pnpm build, or open the prebuilt Starter ZIP.");
fs.mkdirSync(local, {recursive:true, mode:0o700});
const workspace = workspaceStore(custom);
const aiFile = path.join(local, "ai.json");
// A portable copy must never inherit a host's personal provider or board paths.
for (const key of Object.keys(process.env)) if (key.startsWith("M4RK_")) delete process.env[key];
const config = JSON.parse(fs.readFileSync(path.join(custom, "network.json"),"utf8"));
const relay = config.relay || "";
if (relay && !/^wss:\/\/[a-z0-9.-]+(:[0-9]+)?$/i.test(relay)) throw Error("Use a wss:// hostname in network.json.");
process.env.M4RK_RELAY_URL = relay;
const { start } = await import("../bridge/server.mjs");
const host = "127.0.0.1";
const port = config.port;
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Choose port 1024–65535 in custom/network.json.");
process.env.M4RK_APP_URL = "http://" + host + ":" + port;
const root = path.join(home, "boards");
let instance;
try {
  instance = await start({ root, aiFile, workspace, localOnly:true, dist, host, port });
} catch (error) {
  if (error.code !== "EADDRINUSE") throw error;
  console.error("Port " + port + " is already in use. If this copy is running, use its browser tab. Otherwise change the port in custom/network.json.");
  process.exit(1);
}
const { url } = instance;
console.log("m4rk is ready at " + url + "\nLeave this window open while drawing. Press Ctrl+C here to stop.");
if (!process.argv.includes("--no-open")) {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
  const child = spawn(opener,[url],{stdio:"ignore",detached:true});
  child.on("error",()=>console.log("Open " + url + " in your browser."));
  child.unref();
}
