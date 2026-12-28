using System;
using System.Collections.Generic;
using System.Diagnostics.Eventing.Reader;
using System.Globalization;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// Keep event log and HTTP latency off the spooler polling thread.
internal sealed class PrintCompletions
{
    private const string Channel = "Microsoft-Windows-PrintService/Operational";
    private readonly Dictionary<string, DateTime> retry = new Dictionary<string, DateTime>();
    private Task<string> worker;
    private string lastError;

    public void Poll(ApiClient client, string queueId, string printer, CancellationToken stop, Action<string> log)
    {
        if (worker != null)
        {
            if (!worker.IsCompleted) return;
            string error = worker.Result;
            if (error != lastError) log(error ?? "Print completion reporting recovered.");
            lastError = error;
        }
        if (String.IsNullOrWhiteSpace(printer) || String.IsNullOrWhiteSpace(queueId)) return;
        worker = Task.Run(() =>
        {
            try { return Read(client, queueId, printer, stop); }
            catch (Exception ex) { return "Print completion check failed (" + ex.GetType().Name + ")."; }
        });
    }

    private string Read(ApiClient client, string queueId, string printer, CancellationToken stop)
    {
        using (var channel = new EventLogConfiguration(Channel))
            if (!channel.IsEnabled) return "Enable " + Channel + " to confirm print jobs.";

        var json = new JavaScriptSerializer();
        var now = DateTime.UtcNow;
        var seen = new HashSet<string>();
        var query = new EventLogQuery(Channel, PathType.LogName,
            "*[System[(EventID=307) and TimeCreated[timediff(@SystemTime) <= 86400000]]]") { ReverseDirection = true };
        using (var reader = new EventLogReader(query))
        {
            while (!stop.IsCancellationRequested)
            using (var record = reader.ReadEvent())
            {
                if (record == null) break;
                if (!record.TimeCreated.HasValue) continue;
                var time = record.TimeCreated.Value.ToUniversalTime().ToString("o", CultureInfo.InvariantCulture);
                var key = queueId + ":" + record.RecordId + ":" + time;
                seen.Add(key);
                DateTime next;
                if (retry.TryGetValue(key, out next) && next > now) continue;
                var fields = record.Properties;
                uint job;
                int pages;
                if (fields.Count < 8 || !String.Equals(Convert.ToString(fields[4].Value), printer,
                    StringComparison.OrdinalIgnoreCase) ||
                    !UInt32.TryParse(Convert.ToString(fields[0].Value), out job) || job == 0 ||
                    !Int32.TryParse(Convert.ToString(fields[7].Value), out pages) || pages < 1) continue;
                string owner = Convert.ToString(fields[2].Value);
                if (String.IsNullOrWhiteSpace(owner)) continue;
                string documentName = Convert.ToString(fields[1].Value).Trim();
                if (documentName.Length > 1024 || documentName.IndexOf('\0') >= 0) documentName = null;
                var status = client.Send("completion", json.Serialize(new {
                    documentName,
                    computerName = Environment.MachineName, queueId, printer, job, owner, time, pages
                }), stop);
                if (status == HttpStatusCode.NoContent) retry[key] = DateTime.MaxValue;
                else if (status == HttpStatusCode.Accepted)
                    retry[key] = now.AddSeconds(retry.ContainsKey(key) ? 600 : 30);
                else return "Print completion upload failed (HTTP " + (int)status + ").";
            }
        }
        foreach (string key in new List<string>(retry.Keys))
            if (!seen.Contains(key)) retry.Remove(key);
        return null;
    }
}
