// Builds the app into dist/. Wrangler runs this before every deploy.
import { createHash } from "node:crypto";
import { cp, readFile, readdir, rm } from "node:fs/promises";
import { build } from "esbuild";

const options = { bundle: true, minify: true, target: "safari16.4", logLevel: "warning" };

await rm("dist", { recursive: true, force: true });
await cp("public", "dist", { recursive: true });
await build({ ...options, entryPoints: ["src/app/main.ts"], outfile: "dist/app.js", format: "esm" });

// The service worker's version changes whenever any file does, so phones pick up new releases.
const files = (await readdir("dist")).filter((name) => !name.startsWith("_")).sort();
const hash = createHash("sha256");
for (const name of files) hash.update(name).update(await readFile(`dist/${name}`));
await build({
  ...options,
  entryPoints: ["src/app/sw.ts"],
  outfile: "dist/sw.js",
  define: {
    VERSION: JSON.stringify(hash.digest("hex").slice(0, 12)),
    FILES: JSON.stringify(files.map((name) => (name === "index.html" ? "/" : `/${name}`))),
  },
});
