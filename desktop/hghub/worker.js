const invoke = window.__TAURI_INTERNALS__.invoke;
window.hgInvoke = async (id, command, args) => {
  let ok = false;
  let value;
  try {
    value = await invoke(command, args ?? {});
    ok = true;
  } catch (error) {
    value = String(error);
  }
  await invoke('embed_reply', { id, ok, value: value ?? null });
};
void invoke('embed_ready');
