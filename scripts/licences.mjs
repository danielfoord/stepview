// Writes the licences of everything that ends up in the app to one file.
//   node scripts/licences.mjs <out.txt> <rust target>...
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [out, ...targets] = process.argv.slice(2);
if (!out || !targets.length) throw new Error("usage: licences.mjs <out.txt> <rust target>...");

const packages = new Map(); // "name version" -> { licence, source, dir }

for (const target of targets) {
  const args = ["metadata", "--format-version", "1", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--filter-platform", target];
  const meta = JSON.parse(execFileSync("cargo", args, { encoding: "utf8", maxBuffer: 1 << 28 }));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    // Tools that only run during the build or the tests are not in the app.
    for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg);
  };
  visit(meta.resolve.root);
  seen.delete(meta.resolve.root);
  for (const id of seen) {
    const p = byId.get(id);
    packages.set(`${p.name} ${p.version}`, { licence: p.license ?? `see ${p.license_file}`, source: p.repository, dir: dirname(p.manifest_path) });
  }
}

const lock = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
for (const [dir, p] of Object.entries(lock)) {
  if (!dir || p.dev || p.optional) continue;
  const own = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  packages.set(`${own.name} ${own.version}`, { licence: own.license, source: own.repository?.url ?? own.repository, dir });
}

const texts = new Map(); // text -> packages
const without = [];
const names = [...packages.keys()].sort();
for (const name of names) {
  const { dir } = packages.get(name);
  const files = readdirSync(dir).filter((f) => /^(licen[sc]e|copying|notice|copyright|unlicense)/i.test(f) && statSync(join(dir, f)).isFile());
  if (!files.length) without.push(name);
  for (const f of files) {
    const text = readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trim();
    texts.set(text, [...(texts.get(text) ?? []), name]);
  }
}

const rule = "=".repeat(80);
const line = (n) => `${n} - ${packages.get(n).licence}${packages.get(n).source ? ` - ${packages.get(n).source}` : ""}`;
const parts = [
  `StepView\n\n${readFileSync("LICENSE", "utf8").trim()}`,
  `StepView contains the following packages, under the licence given for each:\n\n${names.map(line).join("\n")}`,
  ...(without.length
    ? [`These come without a licence file. The licence named above applies; the texts of the common ones are below.\n\n${without.join("\n")}`]
    : []),
  ...[...texts].map(([text, of]) => `${of.join(", ")}\n\n${text}`),
];
writeFileSync(out, parts.join(`\n\n${rule}\n\n`) + "\n");
console.log(`${names.length} packages, ${texts.size} texts, ${without.length} without a licence file`);
