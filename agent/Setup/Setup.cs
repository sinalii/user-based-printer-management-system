using System;
using System.Drawing;
using System.Drawing.Printing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class Setup : Form
{
    readonly TextBox server = new TextBox { Text = "https://" };
    readonly TextBox agent = new TextBox();
    readonly TextBox token = new TextBox { UseSystemPasswordChar = true };
    readonly ComboBox printer = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList };
#if !LOCAL_TEST
    readonly ComboBox output = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList };
#endif
    readonly Panel body = new Panel();
    readonly Button next = new Button(), back = new Button();
    readonly Label title = new Label(), note = new Label(), progress = new Label();
    static readonly Color Navy = Color.FromArgb(15, 43, 76), Blue = Color.FromArgb(13, 95, 174);
    int page;
    bool busy;
    AgentConfig config;

    [STAThread]
    public static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
#if !LOCAL_TEST
            if (args.Length == 2 && args[0] == "/remove")
            {
                var package = new Package(args[1]);
                if (MessageBox.Show("Remove PrintPilot Agent (" + args[1] + ")? Its saved token, logs and any unsent events will be deleted. Server records will remain.",
                    "Remove PrintPilot Agent", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
                bool scheduled = package.Remove();
                MessageBox.Show(scheduled ? "Agent removed. Windows will clear the remaining installer files at restart." :
                    "Agent removed. Windows could not schedule cleanup of the installer files.", "PrintPilot");
                return;
            }
#endif
            Application.Run(new Setup());
        }
        catch (Exception e) { MessageBox.Show(e.Message, "PrintPilot setup", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    static void Add(Control parent, Control child, int x, int y, int w, int h)
    {
        child.SetBounds(x, y, w, h);
        parent.Controls.Add(child);
    }

    Setup()
    {
        Text = "PrintPilot Agent Setup";
#if LOCAL_TEST
        Text = "PrintPilot | Local connection test";
        server.Text = "http://127.0.0.1:3000";
        server.ReadOnly = true;
        agent.Text = "test-agent-01";
#endif
#if PILOT_HTTPS
        server.Text = LocalPilot.Address;
        server.ReadOnly = true;
#if LAN_HTTPS
        Text += " (LAN HTTPS pilot)";
#else
        Text += " (local HTTPS pilot)";
#endif
#endif
        Font = new Font("Segoe UI", 10);
        AutoScaleMode = AutoScaleMode.None;
        ClientSize = new Size(580, 530);
        BackColor = Color.White;
        ForeColor = Navy;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        var band = new Panel { BackColor = Navy, ForeColor = Color.White };
        Add(this, band, 0, 0, 580, 66);
        Add(band, new Label { Text = "PrintPilot   /   Windows Agent", Font = new Font("Segoe UI", 14, FontStyle.Bold) }, 30, 17, 365, 36);
        progress.TextAlign = ContentAlignment.MiddleRight;
        Add(band, progress, 396, 17, 150, 32);
        title.Font = new Font("Segoe UI", 18, FontStyle.Bold);
        Add(this, title, 28, 84, 530, 45);
        Add(this, body, 32, 138, 516, 227);
        Add(this, note, 32, 372, 516, 91);
        Add(this, back, 261, 470, 100, 40);
        next.FlatStyle = FlatStyle.Flat;
        next.BackColor = Blue;
        next.ForeColor = Color.White;
        Add(this, next, 372, 470, 176, 40);
        next.Click += Advance;
        back.Click += delegate { if (page == 0) Close(); else ShowPage(page - 1); };
        FormClosing += delegate(object sender, FormClosingEventArgs e) { if (busy && e.CloseReason == CloseReason.UserClosing) e.Cancel = true; };
        AcceptButton = next;
#if LOCAL_TEST
        ShowPage(1);
#else
        ShowPage(0);
#endif
    }

    void Field(string label, Control input, int y)
    {
        Add(body, new Label { Text = label }, 0, y, 510, 23);
        Add(body, input, 1, y + 24, 510, 30);
    }

    void ShowPage(int index)
    {
        page = index;
        body.Controls.Clear();
        note.ForeColor = Navy;
        progress.Text = "Step " + (index + 1) + " of 4";
        back.Visible = index != 3;
        back.Text = index == 0 ? "Cancel" : "Back";
        next.Text = new[] { "Get started", "Test connection", "Install agent", "Finish" }[index];
        title.Text = new[] { "Set up PrintPilot", "Connect to PrintPilot", "Confirm the printer", "PrintPilot is active" }[index];
        if (index == 0)
        {
            Add(body, new Label { Text = "This PC    /    " + Environment.MachineName +
                "\n\nInstall on the Windows computer that hosts the printer queue. Register this computer and printer in PrintPilot first." +
                "\n\nHave your HTTPS server address, agent ID and token ready. The service starts with Windows and runs without an employee password." }, 0, 8, 504, 210);
            note.Text = "The agent reports job metadata including document names, usernames and page counts. It does not upload document contents.";
        }
        if (index == 1)
        {
#if LOCAL_TEST
            progress.Text = "Local test";
            back.Visible = false;
            Field("Local server on this PC", server, 0);
#else
            Field("HTTPS server address", server, 0);
#endif
            Field("Agent ID", agent, 70);
            Field("Agent token   /   Paste with Ctrl+V", token, 140);
            note.Text = "Use your trusted PrintPilot server address without /dashboard. Setup will verify the token and PC name (" + Environment.MachineName + ").";
            ActiveControl = body;
            server.Focus();
#if LOCAL_TEST
            note.Text = "Checking " + Environment.MachineName + " only. This test will not install or change any service.";
            token.Focus();
#endif
        }
        if (index == 2)
        {
            Add(body, new Label { Text = "Connected as " + config.agentId + " on " + Environment.MachineName +
                "\nRegistered queue: " + config.printerName }, 0, 0, 510, 60);
            Field("Registered Windows queue", printer, 66);
#if !LOCAL_TEST
            Field("Quota enforcement — select the private output printer", output, 136);
#endif
            note.Text = printer.SelectedIndex < 0 ? "The registered printer was not found. Check the queue name and install the printer for this PC, then go back and test again." :
                "For enforcement, register a paused holding queue on NUL: and select its separate output printer. Monitoring alone cannot block jobs.";
#if LOCAL_TEST
            progress.Text = "Local test";
            title.Text = "Connection successful";
            next.Text = "Finish";
            printer.Enabled = false;
            if (printer.SelectedIndex >= 0)
                note.Text = "The agent token, computer name and printer match the local registration. No service changes were made.";
#endif
        }
        if (index == 3)
        {
            title.Text = String.IsNullOrEmpty(config.outputPrinterName) ? "Monitoring only" : "Quota enforcement configured";
            token.Clear();
            Add(body, new Label { Text = config.printerName + "\n\nThe service connected to PrintPilot and reported a healthy queue. It starts automatically with Windows." +
                "\n\nPrint a test page and check Printers & Analytics > Observed Queue Jobs in the dashboard." }, 0, 4, 510, 211);
            note.Text = "Manage the service in Windows Services. To remove it, use Windows Settings > Apps.";
        }
    }

    internal static AgentConfig Validate(string address, string id, string secret)
    {
        Uri uri;
#if PILOT_HTTPS
        if (address != LocalPilot.Address) throw new ArgumentException("Use the configured HTTPS pilot address.");
        uri = new Uri(address);
#elif LOCAL_TEST
        if (address != "http://127.0.0.1:3000")
            throw new ArgumentException("The local test requires http://127.0.0.1:3000.");
        uri = new Uri(address);
#else
        if (!Uri.TryCreate(address, UriKind.Absolute, out uri) || uri.Scheme != "https" ||
            uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0 ||
            uri.AbsolutePath.TrimEnd('/').EndsWith("/dashboard", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Enter the HTTPS base address, for example https://printpilot.example.org");
#endif
        if (!Regex.IsMatch(id, @"\A[a-zA-Z0-9_-]{1,64}\z")) throw new ArgumentException("Enter the registered agent ID.");
        if (!Regex.IsMatch(secret, @"\A[a-f0-9]{64}\z")) throw new ArgumentException("Paste the full 64-character agent token.");
        return new AgentConfig { server = uri.AbsoluteUri.TrimEnd('/'), agentId = id };
    }

    internal static CentralQueueSettings Fetch(AgentConfig settings, HttpClient http)
    {
        var json = new JavaScriptSerializer();
        var response = new ApiClient(settings, http).RequestJson("configuration",
            json.Serialize(new { computerName = Environment.MachineName }), CancellationToken.None);
        var queue = json.Deserialize<CentralQueueSettings>(response);
        if (queue == null || String.IsNullOrWhiteSpace(queue.printerName)) throw new InvalidDataException("Set the Windows queue name in PrintPilot first.");
        queue.Validate();
        return queue;
    }

    async void Advance(object sender, EventArgs args)
    {
        if (busy) return;
#if LOCAL_TEST
        if (page == 2) { Close(); return; }
#endif
        if (page == 0) { ShowPage(1); return; }
        if (page == 3) { Close(); return; }
        busy = true;
        next.Enabled = back.Enabled = body.Enabled = false;
        note.ForeColor = Navy;
        try
        {
            string secret = token.Text.Trim();
            if (page == 1)
            {
                config = Validate(server.Text.Trim(), agent.Text.Trim(), secret);
                note.Text = "Checking registration and finding Windows printers...";
                var queue = await Task.Run(() => {
                    using (var http = ApiClient.CreateTransport(secret)) return Fetch(config, http);
                });
                config.queueId = queue.queueId;
                config.printerName = queue.printerName;
                var names = await Task.Run(() => PrinterSettings.InstalledPrinters.Cast<string>().ToArray());
                printer.Items.Clear();
                printer.Items.AddRange(names);
                printer.SelectedIndex = Array.FindIndex(names, n => String.Equals(n, queue.printerName, StringComparison.OrdinalIgnoreCase));
#if !LOCAL_TEST
                output.Items.Clear();
                output.Items.Add("Monitor only (no quota blocking)");
                output.Items.AddRange(names.Where(n => !String.Equals(n, queue.printerName, StringComparison.OrdinalIgnoreCase)).ToArray());
                output.SelectedIndex = -1;
#endif
                ShowPage(2);
            }
#if !LOCAL_TEST
            else
            {
                if (!String.Equals(printer.SelectedItem as string, config.printerName, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("Select the registered Windows queue or update its name in PrintPilot and test again.");
                if (output.SelectedIndex < 0)
                    throw new InvalidOperationException("Choose a private output printer or explicitly select monitoring only.");
                config.outputPrinterName = output.SelectedIndex == 0 ? null : (string)output.SelectedItem;
                config.spoolDirectory = config.outputPrinterName == null ? null :
                    Path.Combine(Environment.SystemDirectory, "spool", "PRINTERS");
                note.Text = "Installing the Windows service and checking its first heartbeat...";
                await Task.Run(() => {
                    PrintSpoolerMonitor.Read(config.printerName);
                    if (config.outputPrinterName != null)
                        PrintSpoolerMonitor.ValidateHoldingQueues(config.printerName, config.outputPrinterName);
                    new Package(config.agentId).Install(config, secret);
                });
                ShowPage(3);
            }
#endif
        }
        catch (Exception e)
        {
            note.ForeColor = Color.Firebrick;
            note.Text = e is HttpRequestException || e is TaskCanceledException ?
#if LOCAL_TEST
                "Local connection failed. " + e.GetBaseException().Message :
#else
                "Connection failed. Check the HTTPS address, certificate trust, PC registration, ID and token. " + e.Message :
#endif
                e.GetBaseException().Message;
        }
        finally { busy = false; next.Enabled = back.Enabled = body.Enabled = true; }
    }
}
