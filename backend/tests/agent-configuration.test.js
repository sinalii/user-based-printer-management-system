const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const test = require("node:test");
const express = require("express");
const { registerAgents } = require("../src/agents");

test("agents fetch assigned settings and report their applied version", async () => {
  const token = "1".repeat(64);
  const hash = createHash("sha256").update(token).digest("hex");
  const settings = { id: "agent", queueId: "queue", printerName: "Virtual printer", version: 2 };
  const reports = [];
  const app = express();
  app.use(express.json());
  registerAgents(app, {
    async query(sql, params) {
      if (sql.includes('UPDATE "WindowsAgent"')) {
        reports.push(params);
        return { rowCount: 1 };
      }
      const [id, credential, host, queue] = params;
      const allowed = id === "agent" && credential === hash && host.toLowerCase() === "test-pc" &&
        (queue == null || queue === "queue");
      return { rowCount: Number(allowed), rows: allowed ? [settings] : [] };
    },
  });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const send = (route, body, credential = token) => fetch(
      "http://127.0.0.1:" + server.address().port + "/api/agents/agent/" + route,
      { method: "POST", headers: { authorization: "Bearer " + credential, "content-type": "application/json", connection: "close" },
        body: JSON.stringify({ computerName: "TEST-PC", ...body }) },
    );
    assert.equal((await send("configuration", {}, "2".repeat(64))).status, 401);
    assert.equal((await send("configuration", { computerName: "OTHER-PC" })).status, 401);
    assert.equal((await send("events", { queueId: "wrong" })).status, 401);
    assert.equal((await send("decision", { queueId: "wrong" })).status, 401);
    assert.equal((await send("decision", { queueId: "queue" }, "2".repeat(64))).status, 401);
    assert.equal((await send("decision", { queueId: "queue" })).status, 400);
    const result = await send("configuration", {});
    assert.equal(result.status, 200);
    const { id, ...payload } = settings;
    assert.deepEqual(await result.json(), { ...payload, pollIntervalMs: 500 });
    settings.printerName = null;
    assert.deepEqual(await (await send("configuration", {})).json(),
      { ...payload, printerName: null, pollIntervalMs: null });
    assert.equal((await send("heartbeat", { queueId: "queue", queueHealthy: true, appliedConfigVersion: -1 })).status, 400);
    assert.equal((await send("heartbeat", { queueId: "queue", queueHealthy: true, appliedConfigVersion: 1 })).status, 204);
    assert.deepEqual(reports[0], ["agent", true, 1]);
    assert.equal((await send("heartbeat", { queueId: "queue", queueHealthy: false })).status, 204);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
