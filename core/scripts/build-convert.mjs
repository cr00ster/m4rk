// Builds bridge/vendor/convert.mjs: the editor's own element converter, bundled
// for Node so the bridge and CLI create exactly the elements the app would.
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { checkNotices } from "./notices.mjs";

mkdirSync("bridge/vendor", { recursive: true });
const result = await build({
  metafile: true,
  entryPoints: ["scripts/convert-entry.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: "bridge/vendor/convert.mjs",
  conditions: ["excalidraw-source"],
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.MODE": '"production"',
    "import.meta.env.DEV": "false",
    "import.meta.env.PROD": "true",
    "import.meta.env.BASE_URL": '"/"',
  },
  banner: { js: "globalThis.window ||= globalThis;" },
  logLevel: "warning",
});
checkNotices(Object.keys(result.metafile.inputs));
console.log("built bridge/vendor/convert.mjs");
