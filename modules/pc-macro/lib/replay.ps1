# replay.ps1 —— 回放一条宏（record.ps1 产出的 JSONL）
#
# 只做三件事：按事件时间差 sleep、把指针挪到录制时的坐标、发一个键 / 一次点击 / 一格滚轮。
#   - 键盘用 keybd_event，鼠标用 mouse_event（都是系统级、对绝大多数程序有效）
#   - 方向键 / 编辑键等「扩展键」要带 KEYEVENTF_EXTENDEDKEY，否则小键盘和方向键会错位
#   - $Speed 是倍速：2 = 快一倍，0.5 = 慢一半；每一步的等待都会被它除
#   - 超过 $MaxMs 立刻停手，避免一条坏宏把机器卡住
# 最后往标准输出打一行汇总：played=<步数> elapsed=<毫秒> stopped=<0|1>
param(
  [string]$MacroFile,
  [double]$Speed = 1.0,
  [int]$MaxMs = 180000
)

$ErrorActionPreference = 'Stop'
if (-not $MacroFile) { throw 'MacroFile 不能为空' }
if (-not (Test-Path $MacroFile)) { throw "找不到宏文件：$MacroFile" }
if ($Speed -lt 0.25) { $Speed = 0.25 }
if ($Speed -gt 4) { $Speed = 4 }
if ($MaxMs -lt 1000) { $MaxMs = 1000 }

$source = @'
using System;
using System.Runtime.InteropServices;

public static class PcMacroPlay
{
    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

    public const uint LEFTDOWN = 0x0002;
    public const uint LEFTUP = 0x0004;
    public const uint RIGHTDOWN = 0x0008;
    public const uint RIGHTUP = 0x0010;
    public const uint MIDDLEDOWN = 0x0020;
    public const uint MIDDLEUP = 0x0040;
    public const uint WHEEL = 0x0800;
    public const uint KEYUP = 0x0002;
    public const uint EXTENDED = 0x0001;
}
'@

Add-Type -TypeDefinition $source -Language CSharp

# 需要「扩展键」标志的虚拟键：方向键、编辑区、右 Ctrl/Alt、Win 键、小键盘除号等
$extended = @(0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E,
              0x5B, 0x5C, 0x5D, 0x6F, 0x90, 0xA3, 0xA5, 0x2C)

$watch = [Diagnostics.Stopwatch]::StartNew()
$count = 0
$lastT = 0
$stopped = 0

foreach ($line in [IO.File]::ReadLines($MacroFile)) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $e = [regex]::Match($line, '"e":"([a-z]+)"').Groups[1].Value
    if (-not $e -or $e -eq 'start') { continue }
    if ($e -eq 'stop') { break }

    $mt = [regex]::Match($line, '"t":(\d+)')
    if ($mt.Success) {
        $t = [int]$mt.Groups[1].Value
        $gap = [int](($t - $lastT) / $Speed)
        if ($gap -gt 0) { Start-Sleep -Milliseconds $gap }
        $lastT = $t
    }

    $x = -1; $y = -1
    $mx = [regex]::Match($line, '"x":(-?\d+)')
    if ($mx.Success) { $x = [int]$mx.Groups[1].Value }
    $my = [regex]::Match($line, '"y":(-?\d+)')
    if ($my.Success) { $y = [int]$my.Groups[1].Value }

    switch ($e) {
        { $_ -in @('md', 'rd', 'cd', 'mm') } {
            if ($x -ge 0 -and $y -ge 0) { [PcMacroPlay]::SetCursorPos($x, $y) | Out-Null }
        }
    }

    switch ($e) {
        'kd' {
            $vk = [int][regex]::Match($line, '"vk":(\d+)').Groups[1].Value
            $flag = 0
            if ($extended -contains $vk) { $flag = [PcMacroPlay]::EXTENDED }
            [PcMacroPlay]::keybd_event([byte]$vk, 0, $flag, [UIntPtr]::Zero)
        }
        'ku' {
            $vk = [int][regex]::Match($line, '"vk":(\d+)').Groups[1].Value
            $flag = [PcMacroPlay]::KEYUP
            if ($extended -contains $vk) { $flag = $flag -bor [PcMacroPlay]::EXTENDED }
            [PcMacroPlay]::keybd_event([byte]$vk, 0, $flag, [UIntPtr]::Zero)
        }
        'md' { [PcMacroPlay]::mouse_event([PcMacroPlay]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero) }
        'mu' { [PcMacroPlay]::mouse_event([PcMacroPlay]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero) }
        'rd' { [PcMacroPlay]::mouse_event([PcMacroPlay]::RIGHTDOWN, 0, 0, 0, [UIntPtr]::Zero) }
        'ru' { [PcMacroPlay]::mouse_event([PcMacroPlay]::RIGHTUP, 0, 0, 0, [UIntPtr]::Zero) }
        'cd' { [PcMacroPlay]::mouse_event([PcMacroPlay]::MIDDLEDOWN, 0, 0, 0, [UIntPtr]::Zero) }
        'cu' { [PcMacroPlay]::mouse_event([PcMacroPlay]::MIDDLEUP, 0, 0, 0, [UIntPtr]::Zero) }
        'wu' {
            $d = [int][regex]::Match($line, '"d":(-?\d+)').Groups[1].Value
            [PcMacroPlay]::mouse_event([PcMacroPlay]::WHEEL, 0, 0, [uint32]$d, [UIntPtr]::Zero)
        }
        default { }
    }

    $count++
    if ($watch.ElapsedMilliseconds -gt $MaxMs) { $stopped = 1; break }
}

"played=$count elapsed=$($watch.ElapsedMilliseconds) stopped=$stopped"
