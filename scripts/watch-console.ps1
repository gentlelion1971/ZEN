# Run in Windows PowerShell on an isolated test desktop with ZEN already open.
# No screenshots, window titles, command lines, executable paths or prompt data.
param(
  [switch] $CompileOnly,
  [int] $ZenPid = 0,
  [ValidateRange(5,300)][int] $Seconds = 45
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows desktop required' }
if (-not ('ZenConsoleProbe' -as [type])) {
  Add-Type -ReferencedAssemblies System.dll,System.Management.dll,System.Windows.Forms.dll,System.Core.dll -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public sealed class ZenConsoleProbe {
  public class Row {
    public string at, kind, program;
    public int pid, parent;
    public bool descendant;
  }
  delegate void WinEvent(IntPtr hook, uint code, IntPtr hwnd, int obj, int child, uint thread, uint time);
  [DllImport("user32.dll", SetLastError=true)]
  static extern IntPtr SetWinEventHook(uint a, uint b, IntPtr module, WinEvent cb, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
  readonly List<Row> events = new List<Row>();
  readonly HashSet<int> tree = new HashSet<int>();
  public int missed;
  void Show(IntPtr hook, uint code, IntPtr hwnd, int obj, int child, uint thread, uint time) {
    if (obj != 0 || child != 0 || hwnd == IntPtr.Zero) return;
    var name = new StringBuilder(128);
    if (GetClassName(hwnd, name, name.Capacity)==0) { missed++; return; }
    string cls = name.ToString();
    if (cls!="ConsoleWindowClass" && cls!="CASCADIA_HOSTING_WINDOW_CLASS"
        && cls!="PseudoConsoleWindow") return;
    int id;
    GetWindowThreadProcessId(hwnd, out id);
    lock(events) events.Add(new Row {at=DateTime.UtcNow.ToString("o"), kind="show", pid=id, program=cls});
  }
  void Start(object sender, EventArrivedEventArgs args) {
    var p = args.NewEvent;
    var row = new Row {
      at=DateTime.FromFileTimeUtc(Convert.ToInt64(p["TIME_CREATED"])).ToString("o"),
      kind="start", pid=Convert.ToInt32(p["ProcessID"]), parent=Convert.ToInt32(p["ParentProcessID"]),
      program=Convert.ToString(p["ProcessName"])
    };
    lock(events) events.Add(row);
  }
  public Row[] Observe(int root, int seconds) {
    tree.Add(root);
    using (var children = new ManagementObjectSearcher("SELECT ProcessID,ParentProcessID FROM Win32_Process")) {
      var edges = new List<Tuple<int,int>>();
      foreach (var p in children.Get()) edges.Add(Tuple.Create(Convert.ToInt32(p["ParentProcessID"]),Convert.ToInt32(p["ProcessID"])));
      bool found;
      do {
        found=false;
        foreach (var edge in edges) if (tree.Contains(edge.Item1)) found |= tree.Add(edge.Item2);
      } while (found);
    }
    using (var watcher = new ManagementEventWatcher("SELECT * FROM Win32_ProcessStartTrace")) {
      watcher.EventArrived += Start;
      watcher.Start();
      WinEvent callback = Show;
      var handle = SetWinEventHook(0x8002,0x8002,IntPtr.Zero,callback,0,0,0);
      if (handle==IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
      try {
        Console.Error.WriteLine("Recording. Submit the synthetic test turns in ZEN now.");
        var clock = Stopwatch.StartNew();
        while (clock.Elapsed.TotalSeconds < seconds) {
          Application.DoEvents();
          System.Threading.Thread.Sleep(5);
        }
      } finally {
        UnhookWinEvent(handle);
        GC.KeepAlive(callback);
        watcher.Stop();
      }
    }
    lock(events) {
      events.Sort((a,b)=>String.CompareOrdinal(a.at,b.at));
      foreach (var e in events) {
        if (e.kind=="start") {
          if (tree.Contains(e.parent)) tree.Add(e.pid);
          else tree.Remove(e.pid);
        }
        e.descendant=tree.Contains(e.pid);
      }
      return events.FindAll(e=>e.descendant || e.kind=="show").ToArray();
    }
  }
}
'@
}
if ($CompileOnly) { return }
if (!$ZenPid) {
  $apps = @(Get-Process -Name ZEN -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0)
  if ($apps.Count -ne 1) { throw 'Supply -ZenPid with the main ZEN process ID.' }
  $ZenPid = $apps[0].Id
}
$app = Get-Process -Id $ZenPid
if ($app.ProcessName -notin @('ZEN', 'electron')) { throw 'Expected ZEN main process.' }

$probe = New-Object ZenConsoleProbe
$start = [DateTime]::UtcNow.ToString('o')
$rows = @($probe.Observe($ZenPid, $Seconds))
[ordered]@{
  startedUtc = $start
  finishedUtc = [DateTime]::UtcNow.ToString('o')
  rootPid = $ZenPid
  appExited = $app.HasExited
  unclassifiedShowEvents = $probe.missed
  consoleShowCandidates = @($rows | Where-Object kind -eq 'show').Count
  events = $rows
} | ConvertTo-Json -Depth 4
