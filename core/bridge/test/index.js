// Node 24 no longer resolves a directory argument for `node --test bridge/test/`
// as a test directory (it tries to require it as a module). This entry point
// keeps that exact command working by loading every *.test.mjs in the folder.
const fs = require("node:fs");
const path = require("node:path");

for (const file of fs.readdirSync(__dirname).sort()) {
  if (file.endsWith(".test.mjs")) require(path.join(__dirname, file));
}
