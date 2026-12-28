import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "_site");
const FILES = [
  "index.html",
  "classic.html",
  "404.html",
  "favicon.svg",
  "robots.txt",
  "site.webmanifest",
  "assets",
  "data",
  "LICENSE",
];

async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  let copied = 0;
  for (const file of FILES) {
    const source = path.join(ROOT, file);
    if (!(await exists(source))) continue;
    await fs.cp(source, path.join(OUT, file), { recursive: true });
    copied += 1;
  }
  // The HTML and robots.txt point at /feed.xml and /sitemap.xml, so publish
  // root-level copies of the generated files in addition to data/.
  for (const file of ["feed.xml", "sitemap.xml"]) {
    const source = path.join(ROOT, "data", file);
    if (!(await exists(source))) continue;
    await fs.cp(source, path.join(OUT, file));
    copied += 1;
  }
  console.log(`Built _site with ${copied} top-level entries.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
