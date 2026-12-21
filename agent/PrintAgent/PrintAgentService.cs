using System;
using System.ServiceProcess;
using System.Threading;
using System.Threading.Tasks;

internal sealed class PrintAgentService : ServiceBase
{
    private readonly string path;
    private CancellationTokenSource stop;
    private Task worker;

    public PrintAgentService(string path, string agentId)
    {
        this.path = path;
        ServiceName = "PmsPrintAgent-" + agentId;
        CanShutdown = true;
    }

    protected override void OnStart(string[] args)
    {
        var agent = Program.CreateAgent(path);
        stop = new CancellationTokenSource();
        worker = Task.Run(() =>
        {
            try
            {
                agent.Run(false, stop.Token);
            }
            catch (Exception error)
            {
                try { EventLog.WriteEntry("Print Agent stopped (" + error.GetType().Name + ").",
                    System.Diagnostics.EventLogEntryType.Error); }
                finally { Environment.Exit(1); }
            }
        });
    }

    protected override void OnStop()
    {
        stop.Cancel();
        // A Windows spooler call is synchronous and may stall in a printer driver.
        if (worker.Wait(TimeSpan.FromSeconds(15)))
            stop.Dispose();
    }

    protected override void OnShutdown()
    {
        OnStop();
    }
}
