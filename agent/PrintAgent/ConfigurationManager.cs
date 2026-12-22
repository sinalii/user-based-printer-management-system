using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal sealed class AgentConfig
{
    public bool discover { get; set; }
    public string agentId { get; set; }
    public string queueId { get; set; }
    public string printerName { get; set; }
    public string server { get; set; }
    public string outputPrinterName { get; set; }
    public string spoolDirectory { get; set; }

    public static AgentConfig Read(string path)
    {
        var config = new JavaScriptSerializer().Deserialize<AgentConfig>(File.ReadAllText(path));
        Uri uri;
        if (config == null || !Regex.IsMatch(config.agentId ?? "", @"\A[a-zA-Z0-9_-]{1,64}\z") ||
            (!string.IsNullOrWhiteSpace(config.printerName) && !ValidQueueId(config.queueId)) ||
            !Uri.TryCreate(config.server, UriKind.Absolute, out uri) ||
#if PILOT_HTTPS
            uri.AbsoluteUri != LocalPilot.Address + "/" ||
#elif LOCAL_TEST
            uri.AbsoluteUri != "http://127.0.0.1:3000/" ||
#else
            uri.Scheme != Uri.UriSchemeHttps ||
#endif
            uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0)
            throw new InvalidDataException("Set agentId and an HTTPS base URL in agent.json. Local printerName requires queueId.");

        config.server = uri.AbsoluteUri.TrimEnd('/');
        if (!string.IsNullOrWhiteSpace(config.outputPrinterName))
        {
            if (string.IsNullOrWhiteSpace(config.spoolDirectory) ||
                !Path.IsPathRooted(config.spoolDirectory) || config.spoolDirectory.StartsWith(@"\\"))
                throw new InvalidDataException("Enforcement requires an absolute local spoolDirectory.");
        }
        return config;
    }

    internal static bool ValidQueueId(string value)
    {
        return !string.IsNullOrWhiteSpace(value) && value.Length <= 128 && value.IndexOf('\0') < 0;
    }

    public static string ReadToken(string stateDirectory)
    {
        // Setup restricts this directory to the service, administrators and SYSTEM.
        string machineFile = Path.Combine(stateDirectory, "service-token.dpapi");
        if (File.Exists(machineFile))
        {
            byte[] bytes = ProtectedData.Unprotect(File.ReadAllBytes(machineFile), null, DataProtectionScope.LocalMachine);
            try
            {
                string value = Encoding.ASCII.GetString(bytes);
                if (!Regex.IsMatch(value, @"\A[a-f0-9]{64}\z"))
                    throw new InvalidDataException("Invalid service credential.");
                return value;
            }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }
        // Windows PowerShell ConvertFrom-SecureString emits hex-encoded CurrentUser DPAPI data.
        var hex = File.ReadAllText(Path.Combine(stateDirectory, "credential.dpapi")).Trim();
        if (hex.Length == 0 || hex.Length % 2 != 0)
            throw new InvalidDataException("Invalid credential.dpapi.");

        var encrypted = new byte[hex.Length / 2];
        for (int i = 0; i < encrypted.Length; i++)
            encrypted[i] = Convert.ToByte(hex.Substring(i * 2, 2), 16);

        var clear = ProtectedData.Unprotect(encrypted, null, DataProtectionScope.CurrentUser);
        try
        {
            var token = Encoding.Unicode.GetString(clear);
            if (token.Length != 64)
                throw new InvalidDataException("Expected a 64-character agent token.");
            return token;
        }
        finally
        {
            Array.Clear(clear, 0, clear.Length);
        }
    }
}

internal sealed class CentralQueueSettings
{
    public string queueId { get; set; }
    public string printerName { get; set; }
    public int? pollIntervalMs { get; set; }
    public int version { get; set; }

    public void Validate()
    {
        if (!AgentConfig.ValidQueueId(queueId) || version < 1 || (pollIntervalMs.HasValue &&
            (pollIntervalMs < 500 || pollIntervalMs > 30000 || string.IsNullOrWhiteSpace(printerName) ||
                printerName.Length > 200 || printerName.IndexOfAny(new[] { '\\', '\0' }) >= 0)))
            throw new InvalidDataException("Invalid central queue settings.");
    }
}

internal sealed class CachedQueueSettings
{
    public string server { get; set; }
    public string agentId { get; set; }
    public string computerName { get; set; }
    public CentralQueueSettings settings { get; set; }

    public static CentralQueueSettings Read(string path, AgentConfig config, string computerName,
        JavaScriptSerializer json)
    {
        if (!File.Exists(path))
            return null;
        var cached = json.Deserialize<CachedQueueSettings>(File.ReadAllText(path));
        if (cached == null || cached.server != config.server || cached.agentId != config.agentId ||
            cached.computerName != computerName || cached.settings == null)
            throw new InvalidDataException("Cached settings belong to another agent installation.");
        return cached.settings;
    }

    public static void Write(string path, AgentConfig config, string computerName,
        CentralQueueSettings settings, JavaScriptSerializer json)
    {
        var cached = new CachedQueueSettings
        {
            server = config.server, agentId = config.agentId, computerName = computerName, settings = settings
        };
        var temporary = path + ".tmp";
        File.WriteAllText(temporary, json.Serialize(cached));
        if (File.Exists(path))
            File.Replace(temporary, path, null);
        else
            File.Move(temporary, path);
    }
}
