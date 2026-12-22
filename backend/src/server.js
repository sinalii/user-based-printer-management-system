require("dotenv").config();

const cors = require("cors");
const express = require("express");
const { Pool } = require("pg");
const { registerDashboard } = require("./dashboard");
const { registerAdmin } = require("./admin");
const { registerDashboardAuth } = require("./dashboard-auth");
const { registerAgents } = require("./agents");
const path = require("node:path");

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
});
registerDashboardAuth(app, pool);
registerDashboard(app, pool);
registerAdmin(app, pool);
registerAgents(app, pool);
app.use("/dashboard", express.static(path.join(__dirname, "../../frontend")));

app.get("/", (req, res) => {
  res.json({ message: "PrintPilot API is running" });
});

app.listen(port, () => {
  if (process.env.AGENT_LAN_IP) {
    const reportError = error => console.error("LAN agent HTTPS listener failed:", error.message);
    try {
      require("./local-pilot").startPilot(true, pool, process.env.AGENT_LAN_IP)
        .on("error", reportError);
    } catch (error) {
      reportError(error);
    }
  }
  if (process.platform === "win32" && process.env.AD_SYNC_EMBEDDED !== "false") {
    require("./ad-sync-service").main().catch(error => console.error("AD sync stopped:", error.message));
  }
  require("./print-retention").startPrintRetention(pool);
  require("./print-completions").monitorCompletions(pool);
  console.log(`Server listening on port ${port}`);
});
