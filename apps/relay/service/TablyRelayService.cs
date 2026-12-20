// Tably Relay as a Windows service. scripts/installer.mjs compiles this with the C# compiler that ships with Windows
// (.NET Framework 4, C# 5) and the setup (Setup.cs) registers it.
//
// The service runs `node <relay>\main.js` in the data folder (where its .env is) and writes the Relay's log to
// <data>\logs\relay.log (rolled over at 10 MB, one old file kept). To stop, it closes the Relay's stdin
// (RELAY_STOP_ON_STDIN_END=1 makes the Relay shut down cleanly) and kills it after 10 seconds. If the Relay
// exits on its own, this process exits with code 1, and Windows' recovery actions (set by the setup) start
// the service again.
//
// Usage:  TablyRelayService.exe <node.exe> <main.js> <data folder>              (started by Windows)
//         TablyRelayService.exe --console <node.exe> <main.js> <data folder>    (in a terminal, for a test)

using System;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;
using System.Text;

public class TablyRelayService : ServiceBase
{
    const long MaxLogBytes = 10L * 1024 * 1024;

    readonly string node;
    readonly string script;
    readonly string data;
    readonly object gate = new object();
    Process child;
    StreamWriter log;
    volatile bool stopping;

    public TablyRelayService(string node, string script, string data)
    {
        ServiceName = "TablyRelay";
        CanStop = true;
        CanShutdown = true;
        this.node = node;
        this.script = script;
        this.data = data;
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
        service.Launch();
        service.child.WaitForExit();
        // The Relay exited on its own: OnRelayExited ends this process with 1. This is only a fallback.
        System.Threading.Thread.Sleep(10000);
        return 1;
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

    void Launch()
    {
        Directory.CreateDirectory(Path.Combine(data, "logs"));
        OpenLog();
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
        child = new Process();
        child.StartInfo = info;
        child.EnableRaisingEvents = true;
        child.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { Write(e.Data); };
        child.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { Write(e.Data); };
        child.Exited += OnRelayExited;
        Write("service: starting " + node + " " + script + " in " + data);
        child.Start();
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();
    }

    void OnRelayExited(object sender, EventArgs e)
    {
        if (stopping) return;
        Write("service: the Relay exited with code " + child.ExitCode + "; exiting so Windows restarts the service");
        CloseLog();
        // Not a clean stop: Windows treats it as a failure and runs the recovery actions (restart).
        Environment.Exit(1);
    }

    void Shutdown()
    {
        stopping = true;
        if (child == null || child.HasExited)
        {
            CloseLog();
            return;
        }
        Write("service: stopping the Relay");
        RequestTime(15000);
        try { child.StandardInput.Close(); } catch (Exception) { }
        if (!child.WaitForExit(10000))
        {
            Write("service: the Relay did not stop within 10 s; ending it");
            try { child.Kill(); } catch (Exception) { }
            child.WaitForExit(5000);
        }
        Write("service: stopped");
        CloseLog();
    }

    void RequestTime(int ms)
    {
        // Only meaningful when Windows started us; in --console mode there is no service controller.
        try { RequestAdditionalTime(ms); } catch (Exception) { }
    }

    void OpenLog()
    {
        lock (gate)
        {
            var file = Path.Combine(data, "logs", "relay.log");
            log = new StreamWriter(new FileStream(file, FileMode.Append, FileAccess.Write, FileShare.Read), new UTF8Encoding(false));
            log.AutoFlush = true;
        }
    }

    void CloseLog()
    {
        lock (gate)
        {
            if (log != null) log.Dispose();
            log = null;
        }
    }

    void Write(string line)
    {
        if (line == null) return;
        lock (gate)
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
