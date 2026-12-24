// The button for the theme.

import { invoke } from "@tauri-apps/api/core";
import { type Theme, THEMES, ThemeSetting, viewColors } from "../theme";
import { $ } from "./dom";
import { viewer } from "./viewer";

const THEME_ICONS: Record<Theme, string> = {
  system: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/>',
  light:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/>',
  dark: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
};
const theme = new ThemeSetting(() => viewer.setColors(viewColors()));

export function setTheme(choice: Theme) {
  theme.set(choice);
  const next = nextTheme();
  const b = $("#btn-theme");
  b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${THEME_ICONS[choice]}</svg>`;
  b.title = `Theme: ${choice}. Click for ${next}.`;
  b.setAttribute("aria-label", `Theme: ${choice}`);
  invoke("set_theme", { theme: choice });
}
const nextTheme = () => THEMES[(THEMES.indexOf(theme.choice) + 1) % THEMES.length];
$("#btn-theme").addEventListener("click", () => setTheme(nextTheme()));
setTheme(theme.choice);
