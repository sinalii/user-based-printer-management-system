using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

internal sealed class Package
{
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr OpenSCManager(string host, string database, int access);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateService(IntPtr manager, string name, string display, int access,
        int type, int startup, int errorMode, string command, string group, IntPtr tag,
        string dependencies, string account, string password);
    [DllImport("advapi32.dll")]
    static extern bool CloseServiceHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool MoveFileEx(string from, string to, int flags);

    readonly string id, root, state, service, account, runner, config, setup, key;
    internal Package(string agentId)
    {
        if (!Regex.IsMatch(agentId, @"\A[A-Za-z0-9_-]{1,64}\z"))
            throw new ArgumentException("Check the agent ID.");
        id = agentId;
        service = "PmsPrintAgent-" + id;
        account = @"NT SERVICE\" + service;
        root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PrintPilot Agent-" + id);
        state = Path.Combine(root, "State");
        runner = Path.Combine(root, "PrintAgent.exe");
        config = Path.Combine(state, "agent.json");
        setup = Path.Combine(root, "Setup.exe");
        key = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PrintPilotAgent-" + id;
    }

    void Register()
    {
        IntPtr manager = OpenSCManager(null, null, 3);
        if (manager == IntPtr.Zero) throw new Win32Exception();
        try
        {
            string command = "\"" + runner + "\" \"" + config + "\"";
            // Own process, automatic startup, normal error control.
            IntPtr handle = CreateService(manager, service, "PrintPilot Agent (" + id + ")",
                1, 0x10, 2, 1, command, null, IntPtr.Zero, "Spooler\0\0", account, null);
            if (handle == IntPtr.Zero) throw new Win32Exception();
            CloseServiceHandle(handle);
        }
        finally { CloseServiceHandle(manager); }
    }

    void ServiceCommand(string arguments)
    {
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe"), arguments)
            { UseShellExecute = false, CreateNoWindow = true };
        using (var process = Process.Start(start))
        {
            process.WaitForExit();
            if (process.ExitCode != 0) throw new Win32Exception(process.ExitCode);
        }
    }

    void WriteState(AgentConfig settings, string token)
    {
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(true, false);
        var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        foreach (var sid in new[] { WellKnownSidType.BuiltinAdministratorsSid, WellKnownSidType.LocalSystemSid })
            security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid, null),
                FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(account, FileSystemRights.Modify,
            inherit, PropagationFlags.None, AccessControlType.Allow));
        Directory.CreateDirectory(state, security);
        File.WriteAllText(config, new JavaScriptSerializer().Serialize(settings));
        var clear = Encoding.ASCII.GetBytes(token);
        try
        {
            File.WriteAllBytes(Path.Combine(state, "service-token.dpapi"),
                ProtectedData.Protect(clear, null, DataProtectionScope.LocalMachine));
        }
        finally { Array.Clear(clear, 0, clear.Length); }
        File.WriteAllText(Path.Combine(state, "setup.pending"), "");
    }

    static void EnablePrintLog()
    {
        using (var channel = new System.Diagnostics.Eventing.Reader.EventLogConfiguration(
            "Microsoft-Windows-PrintService/Operational"))
        {
            if (channel.IsEnabled) return;
            channel.IsEnabled = true;
            channel.SaveChanges();
        }
    }

    public bool IsInstalled()
    {
        using (var entry = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + service))
        {
            if (entry == null) return false;
            if (!String.Equals(entry.GetValue("ImagePath") as string, "\"" + runner + "\" \"" + config + "\"", StringComparison.OrdinalIgnoreCase)
                || !File.Exists(config) || !File.Exists(runner))
                throw new InvalidOperationException("Unexpected PrintPilot installation. Check the service path and configuration.");
            return true;
        }
    }

    internal static void ReplaceAgent(string target, Stream payload, Action start)
    {
        string staged = target + "." + Guid.NewGuid().ToString("N");
        string backup = staged + ".bak";
        try
        {
            using (var output = new FileStream(staged, FileMode.CreateNew, FileAccess.Write))
                payload.CopyTo(output);
            File.Replace(staged, target, backup);
            try { start(); }
            catch
            {
                File.Replace(backup, target, null);
                throw;
            }
            File.Delete(backup);
        }
        finally { File.Delete(staged); }
    }

    public void Update()
    {
        if (!IsInstalled()) throw new InvalidOperationException("PrintPilot service not found.");
        EnablePrintLog();
        using (var controller = new ServiceController(service))
        using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("PrintAgent.exe"))
        {
            bool running = controller.Status == ServiceControllerStatus.Running;
            var timeout = TimeSpan.FromSeconds(30);
            if (running) controller.Stop();
            controller.WaitForStatus(ServiceControllerStatus.Stopped, timeout);
            try
            {
                ReplaceAgent(runner, payload, delegate {
                    if (!running) return;
                    controller.Start();
                    controller.WaitForStatus(ServiceControllerStatus.Running, timeout);
                });
            }
            catch
            {
                controller.Refresh();
                if (running && controller.Status == ServiceControllerStatus.Stopped) controller.Start();
                throw;
            }
        }
    }

    public void Install(AgentConfig settings, string token)
    {
        if (Directory.Exists(root) || Registry.GetValue(@"HKEY_LOCAL_MACHINE\" + key, "DisplayName", null) != null)
            throw new InvalidOperationException("This installation already exists. Check Windows Settings > Apps.");
        using (var existing = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + service))
            if (existing != null) throw new InvalidOperationException("A service already uses this agent ID. It was left unchanged.");
        EnablePrintLog();
        bool registered = false;
        Directory.CreateDirectory(root);
        try
        {
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("PrintAgent.exe"))
            using (var file = File.Open(runner, FileMode.CreateNew)) source.CopyTo(file);
            File.Copy(Assembly.GetExecutingAssembly().Location, setup);
            Register();
            registered = true;
            WriteState(settings, token);
            ServiceCommand("failure " + service + " reset= 86400 actions= restart/60000/restart/60000/restart/60000");
            using (var entry = Registry.LocalMachine.CreateSubKey(key))
            {
                entry.SetValue("DisplayName", "PrintPilot Agent (" + id + ")");
                entry.SetValue("DisplayVersion", "2.0.0");
                entry.SetValue("Publisher", "PrintPilot");
                entry.SetValue("UninstallString", "\"" + setup + "\" /remove " + id);
                entry.SetValue("NoModify", 1);
                entry.SetValue("NoRepair", 1);
            }
            using (var controller = new ServiceController(service))
            {
                controller.Start();
                controller.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(20));
                string ready = Path.Combine(state, "setup.ready");
                for (int i = 0; i < 80; i++)
                {
                    if (File.Exists(ready)) { File.Delete(ready); return; }
                    Thread.Sleep(250);
                    controller.Refresh();
                    if (controller.Status == ServiceControllerStatus.Stopped) break;
                }
            }
        }
        catch
        {
            if (registered) RemoveService();
            Registry.LocalMachine.DeleteSubKeyTree(key, false);
            Directory.Delete(root, true);
            throw;
        }
        throw new InvalidOperationException("Installed, but the server did not confirm check-in. The service will retry. Check HTTPS trust and service access. Log: " + Path.Combine(state, "agent.log"));
    }

    void RemoveService()
    {
        using (var controller = new ServiceController(service))
        {
            if (controller.Status != ServiceControllerStatus.Stopped)
            {
                if (controller.Status != ServiceControllerStatus.StopPending) controller.Stop();
                controller.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
            }
        }
        ServiceCommand("delete " + service);
    }

    public bool Remove()
    {
        if (!String.Equals(Assembly.GetExecutingAssembly().Location, setup, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Uninstall from Windows Settings > Apps.");
        using (var entry = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + service))
        {
            if (entry != null)
            {
                if (!String.Equals(entry.GetValue("ImagePath") as string, "\"" + runner + "\" \"" + config + "\"", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("The service path has changed. Check Windows Services.");
                RemoveService();
            }
        }
        if (Directory.Exists(state)) Directory.Delete(state, true);
        File.Delete(runner);
        // Keep deferred cleanup away from the path of any future installation.
        string retired = root + ".removed-" + Guid.NewGuid().ToString("N") + ".exe";
        File.Move(setup, retired);
        Registry.LocalMachine.DeleteSubKeyTree(key, false);
        bool scheduled = MoveFileEx(retired, null, 4);
        if (Directory.GetFileSystemEntries(root).Length == 0) Directory.Delete(root);
        return scheduled;
    }
}
