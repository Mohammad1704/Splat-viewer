// SplatViewer.exe - tiny launcher so Windows shows "Splat Viewer" (with its own icon)
// in Explorer's "Open with" menu. It starts app.py with the Python environment that
// has PySide6 and passes the selected files on. Built by build_launcher.cmd.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("Splat Viewer")]
[assembly: AssemblyProduct("Splat Viewer")]
[assembly: AssemblyDescription("Gaussian splat viewer")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Program
{
    static string Quote(string a)
    {
        // Windows command-line quoting: double any backslashes before a closing quote.
        string s = a.Replace("\"", "\\\"");
        if (s.EndsWith("\\")) s += "\\";
        return "\"" + s + "\"";
    }

    [STAThread]
    static int Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string[] candidates = {
            Path.Combine(dir, @".venv\Scripts\pythonw.exe"),
            Path.GetFullPath(Path.Combine(dir, @"..\ScanMerge\.venv\Scripts\pythonw.exe")),
        };
        string py = null;
        foreach (string c in candidates) if (File.Exists(c)) { py = c; break; }
        if (py == null)
        {
            MessageBox.Show("No Python environment with PySide6 was found.\n\nRun setup_app.cmd in\n" + dir,
                "Splat Viewer", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 2;
        }
        var sb = new StringBuilder(Quote(Path.Combine(dir, "app.py")));
        foreach (string a in args) sb.Append(' ').Append(Quote(a));
        var psi = new ProcessStartInfo(py, sb.ToString());
        psi.UseShellExecute = false;
        psi.WorkingDirectory = dir;
        Process.Start(psi);
        return 0;
    }
}
