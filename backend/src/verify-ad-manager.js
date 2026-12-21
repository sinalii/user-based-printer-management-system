const { execFile } = require("node:child_process");
const path = require("node:path");

async function verifyAdManager({ principalName, objectGuid }, password) {
  if (!process.env.AD_SERVER || !process.env.AD_BASE_DN) {
    throw new Error("The Active Directory server and search base are required.");
  }
  return new Promise((resolve, reject) => {
    const processHandle = execFile("powershell.exe", [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-File", path.join(__dirname, "verify-ad-manager.ps1"),
    ], { timeout: 20000, windowsHide: true }, (error) => {
      if (!error) return resolve(true);
      if (error.code === 1 && !error.killed) return resolve(false);
      reject(new Error("Active Directory verification could not be completed."));
    });
    processHandle.stdin.on("error", () => {});
    const payload = JSON.stringify({ principal: principalName, guid: objectGuid, password });
    // Windows PowerShell reads redirected stdin using the console code page.
    processHandle.stdin.end(payload.replace(/[^\x00-\x7F]/g, (character) =>
      "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0")));
  });
}

module.exports = { verifyAdManager };
