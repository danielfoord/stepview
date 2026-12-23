/** Texts are written with the keys of a Mac; elsewhere "⇧⌘S" becomes "Ctrl+Shift+S". */
export function shortcutText(text: string, mac: boolean): string {
  if (mac) return text;
  return text.replace(/([⇧⌘⌃]+)([A-Z0-9])/g, (_, keys: string, key: string) =>
    [/[⌘⌃]/.test(keys) && "Ctrl", keys.includes("⇧") && "Shift", key].filter(Boolean).join("+"),
  );
}
