// Browser preview (dev only): fakes the Tauri backend so the UI runs in a
// normal browser. Generate a payload with
//   cargo run --release --example inspect -- model.step --out dev-payloads/model.stpv
// then open http://localhost:1420/?payload=/dev-payloads/model.stpv
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

export function installDevMock() {
  mockWindows("main");
  let pending = new URLSearchParams(location.search).get("payload");
  mockIPC(
    async (cmd, args) => {
      switch (cmd) {
        case "take_pending_file": {
          const p = pending;
          pending = null;
          return p;
        }
        case "open_step": {
          const { path } = args as { path: string };
          const res = await fetch(path);
          if (!res.ok) throw new Error(`Could not fetch payload ${path}: HTTP ${res.status}`);
          return res.arrayBuffer();
        }
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
  console.info("[stepview] running with mocked Tauri IPC (browser preview)");
}
