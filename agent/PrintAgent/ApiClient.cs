using System;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;

internal sealed class ApiClient
{
    private readonly string baseUrl;
    private readonly HttpClient client;

    public ApiClient(AgentConfig config, HttpClient client)
    {
        baseUrl = config.server + "/api/agents/" + config.agentId;
        this.client = client;
    }

    public static void ConfigureTls()
    {
        // The inbox compiler targets legacy framework defaults. Explicitly
        // select TLS 1.2 because protocol 0 can fail during the handshake.
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
    }

    public static HttpClient CreateTransport(string token)
    {
        ConfigureTls();
        var handler = new HttpClientHandler { AllowAutoRedirect = false };
#if LOCAL_TEST || PILOT_HTTPS
        handler.UseProxy = false;
#endif
#if PILOT_HTTPS
        LocalPilot.Configure();
#endif
        var client = new HttpClient(handler);
        client.Timeout = TimeSpan.FromSeconds(5);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    public HttpStatusCode Send(string route, string body, CancellationToken stop)
    {
        string url = baseUrl + "/" + route;
        using (var content = new StringContent(body, Encoding.UTF8, "application/json"))
        using (var response = client.PostAsync(url, content, stop).GetAwaiter().GetResult())
            return response.StatusCode;
    }

    public string RequestDecision(string body, CancellationToken stop)
    {
        return RequestJson("decision", body, stop);
    }

    public string RequestJson(string route, string body, CancellationToken stop)
    {
        using (var content = new StringContent(body, Encoding.UTF8, "application/json"))
        using (var response = client.PostAsync(baseUrl + "/" + route, content, stop).GetAwaiter().GetResult())
        {
            response.EnsureSuccessStatusCode();
            return response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
        }
    }

    public static bool Succeeded(HttpStatusCode status)
    {
        return (int)status >= 200 && (int)status < 300;
    }
}
