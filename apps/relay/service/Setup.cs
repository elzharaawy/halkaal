// Tably Relay setup and uninstaller. scripts/installer.mjs compiles this twice with the C# compiler that ships with
// Windows (.NET Framework 4.x, C# 5: no $"", ?. or => members):
//   TablyRelaySetup-<version>.exe  with the release zip embedded (resource "payload.zip"): installs or upgrades;
//   uninstall.exe                  without it: removes. It is part of the payload, so it lands in Program Files.
// Both carry a version resource and can be Authenticode-signed (installer.mjs signs them when RELAY_SIGNTOOL_ARGS
// is set).
//
// Install (an administrator; it asks Windows to elevate when started without):
//   1. stops the TablyRelay service if it runs (an upgrade), and copies the payload to C:\Program Files\Tably\Relay:
//      relay\ (the Relay), apps\ (terminal, kitchen screen, console), node\node.exe, TablyRelayService.exe,
//      uninstall.exe;
//   2. registers the TablyRelay service (automatic, NT SERVICE\TablyRelay, restart 5 s / 15 s / 60 s after a failure);
//   3. makes C:\ProgramData\Tably\Relay (data\, logs\, .env) readable only by the service, SYSTEM and administrators;
//   4. allows the tablet port through Windows Firewall on Private networks, for the bundled node.exe only;
//   5. adds "Tably Relay" to Apps & features, starts the service and waits for its /health.
// An upgrade keeps the data folder and its .env, and clears downloaded updates (<data>\updates): the version it
// installs is the one to run.
//
//   TablyRelaySetup.exe [/quiet] [/api-url <url>] [/port 4100] [/console-port 4101] [/log <file>]
//   TablyRelaySetup.exe /extract <folder>          unpack the payload only (no administrator needed)
//   uninstall.exe [/quiet] [/remove-data [/force]]
//
// Exit codes: 0 done, 1 failed, 2 bad arguments, 1602 cancelled (the Windows Installer convention).

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

public static class Setup
{
    const string ServiceName = "TablyRelay";
    const string Account = "NT SERVICE\\TablyRelay";
    const string FirewallRule = "Tably Relay (tablets)";
    const string UninstallKey = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TablyRelay";
    const string PayloadName = "payload.zip";
    const int Cancelled = 1602;

    static readonly string App = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Tably\\Relay");
    static readonly string Data = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Tably\\Relay");

    static bool quiet;
    static StreamWriter logFile;
    static Action<string> onLog;

    [STAThread]
    public static int Main(string[] args)
    {
        // Known before the arguments are checked, so a quiet run never shows a message box.
        quiet = Array.Exists(args, delegate(string a)
        {
            string s = a.ToLowerInvariant().TrimStart('-', '/');
            return s == "quiet" || s == "q" || s == "s" || s == "extract" || s == "prepare-data";
        });
        Options o;
        try { o = Options.Parse(args); }
        catch (ArgumentException e)
        {
            Fail(e.Message + "\n\n" + Usage());
            return 2;
        }
        quiet = o.Quiet;
        if (o.Log != null) logFile = new StreamWriter(o.Log, true, new UTF8Encoding(false)) { AutoFlush = true };
        try
        {
            if (o.Extract != null)
            {
                if (!HasPayload()) throw new InvalidOperationException("This program has no payload to extract.");
                Extract(o.Extract);
                return 0;
            }
            if (o.PrepareData != null)
            {
                // For tests (test/installer.test.ts): only the data-folder steps of an install, which need no service
                // and so no administrator; the account stands in for NT SERVICE\TablyRelay.
                if (o.ApiUrl == null) throw new ArgumentException("/prepare-data needs /api-url <url>.");
                PrepareData(o.PrepareData, o.ApiUrl, o.Port > 0 ? o.Port : 4100, o.ConsolePort > 0 ? o.ConsolePort : 4101,
                    o.Account ?? WindowsIdentity.GetCurrent().Name);
                return 0;
            }
            bool uninstall = o.Uninstall || !HasPayload();
            if (!IsAdministrator()) return Elevate(args);
            if (uninstall) return RunUninstall(o, args);
            return RunInstall(o);
        }
        catch (Exception e)
        {
            Log("failed: " + e);
            Fail(e.Message);
            return 1;
        }
        finally
        {
            if (logFile != null) logFile.Dispose();
        }
    }

    static string Usage()
    {
        return "TablyRelaySetup.exe [/quiet] [/api-url <url>] [/port 4100] [/console-port 4101] [/log <file>]\n" +
            "TablyRelaySetup.exe /extract <folder>\n" +
            "uninstall.exe [/quiet] [/remove-data [/force]]";
    }

    // --- install --------------------------------------------------------------

    static int RunInstall(Options o)
    {
        var existing = ReadEnv(Path.Combine(Data, ".env"));
        string apiUrl = o.ApiUrl ?? Get(existing, "RELAY_API_URL") ?? (Build.DefaultApiUrl.Length > 0 ? Build.DefaultApiUrl : null);
        if (quiet)
        {
            if (apiUrl == null) throw new ArgumentException("Give the Tably cloud API address with /api-url <url>.");
            Install(o, apiUrl, existing);
            return 0;
        }
        return InstallWindow.Show(apiUrl, existing.Count > 0, delegate(string url) { Install(o, url, existing); });
    }

    static void Install(Options o, string apiUrl, Dictionary<string, string> existing)
    {
        Uri uri;
        if (!Uri.TryCreate(apiUrl, UriKind.Absolute, out uri) || (uri.Scheme != "https" && uri.Scheme != "http"))
            throw new ArgumentException("The Tably cloud API address must be an http(s) URL: " + apiUrl);
        int port = o.Port > 0 ? o.Port : ParseInt(Get(existing, "RELAY_PORT"), 4100);
        int consolePort = o.ConsolePort > 0 ? o.ConsolePort : ParseInt(Get(existing, "RELAY_CONSOLE_PORT"), 4101);
        Log("Tably Relay " + Build.Version + " setup");

        var service = FindService();
        if (service != null && service.Status != ServiceControllerStatus.Stopped)
        {
            Step("Stopping the running Relay for the upgrade");
            service.Stop();
            service.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(45));
        }

        // Automatic updates live in <data>\updates (versions, state, the database backup). What this setup installs is
        // now the version to run, so they go (the Relay downloads anything newer again).
        DeleteWithRetry(Path.Combine(Data, "updates"));

        Step("Copying the Relay to " + App);
        foreach (var part in new[] { "relay", "apps", "node" })
            DeleteWithRetry(Path.Combine(App, part));
        Extract(App);

        string exe = Path.Combine(App, "TablyRelayService.exe");
        string node = Path.Combine(App, "node\\node.exe");
        string binary = Quote(exe) + " " + Quote(node) + " " + Quote(Path.Combine(App, "relay\\main.js")) + " " + Quote(Data);
        if (service == null)
        {
            Step("Registering the TablyRelay service");
            Sc("create " + ServiceName + " binPath= " + ScQuote(binary) + " start= auto DisplayName= " + ScQuote("Tably Relay"));
        }
        else
        {
            Step("Updating the TablyRelay service");
            Sc("config " + ServiceName + " binPath= " + ScQuote(binary) + " start= auto");
        }
        Sc("config " + ServiceName + " obj= " + ScQuote(Account));
        Sc("description " + ServiceName + " " + ScQuote("Runs the Tably POS for this venue on the local network and syncs it with Tably cloud."));
        // Restart after a failure: 5 s, 15 s, then every 60 s; the count resets after a day without one.
        Sc("failure " + ServiceName + " reset= 86400 actions= restart/5000/restart/15000/restart/60000");
        Sc("failureflag " + ServiceName + " 1");

        // Before the service starts: it reads RELAY_API_URL from this .env.
        PrepareData(Data, apiUrl, port, consolePort, Account);

        Step("Allowing TCP " + port + " on Private networks");
        Run("netsh.exe", "advfirewall firewall delete rule name=" + Quote(FirewallRule), true);
        Run("netsh.exe", "advfirewall firewall add rule name=" + Quote(FirewallRule) +
            " dir=in action=allow protocol=TCP localport=" + port + " profile=private program=" + Quote(node) + " enable=yes");

        Step("Adding Tably Relay to Apps & features");
        using (var root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
        using (var key = root.CreateSubKey(UninstallKey))
        {
            string uninstaller = Path.Combine(App, "uninstall.exe");
            key.SetValue("DisplayName", "Tably Relay");
            key.SetValue("DisplayVersion", Build.Version);
            key.SetValue("Publisher", "Tably");
            key.SetValue("InstallLocation", App);
            key.SetValue("DisplayIcon", uninstaller);
            key.SetValue("UninstallString", Quote(uninstaller));
            key.SetValue("QuietUninstallString", Quote(uninstaller) + " /quiet");
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            key.SetValue("EstimatedSize", (int)(FolderBytes(App) / 1024), RegistryValueKind.DWord);
        }

        Step("Starting the Relay");
        service = FindService();
        service.Start();
        service.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
        string health = WaitForHealth(consolePort, TimeSpan.FromSeconds(60));
        if (health == null)
        {
            string relayLog = Path.Combine(Data, "logs\\relay.log");
            string tail = LogTail(relayLog, 20);
            Log("The Relay's log ends with:");
            foreach (var line in tail.Split('\n')) Log("    " + line.TrimEnd('\r'));
            throw new InvalidOperationException("The service started but the Relay does not answer on port " + consolePort +
                ".\n\nThe end of " + relayLog + ":\n" + tail);
        }
        Log("");
        Log("The Relay is running as the TablyRelay service (starts on boot, restarts after a failure).");
        Log("Console on this PC: http://127.0.0.1:" + consolePort + "/console/");
        Log("Log: " + Path.Combine(Data, "logs\\relay.log"));
    }

    // --- uninstall ------------------------------------------------------------

    static int RunUninstall(Options o, string[] args)
    {
        // Program Files cannot be emptied while this file runs from it: run a copy from the temp folder.
        string self = Assembly.GetExecutingAssembly().Location;
        if (self.StartsWith(App + "\\", StringComparison.OrdinalIgnoreCase))
        {
            string copy = Path.Combine(Path.GetTempPath(), "TablyRelayUninstall-" + Guid.NewGuid().ToString("N") + ".exe");
            File.Copy(self, copy);
            var p = Process.Start(new ProcessStartInfo(copy, JoinArgs(args)) { UseShellExecute = false });
            // Quiet: wait, so the caller gets the result (the copy deletes everything but this file, removed at reboot).
            if (!quiet) return 0;
            p.WaitForExit();
            MoveFileEx(self, null, MoveOnReboot);
            return p.ExitCode;
        }
        if (self.StartsWith(Path.GetTempPath(), StringComparison.OrdinalIgnoreCase)) MoveFileEx(self, null, MoveOnReboot);

        bool removeData = o.RemoveData;
        if (!quiet)
        {
            var answer = MessageBox.Show(
                "Remove the Tably Relay from this PC?\n\nThe POS on this venue's tablets stops working until a Relay runs again.",
                "Tably Relay", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.OK) return Cancelled;
            if (!removeData)
                removeData = MessageBox.Show(
                    "Delete the Relay's data too (" + Data + ")?\n\nKeep it if the Relay may be installed again on this PC.",
                    "Tably Relay", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }
        Uninstall(removeData, o.Force);
        if (!quiet) MessageBox.Show("The Tably Relay is removed.", "Tably Relay", MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }

    static void Uninstall(bool removeData, bool force)
    {
        var service = FindService();
        var env = ReadEnv(Path.Combine(Data, ".env"));
        if (removeData && !force && service != null && service.Status == ServiceControllerStatus.Running)
        {
            // The outbox lives in the data folder: deleting it with changes queued loses sales the cloud never saw.
            string health = WaitForHealth(ParseInt(Get(env, "RELAY_CONSOLE_PORT"), 4101), TimeSpan.FromSeconds(5));
            var m = health == null ? null : Regex.Match(health, "\"outbox\"\\s*:\\s*\\{[^}]*\"pending\"\\s*:\\s*(\\d+)");
            int pending = m != null && m.Success ? int.Parse(m.Groups[1].Value) : -1;
            if (pending != 0)
                throw new InvalidOperationException(pending > 0
                    ? pending + " changes have not reached Tably cloud yet. Connect the PC to the internet and wait for them, or use /force to lose them."
                    : "Could not ask the Relay whether changes are still waiting to upload. Use /force to delete its data anyway.");
        }
        if (service != null)
        {
            if (service.Status != ServiceControllerStatus.Stopped)
            {
                Step("Stopping the Relay");
                service.Stop();
                service.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(45));
            }
            Step("Removing the TablyRelay service");
            Sc("delete " + ServiceName);
            for (int i = 0; i < 50 && FindService() != null; i++) Thread.Sleep(200);
        }
        Run("netsh.exe", "advfirewall firewall delete rule name=" + Quote(FirewallRule), true);
        Step("Removing " + App);
        RemoveProgramFolder();
        // Downloaded updates are program files too (and hold a database backup).
        DeleteWithRetry(Path.Combine(Data, "updates"));
        DeleteIfEmpty(Path.GetDirectoryName(App));
        using (var root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            root.DeleteSubKeyTree(UninstallKey, false);
        if (removeData)
        {
            Step("Removing " + Data);
            DeleteWithRetry(Data);
            DeleteIfEmpty(Path.GetDirectoryName(Data));
        }
        else if (Directory.Exists(Data)) Log("Kept " + Data + " (the Relay's data and settings).");
        Log("The Tably Relay is removed.");
    }

    // --- payload --------------------------------------------------------------

    static bool HasPayload()
    {
        return Assembly.GetExecutingAssembly().GetManifestResourceInfo(PayloadName) != null;
    }

    /** Unzip the payload into `target`, refusing any entry that would land outside it. */
    static void Extract(string target)
    {
        string root = Path.GetFullPath(target).TrimEnd('\\') + "\\";
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(PayloadName))
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
        {
            foreach (var entry in zip.Entries)
            {
                string name = entry.FullName.Replace('/', '\\');
                if (name.StartsWith(".\\")) name = name.Substring(2);
                if (name.Length == 0) continue;
                string path = Path.GetFullPath(Path.Combine(root, name));
                if (!path.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Payload entry outside the target: " + entry.FullName);
                if (name.EndsWith("\\")) { Directory.CreateDirectory(path); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                entry.ExtractToFile(path, true);
            }
        }
    }

    // --- helpers --------------------------------------------------------------

    static ServiceController FindService()
    {
        foreach (var s in ServiceController.GetServices())
            if (string.Equals(s.ServiceName, ServiceName, StringComparison.OrdinalIgnoreCase)) return s;
        return null;
    }

    static string WaitForHealth(int port, TimeSpan wait)
    {
        var deadline = DateTime.UtcNow + wait;
        while (true)
        {
            try
            {
                using (var client = new WebClient())
                {
                    string body = client.DownloadString("http://127.0.0.1:" + port + "/health");
                    if (body.Contains("\"tably-relay\"")) return body;
                }
            }
            catch (WebException) { }
            if (DateTime.UtcNow > deadline) return null;
            Thread.Sleep(500);
        }
    }

    static void Sc(string arguments)
    {
        Run("sc.exe", arguments);
    }

    static void Run(string file, string arguments, bool ignoreExitCode = false)
    {
        Log("    " + file + " " + arguments);
        var info = new ProcessStartInfo(file, arguments)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        using (var p = Process.Start(info))
        {
            string output = p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd();
            p.WaitForExit();
            if (p.ExitCode != 0 && !ignoreExitCode)
                throw new InvalidOperationException(file + " failed (" + p.ExitCode + "): " + output.Trim());
        }
    }

    static string Quote(string s)
    {
        return "\"" + s + "\"";
    }

    /** sc.exe takes the whole value as one argument: inner quotes escaped. */
    static string ScQuote(string s)
    {
        return "\"" + s.Replace("\"", "\\\"") + "\"";
    }

    static string JoinArgs(string[] args)
    {
        var parts = new List<string>();
        foreach (var a in args) parts.Add(a.IndexOf(' ') >= 0 ? Quote(a) : a);
        return string.Join(" ", parts);
    }

    static void DeleteWithRetry(string path)
    {
        for (int i = 0; ; i++)
        {
            try
            {
                if (Directory.Exists(path)) Directory.Delete(path, true);
                return;
            }
            catch (Exception e)
            {
                if (!(e is IOException || e is UnauthorizedAccessException) || i >= 20) throw;
                // node.exe or a log may still be closing after the service stopped.
                Thread.Sleep(500);
            }
        }
    }

    /**
     * Program Files: everything goes. A file still locked after the retries (the uninstall.exe waiting for this copy
     * in quiet mode) is deleted at the next restart, and its folders after it.
     */
    static void RemoveProgramFolder()
    {
        try { DeleteWithRetry(App); return; }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        foreach (var f in Directory.GetFiles(App, "*", SearchOption.AllDirectories))
        {
            try { File.Delete(f); }
            catch (Exception) { MoveFileEx(f, null, MoveOnReboot); Log("    removed at the next restart: " + f); }
        }
        var dirs = new List<string>(Directory.GetDirectories(App, "*", SearchOption.AllDirectories));
        dirs.Sort(delegate(string a, string b) { return b.Length.CompareTo(a.Length); });
        dirs.Add(App);
        foreach (var d in dirs)
        {
            try { Directory.Delete(d); }
            catch (Exception) { MoveFileEx(d, null, MoveOnReboot); }
        }
    }

    static void DeleteIfEmpty(string path)
    {
        try { if (Directory.Exists(path) && Directory.GetFileSystemEntries(path).Length == 0) Directory.Delete(path); }
        catch (IOException) { }
    }

    /**
     * The data folder: data\, logs\ and the settings file .env the service reads at start (RELAY_API_URL), then the
     * rights: only the service account, SYSTEM and administrators. Existing settings are kept (an upgrade or a repair);
     * a .env without RELAY_API_URL gets it.
     *
     * The rights are set on the folder only and everything in it is reset to inherit them. Granting (OI)(CI) rights with
     * /T after /inheritance:r, as setups before 0.1.1 did, applies to folders but leaves a file such as .env with no
     * rights at all: the service could not read it, and Node reports that as ENOENT.
     */
    static void PrepareData(string data, string apiUrl, int port, int consolePort, string account)
    {
        Step("Preparing " + data);
        Directory.CreateDirectory(Path.Combine(data, "data"));
        Directory.CreateDirectory(Path.Combine(data, "logs"));
        string envFile = Path.Combine(data, ".env");
        var existing = ReadEnv(envFile);
        if (!File.Exists(envFile))
        {
            Step("Writing the Relay settings to " + envFile + " (Tably cloud " + apiUrl + ")");
            File.WriteAllLines(envFile, new[] {
                "# Tably Relay settings (written by setup; edit and restart the TablyRelay service to change them).",
                "NODE_ENV=production",
                "RELAY_API_URL=" + apiUrl,
                "RELAY_PORT=" + port,
                "RELAY_CONSOLE_PORT=" + consolePort,
                "RELAY_DB_PATH=" + Path.Combine(data, "data\\relay.sqlite").Replace('\\', '/'),
                "# The address tablets use, if the Relay picks the wrong network card:",
                "# RELAY_LAN_ADDRESS=192.168.1.20",
            }, new UTF8Encoding(false));
        }
        else if (Get(existing, "RELAY_API_URL") == null)
        {
            Step("Adding the Tably cloud address to " + envFile + " (" + apiUrl + ")");
            File.AppendAllText(envFile, Environment.NewLine + "RELAY_API_URL=" + apiUrl + Environment.NewLine,
                new UTF8Encoding(false));
        }
        else Step("Keeping the Relay settings in " + envFile + " (Tably cloud " + Get(existing, "RELAY_API_URL") + ")");

        Step("Letting only " + account + ", SYSTEM and administrators into " + data);
        Run("icacls.exe", Quote(data) + " /inheritance:r /grant:r SYSTEM:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F " +
            Quote(account + ":(OI)(CI)M") + " /Q");
        Run("icacls.exe", Quote(Path.Combine(data, "*")) + " /reset /T /C /Q");
        AssertCanRead(envFile, account);
    }

    /** The account must be allowed to read the file (and not denied), or the Relay cannot start. */
    static void AssertCanRead(string file, string account)
    {
        var sid = (SecurityIdentifier)new NTAccount(account).Translate(typeof(SecurityIdentifier));
        bool allowed = false, denied = false;
        foreach (FileSystemAccessRule rule in File.GetAccessControl(file).GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            if (!rule.IdentityReference.Equals(sid) || (rule.FileSystemRights & FileSystemRights.ReadData) == 0) continue;
            if (rule.AccessControlType == AccessControlType.Deny) denied = true;
            else allowed = true;
        }
        if (!allowed || denied)
            throw new InvalidOperationException(account + " cannot read " + file + ", so the Relay could not start.");
        Log("    " + account + " can read " + file);
    }

    /** The last lines of a log the service may still be writing. */
    static string LogTail(string file, int lines)
    {
        if (!File.Exists(file)) return "(" + file + " does not exist: the Relay wrote nothing)";
        using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            long start = Math.Max(0, stream.Length - 64 * 1024);
            stream.Seek(start, SeekOrigin.Begin);
            string text;
            using (var reader = new StreamReader(stream, Encoding.UTF8)) text = reader.ReadToEnd();
            var all = text.Replace("\r\n", "\n").TrimEnd('\n').Split('\n');
            int from = Math.Max(0, all.Length - lines);
            if (all.Length == 0 || (all.Length == 1 && all[0].Length == 0)) return "(the log is empty)";
            return string.Join("\n", all, from, all.Length - from);
        }
    }

    static long FolderBytes(string path)
    {
        long n = 0;
        foreach (var f in Directory.GetFiles(path, "*", SearchOption.AllDirectories)) n += new FileInfo(f).Length;
        return n;
    }

    static Dictionary<string, string> ReadEnv(string file)
    {
        var d = new Dictionary<string, string>();
        if (!File.Exists(file)) return d;
        string[] lines;
        try { lines = File.ReadAllLines(file); }
        catch (UnauthorizedAccessException)
        {
            // Setups before 0.1.1 left .env with no access at all (see PrepareData): let this setup read it again;
            // PrepareData then gives the folder's rights back to everything in it.
            Log("    " + file + " cannot be read (left so by an earlier setup): unlocking it");
            Run("icacls.exe", Quote(file) + " /grant *" + WindowsIdentity.GetCurrent().User.Value + ":(R)");
            lines = File.ReadAllLines(file);
        }
        foreach (var raw in lines)
        {
            string line = raw.Trim();
            int eq = line.IndexOf('=');
            if (line.StartsWith("#") || eq <= 0) continue;
            d[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim().Trim('"');
        }
        return d;
    }

    static string Get(Dictionary<string, string> d, string key)
    {
        string v;
        return d.TryGetValue(key, out v) && v.Length > 0 ? v : null;
    }

    static int ParseInt(string s, int fallback)
    {
        int n;
        return s != null && int.TryParse(s, out n) && n > 0 ? n : fallback;
    }

    static bool IsAdministrator()
    {
        return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
    }

    /** Start again as an administrator (Windows asks), and pass on its result. */
    static int Elevate(string[] args)
    {
        var info = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, JoinArgs(args))
        {
            UseShellExecute = true,
            Verb = "runas",
        };
        try
        {
            using (var p = Process.Start(info))
            {
                p.WaitForExit();
                return p.ExitCode;
            }
        }
        catch (Win32Exception)
        {
            // The UAC prompt was refused.
            return Cancelled;
        }
    }

    static void Step(string text)
    {
        Log("==> " + text);
    }

    static void Log(string text)
    {
        if (logFile != null) logFile.WriteLine(DateTime.Now.ToString("s") + " " + text);
        var a = onLog;
        if (a != null) a(text);
    }

    static void Fail(string message)
    {
        if (!quiet) MessageBox.Show(message, "Tably Relay setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    const int MoveOnReboot = 4; // MOVEFILE_DELAY_UNTIL_REBOOT: delete the file at the next restart

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool MoveFileEx(string existing, string replacement, int flags);

    // --- command line ---------------------------------------------------------

    sealed class Options
    {
        public bool Quiet, Uninstall, RemoveData, Force;
        public string ApiUrl, Log, Extract, PrepareData, Account;
        public int Port, ConsolePort;

        public static Options Parse(string[] args)
        {
            var o = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i].ToLowerInvariant();
                if (a.StartsWith("-")) a = "/" + a.TrimStart('-');
                switch (a)
                {
                    case "/quiet": case "/q": case "/s": o.Quiet = true; break;
                    case "/uninstall": o.Uninstall = true; break;
                    case "/remove-data": o.RemoveData = true; break;
                    case "/force": o.Force = true; break;
                    case "/api-url": o.ApiUrl = Value(args, ref i); break;
                    case "/log": o.Log = Path.GetFullPath(Value(args, ref i)); break;
                    case "/extract": o.Extract = Value(args, ref i); o.Quiet = true; break;
                    case "/prepare-data": o.PrepareData = Path.GetFullPath(Value(args, ref i)); o.Quiet = true; break;
                    case "/account": o.Account = Value(args, ref i); break;
                    case "/port": o.Port = ParsePort(Value(args, ref i)); break;
                    case "/console-port": o.ConsolePort = ParsePort(Value(args, ref i)); break;
                    default: throw new ArgumentException("Unknown option: " + args[i]);
                }
            }
            if (o.Force && !o.RemoveData) throw new ArgumentException("/force only goes with /remove-data.");
            return o;
        }

        static string Value(string[] args, ref int i)
        {
            if (i + 1 >= args.Length) throw new ArgumentException(args[i] + " needs a value.");
            return args[++i];
        }

        static int ParsePort(string s)
        {
            int n;
            if (!int.TryParse(s, out n) || n < 1 || n > 65535) throw new ArgumentException("Not a port: " + s);
            return n;
        }
    }

    // --- the setup window -----------------------------------------------------

    static class InstallWindow
    {
        public static int Show(string apiUrl, bool upgrade, Action<string> install)
        {
            Application.EnableVisualStyles();
            int result = Cancelled;
            var form = new Form
            {
                Text = "Tably Relay " + Build.Version + " setup",
                ClientSize = new Size(560, 360),
                FormBorderStyle = FormBorderStyle.FixedDialog,
                MaximizeBox = false,
                StartPosition = FormStartPosition.CenterScreen,
                Font = SystemFonts.MessageBoxFont,
            };
            var intro = new Label
            {
                Text = upgrade
                    ? "Upgrades the Tably Relay on this PC. Its data and settings are kept."
                    : "Installs the Tably Relay: the service that runs the POS for this venue's tablets on the local network and syncs it with Tably cloud.",
                Location = new Point(16, 16),
                Size = new Size(528, 40),
            };
            var urlLabel = new Label { Text = "Tably cloud API address", Location = new Point(16, 64), AutoSize = true };
            var url = new TextBox { Text = apiUrl ?? "https://", Location = new Point(16, 84), Width = 528, ReadOnly = upgrade };
            var log = new TextBox
            {
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                Location = new Point(16, 120),
                Size = new Size(528, 180),
            };
            var go = new Button { Text = upgrade ? "Upgrade" : "Install", Location = new Point(368, 316), Size = new Size(84, 28) };
            var close = new Button { Text = "Cancel", Location = new Point(460, 316), Size = new Size(84, 28) };
            form.Controls.AddRange(new Control[] { intro, urlLabel, url, log, go, close });
            form.AcceptButton = go;
            form.CancelButton = close;
            bool busy = false;
            onLog = delegate(string line)
            {
                if (log.IsHandleCreated) log.BeginInvoke((Action)delegate { log.AppendText(line + Environment.NewLine); });
            };
            form.FormClosing += delegate(object s, FormClosingEventArgs e) { if (busy) e.Cancel = true; };
            close.Click += delegate { form.Close(); };
            go.Click += delegate
            {
                busy = true;
                go.Enabled = close.Enabled = url.Enabled = false;
                string value = url.Text.Trim();
                var worker = new Thread(delegate()
                {
                    string error = null;
                    try { install(value); }
                    catch (Exception e) { error = e.Message; Log("failed: " + e); }
                    form.BeginInvoke((Action)delegate
                    {
                        busy = false;
                        close.Enabled = true;
                        close.Text = "Close";
                        if (error == null)
                        {
                            result = 0;
                            form.AcceptButton = close;
                        }
                        else
                        {
                            result = 1;
                            go.Enabled = url.Enabled = true;
                            MessageBox.Show(form, error, "Tably Relay setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        }
                    });
                });
                worker.IsBackground = true;
                worker.Start();
            };
            Application.Run(form);
            return result;
        }
    }
}
