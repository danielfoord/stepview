import assert from "node:assert/strict";
import { test } from "node:test";
import { keyId, list, plain } from "./updates.mjs";

const minisign = (id) => Buffer.from(`untrusted comment: x\n${Buffer.concat([Buffer.from("Ed"), Buffer.from(id), Buffer.alloc(32)]).toString("base64")}\n`).toString("base64");
const names = ["App.app.tar.gz", "App_0.2.0_x64-setup.exe", "App_0.2.0_amd64.AppImage", "App_0.2.0_amd64.deb", "App-0.2.0-1.x86_64.rpm"];
const given = { tag: "v0.2.0", repository: "me/app", notes: "", date: "2026-12-23T00:00:00Z", pubkey: minisign("12345678"), signed: names.map((n) => [n, minisign("12345678")]) };

test("every system and package has its file", () => {
  const { version, platforms } = list(given);
  assert.equal(version, "0.2.0");
  assert.deepEqual(Object.keys(platforms), ["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "linux-x86_64", "linux-x86_64-deb", "linux-x86_64-rpm"]);
  assert.equal(platforms["darwin-x86_64"].url, "https://github.com/me/app/releases/download/v0.2.0/App.app.tar.gz");
});

test("a file that is missing, double or signed with another key stops the release", () => {
  assert.throws(() => list({ ...given, signed: given.signed.slice(1) }), /no signed file/);
  assert.throws(() => list({ ...given, signed: [...given.signed, ["b.deb", ""]] }), /more than one/);
  assert.throws(() => list({ ...given, pubkey: minisign("87654321") }), /another key/);
  assert.equal(keyId(given.pubkey), Buffer.from("12345678").toString("hex"));
});

test("the notes are plain lines, without links and numbers", () => {
  const notes = "## 0.2.0 — 2026-12-23\n\n### Features\n\n- One ([#1](https://x/1))\n- **mcp:** Two (**breaking**) ([#2](https://x/2))\n\n### Fixes\n\n- See [this](https://x)\n";
  assert.equal(plain(notes), "Features\n\n• One\n• mcp: Two (breaking)\n\nFixes\n\n• See this");
});
