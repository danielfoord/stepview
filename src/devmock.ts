// Browser preview (dev only): fakes the Tauri backend so the UI runs in a
// normal browser. Generate a payload with
//   cargo run --release --example inspect -- model.step --out dev-payloads/model.stpv
// then open http://localhost:1420/?payload=/dev-payloads/model.stpv
// (repeat `payload=` to open several files in tabs).
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

export function installDevMock() {
  mockWindows("main");
  (window as { __STEPVIEW_MOCK__?: boolean }).__STEPVIEW_MOCK__ = true;
  let pending = new URLSearchParams(location.search).getAll("payload");
  mockIPC(
    async (cmd, args) => {
      switch (cmd) {
        case "take_pending_files": {
          const p = pending;
          pending = [];
          return p;
        }
        case "open_model": {
          const { path } = args as { path: string };
          const res = await fetch(path);
          if (!res.ok) throw new Error(`Could not fetch payload ${path}: HTTP ${res.status}`);
          return res.arrayBuffer();
        }
        case "export_image": {
          // Kept for tests; there is no save dialog in the browser.
          (window as { __exported?: Uint8Array }).__exported = args as unknown as Uint8Array;
          return "(browser preview).png";
        }
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
  console.info("[stepview] running with mocked Tauri IPC (browser preview)");
}
