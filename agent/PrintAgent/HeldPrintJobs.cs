using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class HeldPrintJobs
{
    private readonly AgentConfig config;
    private readonly string state, spool;
    private readonly Action<string> log;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly Dictionary<string, DateTime> retry = new Dictionary<string, DateTime>();
    private readonly Action<string, string> validate;
    private readonly Func<string, List<QueueJob>> read;
    private readonly Action<string, uint> delete;
    private readonly Action<string, string, Stream> forward;

    public HeldPrintJobs(AgentConfig config, string directory, Action<string> log)
        : this(config, directory, log, PrintSpoolerMonitor.ValidateHoldingQueues,
            PrintSpoolerMonitor.Read, PrintSpoolerMonitor.DeleteHeldJob, PrintSpoolerMonitor.ForwardRaw) {}

    internal HeldPrintJobs(AgentConfig config, string directory, Action<string> log,
        Action<string, string> validate, Func<string, List<QueueJob>> read,
        Action<string, uint> delete, Action<string, string, Stream> forward)
    {
        this.validate = validate;
        this.read = read;
        this.delete = delete;
        this.forward = forward;
        this.config = config;
        this.log = log;
        state = Path.Combine(directory, "dispatch");
        spool = config.spoolDirectory;
        Directory.CreateDirectory(state);
    }

    public bool Inspect(IEnumerable<QueueJob> jobs, ApiClient client, CancellationToken stop)
    {
        try
        {
            validate(config.printerName, config.outputPrinterName);
        }
        catch (Exception error)
        {
            if (CanRetry("queues"))
                log("Holding queues unavailable: " + error.Message);
            return false;
        }

        var active = new HashSet<string>(jobs.Select(JobId));
        foreach (var key in retry.Keys.Where(key => key != "queues" && !active.Contains(key)).ToArray())
            retry.Remove(key);

        foreach (var job in jobs)
        {
            if (stop.IsCancellationRequested)
                break;
            var id = JobId(job);
            if (!job.Ready || !CanRetry(id))
                continue;
            try
            {
                Process(job, id, client, stop);
            }
            catch (Exception error)
            {
                if (!stop.IsCancellationRequested)
                    log("Job " + id + " remains held (" + error.GetType().Name + ").");
            }
            // Keep observations and heartbeats responsive if PrintPilot is unavailable.
            break;
        }
        return true;
    }

    private void Process(QueueJob job, string id, ApiClient client, CancellationToken stop)
    {
        var started = Path.Combine(state, id + ".started");
        var sent = Path.Combine(state, id + ".sent");
        if (File.Exists(sent))
        {
            DeleteIfPresent(job);
            return;
        }
        if (File.Exists(started))
        {
            log("Job " + id + " needs manual reconciliation after an interrupted output submission.");
            return;
        }

        bool unsupported = !string.Equals(job.DataType, "RAW", StringComparison.OrdinalIgnoreCase);
        if (unsupported || !job.Pages.HasValue)
        {
            // Report a hold or quota rejection even when the spool cannot be forwarded.
            if (StillReady(job) && Decide(job, id, unsupported, client, stop) == "block")
                DeleteIfPresent(job);
            return;
        }

        string decision;
        var path = Path.Combine(spool, job.Id.ToString("D5", CultureInfo.InvariantCulture) + ".SPL");
        using (var data = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        {
            if (data.Length == 0 || data.Length != job.Size || !StillReady(job))
                return;

            decision = Decide(job, id, false, client, stop);
            if (decision == "allow" && !stop.IsCancellationRequested && StillReady(job))
            {
                validate(config.printerName, config.outputPrinterName);
                // An interrupted submission has an unknown outcome. Never resend it automatically.
                using (var marker = new FileStream(started, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    marker.WriteByte(1);
                    marker.Flush(true);
                }
                forward(config.outputPrinterName, job.DocumentName, data);
                File.Move(started, sent);
            }
        }
        if (decision == "block" || File.Exists(sent))
        {
            DeleteIfPresent(job);
            log("Job " + id + (decision == "block" ? " blocked by PrintPilot." : " submitted to the output queue."));
        }
    }

    private string Decide(QueueJob job, string id, bool unsupportedFormat, ApiClient client, CancellationToken stop)
    {
        var response = client.RequestDecision(json.Serialize(new
        {
            computerName = Environment.MachineName, config.queueId, jobId = id,
            owner = job.Owner, sourceComputerName = job.SourceComputerName,
            documentName = job.DocumentName, pages = job.Pages, unsupportedFormat
        }), stop);
        string decision;
        var reply = json.Deserialize<Dictionary<string, string>>(response);
        return reply.TryGetValue("decision", out decision) ? decision : "hold";
    }

    private bool StillReady(QueueJob job)
    {
        return read(config.printerName).Any(current => current.Id == job.Id &&
            current.Submitted == job.Submitted && current.Ready && current.Size == job.Size &&
            current.Pages == job.Pages && current.DataType == job.DataType && current.Owner == job.Owner &&
            current.SourceComputerName == job.SourceComputerName && current.DocumentName == job.DocumentName);
    }

    private void DeleteIfPresent(QueueJob job)
    {
        if (StillReady(job))
            delete(config.printerName, job.Id);
    }

    private bool CanRetry(string key)
    {
        DateTime next;
        if (retry.TryGetValue(key, out next) && DateTime.UtcNow < next)
            return false;
        retry[key] = DateTime.UtcNow.AddSeconds(15);
        return true;
    }

    private static string JobId(QueueJob job)
    {
        return Environment.MachineName + "-" + job.Id.ToString(CultureInfo.InvariantCulture) +
            "-" + job.Submitted.Ticks.ToString(CultureInfo.InvariantCulture);
    }
}
