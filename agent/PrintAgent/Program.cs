using System;
using System.IO;
using System.Net;
using System.ServiceProcess;
using System.Threading;

internal static class Program
{
    public static int Main(string[] args)
    {
        try
        {
            if (args.Length < 1 || args.Length > 2 ||
                (args.Length == 2 && args[1] != "--once" && args[1] != "--console"))
                throw new ArgumentException("Usage: PrintAgent.exe <agent.json> [--once | --console]");

            string path = Path.GetFullPath(args[0]);
            if (args.Length == 1)
            {
                var config = AgentConfig.Read(path);
                using (var service = new PrintAgentService(path, config.discover ? "Discovery" : config.agentId))
                    ServiceBase.Run(service);
            }
            else
            {
                using (var stop = new CancellationTokenSource())
                {
                    ConsoleCancelEventHandler cancel = (sender, e) => { e.Cancel = true; stop.Cancel(); };
                    Console.CancelKeyPress += cancel;
                    try
                    {
                        CreateAgent(path).Run(args[1] == "--once", stop.Token);
                    }
                    finally
                    {
                        Console.CancelKeyPress -= cancel;
                    }
                }
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Print Agent startup failed (" + error.GetType().Name + ").");
            if (error is ArgumentException || error is InvalidDataException)
                Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    internal static Agent CreateAgent(string path)
    {
        return new Agent(AgentConfig.Read(path), Path.GetDirectoryName(path), PrintSpoolerMonitor.Read);
    }
}
