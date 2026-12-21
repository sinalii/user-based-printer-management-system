using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

internal static partial class PrintSpoolerMonitor
{
    [Flags]
    private enum JobStatus : uint
    {
        Normal = 0, Paused = 1, Error = 2, Deleting = 4, Spooling = 8,
        Printing = 16, Offline = 32, PaperOut = 64, Printed = 128,
        Deleted = 256, Blocked = 512, UserIntervention = 1024,
        Restarted = 2048, Complete = 4096, Retained = 8192, RenderingLocally = 16384
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SystemTime
    {
        public ushort Year, Month, DayOfWeek, Day, Hour, Minute, Second, Millisecond;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct JobInfo
    {
        public uint Id;
        public string Printer, Machine, Owner, Document, NotifyName, DataType;
        public string Processor, Parameters, Driver;
        public IntPtr DevMode;
        public string StatusText;
        public IntPtr SecurityDescriptor;
        public JobStatus Status;
        public uint Priority, Position, StartTime, UntilTime, TotalPages, Size;
        public SystemTime Submitted;
        public uint Time, PagesPrinted;
    }

    private sealed class PrinterHandle : SafeHandleZeroOrMinusOneIsInvalid
    {
        private PrinterHandle() : base(true) { }

        protected override bool ReleaseHandle()
        {
            return ClosePrinter(handle);
        }
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool OpenPrinter(string name, out PrinterHandle printer, IntPtr defaults);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool ClosePrinter(IntPtr printer);

    [DllImport("winspool.drv", EntryPoint = "EnumJobsW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumJobs(PrinterHandle printer, uint first, uint count, uint level,
        IntPtr buffer, int size, out int required, out int returned);

    public static List<QueueJob> Read(string printerName)
    {
        PrinterHandle printer;
        if (!OpenPrinter(printerName, out printer, IntPtr.Zero))
            throw new Win32Exception();

        using (printer)
        {
            IntPtr buffer = IntPtr.Zero;
            try
            {
                int capacity = 0;
                // Jobs can arrive between the size query and the next call.
                for (int attempt = 0; attempt < 5; attempt++)
                {
                    int required, returned;
                    if (EnumJobs(printer, 0, uint.MaxValue, 2, buffer, capacity, out required, out returned))
                        return ReadJobs(buffer, returned);

                    int error = Marshal.GetLastWin32Error();
                    const int InsufficientBuffer = 122;
                    if (error != InsufficientBuffer || required <= capacity)
                        throw new Win32Exception(error);

                    buffer = buffer == IntPtr.Zero
                        ? Marshal.AllocHGlobal(required)
                        : Marshal.ReAllocHGlobal(buffer, new IntPtr(required));
                    capacity = required;
                }
                throw new InvalidOperationException("The print queue grew during enumeration.");
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
    }

    private static List<QueueJob> ReadJobs(IntPtr buffer, int count)
    {
        var jobs = new List<QueueJob>(count);
        int size = Marshal.SizeOf(typeof(JobInfo));
        for (int index = 0; index < count; index++)
        {
            var job = (JobInfo)Marshal.PtrToStructure(IntPtr.Add(buffer, index * size), typeof(JobInfo));
            var time = job.Submitted;
            if (job.Id == 0 || time.Year == 0)
                continue;

            // The spooler returns submission times in UTC.
            var submitted = new DateTime(time.Year, time.Month, time.Day, time.Hour,
                time.Minute, time.Second, time.Millisecond, DateTimeKind.Utc);
            jobs.Add(new QueueJob
            {
                Id = job.Id,
                Owner = job.Owner ?? "",
                SourceComputerName = job.Machine,
                DocumentName = job.Document ?? "",
                Submitted = submitted,
                Pages = job.TotalPages == 0 ? (long?)null : job.TotalPages,
                Status = job.Status.ToString(),
                DataType = job.DataType,
                Size = job.Size,
                Ready = (job.Status & (JobStatus.Spooling | JobStatus.RenderingLocally |
                    JobStatus.Printing | JobStatus.Printed | JobStatus.Complete |
                    JobStatus.Deleting | JobStatus.Deleted | JobStatus.Error)) == 0
            });
        }
        return jobs;
    }
}

internal sealed class QueueJob
{
    public uint Id, Size;
    public bool Ready;
    public string DataType;
    public string Owner, DocumentName, Status, SourceComputerName;
    public DateTime Submitted;
    public long? Pages;
}
