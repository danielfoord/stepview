// Browser preview (dev only): fakes the Tauri backend so the UI runs in a
// normal browser. Generate a payload with
//   cargo run --release -p stepview-loader --example inspect -- model.step --out dev-payloads/model.stpv
// then open http://localhost:1420/?payload=/dev-payloads/model.stpv
// (repeat `payload=` to open several files in tabs, `recent=` to list recent files;
// `recent=!…` is one that no longer exists, `part=` to select parts like a link does,
// `board=` for the circuit board of the file, `jobview=` for the part that every body is in JobView).
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { MeshOptions } from "./export-mesh";

export function installDevMock() {
  mockWindows("main");
  (window as { __STEPVIEW_MOCK__?: boolean }).__STEPVIEW_MOCK__ = true;
  const query = new URLSearchParams(location.search);
  let pending = query.getAll("payload");
  const file = (path: string, exists = true) => {
    const cut = path.lastIndexOf("/");
    return { path, name: path.slice(cut + 1), folder: path.slice(0, cut), exists };
  };
  let recent = query.getAll("recent").map((p) => file(p.replace(/^!/, ""), !p.startsWith("!")));
  mockIPC(
    async (cmd, args) => {
      switch (cmd) {
        case "take_pending_files": {
          const p = pending;
          pending = [];
          return p.map((path) => ({ path, parts: query.getAll("part") }));
        }
        case "open_model": {
          const { path } = args as { path: string };
          const res = await fetch(path);
          if (!res.ok) throw new Error(`Could not fetch payload ${path}: HTTP ${res.status}`);
          recent = [file(path), ...recent.filter((f) => f.path !== path)].slice(0, 10);
          emit("recent-files", recent);
          return res.arrayBuffer();
        }
        case "board_of":
          return query.get("board");
        case "show_board":
          (window as { __board?: unknown }).__board = args;
          if (query.has("no-boardview")) throw new Error("Can't open BoardView. Is it installed?");
          return;
        case "jobview_part": {
          const name = query.get("jobview");
          return name && { project: "/work", key: name, name, state: "to make", order: [`WO-012 Print ${name}`, "waiting"] };
        }
        case "show_in_jobview":
          (window as { __part?: unknown }).__part = args;
          return;
        case "recent_files":
          return recent;
        case "clear_recent_files":
          recent = [];
          emit("recent-files", recent);
          return;
        case "export_image": {
          // Kept for tests; there is no save dialog in the browser.
          (window as { __exported?: Uint8Array }).__exported = args as unknown as Uint8Array;
          return "(browser preview).png";
        }
        case "export_pdf":
        case "print_pdf": {
          (window as { __pdf?: unknown }).__pdf = { cmd, body: args };
          return cmd === "export_pdf" ? "(browser preview).pdf" : null;
        }
        case "export_mesh": {
          const { options } = args as { options: MeshOptions };
          (window as { __exportedMesh?: unknown }).__exportedMesh = args;
          for (const done of [0, 5, 10]) {
            emit("export-progress", { stage: "meshing", done, total: 10 });
            await new Promise((r) => setTimeout(r, 300));
          }
          return { path: `(browser preview).${options.format}`, parts: options.bodies.length, triangles: 0, missing: 0 };
        }
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
  console.info("[stepview] running with mocked Tauri IPC (browser preview)");
}
