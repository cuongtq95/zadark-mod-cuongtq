const { ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', () => {
  const send = action => ipcRenderer.send('cuongtq-compact-popup', action);
  for (const action of ['open', 'close']) {
    document.getElementById(`popup-${action}`)?.addEventListener('click', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      send(action);
    });
  }
  document.body.addEventListener('pointerenter', () => send('pause'));
  document.body.addEventListener('pointerleave', () => send('resume'));
}, { once: true });
