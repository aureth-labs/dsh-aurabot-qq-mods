# foreground.ps1 —— 打印当前前台窗口所属进程名（没有窗口就打印空行）
# 回放前用它核对「现在前台是不是录制时那个程序」。
$ErrorActionPreference = 'Stop'

$source = @'
using System;
using System.Runtime.InteropServices;

public static class PcMacroFg
{
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
'@

Add-Type -TypeDefinition $source -Language CSharp

$h = [PcMacroFg]::GetForegroundWindow()
if ($h -eq [IntPtr]::Zero) { '' ; return }
# 注意：$pid 是 PowerShell 的自动变量（不能赋值），这里必须换个名字
$procId = 0
[PcMacroFg]::GetWindowThreadProcessId($h, [ref]$procId) | Out-Null
if ($procId -eq 0) { '' ; return }
try {
    (Get-Process -Id $procId -ErrorAction Stop).ProcessName
} catch {
    ''
}
