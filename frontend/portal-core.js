const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat();
const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium", timeStyle: "short", timeZone: portalConfig.timeZone,
});
const monthFormat = new Intl.DateTimeFormat("sv-SE", {
  year: "numeric", month: "2-digit", timeZone: portalConfig.timeZone,
});
const monthLabel = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "long", timeZone: "UTC",
});
const displayMonth = (period) => monthLabel.format(new Date(period + "-01T00:00:00Z"));
const displayDate = (date) => date ? dateTime.format(new Date(date)) : "—";
const titleCase = (value) => value.charAt(0).toUpperCase() + value.slice(1);

async function request(path, { method = "GET", body } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, { method, headers, body: JSON.stringify(body) });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const error = new Error(data.error || (response.status === 401
      ? "Sign in to continue." : "The request could not be completed. Try again."));
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  if (response.headers.get("content-type")?.includes("application/json")) return response.json();
}

function text(id, value) {
  $(id).textContent = value;
}

function element(tag, value, className) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

const printerStatuses = {
  available: ["Available", "var(--queue-healthy)"],
  disconnected: ["Agent disconnected", "#e58316"],
  error: ["Printer error", "var(--queue-attention)"],
  never: ["Never connected", "#a4adba"],
  unmonitored: ["Unmonitored", "#64748b"],
};

function printerStatus(printer) {
  if (printer.healthy) return "available";
  if (printer.monitored === false || Number(printer.agents) === 0) return "unmonitored";
  if (printer.online) return "error";
  return printer.everConnected ? "disconnected" : "never";
}

function printerBadge(printer) {
  const status = printerStatus(printer);
  return badge(status, printerStatuses[status][0]);
}

function badge(value, label = titleCase(value)) {
  const node = element("span", label, "badge");
  node.dataset.state = value;
  return node;
}

function overMonthlyQuota(plan) {
  return plan?.normalPages != null && Number(plan.used) > Number(plan.normalPages);
}

function monthlyWarning(plan) {
  const extra = plan.used - plan.normalPages;
  return number.format(extra) + (extra === 1 ? " page" : " pages") + " above the normal monthly quota of " + number.format(plan.normalPages);
}

function quotaUsageBar(plan, label, showBalance = true) {
  const { allocated, used, reserved = 0, observedPages = 0 } = plan;
  const usage = element("div", "", "quota-usage");
  const bar = document.createElement("progress");
  const remaining = allocated - used - reserved;
  const usedText = number.format(used) + " of " + number.format(allocated) + " pages used";
  const balanceText = number.format(Math.abs(remaining)) + (remaining < 0 ? " pages over limit" : " pages remaining");
  bar.max = Math.max(1, allocated);
  bar.value = allocated === 0 && used > 0 ? 1 : Math.min(used, allocated);
  bar.setAttribute("aria-label", label);
  bar.setAttribute("aria-valuetext", showBalance ? usedText + ", " + balanceText : usedText);
  if (remaining < 0 || overMonthlyQuota(plan) || plan.overDepartments) usage.classList.add("quota-usage-exceeded");
  usage.append(element("strong", usedText), bar);
  if (overMonthlyQuota(plan)) usage.append(element("span", monthlyWarning(plan)));
  if (plan.overDepartments) usage.append(element("span", "Departments above normal monthly quota: " + plan.overDepartments));
  if (showBalance && reserved) usage.append(element("span", number.format(reserved) + " pages reserved"));
  if (showBalance) usage.append(element("span", balanceText));
  if (observedPages > 0) {
    usage.append(element("span", number.format(observedPages) +
      " pages observed in the queue. Printing unconfirmed, excluded from usage."));
  }
  return usage;
}

function table(id, headings, rows, emptyText) {
  const container = $(id);
  if (!rows.length) {
    container.replaceChildren(element("p", emptyText, "empty"));
    return;
  }
  const grid = document.createElement("table");
  const heading = grid.createTHead().insertRow();
  for (const label of headings) {
    const cell = element("th", "");
    cell.scope = "col";
    if (label instanceof Node) cell.append(label);
    else cell.textContent = label;
    heading.append(cell);
  }
  const body = grid.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? "—";
    }
  }
  container.replaceChildren(grid);
}

async function run(action, status, controls = []) {
  text(status, "");
  controls.forEach((control) => { control.disabled = true; });
  try {
    await action();
  } catch (error) {
    if (error.status === 401 && dashboard) {
      showAccess();
      text("auth-status", "Your session has ended. Sign in again.");
    } else {
      text(status, error.message);
    }
  } finally {
    controls.forEach((control) => { control.disabled = false; });
  }
}

function submit(id, status, action) {
  $(id).addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    run(() => action(values, form), status, [...form.querySelectorAll('button:not([type="button"])')]);
  });
}
