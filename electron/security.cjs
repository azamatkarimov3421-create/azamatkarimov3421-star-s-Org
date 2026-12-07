const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

// Salted SHA-256 digest (never store raw PIN in source)
const DEFAULT_OWNER_PIN_HASH = '981f4dfab7ce9ac109bb09038ca347a04526d152cc3e34eeaca97ffe66adb450';
const OWNER_PIN_SALT = 'NUR_OWNER_SALT_2026::';
const LICENSE_HMAC_SECRET = 'NUR_CHESS_100_DESK_SIGN_V1_KEY_9F8E7D';

function readWindowsMachineGuid() {
  if (process.platform === 'win32') {
    try {
      const out = execSync(
        'reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid',
        { encoding: 'utf8', windowsHide: true, timeout: 2500 }
      );
      const match = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
      if (match && match[1]) return match[1].trim();
    } catch {}
  }
  return `${os.hostname()}::${os.platform()}::${os.arch()}`;
}

let cachedHwid = null;
function getHardwareId() {
  if (cachedHwid) return cachedHwid;
  const machineGuid = readWindowsMachineGuid();
  const cpuModel = (os.cpus()[0]?.model || 'cpu').trim();
  const raw = `${machineGuid}|${cpuModel}|${os.arch()}|${os.totalmem()}`;
  const digest = crypto.createHash('sha256').update(raw).digest('hex').toUpperCase();
  cachedHwid = `NUR-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}`;
  return cachedHwid;
}

function normalizeDeviceId(deviceId) {
  return String(deviceId || '').trim().toUpperCase();
}

function generateActivationKey(deviceId) {
  const cleanId = normalizeDeviceId(deviceId);
  if (!/^NUR-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/.test(cleanId)) {
    throw new Error('Noto‘g‘ri Qurilma ID formati');
  }
  const sig = crypto
    .createHmac('sha256', LICENSE_HMAC_SECRET)
    .update(`UNLOCK::${cleanId}`)
    .digest('hex')
    .toUpperCase();
  return `NURLIC-${sig.slice(0, 4)}-${sig.slice(4, 8)}-${sig.slice(8, 12)}-${sig.slice(12, 16)}`;
}

function verifyActivationKey(deviceId, inputKey) {
  try {
    const expected = generateActivationKey(deviceId);
    const actual = String(inputKey || '').trim().toUpperCase();
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
  } catch {
    return false;
  }
}

function signRecord(payloadObj) {
  const json = JSON.stringify(payloadObj);
  const sig = crypto.createHmac('sha256', LICENSE_HMAC_SECRET).update(json).digest('hex');
  return JSON.stringify({ payload: payloadObj, sig });
}

function verifyRecord(rawStr) {
  try {
    const parsed = JSON.parse(rawStr);
    if (!parsed || !parsed.payload || !parsed.sig) return null;
    const expectedSig = crypto
      .createHmac('sha256', LICENSE_HMAC_SECRET)
      .update(JSON.stringify(parsed.payload))
      .digest('hex');
    if (parsed.sig.length !== expectedSig.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(parsed.sig), Buffer.from(expectedSig))) return null;
    return parsed.payload;
  } catch {
    return null;
  }
}

function getLicensePath(userDataDir) {
  return path.join(userDataDir, 'license.dat');
}

function getOwnerAuthPath(userDataDir) {
  return path.join(userDataDir, 'owner_auth.dat');
}

function getOwnerDevicesPath(userDataDir) {
  return path.join(userDataDir, 'owner_devices.dat');
}

function getLicenseStatus(userDataDir) {
  const deviceId = getHardwareId();
  const pcName = os.hostname() || 'Windows PC';
  try {
    const fp = getLicensePath(userDataDir);
    if (!fs.existsSync(fp)) {
      return { unlocked: false, deviceId, pcName, activatedAt: null };
    }
    const payload = verifyRecord(fs.readFileSync(fp, 'utf8'));
    if (
      payload &&
      payload.deviceId === deviceId &&
      verifyActivationKey(deviceId, payload.key)
    ) {
      return {
        unlocked: true,
        deviceId,
        pcName,
        activatedAt: payload.activatedAt || null,
      };
    }
  } catch {}
  return { unlocked: false, deviceId, pcName, activatedAt: null };
}

function activateWithKey(userDataDir, inputKey) {
  const deviceId = getHardwareId();
  if (!verifyActivationKey(deviceId, inputKey)) {
    return { success: false, error: 'Kalit ushbu kompyuter uchun mos emas' };
  }
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    const record = signRecord({
      deviceId,
      key: String(inputKey).trim().toUpperCase(),
      activatedAt: new Date().toISOString(),
    });
    fs.writeFileSync(getLicensePath(userDataDir), record, 'utf8');
    return { success: true, status: getLicenseStatus(userDataDir) };
  } catch (err) {
    return { success: false, error: err?.message || 'Saqlashda xatolik' };
  }
}

function revokeLocalLicense(userDataDir) {
  try {
    const fp = getLicensePath(userDataDir);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch {}
  return getLicenseStatus(userDataDir);
}

function hashOwnerPin(pin) {
  return crypto
    .createHash('sha256')
    .update(`${OWNER_PIN_SALT}${String(pin || '').trim()}`)
    .digest('hex');
}

function getStoredOwnerPinHash(userDataDir) {
  try {
    const fp = getOwnerAuthPath(userDataDir);
    if (fs.existsSync(fp)) {
      const payload = verifyRecord(fs.readFileSync(fp, 'utf8'));
      if (payload && typeof payload.pinHash === 'string' && payload.pinHash.length === 64) {
        return payload.pinHash;
      }
    }
  } catch {}
  return DEFAULT_OWNER_PIN_HASH;
}

function verifyOwnerPin(userDataDir, pin) {
  const expected = getStoredOwnerPinHash(userDataDir);
  const actual = hashOwnerPin(pin);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

function setOwnerPinHash(userDataDir, pinHash) {
  if (!pinHash || pinHash.length !== 64) return false;
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    const record = signRecord({
      pinHash,
      updatedAt: new Date().toISOString(),
    });
    fs.writeFileSync(getOwnerAuthPath(userDataDir), record, 'utf8');
    return true;
  } catch {
    return false;
  }
}

function changeOwnerPin(userDataDir, currentPin, newPin) {
  if (!verifyOwnerPin(userDataDir, currentPin)) {
    return { success: false, error: 'Joriy ega kodi noto‘g‘ri' };
  }
  const cleanNew = String(newPin || '').trim();
  if (cleanNew.length < 4 || cleanNew.length > 32) {
    return { success: false, error: 'Yangi kod kamida 4 ta belgidan iborat bo‘lishi kerak' };
  }
  const newHash = hashOwnerPin(cleanNew);
  if (!setOwnerPinHash(userDataDir, newHash)) {
    return { success: false, error: 'Kodni saqlashda xatolik' };
  }
  return { success: true, newHash };
}

function getOwnerDevices(userDataDir) {
  try {
    const fp = getOwnerDevicesPath(userDataDir);
    if (!fs.existsSync(fp)) return [];
    const payload = verifyRecord(fs.readFileSync(fp, 'utf8'));
    return Array.isArray(payload?.devices) ? payload.devices : [];
  } catch {
    return [];
  }
}

function upsertOwnerDevice(userDataDir, deviceEntry) {
  const list = getOwnerDevices(userDataDir);
  const cleanId = normalizeDeviceId(deviceEntry.deviceId);
  if (!cleanId) return list;
  const idx = list.findIndex((d) => d.deviceId === cleanId);
  const nextEntry = {
    deviceId: cleanId,
    pcName: deviceEntry.pcName || 'Kompyuter',
    note: deviceEntry.note || '',
    unlocked: Boolean(deviceEntry.unlocked),
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) list[idx] = { ...list[idx], ...nextEntry };
  else list.unshift(nextEntry);
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(getOwnerDevicesPath(userDataDir), signRecord({ devices: list.slice(0, 100) }), 'utf8');
  } catch {}
  return list;
}

function removeOwnerDevice(userDataDir, deviceId) {
  const cleanId = normalizeDeviceId(deviceId);
  const next = getOwnerDevices(userDataDir).filter((d) => d.deviceId !== cleanId);
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(getOwnerDevicesPath(userDataDir), signRecord({ devices: next }), 'utf8');
  } catch {}
  return next;
}

module.exports = {
  getHardwareId,
  generateActivationKey,
  verifyActivationKey,
  getLicenseStatus,
  activateWithKey,
  revokeLocalLicense,
  verifyOwnerPin,
  changeOwnerPin,
  setOwnerPinHash,
  getStoredOwnerPinHash,
  getOwnerDevices,
  upsertOwnerDevice,
  removeOwnerDevice,
};
