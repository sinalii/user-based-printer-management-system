const emailPattern = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const validEmail = (value) => typeof value === "string" && value.length <= 128 && emailPattern.test(value.trim());

function configuredEmployeeMailer(env = process.env, http = fetch) {
  const { PRINT_MAIL_TENANT_ID, PRINT_MAIL_CLIENT_ID, PRINT_MAIL_CLIENT_SECRET, PRINT_MAIL_FROM } = env;
  const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!guid.test(PRINT_MAIL_TENANT_ID ?? "") || !guid.test(PRINT_MAIL_CLIENT_ID ?? "") ||
      !PRINT_MAIL_CLIENT_SECRET || !validEmail(PRINT_MAIL_FROM)) return null;

  return async function sendEmployeeCode(email, code) {
    const grant = await http("https://login.microsoftonline.com/" + PRINT_MAIL_TENANT_ID + "/oauth2/v2.0/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: PRINT_MAIL_CLIENT_ID, client_secret: PRINT_MAIL_CLIENT_SECRET,
        grant_type: "client_credentials", scope: "https://graph.microsoft.com/.default",
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!grant.ok) throw new Error("Mail authorization failed (" + grant.status + ").");
    const { access_token: token } = await grant.json();
    if (typeof token !== "string" || !token) throw new Error("Mail authorization returned no access token.");
    const response = await http("https://graph.microsoft.com/v1.0/users/" + encodeURIComponent(PRINT_MAIL_FROM.trim()) + "/sendMail", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          subject: "Your PrintPilot verification code",
          body: { contentType: "Text", content: "Your PrintPilot verification code is " + code + ". It expires in 10 minutes. If you did not request it, ignore this email." },
          toRecipients: [{ emailAddress: { address: email } }],
        },
        saveToSentItems: false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 202) throw new Error("Mail submission failed (" + response.status + ").");
  };
}

module.exports = { configuredEmployeeMailer, validEmail };
