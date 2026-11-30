(() => {
  const view = new URLSearchParams(location.search).get('view') ?? '';
  document.documentElement.dataset.hgMedia = '/media/' + view;
  history.replaceState(null, '', '/');

  async function invoke(command, args = {}) {
    if (command === 'plugin:app|exit') {
      parent.postMessage('hghub:exit', 'https://libretv.localhost');
      return;
    }
    const result = await fetch('/invoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-YY-HG-View': view },
      body: JSON.stringify({ command, args }),
    });
    if (!result.ok) throw 'HGhub 请求失败，请稍后重试';
    const payload = await result.json();
    if (!payload.ok) throw String(payload.error ?? 'HGhub 请求失败');
    return payload.result;
  }
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: Object.freeze({ invoke }) });
})();
