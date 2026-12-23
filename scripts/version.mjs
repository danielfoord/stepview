// The version of a release. In the repository it stays 0.0.0: release.yml writes the real one before it builds.
//   node scripts/version.mjs next           prints the next one, from the commits since the last release
//   node scripts/version.mjs next 1.0.0     prints that one, if it can be the next
//   node scripts/version.mjs set 0.2.0      writes it to package.json, Cargo.toml and their lock files
import { execFileSync } from "node:child_process";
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

const run = (program, ...args) => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const numbers = (version) => (/^v?(\d+)\.(\d+)\.(\d+)$/.exec(version) ?? fail(`${version} is not a version such as 0.2.0`)).slice(1).map(Number);

/** The version to release: the one asked for, or git-cliff's. It has to be newer than every release so far. */
function next(asked) {
  const last = run("git", "tag", "--list", "v[0-9]*", "--sort=-v:refname").split("\n")[0];
  const found = numbers(asked || run("git-cliff", "--bumped-version"));
  if (last) {
    const before = numbers(last);
    const at = found.findIndex((n, i) => n !== before[i]);
    if (at < 0 || found[at] < before[at]) fail(asked ? `${asked} is not newer than ${last}` : `nothing new for users since ${last}. Give a version to release anyway.`);
  }
  return found.join(".");
}

const [command, version] = process.argv.slice(2);
if (command === "next") console.log(next(version));
else if (command === "set") {
  const text = numbers(version ?? "").join(".");
  for (const [file, at] of FILES) {
    const before = readFileSync(file, "utf8");
    if (!at.test(before)) fail(`no version in ${file}`);
    writeFileSync(file, before.replace(at, (_, start) => start + text));
  }
  console.log(`version ${text}`);
} else fail("say next or set");
