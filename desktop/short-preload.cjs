const { contextBridge, ipcRenderer } = require('electron');
const listen = channel => listener => {
  ipcRenderer.on(channel, (_, value) => listener(value));
};
const command = (action, value) => ipcRenderer.invoke('short:action', action, value);
contextBridge.exposeInMainWorld('yytvPlayer', {
  command, onTarget: listen('yytv:player-target'), onPlay: listen('short:play'),
  onStop: listen('short:stop'), onMini: listen('short:mini'),
  comments: options => command('comments', options),
});
