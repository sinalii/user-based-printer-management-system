const { execFile } = require("node:child_process");
const path = require("node:path");
const { sendCsv } = require("./csv");

const titles = {
  "print-usage": "Printing usage", printers: "Printer usage", users: "User usage",
  quotas: "Budget Quota", audit: "Audit log",
};

function sendReport(res, name, result, format = "csv") {
  const filename = name === "quotas" ? "budget-quota" : name;
  if (format === "csv") {
    if (name !== "quotas") return sendCsv(res, filename, result);
    const rows = result.rows.map(row => ({
      ...row, approvals: (row.approvals || []).map(a =>
        "#" + a.request + " | " + a.pages + " pages | " + (a.approved || "Date unavailable") + " SLT").join("; "),
    }));
    return sendCsv(res, filename, { fields: result.fields, rows });
  }
  if (format !== "pdf" && format !== "xlsx") return res.sendStatus(400);
  const fields = result.fields.map(field => field.name);
  const rows = result.rows.map(row => fields.map(field => {
    const value = row[field];
    if (value instanceof Date) return value.toISOString();
    // PostgreSQL returns bigint aggregates as strings. Keep identifiers as text.
    if (typeof value === "string" && /^(jobs|pages|printed_pages)$/.test(field)
        && Number.isSafeInteger(Number(value))) return Number(value);
    return value;
  }));
  return new Promise(resolve => {
    const child = execFile(process.env.REPORT_PYTHON || "python",
      [path.join(__dirname, "render-report.py"), format],
      { windowsHide: true, encoding: "buffer", timeout: 60000, maxBuffer: 64 * 1024 * 1024 },
      (error, file) => {
        if (error || !file.length) {
          console.error("Report generation failed", format, error?.code);
          res.status(503).json({ error: "Report generation failed. Try CSV or contact your administrator." });
        } else {
          res.attachment(filename + "." + format).send(file);
        }
        resolve();
      });
    child.stdin.on("error", () => child.kill());
    child.stdin.end(JSON.stringify({ title: titles[name], fields, rows, budget: name === "quotas" }));
  });
}

module.exports = { sendReport };
