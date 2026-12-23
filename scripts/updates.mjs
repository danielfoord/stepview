// What the app needs to update itself: a key of our own, and the list of files that it reads.
//   node scripts/updates.mjs key                   makes the key, once ever, and gives it to GitHub
//   node scripts/updates.mjs password              gives GitHub the key and its password again
//   node scripts/updates.mjs check                 fails unless a release can be signed
//   node scripts/updates.mjs list v0.2.0 <folder>  writes latest.json for the files in it; git-cliff's notes come in on stdin
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";

const CONF = "src-tauri/tauri.conf.json";

/** Which file is for whom. The app looks for its own kind of package first, then for its system. */
const FILES = [
  [/\.app\.tar\.gz$/, ["darwin-aarch64", "darwin-x86_64"]],
  [/-setup\.exe$/, ["windows-x86_64"]],
  [/\.AppImage$/, ["linux-x86_64"]],
  [/\.deb$/, ["linux-x86_64-deb"]],
  [/\.rpm$/, ["linux-x86_64-rpm"]],
];

/** The id of the key that a signature was made with, or of a public key. Both are minisign files in base64. */
export const keyId = (text) => Buffer.from(Buffer.from(text, "base64").toString().split("\n")[1] ?? "", "base64").subarray(2, 10).toString("hex");

/** What git-cliff wrote, as plain lines: the app shows no Markdown. */
export const plain = (notes) =>
  notes
    .replace(/^## .*$/gm, "")
    .replace(/^### /gm, "")
    .replace(/^- /gm, "• ")
    .replace(/ \(\[#\d+\]\([^)]*\)\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll("**", "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** `signed`: [file name, signature]. */
export function list({ tag, repository, notes, date, pubkey, signed }) {
  const platforms = {};
  for (const [pattern, keys] of FILES) {
    const [found, ...more] = signed.filter(([name]) => pattern.test(name));
    if (!found || more.length) throw new Error(`${more.length ? "more than one" : "no"} signed file ends in ${pattern.source}`);
    const [name, signature] = found;
    if (keyId(signature) !== keyId(pubkey)) throw new Error(`${name} is signed with another key than the app knows`);
    for (const key of keys) platforms[key] = { url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(name)}`, signature };
  }
  return { version: tag.replace(/^v/, ""), notes: plain(notes), pub_date: date, platforms };
}

const fail = (message) => {
  console.error(`error: ${message}`);
  process.exit(1);
};
const run = (command, args, options = {}) => {
  if (spawnSync(command, args, { stdio: "inherit", ...options }).status !== 0) fail(`${command} ${args[0]} didn't work`);
};

/** Reads a line without showing it. */
async function askHidden(question) {
  const lines = createInterface({ input: process.stdin, output: new Writable({ write: (_, __, done) => done() }), terminal: true });
  lines.on("SIGINT", () => process.exit(130));
  process.stdout.write(question); // from here on, typing is hidden
  const answer = await lines.question("");
  lines.close();
  console.log();
  return answer;
}

/** Whether the password opens the key: signs something with it. */
function opens(file, password) {
  const folder = mkdtempSync(join(tmpdir(), "update-key-"));
  writeFileSync(join(folder, "try"), "");
  const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: readFileSync(file, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
  const { status } = spawnSync("npx", ["tauri", "signer", "sign", join(folder, "try")], { env, stdio: "ignore" });
  rmSync(folder, { recursive: true });
  return status === 0;
}

/** Gives GitHub the key and its password, once that is known to be right. `gh` isn't left to ask for it: what it gets can't be looked at afterwards. */
async function store(file) {
  let password;
  for (let left = 3; ; left--) {
    if (!left) fail("nothing was stored.");
    password = await askHidden("The password of the key: ");
    if (password && opens(file, password)) break;
    console.log("That doesn't open the key.");
  }
  const secrets = { TAURI_SIGNING_PRIVATE_KEY: readFileSync(file, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
  for (const [name, input] of Object.entries(secrets)) run("gh", ["secret", "set", name], { stdio: ["pipe", "inherit", "inherit"], input });
}

async function main([what, tag, folder]) {
  const text = readFileSync(CONF, "utf8");
  const { pubkey } = JSON.parse(text).plugins.updater;
  const file = join(homedir(), ".tauri", `${JSON.parse(readFileSync("package.json", "utf8")).name}.key`);
  if (what === "key") {
    if (pubkey) fail("there is a key already. With another one, no installed app could update any more.");
    if (!existsSync(file)) {
      mkdirSync(join(homedir(), ".tauri"), { recursive: true, mode: 0o700 });
      run("npx", ["tauri", "signer", "generate", "-w", file]);
    }
    console.log("\nFor GitHub, which signs the releases, the same password again.");
    await store(file);
    writeFileSync(CONF, text.replace(/("pubkey": ")"/, (_, before) => `${before}${readFileSync(`${file}.pub`, "utf8").trim()}"`));
    console.log(`\nDone. Commit ${CONF}, which has the public half.\nKeep ${file} and its password somewhere safe, off this computer too: without them no installed app can be updated again.`);
  } else if (what === "password") {
    if (!existsSync(file)) fail(`${file} isn't there.`);
    if (readFileSync(`${file}.pub`, "utf8").trim() !== pubkey) fail(`${file} isn't the key in ${CONF}.`);
    await store(file);
    console.log("\nDone. The password opens the key, and GitHub has both.");
  } else if (what === "check") {
    if (!pubkey) fail(`${CONF} has no key for updates. Run \`devbox run update-key\` once.`);
    if (!process.env.TAURI_SIGNING_PRIVATE_KEY) fail("the repository has no secret TAURI_SIGNING_PRIVATE_KEY. See CONTRIBUTING.md.");
  } else if (what === "list" && folder) {
    const signatures = readdirSync(folder).filter((f) => f.endsWith(".sig"));
    const signed = signatures.map((f) => [f.slice(0, -4), readFileSync(join(folder, f), "utf8").trim()]);
    for (const [name] of signed) if (!existsSync(join(folder, name))) fail(`${name} is missing`);
    const made = list({ tag, repository: process.env.GH_REPO, notes: readFileSync(0, "utf8"), date: new Date().toISOString(), pubkey, signed });
    writeFileSync(join(folder, "latest.json"), JSON.stringify(made, null, 2));
    // The list has them.
    for (const f of signatures) rmSync(join(folder, f));
    console.log(JSON.stringify(made, null, 2));
  } else fail("give key, password, check, or list with a tag and a folder");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv.slice(2));
