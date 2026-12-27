// Copies only the m4rk brand UI font into apps/m4rk/public/fonts/brand.
// Editor canvas fonts (Excalifont, Nunito, Cascadia, Liberation) are bundled
// directly by Vite into dist/assets/ — duplicating them in public/fonts wastes space.
import { cpSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dest = join(ROOT, "apps/m4rk/public/fonts");
rmSync(dest, { recursive: true, force: true });

const brandSrc = join(ROOT, "brand/fonts");
const brandDest = join(dest, "brand");
mkdirSync(brandDest, { recursive: true });
for (const f of readdirSync(brandSrc)) {
  if (/^PublicSans-(Regular|Medium|SemiBold|Bold)\.(ttf|otf)$/i.test(f)) {
    cpSync(join(brandSrc, f), join(brandDest, f));
  }
}
console.log("fonts: brand copied");
