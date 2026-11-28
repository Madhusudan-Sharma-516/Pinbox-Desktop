// WinShell — native Windows window management for the borderless PinBox window.
//
// Why: Neutralino borderless windows on Windows either cover the taskbar when
// natively maximized, or leave gaps at the sides/bottom because the window rect
// still contains the invisible DWM resize borders. We instead size the window
// to the monitor *work area* ourselves, compensating for those invisible
// borders, using a small persistent PowerShell helper that calls Win32 APIs in
// physical (per-monitor DPI aware) pixels.
//
// The same helper positions the Quick-Save popup precisely in the bottom-right
// corner of the active monitor, scaled for DPI, hidden from the taskbar, with
// Windows 11 rounded corners — and without stealing keyboard focus.

(function () {
  const CS_SOURCE = String.raw`
using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;

public static class PinWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);

  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT p, uint f);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr m, int t, out uint dx, out uint dy);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int a, ref int v, int s);

  const uint SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_FRAMECHANGED = 0x0020,
             SWP_SHOWWINDOW = 0x0040, SWP_NOOWNERZORDER = 0x0200;

  public static void Init() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { try { SetProcessDPIAware(); } catch {} }
    Aware();
  }

  static void Aware() {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {}
  }

  public static long Find(uint pid, string title) {
    Aware();
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (pid != 0) {
        uint p; GetWindowThreadProcessId(h, out p);
        if (p != pid) return true;
      }
      StringBuilder sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      if (sb.ToString() == title) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found.ToInt64();
  }

  static RECT Work(IntPtr mon) {
    MONITORINFO mi = new MONITORINFO();
    mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    GetMonitorInfo(mon, ref mi);
    return mi.rcWork;
  }

  // Invisible DWM resize borders (window rect vs. visible frame rect).
  static void Insets(IntPtr h, out int l, out int t, out int r, out int b) {
    l = t = r = b = 0;
    RECT wr, fr;
    if (!GetWindowRect(h, out wr)) return;
    if (DwmGetWindowAttribute(h, 9, out fr, Marshal.SizeOf(typeof(RECT))) != 0) return;
    l = Math.Max(0, fr.L - wr.L); t = Math.Max(0, fr.T - wr.T);
    r = Math.Max(0, wr.R - fr.R); b = Math.Max(0, wr.B - fr.B);
  }

  static void Corners(IntPtr h, int pref) {
    try { DwmSetWindowAttribute(h, 33, ref pref, 4); } catch {}
  }

  static string Str(RECT r) { return r.L + "," + r.T + "," + r.R + "," + r.B; }

  // Size the window to the work area of its monitor (taskbar stays visible,
  // no gaps). Returns the previous (restore) rect.
  public static string Maximize(long hv) {
    Aware();
    IntPtr h = new IntPtr(hv);
    if (!IsWindow(h)) return "";
    if (IsZoomed(h) || IsIconic(h)) ShowWindow(h, 9);
    RECT before; GetWindowRect(h, out before);
    RECT w = Work(MonitorFromWindow(h, 2));
    int l, t, r, b; Insets(h, out l, out t, out r, out b);
    Corners(h, 1);
    SetWindowPos(h, IntPtr.Zero, w.L - l, w.T - t, (w.R - w.L) + l + r, (w.B - w.T) + t + b,
      SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
    return Str(before);
  }

  public static string Restore(long hv, int L, int T, int R, int B) {
    Aware();
    IntPtr h = new IntPtr(hv);
    if (!IsWindow(h)) return "";
    if (IsZoomed(h)) ShowWindow(h, 9);
    RECT w = Work(MonitorFromWindow(h, 2));
    int ww = w.R - w.L, wh = w.B - w.T;
    int cw = R - L, ch = B - T;
    // No usable restore rect (or it is basically the work area): fall back
    // to a comfortable centered size.
    if (cw < 200 || ch < 150 || (cw >= ww - 4 && ch >= wh - 4)) {
      cw = (int)(ww * 0.78); ch = (int)(wh * 0.8);
      L = w.L + (ww - cw) / 2; T = w.T + (wh - ch) / 2;
    }
    Corners(h, 2);
    SetWindowPos(h, IntPtr.Zero, L, T, cw, ch, SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
    return "1";
  }

  // 1 when the window currently fills its monitor's work area.
  public static string IsFilled(long hv) {
    Aware();
    IntPtr h = new IntPtr(hv);
    if (!IsWindow(h)) return "0";
    if (IsZoomed(h)) return "z";
    RECT wr; GetWindowRect(h, out wr);
    RECT w = Work(MonitorFromWindow(h, 2));
    int l, t, r, b; Insets(h, out l, out t, out r, out b);
    bool ok = Math.Abs((wr.L + l) - w.L) <= 2 && Math.Abs((wr.T + t) - w.T) <= 2 &&
              Math.Abs((wr.R - r) - w.R) <= 2 && Math.Abs((wr.B - b) - w.B) <= 2;
    return ok ? "1" : "0";
  }

  public static string Round(long hv) {
    Aware();
    Corners(new IntPtr(hv), 2);
    return "1";
  }

  // Waits for a (possibly hidden) window by title, then places it in a corner
  // of the monitor under the cursor, DPI-scaled, topmost, hidden from the
  // taskbar / Alt+Tab. The popup shows itself (so WebView2 actually paints).
  public static string PlacePopup(string title, int lw, int lh, string corner, int margin, int waitMs) {
    Aware();
    IntPtr h = IntPtr.Zero;
    int waited = 0;
    while (waited <= waitMs) {
      long f = Find(0, title);
      if (f != 0) { h = new IntPtr(f); break; }
      Thread.Sleep(40); waited += 40;
    }
    if (h == IntPtr.Zero) return "notfound";

    POINT p; IntPtr mon;
    if (GetCursorPos(out p)) mon = MonitorFromPoint(p, 2); else mon = MonitorFromWindow(h, 2);
    uint dx = 96, dy = 96;
    try { if (GetDpiForMonitor(mon, 0, out dx, out dy) != 0) dx = 96; } catch { dx = 96; }
    double s = dx / 96.0;
    int pw = (int)Math.Round(lw * s), ph = (int)Math.Round(lh * s), m = (int)Math.Round(margin * s);
    RECT w = Work(mon);

    int x = w.R - pw - m;
    if (corner == "bottom-left") x = w.L + m;
    else if (corner == "bottom-center") x = w.L + ((w.R - w.L) - pw) / 2;
    int y = w.B - ph - m;

    long ex = GetWindowLongPtr(h, -20).ToInt64();
    ex = (ex | 0x80L) & ~0x40000L; // WS_EX_TOOLWINDOW, drop WS_EX_APPWINDOW
    SetWindowLongPtr(h, -20, new IntPtr(ex));
    Corners(h, 2);

    int l, t, r, b; Insets(h, out l, out t, out r, out b);
    SetWindowPos(h, new IntPtr(-1), x - l, y - t, pw + l + r, ph + t + b,
      SWP_NOACTIVATE | SWP_FRAMECHANGED);
    return "ok";
  }
}
`;

  function utf8B64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function psEncoded(script) {
    const bytes = new Uint8Array(script.length * 2);
    for (let i = 0; i < script.length; i++) {
      const c = script.charCodeAt(i);
      bytes[i * 2] = c & 0xff;
      bytes[i * 2 + 1] = c >> 8;
    }
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  const ADD_TYPE = `if (-not ('PinWin' -as [type])) { Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${utf8B64(CS_SOURCE)}'))) }; [PinWin]::Init()`;

  function psQuote(str) {
    return `'${String(str).replace(/'/g, "''")}'`;
  }

  const WinShell = {
    proc: null,
    ready: false,
    starting: null,
    buffer: '',
    seq: 0,
    pending: new Map(),
    mainHwnd: 0,
    maxed: false,
    restoreRect: null,
    busyUntil: 0,

    get isWindows() {
      return window.NL_OS === 'Windows' && window.NL_MODE === 'window';
    },

    quote: psQuote,

    start() {
      if (!this.isWindows) return Promise.resolve(false);
      if (this.starting) return this.starting;

      this.starting = (async () => {
        try {
          Neutralino.events.on('spawnedProcess', (evt) => this._onProcEvent(evt));
          this.proc = await Neutralino.os.spawnProcess(
            'powershell -NoProfile -NoLogo -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command -'
          );
          const res = await this._send(ADD_TYPE + `; 'ready'`, 20000);
          this.ready = res === 'ready';
        } catch (err) {
          console.warn('WinShell helper unavailable, using one-shot fallback:', err);
          this.ready = false;
        }
        return this.ready;
      })();
      return this.starting;
    },

    _onProcEvent(evt) {
      const d = evt?.detail;
      if (!d || !this.proc || d.id !== this.proc.id) return;
      if (d.action === 'stdOut') {
        this.buffer += d.data;
        let idx;
        while ((idx = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, idx).replace(/\r$/, '');
          this.buffer = this.buffer.slice(idx + 1);
          const m = /^@@(\d+)\|(ok|err)\|(.*)$/.exec(line);
          if (!m) continue;
          const p = this.pending.get(Number(m[1]));
          if (!p) continue;
          this.pending.delete(Number(m[1]));
          clearTimeout(p.timer);
          if (m[2] === 'ok') p.resolve(m[3]);
          else p.reject(new Error(m[3]));
        }
      } else if (d.action === 'exit') {
        this.ready = false;
        this.proc = null;
        this.starting = null;
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('helper exited'));
        }
        this.pending.clear();
      }
    },

    _send(expr, timeoutMs = 6000) {
      const id = ++this.seq;
      const line = `try { $__r = $(${expr}); [Console]::Out.WriteLine('@@${id}|ok|' + $__r) } catch { [Console]::Out.WriteLine('@@${id}|err|' + ($_.Exception.Message -replace '[\\r\\n]+',' ')) }\n`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error('helper timeout'));
        }, timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
        Neutralino.os.updateSpawnedProcess(this.proc.id, 'stdIn', line).catch((err) => {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        });
      });
    },

    // Runs a PinWin expression, through the persistent helper when available,
    // otherwise as a (slower) one-shot PowerShell process.
    async call(expr, timeoutMs = 6000) {
      if (!this.isWindows) throw new Error('not windows');
      if (this.ready && this.proc) {
        try {
          return await this._send(expr, timeoutMs);
        } catch (err) {
          if (!/timeout|exited/.test(String(err?.message))) throw err;
        }
      }
      const script = `${ADD_TYPE}; Write-Output $(${expr})`;
      const res = await Neutralino.os.execCommand(
        `powershell -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${psEncoded(script)}`
      );
      return String(res.stdOut || '').trim().split(/\r?\n/).pop();
    },

    async ensureMainHwnd() {
      if (this.mainHwnd) return this.mainHwnd;
      const tag = 'PinBox-' + Math.random().toString(36).slice(2, 10);
      let original = 'PinBox';
      try { original = (await Neutralino.window.getTitle()) || 'PinBox'; } catch {}
      try {
        await Neutralino.window.setTitle(tag);
        const res = await this.call(`[PinWin]::Find(${Number(window.NL_PID) || 0}, ${psQuote(tag)})`);
        let hwnd = Number(res) || 0;
        if (!hwnd && window.NL_PID) {
          const any = await this.call(`[PinWin]::Find(0, ${psQuote(tag)})`);
          hwnd = Number(any) || 0;
        }
        this.mainHwnd = hwnd;
      } finally {
        try { await Neutralino.window.setTitle(original); } catch {}
      }
      return this.mainHwnd;
    },

    markBusy(ms = 450) {
      this.busyUntil = Date.now() + ms;
    },

    get isBusy() {
      return Date.now() < this.busyUntil;
    },

    async maximize() {
      const h = await this.ensureMainHwnd();
      if (!h) throw new Error('main window handle not found');
      this.markBusy();
      const before = await this.call(`[PinWin]::Maximize(${h})`);
      const parts = String(before).split(',').map(Number);
      if (!this.maxed && parts.length === 4 && parts.every(Number.isFinite)) {
        this.restoreRect = parts;
      }
      this.maxed = true;
      this._persist();
      this.markBusy();
    },

    async restore() {
      const h = await this.ensureMainHwnd();
      if (!h) throw new Error('main window handle not found');
      const r = this.restoreRect || [0, 0, 0, 0];
      this.markBusy();
      await this.call(`[PinWin]::Restore(${h}, ${r[0] | 0}, ${r[1] | 0}, ${r[2] | 0}, ${r[3] | 0})`);
      this.maxed = false;
      this._persist();
      this.markBusy();
    },

    async toggle() {
      if (this.maxed) await this.restore();
      else await this.maximize();
      return this.maxed;
    },

    // Re-check the real window geometry (e.g. after a manual resize/drag).
    async refreshState() {
      const h = await this.ensureMainHwnd();
      if (!h) return this.maxed;
      const res = await this.call(`[PinWin]::IsFilled(${h})`);
      if (res === 'z') {
        // Natively maximized (Win+Up, double-click, saved state) — convert it.
        await this.maximize();
      } else {
        this.maxed = res === '1';
        this._persist();
      }
      return this.maxed;
    },

    async initMainWindow() {
      if (!(await this.start())) return false;
      try {
        this._load();
        const h = await this.ensureMainHwnd();
        if (!h) return false;
        await this.call(`[PinWin]::Round(${h})`);
        await this.refreshState();
        return true;
      } catch (err) {
        console.warn('WinShell init failed:', err);
        return false;
      }
    },

    async placePopup(title, width, height, corner, margin) {
      return this.call(
        `[PinWin]::PlacePopup(${psQuote(title)}, ${width | 0}, ${height | 0}, ${psQuote(corner)}, ${margin | 0}, 4000)`,
        9000
      );
    },

    async stop() {
      if (!this.proc) return;
      try { await Neutralino.os.updateSpawnedProcess(this.proc.id, 'exit'); } catch {}
      this.proc = null;
      this.ready = false;
    },

    _persist() {
      try {
        localStorage.setItem('pinbox.winState', JSON.stringify({ maxed: this.maxed, restoreRect: this.restoreRect }));
      } catch {}
    },

    _load() {
      try {
        const s = JSON.parse(localStorage.getItem('pinbox.winState') || 'null');
        if (s && Array.isArray(s.restoreRect) && s.restoreRect.length === 4) this.restoreRect = s.restoreRect;
      } catch {}
    }
  };

  window.WinShell = WinShell;
})();
