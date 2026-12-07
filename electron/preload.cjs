const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronDesktop', {
  isDesktop: true,
  getStatus: () => ipcRenderer.invoke('desktop:getStatus'),
  activateWithKey: (key) => ipcRenderer.invoke('desktop:activateWithKey', key),
  revokeLocal: () => ipcRenderer.invoke('desktop:revokeLocal'),
  verifyOwnerPin: (pin) => ipcRenderer.invoke('desktop:ownerLogin', pin),
  lockOwnerSession: () => ipcRenderer.invoke('desktop:ownerLogout'),
  changeOwnerPin: (currentPin, newPin) => ipcRenderer.invoke('desktop:ownerChangePin', currentPin, newPin),
  syncOwnerPinHash: (pinHash) => ipcRenderer.invoke('desktop:syncOwnerPinHash', pinHash),
  getOwnerPinHash: () => ipcRenderer.invoke('desktop:getOwnerPinHash'),
  generateKeyForDevice: (deviceId, pcName, note, unlocked = true) =>
    ipcRenderer.invoke('desktop:ownerGenerateKey', { deviceId, pcName, note, unlocked }),
  getOwnerDevices: () => ipcRenderer.invoke('desktop:ownerGetDevices'),
  setOwnerDeviceState: (deviceEntry) => ipcRenderer.invoke('desktop:ownerSetDeviceState', deviceEntry),
  removeOwnerDevice: (deviceId) => ipcRenderer.invoke('desktop:ownerRemoveDevice', deviceId),
});
