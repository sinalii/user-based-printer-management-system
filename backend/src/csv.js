function sendCsv(res, name, { rows, fields }) {
  const escape = (value) => {
    let text = value instanceof Date ? value.toISOString() : String(value ?? "");
    if (typeof value === "string" && /^(?:\s*[=+@-]|[\t\r\n])/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const names = fields.map(({ name }) => name);
  const csv = [names.map(escape).join(","), ...rows.map((row) => names.map((field) => escape(row[field])).join(","))].join("\r\n");
  res.attachment(name + ".csv").type("text/csv").send(csv);
}

module.exports = { sendCsv };
