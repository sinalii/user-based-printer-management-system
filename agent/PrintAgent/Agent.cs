using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class Agent
{
    private readonly AgentConfig config;
    private readonly string directory, logPath;
    private readonly string computerName = Environment.MachineName;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly Dictionary<string, Observation> previous = new Dictionary<string, Observation>();
    private readonly Func<string, List<QueueJob>> readQueue;
    private DateTime nextHeartbeat;
    private readonly OutboxManager outbox;
    private bool lastQueueError;
    private readonly string localPrinter, cachePath;
    private int pollIntervalMs = 500;
    private int? configurationVersion, appliedConfigVersion;
    private DateTime nextObservation;

    public Agent(AgentConfig config, string directory, Func<string, List<QueueJob>> readQueue)
    {
        this.config = config;
        this.directory = directory;
        this.readQueue = readQueue;
        localPrinter = config.printerName;
        cachePath = Path.Combine(directory, "queue-settings.json");
        outbox = new OutboxManager(directory, json, Log);
        logPath = Path.Combine(directory, "agent.log");
    }

    public void Run(bool once, CancellationToken stop)
    {
        if (config.discover)
        {
            Discovery.Run(config, directory, once, stop, Log);
            return;
        }
        var token = AgentConfig.ReadToken(directory);
        using (var client = ApiClient.CreateTransport(token))
            Run(once, stop, client);
    }

    internal void Run(bool once, CancellationToken stop, HttpClient transport)
    {
        var client = new ApiClient(config, transport);
        using (File.Open(Path.Combine(directory, "agent.lock"), FileMode.OpenOrCreate,
            FileAccess.ReadWrite, FileShare.None))
        {
            outbox.Initialize();
            Log("Agent started.");
            RestoreConfiguration();
            var holding = string.IsNullOrWhiteSpace(config.outputPrinterName) ? null :
                new HeldPrintJobs(config, directory, Log);
            bool queueHealthy = false;
            var completions = new PrintCompletions();
            while (!stop.IsCancellationRequested)
            {
                bool checkIn = DateTime.UtcNow >= nextHeartbeat;
                if (checkIn)
                    RefreshConfiguration(client, stop);
                if (stop.IsCancellationRequested)
                    return;

                if (DateTime.UtcNow >= nextObservation)
                {
                    List<QueueJob> jobs = null;
                    queueHealthy = !string.IsNullOrWhiteSpace(config.printerName) && ObserveQueue(out jobs);
                    if (queueHealthy && holding != null && !stop.IsCancellationRequested)
                        queueHealthy = holding.Inspect(jobs, client, stop);
                    nextObservation = DateTime.UtcNow.AddMilliseconds(pollIntervalMs);
                }

                if (checkIn && !string.IsNullOrWhiteSpace(config.queueId) && !stop.IsCancellationRequested)
                    SendHeartbeat(client, queueHealthy, stop);
                if (checkIn)
                {
                    if (!once && !stop.IsCancellationRequested)
                        completions.Poll(client, config.queueId, config.printerName, stop, Log);
                    nextHeartbeat = DateTime.UtcNow.AddSeconds(30);
                }

                if (!stop.IsCancellationRequested)
                    outbox.Upload(client, stop);

                int delay = (int)Math.Max(1, Math.Min(500, (nextObservation - DateTime.UtcNow).TotalMilliseconds));
                if (once || stop.WaitHandle.WaitOne(delay))
                    return;
            }
        }
    }

    private void RestoreConfiguration()
    {
        try
        {
            var cached = CachedQueueSettings.Read(cachePath, config, computerName, json);
            if (cached != null)
                ApplyConfiguration(cached, false);
        }
        catch (Exception error)
        {
            Log("Cached queue settings could not be applied (" + error.GetType().Name + ").");
        }
    }

    private void RefreshConfiguration(ApiClient client, CancellationToken stop)
    {
        try
        {
            var response = client.RequestJson("configuration", json.Serialize(new { computerName }), stop);
            var settings = json.Deserialize<CentralQueueSettings>(response);
            if (!stop.IsCancellationRequested)
                ApplyConfiguration(settings, true);
        }
        catch (Exception error)
        {
            if (!stop.IsCancellationRequested)
                Log("Central queue settings could not be applied (" + error.GetType().Name + ").");
        }
    }

    private void ApplyConfiguration(CentralQueueSettings settings, bool persist)
    {
        if (settings == null)
            throw new InvalidDataException("Missing central queue settings.");
        settings.Validate();
        if (!string.IsNullOrWhiteSpace(config.queueId) &&
            !string.Equals(config.queueId, settings.queueId, StringComparison.Ordinal))
            throw new InvalidDataException("Queue assignment changed. Register a new agent for the new queue.");
        if (configurationVersion == settings.version)
            return;

        string printer = settings.pollIntervalMs.HasValue ? settings.printerName : localPrinter;
        // Cached settings were checked before being written. A temporarily unavailable
        // spooler at restart is handled by normal monitoring and enforcement checks.
        if (persist && settings.pollIntervalMs.HasValue)
        {
            readQueue(printer);
            if (!string.IsNullOrWhiteSpace(config.outputPrinterName))
                PrintSpoolerMonitor.ValidateHoldingQueues(printer, config.outputPrinterName);
        }

        if (!string.Equals(config.printerName, printer, StringComparison.OrdinalIgnoreCase))
        {
            foreach (var key in previous.Keys.ToArray())
            {
                outbox.Save(previous[key].Departed());
                previous.Remove(key);
            }
        }
        if (persist)
            CachedQueueSettings.Write(cachePath, config, computerName, settings, json);

        config.queueId = settings.queueId;
        config.printerName = printer;
        pollIntervalMs = settings.pollIntervalMs ?? 500;
        configurationVersion = settings.version;
        appliedConfigVersion = settings.pollIntervalMs.HasValue ? (int?)settings.version : null;
        nextObservation = DateTime.MinValue;
    }

    private bool ObserveQueue(out List<QueueJob> jobs)
    {
        jobs = null;
        try
        {
            var current = new HashSet<string>();
            jobs = readQueue(config.printerName);
            foreach (var job in jobs)
            {
                var submitted = Timestamp(job.Submitted);
                var key = job.Id.ToString(CultureInfo.InvariantCulture) + ":" + submitted;
                var observation = new Observation
                {
                    computerName = computerName, queueId = config.queueId, windowsJobId = job.Id,
                    owner = job.Owner, sourceComputerName = job.SourceComputerName, documentName = job.DocumentName, submittedAt = submitted,
                    pages = job.Pages, status = job.Status, present = true
                };

                Observation old;
                if (!previous.TryGetValue(key, out old) || old.owner != observation.owner ||
                    old.sourceComputerName != observation.sourceComputerName ||
                    old.documentName != observation.documentName || old.pages != observation.pages ||
                    old.status != observation.status)
                {
                    outbox.Save(observation);
                    previous[key] = observation;
                }
                current.Add(key);
            }

            foreach (var key in previous.Keys.Where(key => !current.Contains(key)).ToArray())
            {
                var departed = previous[key].Departed();
                outbox.Save(departed);
                previous.Remove(key);
            }

            if (lastQueueError)
                Log("Queue monitoring recovered.");
            lastQueueError = false;
            return true;
        }
        catch (Exception error)
        {
            if (!lastQueueError)
                Log("Queue monitoring failed (" + error.GetType().Name + ").");
            lastQueueError = true;
            return false;
        }
    }

    private void SendHeartbeat(ApiClient client, bool queueHealthy, CancellationToken stop)
    {
        try
        {
            var status = client.Send("heartbeat", json.Serialize(new
            {
                computerName, config.queueId, queueHealthy, appliedConfigVersion
            }), stop);
            if (!ApiClient.Succeeded(status))
                Log("Heartbeat delivery failed (HTTP " + (int)status + ").");
            else if (queueHealthy && File.Exists(Path.Combine(directory, "setup.pending")))
                File.Move(Path.Combine(directory, "setup.pending"), Path.Combine(directory, "setup.ready"));
        }
        catch (Exception error)
        {
            if (!stop.IsCancellationRequested)
                Log("Heartbeat delivery failed (" + error.GetType().Name + ").");
        }
    }

    private static string Timestamp(DateTime time)
    {
        return time.ToString("o", CultureInfo.InvariantCulture);
    }

    private void Log(string message)
    {
        if (File.Exists(logPath) && new FileInfo(logPath).Length >= 1024 * 1024)
        {
            File.Delete(logPath + ".1");
            File.Move(logPath, logPath + ".1");
        }
        File.AppendAllText(logPath, Timestamp(DateTime.UtcNow) + " " + message + Environment.NewLine);
    }

}

internal sealed class Observation
{
    public string computerName, queueId, owner, sourceComputerName, documentName, submittedAt, status, eventId, observedAt;
    public long windowsJobId;
    public long? pages;
    public bool present;

    public Observation Departed()
    {
        var copy = (Observation)MemberwiseClone();
        copy.present = false;
        return copy;
    }
}
