param(
  [ValidateSet('snapshot', 'shortcut', 'receiver', 'monitors', 'cursor', 'focus', 'click')][string]$Action,
  [int]$TargetProcessId,
  [string]$OutputFile,
  [string]$ReadyFile,
  [int]$X,
  [int]$Y
  , [string]$WindowTitle
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class QualityWindows {
  public delegate bool EnumProc(IntPtr hwnd, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr parameter);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint first, uint second, bool attach);
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  public class Entry {
    public long Handle; public string Title; public bool Visible; public bool Minimized;
    public long Owner; public bool AppWindow; public bool Topmost; public Rect Bounds; public uint Dpi;
  }
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
  public static void DpiAware() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  public static Point Cursor() { Point point; GetCursorPos(out point); return point; }
  public static void MoveCursor(int x, int y) { SetCursorPos(x,y); }
  public static bool ClickOwned(int processId,string title,int x,int y) {
    foreach(var entry in Snapshot(processId)) if(entry.Title==title && entry.Visible) {
      var hwnd=new IntPtr(entry.Handle);
      var point=new Point { X=entry.Bounds.Left+(int)(x*entry.Dpi/96.0), Y=entry.Bounds.Top+(int)(y*entry.Dpi/96.0) };
      if(GetAncestor(WindowFromPoint(point),2)!=hwnd) return false;
      Point old; GetCursorPos(out old);
      try { SetCursorPos(point.X,point.Y); mouse_event(2,0,0,0,UIntPtr.Zero); mouse_event(4,0,0,0,UIntPtr.Zero); }
      finally { SetCursorPos(old.X,old.Y); }
      return true;
    }
    return false;
  }
  public static Entry[] Snapshot(int processId) {
    var entries = new List<Entry>();
    EnumWindows((hwnd, parameter) => {
      uint pid; GetWindowThreadProcessId(hwnd, out pid);
      if(pid == processId) {
        var title = new StringBuilder(256); GetWindowText(hwnd, title, title.Capacity);
        Rect bounds; GetWindowRect(hwnd, out bounds);
        entries.Add(new Entry { Handle=hwnd.ToInt64(), Title=title.ToString(), Bounds=bounds, Dpi=GetDpiForWindow(hwnd), Topmost=(GetWindowLongPtr(hwnd,-20).ToInt64() & 8)!=0,
          Visible=IsWindowVisible(hwnd), Minimized=IsIconic(hwnd),
          Owner=GetWindow(hwnd,4).ToInt64(), AppWindow=(GetWindowLongPtr(hwnd,-20).ToInt64() & 0x40000)!=0 });
      }
      return true;
    }, IntPtr.Zero);
    return entries.ToArray();
  }
  public static bool Focus(int processId, string title) {
    foreach(var entry in Snapshot(processId)) if(entry.Title == title) {
      ShowWindow(new IntPtr(entry.Handle), 5);
      uint ignored;
      uint foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
      uint currentThread = GetCurrentThreadId();
      bool attached = foregroundThread != currentThread && AttachThreadInput(currentThread, foregroundThread, true);
      try { SetForegroundWindow(new IntPtr(entry.Handle)); }
      finally { if(attached) AttachThreadInput(currentThread, foregroundThread, false); }
      System.Threading.Thread.Sleep(150);
      uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
      if(GetAncestor(GetForegroundWindow(), 2) == new IntPtr(entry.Handle)) return true;
      // Real input grants focus even when the previous foreground window is
      // unresponsive. Only click after verifying the point belongs to our receiver.
      var hwnd = new IntPtr(entry.Handle);
      SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, 0x0013);
      System.Threading.Thread.Sleep(150);
      Rect bounds; GetWindowRect(hwnd, out bounds);
      var point = new Point { X=bounds.Left+30, Y=bounds.Top+60 };
      if(GetAncestor(WindowFromPoint(point), 2) != hwnd) return false;
      Point original; GetCursorPos(out original);
      try {
        SetCursorPos(point.X, point.Y);
        mouse_event(2,0,0,0,UIntPtr.Zero); mouse_event(4,0,0,0,UIntPtr.Zero);
      } finally { SetCursorPos(original.X, original.Y); }
      SetWindowPos(hwnd, new IntPtr(-2), 0, 0, 0, 0, 0x0013);
      for(int attempt=0; attempt<20; attempt++) {
        GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        if(GetAncestor(GetForegroundWindow(), 2) == hwnd) return true;
        System.Threading.Thread.Sleep(100);
      }
      return false;
    }
    return false;
  }
}
'@
[QualityWindows]::DpiAware()
if ($Action -eq 'snapshot') {
  ConvertTo-Json -InputObject @([QualityWindows]::Snapshot($TargetProcessId)) -Compress
} elseif ($Action -eq 'monitors') {
  @{ Cursor=[QualityWindows]::Cursor(); Monitors=@([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { @{ Name=$_.DeviceName; X=$_.WorkingArea.X; Y=$_.WorkingArea.Y; Width=$_.WorkingArea.Width; Height=$_.WorkingArea.Height } }) } | ConvertTo-Json -Depth 5 -Compress
} elseif ($Action -eq 'cursor') {
  [QualityWindows]::MoveCursor($X,$Y)
} elseif ($Action -eq 'shortcut') {
  if (-not [QualityWindows]::Focus($TargetProcessId, 'PromptBox QA paste receiver')) {
    throw ('Could not focus the isolated paste receiver: ' + (ConvertTo-Json -InputObject @([QualityWindows]::Snapshot($TargetProcessId)) -Compress))
  }
  [System.Windows.Forms.SendKeys]::SendWait('^%+{F9}')
} elseif ($Action -eq 'focus') {
  if (-not $WindowTitle -or -not [QualityWindows]::Focus($TargetProcessId, $WindowTitle)) { throw 'Could not focus the requested QA window.' }
} elseif ($Action -eq 'click') {
  if (-not [QualityWindows]::ClickOwned($TargetProcessId,$WindowTitle,$X,$Y)) { throw 'The click point does not belong to the requested QA window.' }
} else {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'PromptBox QA paste receiver'
  $form.ShowInTaskbar = $false
  $form.FormBorderStyle = 'FixedToolWindow'
  $form.Width = 450
  $form.Height = 180
  $box = New-Object System.Windows.Forms.TextBox
  $box.Multiline = $true
  $box.Dock = 'Fill'
  $form.Controls.Add($box)
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  $box.Add_TextChanged({ [System.IO.File]::WriteAllText($OutputFile, $box.Text, $utf8) })
  $form.Add_Shown({
    $form.Activate()
    $box.Focus()
    [System.IO.File]::WriteAllText($ReadyFile, [string]$PID, $utf8)
  })
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 180000
  $timer.Add_Tick({ $form.Close() })
  $timer.Start()
  [void]$form.ShowDialog()
  $timer.Dispose()
  $form.Dispose()
}
