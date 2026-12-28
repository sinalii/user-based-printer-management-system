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
            var installed = new Package("Discovery");
            if (installed.IsInstalled())
            {
                if (MessageBox.Show("Update the existing PrintPilot agent on this PC? Finish active print jobs first. Setup will enable Windows print logging and restart the service if running. Registration and queue settings will be kept.",
                    "Update PrintPilot Agent", MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes)
                {
                    installed.Update();
                    OfferDocumentLogging();
                    MessageBox.Show("PrintPilot Agent updated. Registration and settings were preserved.", "PrintPilot");
                }
                return;
            }
#endif
            Application.Run(new Setup());
        }
        catch (Exception e) { MessageBox.Show(e.Message, "PrintPilot setup", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    static void OfferDocumentLogging()
    {
        const string path = @"SOFTWARE\Policies\Microsoft\Windows NT\Printers";
        const string value = "ShowJobTitleInEventLogs";
        try
        {
            using (var current = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(path))
            {
                object setting = current == null ? null : current.GetValue(value);
                if (setting != null)
                {
                    if (!Object.Equals(setting, 1))
                        MessageBox.Show("Windows policy disables document names in print logs. PrintPilot will use available queue titles.", "PrintPilot");
                    return;
                }
            }
            if (MessageBox.Show("Include document names in the Windows print log for all printers on this PC? Anyone with access to that log can see these names. PrintPilot uses them to identify jobs when the queue shows a generic title. This setting stays enabled after uninstall.",
                "PrintPilot document names", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            using (var key = Microsoft.Win32.Registry.LocalMachine.CreateSubKey(path))
                if (key.GetValue(value) == null) key.SetValue(value, 1, Microsoft.Win32.RegistryValueKind.DWord);
        }
        catch (Exception error)
        {
            MessageBox.Show("Agent installed. Could not enable Windows document name logging. " + error.Message, "PrintPilot");
        }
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
        progress.Text = "Step " + (index + 1) + " of 3";
        back.Visible = index != 3;
        back.Text = index == 0 ? "Cancel" : "Back";
        next.Text = new[] { "Get started", "Test connection", "Install agent", "Finish" }[index];
        title.Text = new[] { "Set up PrintPilot", "Connect to PrintPilot", "Confirm the printer", "PrintPilot is active" }[index];
        if (index == 0)
        {
            Add(body, new Label { Text = "This PC    /    " + Environment.MachineName +
                "\n\nInstall on the Windows computer that hosts the printer queue. No domain membership or prior registration is required." +
                "\n\nHave your HTTPS server address ready. Setup enables Windows print logging to confirm page counts." }, 0, 8, 504, 210);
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
#if LOCAL_TEST
            Field("Agent ID", agent, 70);
            Field("Agent token   /   Paste with Ctrl+V", token, 140);
            note.Text = "Use your trusted PrintPilot server address without /dashboard. Setup will verify the token and PC name (" + Environment.MachineName + ").";
#else
            note.Text = "Local printer queues will be sent for administrator approval. Monitoring starts after approval.";
            next.Text = "Install agent";
            progress.Text = "Step 2 of 3";
#endif
            ActiveControl = body;
            server.Focus();
#if LOCAL_TEST
            note.Text = "Checking " + Environment.MachineName + " only. This test will not install or change any service.";
            token.Focus();
#endif
        }
#if LOCAL_TEST
        if (index == 2)
        {
            Add(body, new Label { Text = "Connected as " + config.agentId + " on " + Environment.MachineName +
                "\nRegistered queue: " + config.printerName }, 0, 0, 510, 60);
            Field("Registered Windows queue", printer, 66);
            note.Text = "The registered printer was not found. Check the local Windows queue name.";
            progress.Text = "Local test";
            title.Text = "Connection successful";
            next.Text = "Finish";
            printer.Enabled = false;
            if (printer.SelectedIndex >= 0)
                note.Text = "The agent token, computer name and printer match the local registration. No service changes were made.";
        }
#endif
        if (index == 3)
        {
            progress.Text = "Step 3 of 3";
            title.Text = "Agent installed";
            Add(body, new Label { Text = "PrintPilot received the printer inventory from " + Environment.MachineName +
                ". Monitoring starts after administrator approval. New queues are discovered automatically." +
                "\n\nInstallation ID: " + config.agentId }, 0, 4, 510, 211);
            note.Text = "The service starts with Windows. To remove it, use Windows Settings > Apps.";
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

    internal static void CheckServer(string address, HttpClient client)
    {
        try
        {
            using (var response = client.GetAsync(address + "/health").GetAwaiter().GetResult())
            {
                if (response.StatusCode == HttpStatusCode.Forbidden)
                    throw new InvalidOperationException("Server refused this network (HTTP 403). Connect to the server's office subnet and retry.");
                if (!response.IsSuccessStatusCode)
                    throw new InvalidOperationException("PrintPilot health check failed (HTTP " + (int)response.StatusCode + "). Check the server.");
                var body = response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                var health = new JavaScriptSerializer().Deserialize<System.Collections.Generic.Dictionary<string,string>>(body);
                string status;
                if (health == null || !health.TryGetValue("status", out status) || status != "ok")
                    throw new InvalidOperationException("The server did not return a healthy PrintPilot response.");
            }
        }
        catch (Exception error)
        {
            if (!(error is TaskCanceledException || error is HttpRequestException)) throw;
            throw new InvalidOperationException("Cannot reach " + address + ". Check the server, firewall (TCP " +
                new Uri(address).Port + ") and certificate. " + error.GetBaseException().Message, error);
        }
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
#if LOCAL_TEST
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
                ShowPage(2);
            }
#else
            var bytes = new byte[32];
            using (var rng = System.Security.Cryptography.RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            string secret = BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
            config = Validate(server.Text.Trim(), Guid.NewGuid().ToString("N"), secret);
            config.discover = true;
#if PILOT_HTTPS
            note.Text = "Checking the PrintPilot server before installation...";
            await Task.Run(() => {
                using (var http = ApiClient.CreateTransport(secret))
                {
                    http.DefaultRequestHeaders.Authorization = null;
                    CheckServer(config.server, http);
                }
            });
#endif
            note.Text = "Installing the service and sending the printer inventory...";
            await Task.Run(() => new Package("Discovery").Install(config, secret));
            OfferDocumentLogging();
            ShowPage(3);
#endif
        }
        catch (Exception e)
        {
            note.ForeColor = Color.Firebrick;
            note.Text = e is HttpRequestException || e is TaskCanceledException ?
#if LOCAL_TEST
                "Local connection failed. " + e.GetBaseException().Message :
#else
                "Connection failed. Check the HTTPS address, certificate trust and server availability. " + e.Message :
#endif
                e is InvalidOperationException ? e.Message : e.GetBaseException().Message;
        }
        finally { busy = false; next.Enabled = back.Enabled = body.Enabled = true; }
    }
}
