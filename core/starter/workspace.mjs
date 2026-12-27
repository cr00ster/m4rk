import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { normalizeGraph } from "../shared/graph.mjs";
import { validSymbol } from "../shared/symbols.mjs";

const defaults = fileURLToPath(new URL("./defaults/", import.meta.url));
const text = (value, limit) => {
  if (typeof value !== "string" || value.length > limit) throw Error("Check the workspace fields and their size limits.");
  return value.trim();
};
function validate(data) {
  const name = text(data.name, 32);
  const accent = text(data.accent, 7);
  const logo = text(data.logo, 350000);
  if (!name || !/^#[0-9a-f]{6}$/i.test(accent)) throw Error("Enter a name and a six-digit hex color.");
  if (logo && !/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(logo))
    throw Error("Choose a local PNG, JPEG or WebP logo.");
  return { name, accent, logo, profile: text(data.profile, 16000),
    guidance: text(data.guidance, 3000), planning: text(data.planning, 3000) };
}

export function workspaceStore(dir) {
  fs.mkdirSync(dir, { recursive:true, mode:0o700 });
  const file = path.join(dir, "workspace.json");
  if (!fs.existsSync(file)) fs.cpSync(defaults, dir, { recursive:true, force:false });
  const read = () => {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const result = { ...validate(data), ready: data.ready === true, revision: String(data.revision || "") };
    const templates = [], presets = [], documents = [], warnings = [];
    for (const folder of ["templates","symbols","profiles","prompts","planning","questionnaires"]) {
      const root = path.join(dir, folder);
      if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) continue;
      for (const entry of fs.readdirSync(root,{withFileTypes:true}).sort((a,b) => a.name.localeCompare(b.name))) {
        const name = entry.name;
        const json = folder === "templates" || folder === "symbols";
        if (!entry.isFile() || name.startsWith(".") || !name.endsWith(json ? ".json" : ".md")) continue;
        try {
          const source = path.join(root, name);
          if (fs.statSync(source).size > 64000) throw Error();
          const value = fs.readFileSync(source,"utf8");
          if (folder === "templates") {
            const graph = normalizeGraph(JSON.parse(value), { revise:true });
            if (!graph.title || !graph.nodes.length || graph.nodes.length > 40 || graph.edges.length > 80 ||
                graph.nodes.some(n => [n.x,n.y,n.w,n.h].some(v => v !== undefined))) throw Error();
            templates.push(graph);
          } else if (folder === "symbols") {
            const { label, symbol } = JSON.parse(value);
            if (!validSymbol(symbol) || !text(label,48)) throw Error();
            presets.push({ label:label.trim(), symbol });
          } else {
            documents.push({ folder, name, text:text(value,["prompts","planning"].includes(folder) ? 3000 : 16000) });
          }
        } catch { warnings.push(folder + "/" + name); }
      }
    }
    return { ...result, templates, presets, documents, warnings };
  };
  return {
    read,
    save(input) {
      if (input.revision !== read().revision) throw Error("Workspace changed in another window. Reload before saving.");
      const next = { ...validate(input), ready:true, revision:randomUUID() };
      const temp = file + "." + randomUUID();
      fs.writeFileSync(temp, JSON.stringify(next,null,2) + "\n", { flag:"wx", mode:0o600 });
      fs.renameSync(temp, file);
      return read();
    },
  };
}
