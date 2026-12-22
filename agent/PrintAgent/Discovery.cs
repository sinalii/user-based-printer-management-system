using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
using System.Threading;
using System.Threading.Tasks;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class Discovery
{
    private sealed class Worker
    {
        public CancellationTokenSource cancel;
        public Task task;
    }

    // Network shares are observed on their spooler host. TCP/IP and USB queues
    // installed locally are owned by this spooler, even for a network printer.
    private static List<object> Printers()
    {
        var printers = new List<object>();
        using (var search = new ManagementObjectSearcher(
            "SELECT Name, DriverName, PortName FROM Win32_Printer WHERE Local = TRUE AND Network = FALSE"))
        using (var results = search.Get())
        foreach (ManagementObject item in results)
        using (item)
        {
            string queue = Convert.ToString(item["Name"]);
            string driver = Convert.ToString(item["DriverName"]);
            string port = Convert.ToString(item["PortName"]);
            if (String.IsNullOrWhiteSpace(queue) || queue.Length > 200 || queue.Contains("\\") || queue.Contains("/") ||
                port.StartsWith(@"\\") || Regex.IsMatch(port, @"^(FILE:|PORTPROMPT:|NUL:|XPSPORT:|SHRFAX:)", RegexOptions.IgnoreCase) ||
                Regex.IsMatch(driver + " " + queue, "Microsoft Print to PDF|Microsoft XPS|OneNote|^Fax", RegexOptions.IgnoreCase))
                continue;
            printers.Add(new { queue, driver, port });
        }
        return printers;
    }

    internal static void Run(AgentConfig host, string directory, bool once, CancellationToken stop, Action<string> log)
    {
        using (var http = ApiClient.CreateTransport(AgentConfig.ReadToken(directory)))
            Monitor(host, directory, once, stop, log, http, Printers, PrintSpoolerMonitor.Read);
    }

    internal static void Monitor(AgentConfig host, string directory, bool once, CancellationToken stop, Action<string> log,
        System.Net.Http.HttpClient http, Func<List<object>> enumerate, Func<string,List<QueueJob>> readQueue)
    {
        var workers = new Dictionary<string,Worker>();
        var json = new JavaScriptSerializer();
        using (var lifetime = CancellationTokenSource.CreateLinkedTokenSource(stop))
        {
            var api = new ApiClient(host, http);
            try
            {
                do
                {
                    try
                    {
                        var printers = enumerate();
                        var response = api.RequestJson("discover", json.Serialize(new {
                            computerName = Environment.MachineName, printers, version = "2.0"
                        }), stop);
                        var approved = json.Deserialize<AgentConfig[]>(response);
                        if (approved == null) throw new InvalidDataException("Missing approval list.");
                        string pending = Path.Combine(directory, "setup.pending");
                        if (File.Exists(pending)) File.Move(pending, Path.Combine(directory, "setup.ready"));
                        foreach (var id in workers.Keys.ToArray())
                        {
                            var worker = workers[id];
                            if (!approved.Any(c => c.agentId == id)) worker.cancel.Cancel();
                            if (!worker.task.IsCompleted) continue;
                            if (worker.task.IsFaulted) log("Queue stopped: " + worker.task.Exception.GetBaseException().GetType().Name);
                            worker.cancel.Dispose();
                            workers.Remove(id);
                        }
                        foreach (var config in approved)
                        {
                            if (!AgentConfig.ValidQueueId(config.queueId) ||
                                !Regex.IsMatch(config.agentId, @"\A[a-zA-Z0-9_-]{1,64}\z") ||
                                workers.ContainsKey(config.agentId)) continue;
                            config.server = host.server;
                            var state = Directory.CreateDirectory(Path.Combine(directory, "queue-" + config.agentId)).FullName;
                            var agent = new Agent(config, state, readQueue);
                            var worker = new Worker { cancel = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token) };
                            worker.task = Task.Run(() => agent.Run(once, worker.cancel.Token, http));
                            workers.Add(config.agentId, worker);
                        }
                    }
                    catch (Exception error)
                    {
                        if (once) throw;
                        if (!stop.IsCancellationRequested) log("Discovery failed: " + error.GetType().Name);
                    }
                } while (!once && !stop.WaitHandle.WaitOne(30000));
            }
            finally
            {
                if (!once) lifetime.Cancel();
                try { Task.WaitAll(workers.Values.Select(w => w.task).ToArray()); }
                finally { foreach (var worker in workers.Values) worker.cancel.Dispose(); }
            }
        }
    }
}
