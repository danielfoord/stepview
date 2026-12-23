// The version is in package.json and Cargo.toml, and in their lock files.
//   node scripts/version.mjs 0.2.0    sets it
//   node scripts/version.mjs --check [v0.2.0]    fails if they differ, from each other or from the tag
import { readFileSync, writeFileSync } from "node:fs";

const FILES = [
  ["package.json", /^(  "version": ")([^"]+)/m],
  ["package-lock.json", /^(  "version": ")([^"]+)/m],
  ["package-lock.json", /("": \{\s+"name": "stepview",\s+"version": ")([^"]+)/],
  ["src-tauri/Cargo.toml", /^(\[package\]\nname = "stepview"\nversion = ")([^"]+)/m],
  ["src-tauri/Cargo.lock", /^(name = "stepview"\nversion = ")([^"]+)/m],
];
const fail = (message) => {
  console.error(`error: ${message}`);
  process.exit(1);
};

const [arg, tag] = process.argv.slice(2);
if (arg === "--check") {
  const found = FILES.map(([file, at]) => [file, readFileSync(file, "utf8").match(at)?.[2]]);
  const version = found[0][1];
  for (const [file, v] of found) if (!v || v !== version) fail(`${file} has version ${v}, package.json ${version}`);
  if (tag && tag !== `v${version}`) fail(`the tag is ${tag}, but the version is ${version}`);
  console.log(version);
} else if (/^\d+\.\d+\.\d+$/.test(arg ?? "")) {
  for (const [file, at] of FILES) {
    const text = readFileSync(file, "utf8");
    if (!at.test(text)) fail(`no version in ${file}`);
    writeFileSync(file, text.replace(at, (_, before) => before + arg));
  }
  console.log(`version ${arg}`);
} else fail("give a version such as 0.2.0, or --check");
