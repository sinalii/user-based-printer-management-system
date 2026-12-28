using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal class SetupTests : HttpMessageHandler
{
    bool reject;
    bool heartbeat;
    string approvals;
    int checkins;
    string decision;
    static void Check(bool condition)
    {
        if (!condition) throw new Exception("Setup assertion failed.");
    }

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
    {
        if (request.Method == HttpMethod.Get && request.RequestUri.AbsolutePath == "/health")
            return Task.FromResult(new HttpResponseMessage(reject ? HttpStatusCode.Forbidden : HttpStatusCode.OK)
                { Content = new StringContent("{\"status\":\"ok\"}") });
        var body = request.Content.ReadAsStringAsync().Result;
        Check(body.Contains(Environment.MachineName));
        Check(request.Method == HttpMethod.Post);
        if (approvals != null)
        {
            if (request.RequestUri.AbsolutePath.EndsWith("/discover"))
            {
                Check(body.Contains("Office") && !body.Contains("documentName"));
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(approvals) });
            }
            if (request.RequestUri.AbsolutePath.EndsWith("/heartbeat"))
            {
                Interlocked.Increment(ref checkins);
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NoContent));
            }
            string id = request.RequestUri.Segments[3].TrimEnd('/');
            var data = new { queueId = id, printerName = id, version = 1, pollIntervalMs = 500 };
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) {
                Content = new StringContent(new JavaScriptSerializer().Serialize(data))
            });
        }
        Check(request.RequestUri.AbsoluteUri.StartsWith("https://pilot.example.org/api/agents/test-1/"));
        if (request.RequestUri.AbsolutePath.EndsWith("/heartbeat"))
        {
            heartbeat = body.Contains("\"queueHealthy\":true");
            return Task.FromResult(new HttpResponseMessage(reject ? HttpStatusCode.Unauthorized : HttpStatusCode.NoContent));
        }
        if (request.RequestUri.AbsolutePath.EndsWith("/decision"))
        {
            Check(body.Contains("\"pages\":10"));
            return Task.FromResult(new HttpResponseMessage(reject ? HttpStatusCode.ServiceUnavailable : HttpStatusCode.OK)
            {
                Content = new StringContent("{\"decision\":\"" + decision + "\"}")
            });
        }
        Check(request.RequestUri.AbsolutePath.EndsWith("/configuration"));
        return Task.FromResult(new HttpResponseMessage(reject ? HttpStatusCode.Unauthorized : HttpStatusCode.OK)
        {
            Content = new StringContent("{\"queueId\":\"q1\",\"printerName\":\"Test printer\",\"version\":1,\"pollIntervalMs\":500}")
        });
    }

    static void Invalid(string server, string id, string token)
    {
        try { Setup.Validate(server, id, token); }
        catch (ArgumentException) { return; }
        throw new Exception("Accepted invalid setup input");
    }

    public static void Main()
    {
        var dist = AppDomain.CurrentDomain.BaseDirectory;
        var assembly = Assembly.LoadFile(Path.Combine(dist, "PrintPilot-Agent-Setup.exe"));
        using (var stream = assembly.GetManifestResourceStream("PrintAgent.exe"))
        using (var result = new MemoryStream())
        {
            stream.CopyTo(result);
            Check(result.ToArray().SequenceEqual(File.ReadAllBytes(Path.Combine(dist, "Service.exe"))));
        }
        Console.WriteLine("Embedded agent matches service build.");
        string existing = Path.GetTempFileName();
        try
        {
            File.WriteAllText(existing, "previous");
            try
            {
                Package.ReplaceAgent(existing, new MemoryStream(new byte[] { 1 }),
                    delegate { throw new InvalidOperationException("Simulated start failure"); });
                throw new Exception("Expected rollback");
            }
            catch (InvalidOperationException) { Check(File.ReadAllText(existing) == "previous"); }
            Package.ReplaceAgent(existing, new MemoryStream(new byte[] { 2 }), delegate {});
            Check(File.ReadAllBytes(existing).SequenceEqual(new byte[] { 2 }));
            Console.WriteLine("In-place agent replacement and rollback passed.");
        }
        finally { File.Delete(existing); }
        var server = "https://pilot.example.org/";
        var token = new string('a', 64);
        Invalid("http://localhost:3000", "test", token);
        Invalid(server + "dashboard/", "test", token);
        Invalid(server, "../", token);
        Invalid(server, "test", "short");
        var settings = Setup.Validate(server, "test-1", token);
        var state = Directory.CreateDirectory(Path.Combine(dist, Guid.NewGuid().ToString("N"))).FullName;
        try
        {
            var api = new SetupTests();
            using (var client = new HttpClient(api))
            {
                api.reject = true;
                try { Setup.CheckServer(settings.server, client); Console.Error.WriteLine("Setup accepted a blocked network"); Environment.ExitCode = 1; return; }
                catch (InvalidOperationException e) { Check(e.Message.Contains("403")); }
                api.reject = false;
                Setup.CheckServer(settings.server, client);
                Console.WriteLine("Installer rejects a blocked subnet and accepts a healthy LAN listener.");
                int reads = 0;
                Action poll = () => Discovery.Monitor(settings, state, true, CancellationToken.None, message => {}, client,
                    () => new List<object> { new { queue = "Office" }, new { queue = "Store" } },
                    name => { Interlocked.Increment(ref reads); return new List<QueueJob>(); });
                api.approvals = "[]";
                poll();
                Check(reads == 0 && api.checkins == 0);
                api.approvals = new JavaScriptSerializer().Serialize(new[] { "Office", "Store" }
                    .Select(q => new { agentId = q, queueId = q, printerName = q }).ToArray());
                poll();
                Check(reads >= 2 && api.checkins == 2);
                api.approvals = null;
                Console.WriteLine("Pending installation stayed idle and two approved queues checked in independently.");
                api.reject = true;
                try { Setup.Fetch(settings, client); throw new Exception("Accepted rejected token"); }
                catch (HttpRequestException) {}
                api.reject = false;
                var queue = Setup.Fetch(settings, client);
                settings.queueId = queue.queueId;
                settings.printerName = queue.printerName;
                string path = Path.Combine(state, "agent.json");
                File.WriteAllText(path, new JavaScriptSerializer().Serialize(settings));
                settings = AgentConfig.Read(path);
                Check(settings.printerName == "Test printer" && settings.queueId == "q1");
                Console.WriteLine("Validation, registration, rejection and configuration passed.");
                File.WriteAllBytes(Path.Combine(state, "service-token.dpapi"),
                    ProtectedData.Protect(Encoding.ASCII.GetBytes(token), null, DataProtectionScope.LocalMachine));
                Check(AgentConfig.ReadToken(state) == token);
                Console.WriteLine("Machine credential round trip passed.");
                File.WriteAllText(Path.Combine(state, "setup.pending"), "");
                string ready = Path.Combine(state, "setup.ready");
                foreach (bool rejected in new[] { true, false })
                {
                    api.reject = rejected;
                    new Agent(settings, state, name => new List<QueueJob>()).Run(true, CancellationToken.None, client);
                    Check(api.heartbeat && File.Exists(ready) == !rejected);
                }
                Console.WriteLine("Only an acknowledged healthy heartbeat signaled setup success.");
                settings.outputPrinterName = "Private output";
                settings.spoolDirectory = state;
                var job = new QueueJob { Id = 1, Pages = 10, Size = 1, Ready = true,
                    Submitted = DateTime.UtcNow, Owner = "alex", DataType = "RAW" };
                File.WriteAllBytes(Path.Combine(state, "00001.SPL"), new byte[] { 1 });
                var jobs = new List<QueueJob> { job };
                foreach (string result in new[] { "offline", "hold", "block", "allow" })
                {
                    api.reject = result == "offline";
                    api.decision = result;
                    int removed = 0, forwarded = 0;
                    var held = new HeldPrintJobs(settings, state, message => {}, (h, o) => {},
                        name => jobs, (name, id) => removed++, (name, doc, data) => forwarded++);
                    Check(held.Inspect(jobs, new ApiClient(settings, client), CancellationToken.None));
                    Check(removed == (result == "block" || result == "allow" ? 1 : 0));
                    Check(forwarded == (result == "allow" ? 1 : 0));
                }
                Console.WriteLine("Simulated spooler forwarded only approved jobs and removed blocked jobs.");
            }
        }
        finally { Directory.Delete(state, true); }
    }
}
