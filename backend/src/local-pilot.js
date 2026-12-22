// Dedicated agent endpoints. The dashboard stays on its existing listener.
require("dotenv").config({ quiet: true });
const express = require("express");
const { Pool } = require("pg");
const { createServer } = require("node:https");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { X509Certificate } = require("node:crypto");
const { registerAgents } = require("./agents");

function startPilot(lan, pool, address) {
  const dir = join(process.env.LOCALAPPDATA, "PrintPilot", lan ? "LanHttps" : "PilotHttps");
  const cert = new X509Certificate(readFileSync(join(dir, "localhost.cer")));
  const host = lan ? (address || cert.subject.slice(3)) : "127.0.0.1";
  const port = lan ? 8444 : 8443;
  const network = Object.values(require("node:os").networkInterfaces()).flat().find(n => n.address === host);
  if (!network || !cert.checkIP(host) || Date.parse(cert.validTo) <= Date.now() ||
      (lan && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))) {
    throw new Error("Check the pilot certificate expiry and this PC's network address.");
  }
  const app = express();
  if (lan) {
    const subnet = new (require("node:net").BlockList)();
    subnet.addSubnet(host, Number(network.cidr.split("/")[1]));
    app.use((req, res, next) => subnet.check(req.socket.remoteAddress) ? next() : res.sendStatus(403));
  }
  app.disable("x-powered-by");
  app.use(express.json());
  app.get("/health", (_, res) => res.json({ status: "ok" }));
  registerAgents(app, pool);
  return createServer({
    pfx: readFileSync(join(dir, "localhost.pfx")),
    minVersion: "TLSv1.2",
  }, app).listen(port, host, () => console.log("PrintPilot agent API at https://" + host + ":" + port));
}

if (require.main === module) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  startPilot(process.argv.includes("--lan"), pool, process.env.AGENT_LAN_IP);
}

module.exports = { startPilot };
