import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { noticeFiles, checkNotices } from "../../scripts/notices.mjs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

function notices(): Plugin {
  return {
    name: "m4rk-notices",
    configureServer(server) {
      for (const [name, source] of noticeFiles) {
        server.middlewares.use("/licenses/" + name, (_req, res) => {
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(source);
        });
      }
    },
    generateBundle(_options, bundle) {
      checkNotices(Object.values(bundle).flatMap(item =>
        item.type === "chunk" ? Object.keys(item.modules) : []));
      for (const [name, source] of noticeFiles) {
        this.emitFile({ type: "asset", fileName: "licenses/" + name, source });
      }
    },
  };
}

export default defineConfig({
  root,
  base: "/",
  publicDir: "public",
  resolve: {
    // resolve the editor to workspace sources, exactly like upstream's app
    conditions: ["excalidraw-source"],
  },
  plugins: [react(), notices()],
  server: {
    port: 8472,
    proxy: { "/api": "http://127.0.0.1:8471" },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2022",
    assetsInlineLimit: 0,
  },
});
