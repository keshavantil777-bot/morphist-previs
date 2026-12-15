// Morphist Previs.exe: a tiny windowless starter. Runs app\launch.mjs with Node, then brings the studio window to the front.
// Built by "npm run install-app" with the C# compiler that ships with Windows.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class FrameZero {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

  static IntPtr FindStudio() {
    IntPtr hit = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(300);
      GetWindowText(h, sb, 300);
      string t = sb.ToString();
      if (!t.StartsWith("Morphist Previs") && !t.StartsWith("FrameZero Studio")) return true;   // old title: a window opened before the rename
      uint pid; GetWindowThreadProcessId(h, out pid);
      try {
        string p = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant();
        if (p == "chrome" || p == "msedge" || p == "chromium") { hit = h; return false; }
      } catch { }
      return true;
    }, IntPtr.Zero);
    return hit;
  }

  static string FindNode() {
    string pf = Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
    string std = Path.Combine(pf, "nodejs", "node.exe");
    if (File.Exists(std)) return std;
    foreach (string d in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
      try { string f = Path.Combine(d.Trim().Trim('"'), "node.exe"); if (File.Exists(f)) return f; } catch { }
    }
    return null;
  }

  // Makes the app findable in the Start menu. Done here because this runs as the user, outside any other app's sandbox.
  static void StartMenu(string exe) {
    try {
      string lnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Morphist Previs.lnk");
      if (File.Exists(lnk)) return;
      object sh = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
      object s = sh.GetType().InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { lnk });
      s.GetType().InvokeMember("TargetPath", BindingFlags.SetProperty, null, s, new object[] { exe });
      s.GetType().InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, s, new object[] { Path.GetDirectoryName(exe) });
      s.GetType().InvokeMember("Save", BindingFlags.InvokeMethod, null, s, null);
    } catch { }
  }

  static int Fail(string msg) { MessageBox.Show(msg, "Morphist Previs", MessageBoxButtons.OK, MessageBoxIcon.Warning); return 1; }

  [STAThread]
  static int Main() {
    bool first;
    using (new Mutex(true, "FrameZeroStudioLauncher", out first)) {
      if (!first) return 0;                       // double-clicked twice: the first one is still opening the window
      string exe = Assembly.GetExecutingAssembly().Location, root = Path.GetDirectoryName(exe);
      string node = FindNode();
      if (node == null) return Fail("Morphist Previs needs Node.js.\n\nInstall it from nodejs.org, then open Morphist Previs again.");
      string script = Path.Combine(root, "app", "launch.mjs");
      if (!File.Exists(script)) return Fail("The Morphist Previs files are missing. Keep this program inside the framezero-studio folder and use the desktop shortcut.");
      StartMenu(exe);

      IntPtr win = FindStudio();
      bool open = win != IntPtr.Zero;
      var psi = new ProcessStartInfo(node, "\"" + script + "\"" + (open ? " --no-window" : "")) {
        UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, WorkingDirectory = root, StandardErrorEncoding = Encoding.UTF8
      };
      var err = new StringBuilder();
      using (Process p = Process.Start(psi)) {
        p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) lock (err) err.AppendLine(e.Data); };
        p.BeginErrorReadLine();
        if (open) { if (IsIconic(win)) ShowWindow(win, 9); SetForegroundWindow(win); }
        for (int i = 0; !open && i < 150; i++) {  // window appears: show it large, in front
          win = FindStudio();
          if (win != IntPtr.Zero) { ShowWindow(win, 3); SetForegroundWindow(win); open = true; break; }
          if (p.HasExited && p.ExitCode != 0) break;
          Thread.Sleep(100);
        }
        if (p.WaitForExit(90000) && p.ExitCode != 0) { p.WaitForExit(); lock (err) return Fail(err.ToString().Trim()); }
      }
      return 0;
    }
  }
}
