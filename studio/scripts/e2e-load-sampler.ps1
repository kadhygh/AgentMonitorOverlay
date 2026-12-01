# The e2e run's load, sampled for scripts/e2e-load-reporter.mjs (2026-12-01, the user: 按实际的负载和时间给用例分组).
# Every -Every ms one line on stdout:  busy,total|pid:ppid:cpu:ws;pid:ppid:cpu:ws;...
#   busy, total  the machine's CPU time so far (all cores, 100 ns): busy = kernel + user - idle
#   pid:ppid:cpu:ws  every process under -Root (the Playwright runner: its workers and all they started), its CPU time
#                    so far (100 ns) and working set (bytes). One whose parent is gone stays in while it lives.
# A process snapshot and a few handles a sample (a few ms), not WMI (Win32_Process: 165 ms, a tenth of a core at 1/s).
# Ends with the runner.
param([int]$Root, [int]$Every = 500)

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class AmoLoad {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PE32 {
    public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID;
    public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct PMC { public uint cb, PageFaultCount; public UIntPtr PeakWorkingSetSize, WorkingSetSize, a, b, c, d, PagefileUsage, PeakPagefileUsage; }
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr h, ref PE32 e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr h, ref PE32 e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
  [DllImport("psapi.dll")] static extern bool GetProcessMemoryInfo(IntPtr h, out PMC c, uint cb);

  static HashSet<uint> kept = new HashSet<uint>();

  public static string Tick(uint root) {
    var parent = new Dictionary<uint, uint>();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    var e = new PE32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE32));
    if (Process32FirstW(snap, ref e)) do { parent[e.th32ProcessID] = e.th32ParentProcessID; } while (Process32NextW(snap, ref e));
    CloseHandle(snap);
    var children = new Dictionary<uint, List<uint>>();
    foreach (var kv in parent) { List<uint> l; if (!children.TryGetValue(kv.Value, out l)) children[kv.Value] = l = new List<uint>(); l.Add(kv.Key); }
    var tree = new HashSet<uint>();
    var q = new Queue<uint>();
    q.Enqueue(root);
    foreach (var p in kept) if (parent.ContainsKey(p)) q.Enqueue(p);
    while (q.Count > 0) {
      var p = q.Dequeue();
      if (p == 0 || !tree.Add(p)) continue;
      List<uint> c; if (children.TryGetValue(p, out c)) foreach (var x in c) q.Enqueue(x);
    }
    long idle, kernel, user; GetSystemTimes(out idle, out kernel, out user);
    var sb = new StringBuilder();
    sb.Append(kernel + user - idle).Append(',').Append(kernel + user).Append('|');
    var now = new HashSet<uint>();
    foreach (var p in tree) {
      uint pp; if (!parent.TryGetValue(p, out pp)) continue;
      IntPtr h = OpenProcess(0x1000, false, p);
      if (h == IntPtr.Zero) continue;
      long cr, ex, k, u; PMC m;
      bool timed = GetProcessTimes(h, out cr, out ex, out k, out u);
      bool sized = GetProcessMemoryInfo(h, out m, (uint)Marshal.SizeOf(typeof(PMC)));
      CloseHandle(h);
      if (!timed) continue;
      now.Add(p);
      sb.Append(p).Append(':').Append(pp).Append(':').Append(k + u).Append(':').Append(sized ? (ulong)m.WorkingSetSize : 0).Append(';');
    }
    kept = now;
    return sb.ToString();
  }
}
"@

$runner = [Diagnostics.Process]::GetProcessById($Root)
while (-not $runner.HasExited) {
  [Console]::Out.WriteLine([AmoLoad]::Tick([uint32]$Root))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds $Every
}
