# record.ps1 —— 录制键盘 / 鼠标
#
# 用两个全局低级钩子（WH_KEYBOARD_LL / WH_MOUSE_LL）把事件按行写成 JSONL：
#   {"e":"start","fg":"WeChat"}                 录制开始，记下当时的前台进程名
#   {"e":"kd","t":123,"vk":65}                  键盘按下（t = 开始后的毫秒）
#   {"e":"ku","t":150,"vk":65}                  键盘抬起
#   {"e":"md","t":900,"x":640,"y":360}          左键按下（rd 右键 / cd 中键；抬起是 mu / ru / cu）
#   {"e":"wu","t":1200,"x":640,"y":360,"d":-120} 滚轮（d 是原始 delta）
#   {"e":"mm","t":1300,"x":700,"y":400}         鼠标移动（只有 $RecordMoves 时才记）
#   {"e":"stop","why":"timeout|stop","ms":21500}
#
# 结束条件：按 $StopVk（默认 F8）/ 超过 $MaxSeconds / $StopFile 出现 / 进程被结束。
# 只监听、不拦截：事件照常传给系统（CallNextHookEx），不会让主人的鼠标键盘失灵。
param(
  [int]$MaxSeconds = 20,
  [int]$StopVk = 119,
  [int]$RecordMoves = 0,
  [string]$OutFile,
  [string]$StopFile = ''
)

$ErrorActionPreference = 'Stop'
if (-not $OutFile) { throw 'OutFile 不能为空' }
if ($MaxSeconds -lt 1) { $MaxSeconds = 1 }
if ($MaxSeconds -gt 120) { $MaxSeconds = 120 }

$source = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PcMacroRec
{
    const int WH_KEYBOARD_LL = 13;
    const int WH_MOUSE_LL = 14;
    const int WM_KEYDOWN = 0x0100;
    const int WM_KEYUP = 0x0101;
    const int WM_SYSKEYDOWN = 0x0104;
    const int WM_SYSKEYUP = 0x0105;
    const int WM_MOUSEMOVE = 0x0200;
    const int WM_LBUTTONDOWN = 0x0201;
    const int WM_LBUTTONUP = 0x0202;
    const int WM_RBUTTONDOWN = 0x0204;
    const int WM_RBUTTONUP = 0x0205;
    const int WM_MBUTTONDOWN = 0x0207;
    const int WM_MBUTTONUP = 0x0208;
    const int WM_MOUSEWHEEL = 0x020A;

    delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
    [DllImport("user32.dll", SetLastError = true)]
    static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll")]
    static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
    static extern IntPtr GetModuleHandle(string lpModuleName);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")]
    static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);
    [DllImport("user32.dll")]
    static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll")]
    static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
        public uint lPrivate;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MSLLHOOKSTRUCT
    {
        public POINT pt;
        public int mouseData;
        public int flags;
        public int time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KBDLLHOOKSTRUCT
    {
        public int vkCode;
        public int scanCode;
        public int flags;
        public int time;
        public IntPtr dwExtraInfo;
    }

    static HookProc _kbProc;
    static HookProc _msProc;
    static IntPtr _kbHook = IntPtr.Zero;
    static IntPtr _msHook = IntPtr.Zero;
    static StreamWriter _out;
    static Stopwatch _watch;
    static volatile bool _running = true;
    static int _stopVk = 119;
    static bool _recordMoves = false;
    static string _stopFile = "";
    static int _moveCount = 0;

    public static void Run(int maxSeconds, int stopVk, bool recordMoves, string outFile, string stopFile)
    {
        _stopVk = stopVk;
        _recordMoves = recordMoves;
        _stopFile = stopFile == null ? "" : stopFile;
        _out = new StreamWriter(outFile, false, new UTF8Encoding(false));
        _watch = Stopwatch.StartNew();
        _out.WriteLine("{\"e\":\"start\",\"fg\":\"" + Escape(ForegroundName()) + "\"}");
        _out.Flush();

        IntPtr mod = GetModuleHandle(null);
        _kbProc = new HookProc(KbProc);
        _msProc = new HookProc(MsProc);
        _kbHook = SetWindowsHookEx(WH_KEYBOARD_LL, _kbProc, mod, 0);
        _msHook = SetWindowsHookEx(WH_MOUSE_LL, _msProc, mod, 0);

        DateTime deadline = DateTime.UtcNow.AddSeconds(maxSeconds);
        MSG msg;
        while (_running && DateTime.UtcNow < deadline)
        {
            while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1))
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }
            if (_stopFile.Length > 0 && File.Exists(_stopFile)) break;
            Thread.Sleep(5);
        }

        _running = false;
        if (_kbHook != IntPtr.Zero) UnhookWindowsHookEx(_kbHook);
        if (_msHook != IntPtr.Zero) UnhookWindowsHookEx(_msHook);
        string why = DateTime.UtcNow >= deadline ? "timeout" : "stop";
        _out.WriteLine("{\"e\":\"stop\",\"why\":\"" + why + "\",\"ms\":" + _watch.ElapsedMilliseconds.ToString() + "}");
        _out.Flush();
        _out.Dispose();
        _out = null;
    }

    static IntPtr KbProc(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && _running)
        {
            KBDLLHOOKSTRUCT d = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            int m = wParam.ToInt32();
            bool down = m == WM_KEYDOWN || m == WM_SYSKEYDOWN;
            bool up = m == WM_KEYUP || m == WM_SYSKEYUP;
            if (down && d.vkCode == _stopVk)
            {
                _running = false;
            }
            else if (down)
            {
                Line("kd", d.vkCode, -1, -1, 0);
            }
            else if (up)
            {
                Line("ku", d.vkCode, -1, -1, 0);
            }
        }
        return CallNextHookEx(_kbHook, nCode, wParam, lParam);
    }

    static IntPtr MsProc(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && _running)
        {
            MSLLHOOKSTRUCT d = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
            int m = wParam.ToInt32();
            int x = d.pt.x;
            int y = d.pt.y;
            if (m == WM_MOUSEMOVE)
            {
                if (_recordMoves) Line("mm", 0, x, y, 0);
            }
            else if (m == WM_LBUTTONDOWN) Line("md", 0, x, y, 0);
            else if (m == WM_LBUTTONUP) Line("mu", 0, x, y, 0);
            else if (m == WM_RBUTTONDOWN) Line("rd", 0, x, y, 0);
            else if (m == WM_RBUTTONUP) Line("ru", 0, x, y, 0);
            else if (m == WM_MBUTTONDOWN) Line("cd", 0, x, y, 0);
            else if (m == WM_MBUTTONUP) Line("cu", 0, x, y, 0);
            else if (m == WM_MOUSEWHEEL) Line("wu", 0, x, y, (int)(d.mouseData >> 16));
        }
        return CallNextHookEx(_msHook, nCode, wParam, lParam);
    }

    static void Line(string e, int vk, int x, int y, int wheel)
    {
        if (_out == null) return;
        StringBuilder sb = new StringBuilder(80);
        sb.Append("{\"e\":\"").Append(e).Append("\",\"t\":").Append(_watch.ElapsedMilliseconds.ToString());
        if (vk > 0) sb.Append(",\"vk\":").Append(vk.ToString());
        if (x >= 0) sb.Append(",\"x\":").Append(x.ToString()).Append(",\"y\":").Append(y.ToString());
        if (wheel != 0) sb.Append(",\"d\":").Append(wheel.ToString());
        sb.Append('}');
        try
        {
            _out.WriteLine(sb.ToString());
            _moveCount++;
            if (e != "mm" || (_moveCount % 20) == 0) _out.Flush();
        }
        catch (Exception) { }
    }

    static string ForegroundName()
    {
        try
        {
            IntPtr h = GetForegroundWindow();
            uint pid = 0;
            GetWindowThreadProcessId(h, out pid);
            if (pid == 0) return "";
            return Process.GetProcessById((int)pid).ProcessName;
        }
        catch (Exception) { return ""; }
    }

    static string Escape(string s)
    {
        if (String.IsNullOrEmpty(s)) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
    }
}
'@

Add-Type -TypeDefinition $source -Language CSharp
[PcMacroRec]::Run($MaxSeconds, $StopVk, ($RecordMoves -ne 0), $OutFile, $StopFile)
