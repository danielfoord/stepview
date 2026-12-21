// Entry point. In a plain browser during `npm run dev` (no Tauri backend) the
// IPC layer is mocked so the UI can be previewed with pre-packed payloads; see
// devmock.ts. Production builds drop this branch entirely.
if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  const { installDevMock } = await import("./devmock");
  installDevMock();
}
await import("./main");

export {};
