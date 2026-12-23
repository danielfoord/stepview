// Offers a newer version of the app. The same file is in StepView and JobView; the work is in src-tauri/src/updates.rs.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type About = { version: string; able: boolean; auto: boolean };
type Found = { version: string; notes: string };

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = ""): HTMLElementTagNameMap[K] {
  const it = document.createElement(tag);
  it.textContent = text;
  it.className = className;
  return it;
}

/**
 * Looks at the start and then once a day, unless that is turned off. What it finds becomes a button in front of
 * `before`. `warning`: what a restart loses. Gives the function for "Check for Updates…".
 */
export function offerUpdates(name: string, before: Element, warning = ""): () => Promise<void> {
  if (!isTauri()) return async () => {};
  const button = make("button", "", "update");
  button.hidden = true;
  before.before(button);
  const box = make("dialog", "", "dialog updates");
  box.setAttribute("aria-labelledby", "updates-title");
  document.body.append(box);
  let found: Found | null = null;
  let installing = false;
  box.addEventListener("cancel", (event) => installing && event.preventDefault());

  async function look(asked: boolean): Promise<void> {
    found = await invoke<Found | null>("check_update", { asked });
    button.hidden = !found;
    button.textContent = found ? `Update to ${found.version}…` : "";
  }

  async function show(title: string, ...text: (HTMLElement | string)[]): Promise<void> {
    const about = await invoke<About>("about_updates");
    const heading = make("h2", title);
    heading.id = "updates-title";
    const auto = make("input");
    auto.type = "checkbox";
    auto.checked = about.auto;
    auto.addEventListener("change", () => void invoke("set_auto_update", { auto: auto.checked }));
    const label = make("label", "", "check");
    label.append(auto, " Look for updates once a day");
    const later = make("button", found ? "Later" : "Close");
    later.addEventListener("click", () => box.close());
    const actions = make("div", "", "actions dialog-actions");
    actions.append(later);
    if (found) {
      const install = make("button", "Install and Restart", "primary");
      install.addEventListener("click", () => void run(install, later));
      actions.append(install);
    }
    box.replaceChildren(heading, make("p", `You have ${name} ${about.version}.`), ...text, ...(about.able ? [label] : []), actions);
    if (!box.open) box.showModal();
  }

  async function run(install: HTMLButtonElement, later: HTMLButtonElement): Promise<void> {
    installing = install.disabled = later.disabled = true;
    install.textContent = "Downloading…";
    const stop = await listen<number | null>("update-progress", (e) => {
      install.textContent = e.payload === 100 ? "Installing…" : `Downloading… ${e.payload ?? ""}${e.payload === null ? "" : "%"}`;
    });
    try {
      await invoke("install_update");
    } catch (e) {
      installing = false;
      await offer(make("p", String(e), "note warn"));
    }
    stop();
  }

  async function offer(...more: HTMLElement[]): Promise<void> {
    const notes = make("div", found!.notes, "notes");
    await show(`${name} ${found!.version} is available`, ...(found!.notes ? [notes] : []), ...(warning ? [make("p", warning)] : []), ...more);
  }

  async function check(): Promise<void> {
    if (installing || box.open) return;
    try {
      const { able } = await invoke<About>("about_updates");
      if (!able) return await show("Updates", make("p", "This build can't update itself. Get a newer one from where you got it."));
      await look(true);
      await (found ? offer() : show(`${name} is up to date`));
    } catch (e) {
      await show("Updates", make("p", String(e), "note warn"));
    }
  }

  button.addEventListener("click", () => void (found && offer()));
  // Nobody asked, so nobody hears if it fails: offline, for one.
  const quietly = () => void (installing || box.open || look(false).catch((e) => console.info(String(e))));
  quietly();
  setInterval(quietly, 60 * 60 * 1000);
  return check;
}
