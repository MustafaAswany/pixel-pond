'use strict';
/*
 * Puts a window behind the desktop icons on Windows (the "WorkerW" trick
 * used by live-wallpaper apps), and reads the mouse while it sits there.
 *
 * Two desktop layouts exist:
 *  - Windows 10 / 11 before 24H2: after message 0x052C, Explorer creates a
 *    top-level WorkerW behind the icons; the window becomes its child.
 *  - Windows 11 24H2+: the WorkerW is a child of Progman; the window becomes
 *    a child of Progman, placed just under SHELLDLL_DefView (the icons).
 */

let k = null;
let U = null; // false = unavailable
let attached = null;
let wasDown = false;

function load() {
  if (U !== null) return U;
  U = false;
  if (process.platform !== 'win32') return U;
  try {
    k = require('koffi');
    const u = k.load('user32.dll');
    k.proto('int __stdcall PondEnumProc(intptr_t hwnd, intptr_t lparam)');
    k.struct('PondPOINT', { x: 'int32_t', y: 'int32_t' });
    U = {
      FindWindowW: u.func('intptr_t __stdcall FindWindowW(const char16_t *cls, const char16_t *name)'),
      FindWindowExW: u.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, const char16_t *cls, const char16_t *name)'),
      SendMessageTimeoutW: u.func('intptr_t __stdcall SendMessageTimeoutW(intptr_t hwnd, uint32_t msg, uintptr_t w, intptr_t l, uint32_t flags, uint32_t timeout, void *result)'),
      EnumWindows: u.func('int __stdcall EnumWindows(PondEnumProc *cb, intptr_t lparam)'),
      SetParent: u.func('intptr_t __stdcall SetParent(intptr_t child, intptr_t parent)'),
      GetAncestor: u.func('intptr_t __stdcall GetAncestor(intptr_t hwnd, uint32_t flags)'),
      IsWindow: u.func('int __stdcall IsWindow(intptr_t hwnd)'),
      SetWindowPos: u.func('int __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
      ShowWindow: u.func('int __stdcall ShowWindow(intptr_t hwnd, int cmd)'),
      GetCursorPos: u.func('int __stdcall GetCursorPos(_Out_ PondPOINT *p)'),
      WindowFromPoint: u.func('intptr_t __stdcall WindowFromPoint(PondPOINT p)'),
      GetClassNameW: u.func('int __stdcall GetClassNameW(intptr_t hwnd, _Out_ uint8_t *buf, int max)'),
      GetAsyncKeyState: u.func('int16_t __stdcall GetAsyncKeyState(int key)'),
      SPIGet: u.func('SystemParametersInfoW', 'int', ['uint32_t', 'uint32_t', '_Out_ uint8_t *', 'uint32_t']),
      SPISet: u.func('SystemParametersInfoW', 'int', ['uint32_t', 'uint32_t', 'const char16_t *', 'uint32_t'])
    };
  } catch (e) {
    U = false;
    lastError = String(e && e.message || e);
  }
  return U;
}
let lastError = '';

function available() { return !!load(); }

function hwndOf(buf) {
  return Number(buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0)));
}

function className(h) {
  if (!h) return '';
  const buf = Buffer.alloc(512);
  const n = U.GetClassNameW(h, buf, 256);
  return n > 0 ? buf.toString('utf16le', 0, n * 2) : '';
}

function findHost() {
  const progman = U.FindWindowW('Progman', null);
  if (!progman) return null;
  // ask Explorer to create the WorkerW that sits behind the icons
  U.SendMessageTimeoutW(progman, 0x052C, 0xD, 0x1, 0, 1000, null);
  U.SendMessageTimeoutW(progman, 0x052C, 0, 0, 0, 1000, null);

  // Windows 11 24H2+: WorkerW lives inside Progman
  const inner = U.FindWindowExW(progman, 0, 'WorkerW', null);
  if (inner) {
    const defview = U.FindWindowExW(progman, 0, 'SHELLDLL_DefView', null);
    return { parent: progman, after: defview || 0, layout: '24H2' };
  }
  // older layout: the WorkerW right after the one that holds the icons
  let worker = 0;
  U.EnumWindows((h) => {
    if (U.FindWindowExW(h, 0, 'SHELLDLL_DefView', null)) {
      worker = U.FindWindowExW(0, h, 'WorkerW', null);
    }
    return 1;
  }, 0);
  if (worker) return { parent: worker, after: 0, layout: 'classic' };

  const defview = U.FindWindowExW(progman, 0, 'SHELLDLL_DefView', null);
  if (defview) return { parent: progman, after: defview, layout: 'progman' };
  return null;
}

/** rect is in physical pixels, relative to the virtual-screen origin. */
function attach(handleBuf, rect) {
  if (!load()) return { ok: false, why: lastError || 'unavailable' };
  try {
    const hwnd = hwndOf(handleBuf);
    const host = findHost();
    if (!host) return { ok: false, why: 'no desktop host window' };
    U.SetParent(hwnd, host.parent);
    if (U.GetAncestor(hwnd, 1) !== host.parent) return { ok: false, why: 'SetParent failed' };
    const SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40;
    U.SetWindowPos(hwnd, host.after, rect.x, rect.y, rect.width, rect.height, SWP_NOACTIVATE | SWP_SHOWWINDOW);
    U.ShowWindow(hwnd, 4); // SW_SHOWNOACTIVATE
    attached = { hwnd, parent: host.parent, layout: host.layout };
    return { ok: true, layout: host.layout };
  } catch (e) {
    return { ok: false, why: String(e && e.message || e) };
  }
}

function isAttached() {
  if (!attached || !U) return false;
  try {
    return !!U.IsWindow(attached.parent) && !!U.IsWindow(attached.hwnd) &&
      U.GetAncestor(attached.hwnd, 1) === attached.parent;
  } catch (e) { return false; }
}

function forget() { attached = null; }

/** Repaints the normal wallpaper after our window is gone. */
function refresh() {
  if (!load()) return;
  try {
    const buf = Buffer.alloc(1040);
    if (!U.SPIGet(0x73, 520, buf, 0)) return; // SPI_GETDESKWALLPAPER
    let end = 0;
    while (end + 1 < buf.length && (buf[end] || buf[end + 1])) end += 2;
    const file = buf.toString('utf16le', 0, end);
    if (file) U.SPISet(0x14, 0, file, 0x02); // SPI_SETDESKWALLPAPER, SPIF_SENDCHANGE
  } catch (e) { /* ignore */ }
}

const DESKTOP_CLASSES = new Set(['SysListView32', 'SHELLDLL_DefView', 'WorkerW', 'Progman']);

/** A left click that landed on the desktop since the last call, or null. */
function pollClick() {
  if (!U || !attached) return null;
  try {
    const s = U.GetAsyncKeyState(0x01);
    const down = (s & 0x8000) !== 0;
    const pressed = (down && !wasDown) || (!down && (s & 1) && !wasDown);
    wasDown = down;
    if (!pressed) return null;
    const p = {};
    U.GetCursorPos(p);
    const h = U.WindowFromPoint(p);
    if (!h) return null;
    const onUs = h === attached.hwnd || U.GetAncestor(h, 1) === attached.hwnd;
    if (onUs || DESKTOP_CLASSES.has(className(h))) return p;
    return null;
  } catch (e) { return null; }
}

/** Loads the bindings and checks the desktop windows; used by CI on Windows. */
function selfTest() {
  const ok = load();
  if (!ok) throw new Error('native bindings failed: ' + lastError);
  const progman = U.FindWindowW('Progman', null);
  const p = {};
  U.GetCursorPos(p);
  const buf = Buffer.alloc(1040);
  U.SPIGet(0x73, 520, buf, 0);
  let n = 0;
  U.EnumWindows(() => { n++; return 1; }, 0);
  return { progman, windows: n, cursor: p, progmanClass: className(progman) };
}

module.exports = { available, attach, isAttached, forget, refresh, pollClick, selfTest };
