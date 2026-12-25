// Tably Relay as a Windows service. scripts/installer.mjs compiles this with the C# compiler that ships with Windows
// (.NET Framework 4, C# 5) and the setup (Setup.cs) registers it.
//
// The service runs `node <relay>\main.js` in the data folder (where its .env is) and writes the Relay's log to
// <data>\logs\relay.log (rolled over at 10 MB, one old file kept). To stop, it closes the Relay's stdin
// (RELAY_STOP_ON_STDIN_END=1 makes the Relay shut down cleanly) and kills it after 10 seconds. If the Relay
// exits on its own, this process exits with code 1, and Windows' recovery actions (set by the setup) start
// the service again.
//
// Automatic updates (src/updates.ts): <data>\updates\state says which version to run ("version=", empty = the
// installed one, else <data>\updates\versions\<version>\relay\main.js). When the Relay has installed an update it
// exits with 75 and this wrapper starts it again, in the new version. A new version starts on trial: it must write
// state=ok (after its health check) within TABLY_RELAY_TRIAL_SECONDS (120). If it exits first or stays silent, the
// wrapper rolls back: it stops it, puts the database back from the backup taken just before the update, marks the
// version failed and starts the previous one.
//
// Usage:  TablyRelayService.exe <node.exe> <main.js> <data folder>              (started by Windows)
//         TablyRelayService.exe --console <node.exe> <main.js> <data folder>    (in a terminal, for a test)

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;
using System.Text;
using System.Threading;

public class TablyRelayService : ServiceBase
{
    const long MaxLogBytes = 10L * 1024 * 1024;
    const int UpdateExitCode = 75;

    readonly string node;
    readonly string installed;
    readonly string data;
    readonly string updates;
    readonly int trialSeconds;
    readonly object gate = new object();
    readonly object logGate = new object();
    Process child;
    bool trial;
    StreamWriter log;
    volatile bool stopping;

    public TablyRelayService(string node, string script, string data)
    {
        ServiceName = "TablyRelay";
        CanStop = true;
        CanShutdown = true;
        this.node = node;
        this.installed = script;
        this.data = data;
        this.updates = Path.Combine(data, "updates");
        int seconds;
        string env = Environment.GetEnvironmentVariable("TABLY_RELAY_TRIAL_SECONDS");
        this.trialSeconds = env != null && int.TryParse(env, out seconds) && seconds > 0 ? seconds : 120;
    }

    public static int Main(string[] args)
    {
        bool console = args.Length == 4 && args[0] == "--console";
        int at = console ? 1 : 0;
        if (args.Length - at != 3)
        {
            Console.Error.WriteLine("Usage: TablyRelayService.exe [--console] <node.exe> <main.js> <data folder>");
            return 2;
        }
        var service = new TablyRelayService(args[at], args[at + 1], args[at + 2]);
        if (!console)
        {
            ServiceBase.Run(service);
            return 0;
        }
        Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
        {
            e.Cancel = true;
            service.Shutdown();
            Environment.Exit(0);
        };
        // Closing this program's stdin stops it too (tests start it with a pipe).
        var watcher = new Thread(delegate()
        {
            try { while (Console.In.Read() != -1) { } } catch (Exception) { }
            service.Shutdown();
            Environment.Exit(0);
        });
        watcher.IsBackground = true;
        service.Launch();
        watcher.Start();
        // The Relay exiting on its own ends this process (OnRelayExited); otherwise run until stopped.
        Thread.Sleep(Timeout.Infinite);
        return 0;
    }

    protected override void OnStart(string[] args)
    {
        Launch();
    }

    protected override void OnStop()
    {
        Shutdown();
    }

    protected override void OnShutdown()
    {
        Shutdown();
    }

    // --- update state (<data>\updates\state, key=value lines, written by the Relay too) ------------------------

    Dictionary<string, string> ReadState()
    {
        var d = new Dictionary<string, string>();
        string file = Path.Combine(updates, "state");
        for (int i = 0; i < 10; i++)
        {
            try
            {
                if (!File.Exists(file)) return d;
                foreach (var line in File.ReadAllLines(file))
                {
                    int eq = line.IndexOf('=');
                    if (eq > 0) d[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim();
                }
                return d;
            }
            catch (IOException)
            {
                // The Relay is replacing it this instant.
                d.Clear();
                Thread.Sleep(100);
            }
        }
        return d;
    }

    static string Get(Dictionary<string, string> d, string key)
    {
        string v;
        return d.TryGetValue(key, out v) ? v : "";
    }

    void WriteState(Dictionary<string, string> d)
    {
        Directory.CreateDirectory(updates);
        string file = Path.Combine(updates, "state");
        string tmp = file + ".wrapper";
        var lines = new List<string>();
        foreach (var key in new[] { "version", "previous", "state", "failed", "db", "backup" })
            lines.Add(key + "=" + Get(d, key));
        File.WriteAllLines(tmp, lines.ToArray());
        if (File.Exists(file)) File.Replace(tmp, file, null);
        else File.Move(tmp, file);
    }

    // --- running the Relay -----------------------------------------------------------------------------------

    void Launch()
    {
        lock (gate)
        {
            Directory.CreateDirectory(Path.Combine(data, "logs"));
            if (log == null) OpenLog();
            var state = ReadState();
            string version = Get(state, "version");
            string script = installed;
            if (version.Length > 0)
            {
                string candidate = Path.Combine(Path.Combine(Path.Combine(updates, "versions"), version), "relay\\main.js");
                if (File.Exists(candidate)) script = candidate;
                else Write("service: version " + version + " is missing; running the installed one");
            }
            trial = Get(state, "state") == "trial" && script != installed;

            var info = new ProcessStartInfo(node, "\"" + script + "\"");
            info.WorkingDirectory = data;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardInput = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            info.EnvironmentVariables["RELAY_STOP_ON_STDIN_END"] = "1";
            info.EnvironmentVariables["RELAY_UPDATE_DIR"] = updates;
            var p = new Process();
            p.StartInfo = info;
            p.EnableRaisingEvents = true;
            p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { Write(e.Data); };
            p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { Write(e.Data); };
            p.Exited += delegate(object s, EventArgs e) { OnRelayExited(p); };
            Write("service: starting " + node + " " + script + " in " + data + (trial ? " (update on trial)" : ""));
            child = p;
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            if (trial) WatchTrial(p);
        }
    }

    /** A new version must report healthy (state=ok) in time, or it is rolled back. */
    void WatchTrial(Process p)
    {
        var watcher = new Thread(delegate()
        {
            var deadline = DateTime.UtcNow.AddSeconds(trialSeconds);
            while (DateTime.UtcNow < deadline)
            {
                Thread.Sleep(500);
                lock (gate)
                {
                    if (child != p || !trial || stopping) return;
                    if (Get(ReadState(), "state") == "ok")
                    {
                        trial = false;
                        Write("service: the update reported healthy");
                        return;
                    }
                }
            }
            lock (gate)
            {
                if (child == p && trial && !stopping)
                    RollBack("it did not report healthy within " + trialSeconds + " s");
            }
        });
        watcher.IsBackground = true;
        watcher.Start();
    }

    void OnRelayExited(Process p)
    {
        lock (gate)
        {
            if (stopping || child != p) return;
            int code = p.ExitCode;
            if (trial)
            {
                RollBack("it exited with code " + code + " before reporting healthy");
                return;
            }
            if (code == UpdateExitCode)
            {
                Write("service: the Relay installed an update; starting it again");
                Launch();
                return;
            }
            Write("service: the Relay exited with code " + code + "; exiting so Windows restarts the service");
            CloseLog();
            // Not a clean stop: Windows treats it as a failure and runs the recovery actions (restart).
            Environment.Exit(1);
        }
    }

    /** Back to the previous version, with the database as it was just before the update. Call holding `gate`. */
    void RollBack(string reason)
    {
        var p = child;
        child = null;
        trial = false;
        var state = ReadState();
        string failed = Get(state, "version");
        Write("service: rolling back update " + failed + ": " + reason);
        try
        {
            if (p != null && !p.HasExited)
            {
                try { p.StandardInput.Close(); } catch (Exception) { }
                if (!p.WaitForExit(10000)) { p.Kill(); p.WaitForExit(5000); }
            }
        }
        catch (Exception e) { Write("service: stopping the update: " + e.Message); }

        string db = Get(state, "db");
        string backup = Get(state, "backup");
        if (db.Length > 0 && backup.Length > 0 && File.Exists(backup))
        {
            try
            {
                foreach (var suffix in new[] { "", "-wal", "-shm", "-journal" })
                    if (File.Exists(db + suffix)) File.Delete(db + suffix);
                File.Copy(backup, db);
                Write("service: database restored from " + backup);
            }
            catch (Exception e) { Write("service: could not restore the database: " + e.Message); }
        }
        var failedList = new List<string>(Get(state, "failed").Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries));
        if (failed.Length > 0 && !failedList.Contains(failed)) failedList.Add(failed);
        var next = new Dictionary<string, string>();
        next["version"] = Get(state, "previous");
        next["previous"] = "";
        next["state"] = "ok";
        next["failed"] = string.Join(",", failedList.ToArray());
        WriteState(next);
        Launch();
    }

    void Shutdown()
    {
        Process p;
        lock (gate)
        {
            stopping = true;
            p = child;
        }
        if (p == null || p.HasExited)
        {
            CloseLog();
            return;
        }
        Write("service: stopping the Relay");
        RequestTime(15000);
        try { p.StandardInput.Close(); } catch (Exception) { }
        if (!p.WaitForExit(10000))
        {
            Write("service: the Relay did not stop within 10 s; ending it");
            try { p.Kill(); } catch (Exception) { }
            p.WaitForExit(5000);
        }
        Write("service: stopped");
        CloseLog();
    }

    void RequestTime(int ms)
    {
        // Only meaningful when Windows started us; in --console mode there is no service controller.
        try { RequestAdditionalTime(ms); } catch (Exception) { }
    }

    // --- log -------------------------------------------------------------------------------------------------

    void OpenLog()
    {
        lock (logGate)
        {
            var file = Path.Combine(data, "logs", "relay.log");
            log = new StreamWriter(new FileStream(file, FileMode.Append, FileAccess.Write, FileShare.Read), new UTF8Encoding(false));
            log.AutoFlush = true;
        }
    }

    void CloseLog()
    {
        lock (logGate)
        {
            if (log != null) log.Dispose();
            log = null;
        }
    }

    void Write(string line)
    {
        if (line == null) return;
        lock (logGate)
        {
            if (log == null) return;
            if (log.BaseStream.Length > MaxLogBytes)
            {
                // Roll over: relay.log becomes relay.1.log (the older one is dropped).
                log.Dispose();
                var file = Path.Combine(data, "logs", "relay.log");
                var old = Path.Combine(data, "logs", "relay.1.log");
                if (File.Exists(old)) File.Delete(old);
                File.Move(file, old);
                log = new StreamWriter(new FileStream(file, FileMode.Append, FileAccess.Write, FileShare.Read), new UTF8Encoding(false));
                log.AutoFlush = true;
            }
            log.WriteLine(line);
        }
    }
}
