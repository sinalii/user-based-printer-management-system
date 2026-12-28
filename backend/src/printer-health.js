// Both dashboard queries use q for the printer queue. Any healthy agent suffices.
const recent = `a."tokenHash" <> 'disabled' AND a."lastSeen" >= now() - interval '90 seconds'`;
const hasAgent = condition =>
  `EXISTS (SELECT 1 FROM "WindowsAgent" a WHERE a."queueId" = q.id AND ${condition})`;

const printerHealth = `
  ${hasAgent('a."lastSeen" IS NOT NULL')} AS "everConnected",
  ${hasAgent(recent)} AS online,
  ${hasAgent(recent + ' AND a."queueHealthy"')} AS healthy`;

module.exports = { printerHealth, recent };
