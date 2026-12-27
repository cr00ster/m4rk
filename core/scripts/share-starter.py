"""Export the prebuilt app from a reviewed m4rk source template."""
from pathlib import Path
import hashlib
import stat
import sys
import zipfile

def build(source, output, inspect=lambda path, data: None):
    core = source / "core"
    dist = core / "apps/m4rk/dist"
    if not (dist / "index.html").is_file():
        raise ValueError("Run pnpm build from core/ first.")
    for name in ["LICENSE", "NOTICE", "licenses/FONT-NOTICES.txt", "licenses/THIRD-PARTY-NOTICES.txt"]:
        public = dist / "licenses" / (name + ".txt" if "/" not in name else Path(name).name)
        if not public.is_file() or public.read_bytes() != (core / name).read_bytes():
            raise ValueError("Rebuild before sharing. Missing or stale notice " + name)
    entries = (core / "scripts/runtime-files.txt").read_text().splitlines()
    entries.extend(p.relative_to(source).as_posix() for p in sorted(dist.rglob("*")) if p.is_file())
    output.mkdir(parents=True, exist_ok=True)
    archive = output / "m4rk-starter.zip"
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED, compresslevel=7) as z:
        for name in entries:
            path = source / name
            if (path.resolve() != path or path.is_absolute() and source not in path.parents
                or any(part.startswith(".") or part in ("custom","boards","local","node_modules")
                       for part in Path(name).parts) or path.suffix.lower() in (".key",".pem",".map",".log",".bak")):
                raise ValueError("Unexpected app file " + name)
            data = path.read_bytes()
            inspect(name, data)
            info = zipfile.ZipInfo("m4rk-starter/" + name)
            info.create_system = 3
            mode = 0o755 if name in ("Start m4rk.command","Start m4rk.sh","core/bin/m4rk") else 0o644
            info.external_attr = (stat.S_IFREG | mode) << 16
            z.writestr(info, data, zipfile.ZIP_DEFLATED, compresslevel=7)
    with zipfile.ZipFile(archive) as z:
        if z.testzip() is not None:
            raise ValueError("ZIP integrity failure")
    print(hashlib.sha256(archive.read_bytes()).hexdigest(),archive.name,archive.stat().st_size,len(entries))

if __name__ == "__main__":
    build(Path(__file__).resolve().parents[2], Path(sys.argv[1]).resolve())
