# Honor QA worker: runs INSIDE the interactive desktop session (as Danich, session 1).
# Listens on 127.0.0.1:8877, line-JSON protocol. No third-party dependencies.
$ErrorActionPreference = 'Continue'
$Port = 8877
$Log = 'C:\ProgramData\YUI\hq_worker.log'
function Log($m) { try { Add-Content -Path $Log -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding UTF8 } catch {} }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
try {
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes,WindowsBase -ErrorAction Stop -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Windows.Automation;
public class Hq {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  public static uint SendUnicode(char ch) {
    INPUT[] arr = new INPUT[1];
    arr[0].type = 1;
    arr[0].u.ki.wVk = 0; arr[0].u.ki.wScan = (ushort)ch; arr[0].u.ki.dwFlags = 0x0004; arr[0].u.ki.time = 0; arr[0].u.ki.dwExtraInfo = IntPtr.Zero;
    uint r1 = SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));
    arr[0].u.ki.dwFlags = 0x0004 | 0x0002;
    uint r2 = SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));
    return r1 + r2;
  }
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetDesktopWindow();
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }

  public static void Move(int x, int y) { SetCursorPos(x, y); }
  public static void Button(string what) {
    if (what == "left") mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    else if (what == "right") mouse_event(0x0008, 0, 0, 0, UIntPtr.Zero);
    else if (what == "middle") mouse_event(0x0020, 0, 0, 0, UIntPtr.Zero);
  }
  public static void ButtonUp(string what) {
    if (what == "left") mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    else if (what == "right") mouse_event(0x0010, 0, 0, 0, UIntPtr.Zero);
    else if (what == "middle") mouse_event(0x0040, 0, 0, 0, UIntPtr.Zero);
  }
  public static void Wheel(int delta) { mouse_event(0x0800, 0, 0, delta, UIntPtr.Zero); }
  public static int TypeUnicode(string s) {
    int sent = 0;
    foreach (char ch in s) {
      if (ch == '\r') continue;
      if (ch == '\n') { KeyTap(0x0D); sent++; continue; }
      sent += (int)SendUnicode(ch);
      System.Threading.Thread.Sleep(8);
    }
    return sent;
  }
  public static void KeyDown(byte vk) { keybd_event(vk, (byte)MapVirtualKey(vk, 0), 0, UIntPtr.Zero); }
  public static void KeyUp(byte vk) { keybd_event(vk, (byte)MapVirtualKey(vk, 0), 2, UIntPtr.Zero); }
  public static void KeyTap(byte vk) { KeyDown(vk); KeyUp(vk); }
  public static void Combo(byte[] mods, byte vk) {
    foreach (byte m in mods) KeyDown(m);
    KeyTap(vk);
    for (int i = mods.Length - 1; i >= 0; i--) KeyUp(mods[i]);
  }
  public static List<string> Windows() {
    var res = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var t = new StringBuilder(300); GetWindowText(h, t, 300);
      var c = new StringBuilder(200); GetClassName(h, c, 200);
      uint pid; GetWindowThreadProcessId(h, out pid);
      RECT r; GetWindowRect(h, out r);
      string title = t.ToString();
      if (title.Length == 0 && c.ToString().Length == 0) return true;
      res.Add(h.ToInt64() + "|" + pid + "|" + r.L + "," + r.T + "," + (r.R - r.L) + "x" + (r.B - r.T) + "|" + c.ToString() + "|" + title.Replace("|", "/"));
      return true;
    }, IntPtr.Zero);
    return res;
  }
  public static string Shot(string mode, int x, int y, int w, int h, int maxw, int jpegq) {
    System.Drawing.Rectangle r;
    if (mode == "virtual") r = System.Windows.Forms.SystemInformation.VirtualScreen;
    else r = new System.Drawing.Rectangle(x, y, w, h);
    using (var bmp = new System.Drawing.Bitmap(r.Width, r.Height)) {
      using (var g = System.Drawing.Graphics.FromImage(bmp)) { g.CopyFromScreen(r.Location, System.Drawing.Point.Empty, r.Size); }
      System.Drawing.Bitmap outB = bmp;
      if (maxw > 0 && bmp.Width > maxw) {
        int nh = (int)((double)bmp.Height * maxw / bmp.Width);
        outB = new System.Drawing.Bitmap(maxw, nh);
        using (var g2 = System.Drawing.Graphics.FromImage(outB)) { g2.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g2.DrawImage(bmp, 0, 0, maxw, nh); }
      }
      using (var ms = new System.IO.MemoryStream()) {
        if (jpegq > 0) {
          var enc = Array.Find(System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders(), ci => ci.MimeType == "image/jpeg");
          var ep = new System.Drawing.Imaging.EncoderParameters(1);
          ep.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)jpegq);
          outB.Save(ms, enc, ep);
        } else {
          outB.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
        }
        return r.Width + "x" + r.Height + "|" + Convert.ToBase64String(ms.ToArray());
      }
    }
  }
  static string Esc(string s) {
    if (s == null) return "";
    var sb = new StringBuilder();
    foreach (char ch in s) {
      if (ch == '\\') sb.Append("\\\\");
      else if (ch == '"') sb.Append("\\\"");
      else if (ch < ' ') sb.Append(' ');
      else sb.Append(ch);
    }
    return sb.ToString();
  }
  static string RoleOf(ControlType ct) {
    if (ct == null) return "";
    string p = ct.ProgrammaticName;
    if (p != null && p.StartsWith("ControlType.")) p = p.Substring(12);
    return (p == null ? "" : p.ToLowerInvariant());
  }
  static string RectJson(System.Windows.Rect r) {
    if (double.IsNaN(r.X) || double.IsInfinity(r.X) || double.IsNaN(r.Y) || double.IsInfinity(r.Y)) return "{\"x\":0,\"y\":0,\"width\":0,\"height\":0}";
    if (double.IsNaN(r.Width) || double.IsInfinity(r.Width) || double.IsNaN(r.Height) || double.IsInfinity(r.Height)) return "{\"x\":0,\"y\":0,\"width\":0,\"height\":0}";
    return "{\"x\":" + ((int)r.X) + ",\"y\":" + ((int)r.Y) + ",\"width\":" + ((int)r.Width) + ",\"height\":" + ((int)r.Height) + "}";
  }
  public static string UiSnapshot(string hwndStr, int maxNodes) {
    var sw = System.Diagnostics.Stopwatch.StartNew();
    IntPtr hwnd = new IntPtr(long.Parse(hwndStr));
    var nodes = new List<string>();
    string rootName = "", rootRole = "", rootBounds = "null";
    bool truncated = false;
    CacheRequest cr = new CacheRequest();
    cr.Add(AutomationElement.NameProperty);
    cr.Add(AutomationElement.ControlTypeProperty);
    cr.Add(AutomationElement.BoundingRectangleProperty);
    cr.Add(AutomationElement.IsOffscreenProperty);
    cr.Add(AutomationElement.IsEnabledProperty);
    cr.AutomationElementMode = AutomationElementMode.Full;
    try {
      using (cr.Activate()) {
        AutomationElement root = AutomationElement.FromHandle(hwnd);
        if (root == null) return "{\"error\":\"element_not_found\"}";
        try { rootName = root.Current.Name ?? ""; } catch {}
        try { rootRole = RoleOf(root.Current.ControlType); } catch {}
        try { rootBounds = RectJson(root.Current.BoundingRectangle); } catch {}
        TreeWalker walker = TreeWalker.ControlViewWalker;
        var qEl = new Queue<AutomationElement>();
        var qD = new Queue<int>();
        qEl.Enqueue(root); qD.Enqueue(0);
        int depthLimit = 14;
        while (qEl.Count > 0 && nodes.Count < maxNodes) {
          AutomationElement parent = qEl.Dequeue();
          int d = qD.Dequeue();
          if (d >= depthLimit) continue;
          AutomationElement child = null;
          try { child = walker.GetFirstChild(parent); } catch { child = null; }
          while (child != null && nodes.Count < maxNodes) {
            string nm = "", rl = "", bd = "null"; bool off = false, en = false;
            try { nm = child.Current.Name ?? ""; } catch {}
            try { rl = RoleOf(child.Current.ControlType); } catch {}
            try { bd = RectJson(child.Current.BoundingRectangle); } catch {}
            try { off = child.Current.IsOffscreen; } catch {}
            try { en = child.Current.IsEnabled; } catch {}
            nodes.Add("{\"role\":\"" + rl + "\",\"name\":\"" + Esc(nm) + "\",\"bounds\":" + bd + ",\"offscreen\":" + (off ? "true" : "false") + ",\"enabled\":" + (en ? "true" : "false") + ",\"depth\":" + (d + 1) + "}");
            try { qEl.Enqueue(child); qD.Enqueue(d + 1); } catch {}
            AutomationElement nx = null;
            try { nx = walker.GetNextSibling(child); } catch { nx = null; }
            child = nx;
          }
        }
        truncated = (nodes.Count >= maxNodes);
      }
    } catch (Exception ex) {
      return "{\"error\":\"" + Esc(ex.Message) + "\",\"ms\":" + sw.ElapsedMilliseconds + "}";
    }
    return "{\"name\":\"" + Esc(rootName) + "\",\"role\":\"" + rootRole + "\",\"bounds\":" + rootBounds +
      ",\"count\":" + nodes.Count + ",\"truncated\":" + (truncated ? "true" : "false") + ",\"ms\":" + sw.ElapsedMilliseconds +
      ",\"nodes\":[" + string.Join(",", nodes.ToArray()) + "]}";
  }

}
"@
Log "C# compiled"
try { Write-Output ("dpi_aware=" + [Hq]::SetProcessDPIAware()) } catch { Log ("dpi err: " + $_.Exception.Message) }
} catch {
  Log ("C# COMPILE ERROR: " + $_.Exception.Message)
  if ($_.Exception.InnerException) { Log ("inner: " + $_.Exception.InnerException.Message) }
  if ($_.Exception.Errors) { foreach ($e in $_.Exception.Errors) { Log ("compile: " + $e.ToString()) } }
  throw
}

$Vk = @{
  'ctrl'=0x11; 'alt'=0x12; 'shift'=0x10; 'win'=0x5B; 'super'=0x5B; 'tab'=0x09; 'enter'=0x0D; 'return'=0x0D;
  'esc'=0x1B; 'escape'=0x1B; 'space'=0x20; 'backspace'=0x08; 'delete'=0x2E; 'del'=0x2E; 'insert'=0x2D;
  'up'=0x26; 'down'=0x28; 'left'=0x25; 'right'=0x27; 'home'=0x24; 'end'=0x23; 'pageup'=0x21; 'pagedown'=0x22;
  'f1'=0x70; 'f2'=0x71; 'f3'=0x72; 'f4'=0x73; 'f5'=0x74; 'f6'=0x75; 'f7'=0x76; 'f8'=0x77; 'f9'=0x78; 'f10'=0x79; 'f11'=0x7A; 'f12'=0x7B;
  'minus'=0xBD; 'equal'=0xBB; 'comma'=0xBC; 'period'=0xBE; 'slash'=0xBF; 'backslash'=0xDC; 'semicolon'=0xBA; 'quote'=0xDE; 'bracketleft'=0xDB; 'bracketright'=0xDD; 'grave'=0xC0; 'printscreen'=0x2C
}
function GetVk($name) {
  $n = $name.ToLower()
  if ($Vk.ContainsKey($n)) { return [byte]$Vk[$n] }
  if ($n.Length -eq 1) {
    $c = [int][char]$n.ToUpper()
    if ($c -ge 48 -and $c -le 57) { return [byte]$c }
    if ($c -ge 65 -and $c -le 90) { return [byte]$c }
  }
  throw ("unknown key: " + $name)
}

function Handle($req) {
  $cmd = [string]$req.cmd
  switch ($cmd) {
    'ping' {
      return @{ ok=$true; user=[Environment]::UserName; session=(Get-Process -Id $PID).SessionId; screen="$( [System.Windows.Forms.SystemInformation]::PrimaryMonitorSize.Width )x$( [System.Windows.Forms.SystemInformation]::PrimaryMonitorSize.Height )"; virtual="$([System.Windows.Forms.SystemInformation]::VirtualScreen)"; dpi_x=([System.Windows.Forms.SystemInformation]::PrimaryMonitorSize.Width); ts=(Get-Date).ToString('s') }
    }
    'shot' {
      $maxw = 0; if ($req.max_width) { $maxw = [int]$req.max_width }
      $jq = 0; if ($req.jpeg_quality) { $jq = [int]$req.jpeg_quality }
      if ($req.region) { $r = $req.region; $s = [Hq]::Shot('region', [int]$r[0], [int]$r[1], [int]$r[2], [int]$r[3], $maxw, $jq) }
      else { $s = [Hq]::Shot('virtual', 0, 0, 0, 0, $maxw, $jq) }
      $i = $s.IndexOf('|')
      return @{ ok=$true; dims=$s.Substring(0, $i); b64=$s.Substring($i+1) }
    }
    'windows' {
      return @{ ok=$true; windows=[Hq]::Windows() }
    }
    'move' {
      [Hq]::Move([int]$req.x, [int]$req.y); return @{ ok=$true }
    }
    'click' {
      [Hq]::Move([int]$req.x, [int]$req.y)
      Start-Sleep -Milliseconds 60
      $btn = 'left'; if ($req.button) { $btn = [string]$req.button }
      $n = 1; if ($req.count) { $n = [int]$req.count }
      if ($req.double) { $n = 2 }
      for ($i = 0; $i -lt $n; $i++) {
        [Hq]::Button($btn); Start-Sleep -Milliseconds 40; [Hq]::ButtonUp($btn)
        Start-Sleep -Milliseconds 80
      }
      return @{ ok=$true; x=[int]$req.x; y=[int]$req.y; button=$btn; count=$n }
    }
    'down' { [Hq]::Move([int]$req.x, [int]$req.y); Start-Sleep -Milliseconds 60; [Hq]::Button([string]$req.button); return @{ ok=$true } }
    'up' { [Hq]::ButtonUp([string]$req.button); return @{ ok=$true } }
    'drag' {
      [Hq]::Move([int]$req.x1, [int]$req.y1); Start-Sleep -Milliseconds 80
      $btn = 'left'; if ($req.button) { $btn = [string]$req.button }
      [Hq]::Button($btn); Start-Sleep -Milliseconds 80
      $steps = 12
      for ($i = 1; $i -le $steps; $i++) {
        $x = [int]([int]$req.x1 + ([int]$req.x2 - [int]$req.x1) * $i / $steps)
        $y = [int]([int]$req.y1 + ([int]$req.y2 - [int]$req.y1) * $i / $steps)
        [Hq]::Move($x, $y); Start-Sleep -Milliseconds 15
      }
      Start-Sleep -Milliseconds 80; [Hq]::ButtonUp($btn)
      return @{ ok=$true }
    }
    'scroll' {
      if ($req.x -ne $null) { [Hq]::Move([int]$req.x, [int]$req.y); Start-Sleep -Milliseconds 50 }
      $d = 120; if ($req.delta) { $d = [int]$req.delta }
      $n = 1; if ($req.count) { $n = [int]$req.count }
      for ($i = 0; $i -lt $n; $i++) { [Hq]::Wheel($d); Start-Sleep -Milliseconds 60 }
      return @{ ok=$true }
    }
    'type' {
      $t = [string]$req.text
      if ($req.clear) { [Hq]::Combo([byte[]]@(0x11), 0x41); Start-Sleep -Milliseconds 80 }
      $n = [Hq]::TypeUnicode($t)
      return @{ ok=$true; chars=$t.Length; events=$n }
    }
    'key' {
      $k = [string]$req.key
      $parts = $k -split '\+'
      if ($parts.Length -eq 1) {
        $vk = GetVk $parts[0]
        if ($req.repeat) { $r = [int]$req.repeat; for ($i=0; $i -lt $r; $i++) { [Hq]::KeyTap($vk); Start-Sleep -Milliseconds 50 } }
        else { [Hq]::KeyTap($vk) }
      } else {
        $mods = New-Object System.Collections.Generic.List[byte]
        for ($i = 0; $i -lt $parts.Length - 1; $i++) { $mods.Add((GetVk $parts[$i])) }
        $vk = GetVk $parts[$parts.Length - 1]
        [Hq]::Combo($mods.ToArray(), $vk)
      }
      return @{ ok=$true; key=$k }
    }
    'window' {
      # list windows with pid->process name
      $list = @()
      foreach ($line in [Hq]::Windows()) {
        $p = $line.Split('|')
        if ($p.Length -ge 5) {
          $pn = ''
          try { $pn = (Get-Process -Id ([int]$p[1]) -ErrorAction Stop).ProcessName } catch {}
          $list += @{ hwnd=$p[0]; pid=[int]$p[1]; rect=$p[2]; cls=$p[3]; title=$p[4]; proc=$pn }
        }
      }
      return @{ ok=$true; windows=$list }
    }
    'foreground' {
      $h = [Hq]::GetForegroundWindow()
      $pid2 = [uint32]0; [void][Hq]::GetWindowThreadProcessId($h, [ref]$pid2)
      $pn = ''; try { $pn = (Get-Process -Id ([int]$pid2) -ErrorAction Stop).ProcessName } catch {}
      return @{ ok=$true; hwnd=$h.ToInt64(); pid=[int]$pid2; proc=$pn }
    }
    'focus' {
      $r = [Hq]::SetForegroundWindow([IntPtr][long]$req.hwnd)
      return @{ ok=$true; result=$r }
    }
    'launch' {
      $p = [string]$req.path
      $arg = ''; if ($req.args) { $arg = [string]$req.args }
      if ($arg) { Start-Process -FilePath $p -ArgumentList $arg } else { Start-Process -FilePath $p }
      return @{ ok=$true }
    }
    'uia_snapshot' {
      $h = [long][Hq]::GetForegroundWindow().ToInt64()
      if ($req.hwnd) { $h = [long]$req.hwnd }
      $max = 200; if ($req.max_nodes) { $max = [int]$req.max_nodes }
      $s = [Hq]::UiSnapshot([string]$h, $max)
      if ($s.StartsWith('{"error"')) { return @{ __raw = ('{"ok":false,"hwnd":' + $h + ',' + $s.Substring(1)) } }
      return @{ __raw = ('{"ok":true,"hwnd":' + $h + ',' + $s.Substring(1)) }
    }
    'uia_find' {
      $h = [long][Hq]::GetForegroundWindow().ToInt64()
      if ($req.hwnd) { $h = [long]$req.hwnd }
      $pat = [string]$req.text
      $s = [Hq]::UiSnapshot([string]$h, 400)
      $obj = $s | ConvertFrom-Json
      if ($obj.error) { return @{ ok=$false; error=$obj.error } }
      $found = @()
      foreach ($n in $obj.nodes) {
        if ($n.name -and $n.bounds.width -gt 0 -and ([string]$n.name).ToLower().Contains($pat.ToLower())) {
          $cx = [int]($n.bounds.x + $n.bounds.width / 2); $cy = [int]($n.bounds.y + $n.bounds.height / 2)
          $found += @{ role=$n.role; name=$n.name; bounds=$n.bounds; cx=$cx; cy=$cy }
          if ($found.Count -ge 10) { break }
        }
      }
      return @{ ok=$true; hwnd=$h; count=$found.Count; matches=$found }
    }
    'quit' { $global:HqQuit = $true; return @{ ok=$true; bye=$true } }
    default { return @{ ok=$false; error=("unknown cmd: " + $cmd) } }
  }
}

Log ("worker start user=" + [Environment]::UserName + " pid=" + $PID)
$listener = $null
for ($try = 0; $try -lt 20; $try++) {
  try { $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port); $listener.Start(); break }
  catch { Log ("bind retry " + $try + ": " + $_.Exception.Message); Start-Sleep -Seconds 2 }
}
if (-not $listener) { Log "bind failed, exit"; exit 1 }
Log ("listening on 127.0.0.1:" + $Port)

while ($true) {
  if ($global:HqQuit) { Log "quit requested"; break }
  try {
    if (-not $listener.Pending()) { Start-Sleep -Milliseconds 25; continue }
    $client = $listener.AcceptTcpClient()
    $client.ReceiveTimeout = 30000
    $client.SendTimeout = 60000
    $stream = $client.GetStream()
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
    $line = $reader.ReadLine()
    $resp = $null
    if ($line) {
      try {
        $req = $line | ConvertFrom-Json
        $resp = Handle $req
      } catch { $resp = @{ ok=$false; error=$_.Exception.Message } }
    } else { $resp = @{ ok=$false; error='empty request' } }
    if ($resp -is [hashtable] -and $resp.ContainsKey('__raw')) { $json = [string]$resp['__raw'] } else { $json = $resp | ConvertTo-Json -Depth 6 -Compress }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json + "`n")
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    $client.Close()
  } catch {
    Log ("loop error: " + $_.Exception.Message)
    try { $client.Close() } catch {}
    Start-Sleep -Milliseconds 200
  }
}
