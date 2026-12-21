using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class OutboxManager
{
    private readonly string outbox, rejected;
    private readonly JavaScriptSerializer json;
    private readonly Action<string> log;
    private DateTime nextUpload;
    private int retrySeconds = 2;

    public OutboxManager(string directory, JavaScriptSerializer json, Action<string> log)
    {
        outbox = Path.Combine(directory, "outbox");
        rejected = Path.Combine(directory, "rejected");
        this.json = json;
        this.log = log;
    }

    public void Initialize()
    {
        Directory.CreateDirectory(outbox);
        Directory.CreateDirectory(rejected);
    }

    public void Save(Observation observation)
    {
        var now = DateTime.UtcNow;
        observation.eventId = Guid.NewGuid().ToString();
        observation.observedAt = now.ToString("o", CultureInfo.InvariantCulture);
        string path = Path.Combine(outbox, now.Ticks.ToString(CultureInfo.InvariantCulture) +
            "-" + observation.eventId + ".json");
        File.WriteAllText(path + ".tmp", json.Serialize(observation));
        File.Move(path + ".tmp", path);
    }

    public void Upload(ApiClient client, CancellationToken stop)
    {
        if (DateTime.UtcNow < nextUpload)
            return;

        var file = Directory.EnumerateFiles(outbox, "*.json")
            .Where(path => string.Equals(Path.GetExtension(path), ".json", StringComparison.OrdinalIgnoreCase))
            .OrderBy(Path.GetFileName, StringComparer.Ordinal).FirstOrDefault();
        if (file == null)
            return;

        try
        {
            var status = client.Send("events", File.ReadAllText(file), stop);
            if (ApiClient.Succeeded(status))
            {
                File.Delete(file);
                retrySeconds = 2;
                return;
            }

            int code = (int)status;
            if (code == 400 || code == 409 || code == 413 || code == 422)
            {
                string name = Path.GetFileName(file);
                File.Move(file, Path.Combine(rejected, name));
                log("Moved rejected event " + name + " to rejected (HTTP " + code + ").");
                return;
            }
        }
        catch (Exception)
        {
            if (stop.IsCancellationRequested)
                return;
        }

        log("Event delivery failed. Retrying in " + retrySeconds + " seconds.");
        nextUpload = DateTime.UtcNow.AddSeconds(retrySeconds);
        retrySeconds = Math.Min(retrySeconds * 2, 60);
    }
}
