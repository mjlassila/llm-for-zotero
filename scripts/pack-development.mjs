// The scaffold's --dev mode produces an unpacked addon only. Package that
// exact bundle without invoking the production build or its update feed.
import { Buffer } from "node:buffer";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { zipSync } from "fflate";

const dist = ".scaffold/build";
const root = join(dist, "addon");
const files = {};
for (const entry of await readdir(root, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const name = relative(root, path).split(sep).join("/");
  files[name] = await readFile(path);
}
const manifest = JSON.parse(files["manifest.json"].toString());
manifest.name += " (Development)";
delete manifest.applications.zotero.update_url;
files["manifest.json"] = Buffer.from(JSON.stringify(manifest, null, 2));
const output = join(dist, "llm-for-zotero-dev.xpi");
await writeFile(output, zipSync(files));
console.log("Development XPI written to", output);
