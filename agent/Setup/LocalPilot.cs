#if PILOT_HTTPS
using System;
using System.Net;
using System.Net.Security;
using System.Security.Cryptography.X509Certificates;
using System.Linq;

internal static class LocalPilot
{
#if LAN_HTTPS
    internal static readonly string Address = GetAddress();
    static string GetAddress()
    {
        using (var cert = new X509Certificate2(ReadPin()))
            return "https://" + IPAddress.Parse(cert.GetNameInfo(X509NameType.SimpleName, false)) + ":8444";
    }
#else
    internal const string Address = "https://127.0.0.1:8443";
#endif
    static byte[] ReadPin()
    {
        using (var stream = typeof(LocalPilot).Assembly.GetManifestResourceStream("localhost.cer"))
        using (var data = new System.IO.MemoryStream())
        {
            stream.CopyTo(data);
            return data.ToArray();
        }
    }
    internal static void Configure()
    {
        byte[] pin = ReadPin();
        // Only in this dedicated pilot process. No machine trust store changes.
        ServicePointManager.ServerCertificateValidationCallback = (sender, cert, chain, errors) =>
        {
            var request = sender as HttpWebRequest;
            if (request == null || request.Address.GetLeftPart(UriPartial.Authority) != Address ||
                cert == null || (errors & ~SslPolicyErrors.RemoteCertificateChainErrors) != 0 ||
                !pin.SequenceEqual(cert.GetRawCertData())) return false;
            using (var peer = new X509Certificate2(cert))
                return peer.NotBefore <= DateTime.Now && peer.NotAfter >= DateTime.Now;
        };
    }
}
#endif
