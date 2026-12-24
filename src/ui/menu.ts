// The menu bar.

import { listen } from "@tauri-apps/api/event";
import { isTheme } from "../theme";
import { offerUpdates } from "../updates";
import { $, dialogOpen } from "./dom";
import { showExport } from "./export-image";
import { showMeshExport } from "./export-mesh";
import { files } from "./files";
import { chooseFiles, reload } from "./load";
import { showPrint } from "./print";
import { focusSearch } from "./search";
import { closeTab } from "./tabs";
import { setTheme } from "./theme";

// Windows and Linux have no menu bar: there it is only offered.
const checkForUpdates = offerUpdates("StepView", $("#btn-ortho"), "Installing closes your open tabs.");

listen<string>("menu", ({ payload }) => {
  const choice = payload.replace("theme-", "");
  if (isTheme(choice)) setTheme(choice);
  if (dialogOpen()) return;
  if (payload === "updates") void checkForUpdates();
  else if (payload === "open") chooseFiles();
  else if (payload === "export-image") showExport();
  else if (payload === "export-mesh") showMeshExport();
  else if (payload === "print") showPrint();
  else if (payload === "find") focusSearch();
  else if (payload === "reload" && files.active) reload(files.active, false);
  else if (payload === "close-tab" && files.active) closeTab(files.active);
});
