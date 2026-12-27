import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const software = read("licenses/THIRD-PARTY-NOTICES.txt");
export const noticeFiles = new Map([
  ["LICENSE.txt", read("LICENSE")],
  ["NOTICE.txt", read("NOTICE")],
  ["FONT-NOTICES.txt", read("licenses/FONT-NOTICES.txt")],
  ["THIRD-PARTY-NOTICES.txt", software],
]);

// Collect actual bundle inputs, including nested pnpm dependencies and lazy chunks.
export function checkNotices(inputs) {
  const listed = new Set(software.split("\n"));
  const packages = new Set();
  for (const input of inputs) {
    const file = path.resolve(root, input.replace(/^\0/, "").split("?")[0]);
    const parts = file.split(path.sep);
    const i = parts.lastIndexOf("node_modules");
    if (i < 0 || !parts[i+1]) continue;
    const end = i + (parts[i+1].startsWith("@") ? 3 : 2);
    packages.add(parts.slice(0, end).join(path.sep));
  }
  for (const dir of packages) {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    if (!listed.has(pkg.name + "@" + pkg.version)) {
      throw Error("Review and include license for " + pkg.name + "@" + pkg.version);
    }
  }
}
