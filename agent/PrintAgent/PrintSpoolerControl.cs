using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

internal static partial class PrintSpoolerMonitor
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PrinterInfo
    {
        public string Server, Name, Share, Port, Driver, Comment, Location;
        public IntPtr DevMode;
        public string Separator, Processor, DataType, Parameters;
        public IntPtr SecurityDescriptor;
        public uint Attributes, Priority, DefaultPriority, StartTime, UntilTime, Status, Jobs, AveragePpm;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PrinterDefaults
    {
        public IntPtr DataType, DevMode;
        public uint Access;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DocumentInfo
    {
        public string Name, Output, DataType;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool OpenPrinter(string name, out PrinterHandle printer, ref PrinterDefaults defaults);

    [DllImport("winspool.drv", EntryPoint = "GetPrinterW", SetLastError = true)]
    private static extern bool GetPrinter(PrinterHandle printer, uint level, IntPtr buffer, int size, out int required);

    [DllImport("winspool.drv", EntryPoint = "SetJobW", SetLastError = true)]
    private static extern bool SetJob(PrinterHandle printer, uint job, uint level, IntPtr info, uint command);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint StartDocPrinter(PrinterHandle printer, uint level, ref DocumentInfo info);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool WritePrinter(PrinterHandle printer, byte[] data, int size, out int written);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool EndDocPrinter(PrinterHandle printer);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool AbortPrinter(PrinterHandle printer);

    public static void ValidateHoldingQueues(string holdingName, string outputName)
    {
        if (string.Equals(holdingName, outputName, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("The holding and output queues must be different.");
        var holding = ReadPrinter(holdingName);
        var output = ReadPrinter(outputName);
        const uint paused = 1, shared = 8, directPrinting = 2, local = 64;
        if (!string.Equals(holding.Port, "NUL:", StringComparison.OrdinalIgnoreCase) ||
            (holding.Status & paused) == 0 || (holding.Attributes & shared) == 0 ||
            (holding.Attributes & directPrinting) != 0 || (holding.Attributes & local) == 0)
            throw new InvalidOperationException("The holding queue must be local, shared, paused and spooled on NUL:.");
        if (string.Equals(output.Port, "NUL:", StringComparison.OrdinalIgnoreCase) ||
            (output.Attributes & local) == 0 || (output.Attributes & (shared | directPrinting)) != 0 ||
            !string.Equals(holding.Driver, output.Driver, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Use an unshared local spooled output queue with the same driver.");
    }

    private static PrinterInfo ReadPrinter(string name)
    {
        PrinterHandle printer;
        if (!OpenPrinter(name, out printer, IntPtr.Zero))
            throw new Win32Exception();
        using (printer)
        {
            int required;
            GetPrinter(printer, 2, IntPtr.Zero, 0, out required);
            if (required <= 0)
                throw new Win32Exception();
            var buffer = Marshal.AllocHGlobal(required);
            try
            {
                if (!GetPrinter(printer, 2, buffer, required, out required))
                    throw new Win32Exception();
                return (PrinterInfo)Marshal.PtrToStructure(buffer, typeof(PrinterInfo));
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
    }

    public static void DeleteHeldJob(string name, uint jobId)
    {
        const uint administerAndUse = 12, deleteJob = 5;
        var defaults = new PrinterDefaults { Access = administerAndUse };
        PrinterHandle printer;
        if (!OpenPrinter(name, out printer, ref defaults))
            throw new Win32Exception();
        using (printer)
            if (!SetJob(printer, jobId, 0, IntPtr.Zero, deleteJob))
                throw new Win32Exception();
    }

    public static void ForwardRaw(string outputName, string documentName, Stream data)
    {
        PrinterHandle printer;
        if (!OpenPrinter(outputName, out printer, IntPtr.Zero))
            throw new Win32Exception();
        using (printer)
        {
            var document = new DocumentInfo { Name = documentName, DataType = "RAW" };
            if (StartDocPrinter(printer, 1, ref document) == 0)
                throw new Win32Exception();
            try
            {
                var buffer = new byte[64 * 1024];
                int count;
                while ((count = data.Read(buffer, 0, buffer.Length)) > 0)
                {
                    int written;
                    if (!WritePrinter(printer, buffer, count, out written))
                        throw new Win32Exception();
                    if (written != count)
                        throw new IOException("The output spooler accepted only part of the job.");
                }
                if (!EndDocPrinter(printer))
                    throw new Win32Exception();
            }
            catch
            {
                AbortPrinter(printer);
                throw;
            }
        }
    }
}
