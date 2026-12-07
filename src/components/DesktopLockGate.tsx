import React, { useEffect, useState, useRef, useCallback } from 'react';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import NurLogo from './NurLogo';
import { KeyIcon } from './Icons';

interface DesktopStatus {
  unlocked: boolean;
  deviceId: string;
  pcName: string;
  activatedAt: string | null;
}

interface OwnerDevice {
  deviceId: string;
  pcName: string;
  note?: string;
  unlocked: boolean;
  online?: boolean;
  updatedAt?: string;
}

declare global {
  interface Window {
    electronDesktop?: {
      isDesktop: boolean;
      getStatus: () => Promise<DesktopStatus>;
      activateWithKey: (key: string) => Promise<{ success: boolean; error?: string; status?: DesktopStatus }>;
      revokeLocal: () => Promise<DesktopStatus>;
      verifyOwnerPin: (pin: string) => Promise<{ success: boolean }>;
      lockOwnerSession: () => Promise<{ success: boolean }>;
      changeOwnerPin: (currentPin: string, newPin: string) => Promise<{ success: boolean; error?: string; newHash?: string }>;
      syncOwnerPinHash: (pinHash: string) => Promise<{ success: boolean }>;
      getOwnerPinHash: () => Promise<string | null>;
      generateKeyForDevice: (
        deviceId: string,
        pcName?: string,
        note?: string,
        unlocked?: boolean
      ) => Promise<{ success: boolean; key?: string; devices?: OwnerDevice[]; error?: string }>;
      getOwnerDevices: () => Promise<OwnerDevice[]>;
      setOwnerDeviceState: (entry: OwnerDevice) => Promise<{ success: boolean; devices?: OwnerDevice[] }>;
      removeOwnerDevice: (deviceId: string) => Promise<{ success: boolean; devices?: OwnerDevice[] }>;
    };
  }
}

export default function DesktopLockGate({ children }: { children: React.ReactNode }) {
  const api = typeof window !== 'undefined' ? window.electronDesktop : undefined;

  // Veb va Android APK uchun umuman ta'sir qilmaydi
  if (!api?.isDesktop) {
    return <>{children}</>;
  }

  return <DesktopGateInner api={api}>{children}</DesktopGateInner>;
}

function DesktopGateInner({
  api,
  children,
}: {
  api: NonNullable<Window['electronDesktop']>;
  children: React.ReactNode;
}) {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [lockMsg, setLockMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  // Ega paneli holatlari (maxfiy kod hech qayerda ko'rsatilmaydi)
  const [showPinPrompt, setShowPinPrompt] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [ownerOpen, setOwnerOpen] = useState(false);

  // Ega paneli ichidagi boshqaruv
  const [targetDeviceInput, setTargetDeviceInput] = useState('');
  const [targetNoteInput, setTargetNoteInput] = useState('');
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [ownerMsg, setOwnerMsg] = useState<string | null>(null);

  const [savedDevices, setSavedDevices] = useState<OwnerDevice[]>([]);
  const [onlineDevices, setOnlineDevices] = useState<OwnerDevice[]>([]);

  // Ega kodini almashtirish
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinChangeMsg, setPinChangeMsg] = useState<string | null>(null);

  const logoClicksRef = useRef(0);
  const logoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const channelRef = useRef<any>(null);
  const statusRef = useRef<DesktopStatus | null>(null);
  statusRef.current = status;

  const refreshStatus = useCallback(async () => {
    const st = await api.getStatus();
    setStatus(st);
    return st;
  }, [api]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  // Ctrl+Shift+E klaviatura tugmasi orqali Ega kirish oynasini ochish
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && (e.key === 'E' || e.key === 'e')) {
        e.preventDefault();
        setPinInput('');
        setPinError(null);
        setShowPinPrompt(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Supabase Realtime orqali boshqa kompyuterlarga ulanish va masofadan ochish/bloklash
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || !status?.deviceId) return;

    const ch = supabase.channel('nur_desktop_sync_v1', {
      config: {
        broadcast: { self: false },
        presence: { key: status.deviceId },
      },
    });
    channelRef.current = ch;

    ch.on('broadcast', { event: 'remote_unlock' }, async ({ payload }: any) => {
      if (!payload || payload.deviceId !== statusRef.current?.deviceId) return;
      if (payload.key) {
        const res = await api.activateWithKey(payload.key);
        if (res.success && res.status) {
          setStatus(res.status);
          setLockMsg(null);
        }
      }
    });

    ch.on('broadcast', { event: 'remote_revoke' }, async ({ payload }: any) => {
      if (!payload || payload.deviceId !== statusRef.current?.deviceId) return;
      const st = await api.revokeLocal();
      setStatus(st);
      setLockMsg('Ega tomonidan ushbu kompyuter qulflandi.');
    });

    ch.on('broadcast', { event: 'owner_pin_hash' }, async ({ payload }: any) => {
      if (payload?.pinHash) {
        await api.syncOwnerPinHash(payload.pinHash);
      }
    });

    ch.on('presence', { event: 'sync' }, () => {
      try {
        const pState = ch.presenceState();
        const list = Object.values(pState)
          .flat()
          .filter((p: any) => p && p.deviceId)
          .map((p: any) => ({
            deviceId: p.deviceId,
            pcName: p.pcName || 'Kompyuter',
            unlocked: Boolean(p.unlocked),
            online: true,
          }));
        setOnlineDevices(list);
      } catch {}
    });

    ch.subscribe(async (subStatus: string) => {
      if (subStatus === 'SUBSCRIBED') {
        try {
          await ch.track({
            deviceId: status.deviceId,
            pcName: status.pcName,
            unlocked: status.unlocked,
            lastSeen: Date.now(),
          });
        } catch {}
      }
    });

    return () => {
      try {
        ch.untrack();
        ch.unsubscribe();
        supabase.removeChannel(ch);
      } catch {}
      channelRef.current = null;
    };
  }, [api, status?.deviceId, status?.pcName, status?.unlocked]);

  const handleActivateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) return;
    const res = await api.activateWithKey(keyInput.trim());
    if (res.success && res.status) {
      setStatus(res.status);
      setKeyInput('');
      setLockMsg(null);
    } else {
      setLockMsg(res.error || 'Kod noto‘g‘ri');
    }
  };

  const handleLogoSecretTap = () => {
    logoClicksRef.current += 1;
    if (logoTimerRef.current) clearTimeout(logoTimerRef.current);
    if (logoClicksRef.current >= 5) {
      logoClicksRef.current = 0;
      setPinInput('');
      setPinError(null);
      setShowPinPrompt(true);
      return;
    }
    logoTimerRef.current = setTimeout(() => {
      logoClicksRef.current = 0;
    }, 1500);
  };

  const handleOwnerPinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.verifyOwnerPin(pinInput);
    if (res.success) {
      setShowPinPrompt(false);
      setPinInput('');
      setPinError(null);
      const list = await api.getOwnerDevices();
      setSavedDevices(list);
      setOwnerOpen(true);
    } else {
      setPinError('Kod noto‘g‘ri');
    }
  };

  const closeOwnerPanel = async () => {
    await api.lockOwnerSession();
    setOwnerOpen(false);
    setOwnerMsg(null);
    setPinChangeMsg(null);
    setGeneratedKey(null);
  };

  const handleGenerateForTarget = async (
    targetId: string,
    pcName?: string,
    note?: string,
    sendRemote: boolean = true
  ) => {
    const cleanId = targetId.trim().toUpperCase();
    const res = await api.generateKeyForDevice(cleanId, pcName || 'Kompyuter', note || '', true);
    if (!res.success || !res.key) {
      setOwnerMsg(res.error || 'Kod yaratishda xatolik');
      return;
    }
    setGeneratedKey(res.key);
    if (res.devices) setSavedDevices(res.devices);
    setOwnerMsg(`Kod tayyor: ${cleanId}`);

    // Agar o'zimizning kompyuter bo'lsa darhol ochamiz
    if (cleanId === status?.deviceId) {
      const act = await api.activateWithKey(res.key);
      if (act.success && act.status) setStatus(act.status);
    }

    // Boshqa onlayn kompyuterga ham darhol yuborish
    if (sendRemote && channelRef.current) {
      try {
        await channelRef.current.send({
          type: 'broadcast',
          event: 'remote_unlock',
          payload: { deviceId: cleanId, key: res.key },
        });
      } catch {}
    }
  };

  const handleRevokeDevice = async (targetId: string, pcName?: string) => {
    const cleanId = targetId.trim().toUpperCase();
    const res = await api.setOwnerDeviceState({
      deviceId: cleanId,
      pcName: pcName || 'Kompyuter',
      unlocked: false,
    });
    if (res.devices) setSavedDevices(res.devices);

    if (cleanId === status?.deviceId) {
      const st = await api.revokeLocal();
      setStatus(st);
    }

    if (channelRef.current) {
      try {
        await channelRef.current.send({
          type: 'broadcast',
          event: 'remote_revoke',
          payload: { deviceId: cleanId },
        });
      } catch {}
    }
    setOwnerMsg(`${cleanId} qulflandi.`);
  };

  const handleChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPin !== confirmPin) {
      setPinChangeMsg('Yangi kodlar mos kelmadi');
      return;
    }
    const res = await api.changeOwnerPin(oldPin, newPin);
    if (res.success) {
      setOldPin('');
      setNewPin('');
      setConfirmPin('');
      setPinChangeMsg('Ega kodi muvaffaqiyatli almashtirildi!');
      if (res.newHash && channelRef.current) {
        try {
          await channelRef.current.send({
            type: 'broadcast',
            event: 'owner_pin_hash',
            payload: { pinHash: res.newHash },
          });
        } catch {}
      }
    } else {
      setPinChangeMsg(res.error || 'Xatolik');
    }
  };

  // Barcha kompyuterlarni (onlayn + saqlangan) birlashtirish
  const mergedDevices: OwnerDevice[] = (() => {
    const map = new Map<string, OwnerDevice>();
    savedDevices.forEach((d) => map.set(d.deviceId, { ...d, online: false }));
    onlineDevices.forEach((d) => {
      const prev = map.get(d.deviceId);
      map.set(d.deviceId, { ...prev, ...d, online: true });
    });
    return Array.from(map.values());
  })();

  if (!status) {
    return null;
  }

  return (
    <>
      {status.unlocked ? (
        children
      ) : (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#f3efe8] select-none">
          <div
            className="fixed inset-0 bg-cover bg-center"
            style={{ backgroundImage: "url('/desktop-bg-light.jpg')" }}
          />
          <div className="fixed inset-0 bg-gradient-to-b from-white/30 via-white/15 to-stone-900/20" />

          <div className="relative z-10 w-full max-w-md rounded-3xl nur-glass-modal p-6 sm:p-8 text-stone-900 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <div
                onClick={handleLogoSecretTap}
                className="flex items-center gap-3 cursor-default"
              >
                <NurLogo size={42} showGlow={false} />
                <div>
                  <h1 className="font-display text-lg font-extrabold text-stone-900 leading-tight">
                    Nur Shaxmat 100
                  </h1>
                  <p className="text-xs text-stone-500">Kompyuter dasturi</p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setPinInput('');
                  setPinError(null);
                  setShowPinPrompt(true);
                }}
                className="w-9 h-9 rounded-xl bg-black/[0.04] hover:bg-black/[0.08] text-stone-500 hover:text-stone-900 flex items-center justify-center transition-colors cursor-pointer"
                title="Ega paneli"
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </button>
            </div>

            <div className="p-4 rounded-2xl bg-white/75 border border-black/[0.08] space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                Ushbu kompyuter kodi (Qurilma ID)
              </div>
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono text-base font-black text-stone-900 tracking-wider select-all">
                  {status.deviceId}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(status.deviceId);
                    setCopiedId(true);
                    setTimeout(() => setCopiedId(false), 1800);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-black/[0.06] hover:bg-black/10 text-xs font-bold text-stone-800 cursor-pointer"
                >
                  {copiedId ? 'Nusxalandi' : 'Nusxalash'}
                </button>
              </div>
              <p className="text-[11px] text-stone-500">
                Dasturni ochish uchun Qurilma ID ni loyiha egasiga yuboring.
              </p>
            </div>

            <form onSubmit={handleActivateSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-stone-700 mb-1.5">
                  Faollashtirish kodi
                </label>
                <div className="relative">
                  <KeyIcon size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400" />
                  <input
                    type="text"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    placeholder="NURLIC-XXXX-XXXX-XXXX-XXXX"
                    className="w-full pl-10 pr-3.5 py-3 rounded-xl bg-white/85 border border-black/15 font-mono text-xs font-bold text-stone-900 placeholder-stone-400 focus:outline-none focus:border-[#5b992e]"
                  />
                </div>
              </div>

              {lockMsg && (
                <p className="text-xs font-semibold text-red-600">{lockMsg}</p>
              )}

              <button
                type="submit"
                className="w-full py-3.5 rounded-xl bg-[#5b992e] hover:bg-[#4f8726] text-white font-display font-bold text-sm shadow-md transition-all cursor-pointer"
              >
                Dasturni ochish
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Ega Paneliga kirish uchun maxfiy kod oynasi (hech qanday shama/hint yo'q) */}
      {showPinPrompt && (
        <div className="fixed inset-0 z-[70] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleOwnerPinSubmit}
            className="w-full max-w-xs rounded-2xl nur-glass-modal p-5 text-stone-900 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-base">Ega kirishi</h3>
              <button
                type="button"
                onClick={() => setShowPinPrompt(false)}
                className="w-7 h-7 rounded-lg bg-black/[0.06] hover:bg-black/10 text-xs font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>
            <input
              type="password"
              autoFocus
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="••••••"
              className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/15 text-center font-mono text-base tracking-[0.35em] focus:outline-none focus:border-[#5b992e]"
            />
            {pinError && <p className="text-xs font-semibold text-red-600 text-center">{pinError}</p>}
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-[#5b992e] hover:bg-[#4f8726] text-white font-bold text-sm cursor-pointer"
            >
              Kirish
            </button>
          </form>
        </div>
      )}

      {/* EGA PANELI */}
      {ownerOpen && (
        <div className="fixed inset-0 z-[80] bg-black/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-5">
          <div className="w-full max-w-2xl max-h-[92dvh] overflow-y-auto rounded-3xl nur-glass-modal p-5 sm:p-6 text-stone-900 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-black/10 pb-3">
              <div>
                <h2 className="font-display text-lg font-extrabold text-stone-900">Ega Paneli</h2>
                <p className="text-xs text-stone-500">Qurilmalar litsenziyasi va masofaviy boshqaruv</p>
              </div>
              <button
                type="button"
                onClick={closeOwnerPanel}
                className="px-3 py-1.5 rounded-xl bg-black/[0.07] hover:bg-black/15 text-xs font-bold cursor-pointer"
              >
                Yopish
              </button>
            </div>

            {ownerMsg && (
              <div className="px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-600/25 text-xs font-bold text-emerald-800">
                {ownerMsg}
              </div>
            )}

            {/* 1. Joriy kompyuter */}
            <div className="p-4 rounded-2xl bg-white/75 border border-black/[0.08] flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-stone-500">Shu kompyuter ({status.pcName})</div>
                <div className="font-mono text-sm font-black text-stone-900">{status.deviceId}</div>
              </div>
              <div className="flex items-center gap-2">
                {!status.unlocked ? (
                  <button
                    type="button"
                    onClick={() => handleGenerateForTarget(status.deviceId, status.pcName, 'Ega kompyuteri', false)}
                    className="px-4 py-2 rounded-xl bg-[#5b992e] hover:bg-[#4f8726] text-white text-xs font-bold cursor-pointer"
                  >
                    Shu kompyuterni ochish
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleRevokeDevice(status.deviceId, status.pcName)}
                    className="px-4 py-2 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-700 text-xs font-bold cursor-pointer"
                  >
                    Qulflash
                  </button>
                )}
              </div>
            </div>

            {/* 2. Boshqa kompyuter uchun kod yaratish */}
            <div className="p-4 rounded-2xl bg-white/75 border border-black/[0.08] space-y-3">
              <div className="text-xs font-extrabold uppercase tracking-wider text-stone-700">
                Boshqa kompyuterga kod berish
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={targetDeviceInput}
                  onChange={(e) => setTargetDeviceInput(e.target.value)}
                  placeholder="NUR-XXXX-XXXX-XXXX"
                  className="px-3 py-2 rounded-xl bg-white border border-black/15 font-mono text-xs font-bold"
                />
                <input
                  type="text"
                  value={targetNoteInput}
                  onChange={(e) => setTargetNoteInput(e.target.value)}
                  placeholder="Egasi / izoh (ixtiyoriy)"
                  className="px-3 py-2 rounded-xl bg-white border border-black/15 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={() => handleGenerateForTarget(targetDeviceInput, targetNoteInput || 'Mijoz kompyuteri', targetNoteInput, true)}
                className="px-4 py-2.5 rounded-xl bg-[#5b992e] hover:bg-[#4f8726] text-white text-xs font-bold cursor-pointer"
              >
                Kod yaratish va yuborish
              </button>

              {generatedKey && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2">
                  <code className="font-mono text-xs font-black text-emerald-900 select-all">
                    {generatedKey}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(generatedKey);
                      setCopiedKey(true);
                      setTimeout(() => setCopiedKey(false), 1800);
                    }}
                    className="px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold cursor-pointer"
                  >
                    {copiedKey ? 'Nusxalandi' : 'Nusxalash'}
                  </button>
                </div>
              )}
            </div>

            {/* 3. Barcha kompyuterlar (Onlayn va saqlangan) */}
            <div className="p-4 rounded-2xl bg-white/75 border border-black/[0.08] space-y-2.5">
              <div className="text-xs font-extrabold uppercase tracking-wider text-stone-700">
                Barcha kompyuterlar ({mergedDevices.length})
              </div>
              {mergedDevices.length === 0 ? (
                <p className="text-xs text-stone-500">Hozircha ulangan boshqa kompyuterlar yo‘q.</p>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {mergedDevices.map((d) => (
                    <div
                      key={d.deviceId}
                      className="p-2.5 rounded-xl bg-white border border-black/[0.08] flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-2 h-2 rounded-full ${d.online ? 'bg-emerald-500' : 'bg-stone-300'}`}
                          />
                          <span className="text-xs font-bold text-stone-900">{d.pcName}</span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                              d.unlocked ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {d.unlocked ? 'Ochiq' : 'Qulflangan'}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-stone-500">{d.deviceId}</div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleGenerateForTarget(d.deviceId, d.pcName, d.note, true)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#5b992e] text-white text-[11px] font-bold cursor-pointer"
                        >
                          Ochish
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRevokeDevice(d.deviceId, d.pcName)}
                          className="px-2.5 py-1.5 rounded-lg bg-red-500/15 text-red-700 text-[11px] font-bold cursor-pointer"
                        >
                          Bloklash
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 4. Ega kodini almashtirish */}
            <form onSubmit={handleChangePin} className="p-4 rounded-2xl bg-white/75 border border-black/[0.08] space-y-2.5">
              <div className="text-xs font-extrabold uppercase tracking-wider text-stone-700">
                Ega kodini almashtirish
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="password"
                  value={oldPin}
                  onChange={(e) => setOldPin(e.target.value)}
                  placeholder="Hozirgi kod"
                  className="px-3 py-2 rounded-xl bg-white border border-black/15 text-xs"
                />
                <input
                  type="password"
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value)}
                  placeholder="Yangi kod"
                  className="px-3 py-2 rounded-xl bg-white border border-black/15 text-xs"
                />
                <input
                  type="password"
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value)}
                  placeholder="Tasdiqlash"
                  className="px-3 py-2 rounded-xl bg-white border border-black/15 text-xs"
                />
              </div>
              {pinChangeMsg && <p className="text-xs font-bold text-stone-700">{pinChangeMsg}</p>}
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold cursor-pointer"
              >
                Kodni saqlash
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
