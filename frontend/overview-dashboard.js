// The shadow root keeps Overview's table, card and chart styles local to this page.
const overviewDashboard = (() => {
  let root,
    selectedSite,
    wide = false,
    timer,
    generation = 0,
    offset = 0,
    currentJobs = [],
    printers = [],
    departments = [],
    sites = [],
    access,
    today;
  const fmt = (n) => number.format(n);
  const esc = (value) =>
    String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const get = (id) => root.getElementById(id);
  const icon = (path) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>`;
  const pill = (label, tone = "") => `<span class="pill ${tone}">${esc(label)}</span>`;
  const paths = [
    "M5 3H15L20 8V21H5ZM14 3V9H20M9 13H16M9 17H14",
    "M4 20V13H7V20ZM11 20V4H14V20ZM18 20V9H21V20Z",
    "M6 9V3H18V9M6 17H3V9H21V17H18M6 14H18V21H6ZM17 11H18",
    "M4 12L10 18L21 6",
  ];
  const pagesOf = (p) => Number(p.printedThisMonth ?? 0);
  const canOpenPrinters = () => hasGrant(dashboard, ...managementPages["master-printers"]);
  function monthlyPlans() {
    return access.showQuota
      ? dashboard.quotas.filter((q) => q.periodType === "monthly" && quotaPlanActive(q, today))
      : [];
  }
  function quotaInfo(plans) {
    const { used, reserved, allocated, overDepartments = 0 } = quotaTotals(plans);
    return {
      allocated,
      overDepartments,
      remaining: allocated - used - reserved,
      percent: allocated ? Math.round((100 * (used + reserved)) / allocated) : null,
    };
  }
  function cards(health, pending) {
    const quota = quotaInfo(monthlyPlans());
    const review = pending + Number(adminData.totals?.held ?? 0);
    const values = [
      access.showVolume && [
        "Pages printed",
        fmt(printers.reduce((s, p) => s + pagesOf(p), 0)),
        "This month · registered printers",
        "activity",
      ],
      access.showQuota && [
        "Quota used",
        quota.percent === null ? "—" : quota.percent + "%",
        quota.percent === null ? "No active monthly quota" : fmt(quota.remaining) + " pages left" + (quota.overDepartments ? " | Above normal quota: " + quota.overDepartments + " dept." : ""),
        hasGrant(dashboard, "quotas.manage") ? "quota" : "",
      ],
      access.showPrinters && [
        "Printers online",
        health.healthy + " / " + health.total,
        health.attention + " needing attention",
        canOpenPrinters() ? "master-printers" : "",
      ],
      (access.showPending || hasGrant(dashboard, "managers.review")) && [
        "Awaiting review",
        fmt(review),
        "Requests & held jobs",
        "requests",
      ],
    ];
    const cards = values.map((value, index) => {
      if (!value) return "";
      const [label, total, detail, page] = value;
      return `<button class="metric${index < 2 && quota.overDepartments ? " above-monthly" : ""}" data-tone="${index % 2 ? "mint" : "blue"}" ${page ? `data-page="${page}"` : "disabled"}>
        <span class="metric-icon" aria-hidden="true">${icon(paths[index])}</span>
        <span class="metric-content"><span>${esc(label)}</span><strong>${esc(total)}</strong><small class="metric-detail">${esc(detail)}</small></span>
      </button>`;
    });
    return `<div class=cards>${cards.join("")}</div>`;
  }
  function aggregate(list, plans) {
    return {
      list,
      plans,
      pages: list.reduce((sum, p) => sum + pagesOf(p), 0),
      healthy: list.filter((p) => printerStatus(p) === "available").length,
    };
  }
  function shade(j, k) {
    if (departments[j]?.plans.some(overMonthlyQuota)) return k == null ? "#b42338" : "hsl(351 65% " + (38 + 7 * (k % 4)) + "%)";
    const hue = [215, 166, 264, 192, 340, 25][j] ?? (j * 137) % 360;
    return "hsl(" + hue + (k === undefined ? " 65% 37%" : " 76% " + [72, 86, 63][k % 3] + "%") + ")";
  }
  function swatch(j, k) {
    return `<span class=swatch style="background:${shade(j, k)}"></span>`;
  }
  function siteLine({ list, plans, pages, healthy, localName, index }, total = false) {
    const { allocated, remaining, percent, overDepartments } = quotaInfo(plans);
    const alert = overDepartments ? ' class="above-monthly" title="Above normal monthly quota"' : "";
    const status = !list.length
      ? "—"
      : healthy === list.length
        ? pill("All online")
        : pill(list.length - healthy + " unavailable", "bad");
    const head = `<tr class=dept><td>${total ? "Site total" : swatch(index) + esc(localName)}</td><td>${list.length}</td><td>${status}</td><td${alert}>${fmt(pages)}</td><td>${plans.length ? fmt(allocated) : "—"}</td><td>${plans.length ? fmt(remaining) : "—"}</td><td${alert || ' title="Monthly quota used and reserved"'}>${percent === null ? "—" : `<span class=bar><span style="width:${Math.min(100, percent)}%;background:${overDepartments ? "#b42338" : percent >= 90 ? "#de8c1d" : "#6364c6"}"></span></span><b>${percent}%</b>`}</td></tr>`;
    if (total) return head;
    return (
      head +
      list
        .map((p, k) => {
          const state = printerStatus(p);
          const canEdit = hasGrant(dashboard, "printers.manage");
          return `<tr class=sub data-printer="${printers.indexOf(p)}" ${canEdit ? "tabindex=0" : ""}><td>${swatch(index, k)}${esc(p.name)}</td><td>${esc(p.windowsQueue || "—")}</td><td>${state === "available" ? pill("Online") : pill(printerStatuses[state][0], state === "error" ? "bad" : "warn")}</td><td${alert}>${fmt(pagesOf(p))}</td><td colspan=3>Host · ${esc(p.hosts || "—")} ${canEdit ? "<em>Printer details ›</em>" : ""}</td></tr>`;
        })
        .join("")
    );
  }
  function usageRings(rows) {
    const combined = aggregate(
      rows.flatMap((r) => r.list),
      rows.flatMap((r) => r.plans),
    );
    const total = combined.pages;
    const pct = (n) => Number(((100 * n) / total).toFixed(1)) + "%";
    let offset = 0,
      arcs = "",
      labels = "";
    function segment(j, name, pages, start, outer, color, printerIndex = -1) {
      if (!pages || !total) return;
      const portion = pages / total,
        r = outer ? 154 : 92,
        width = outer ? 68 : 52;
      const angle = (start / total + portion / 2) * 2 * Math.PI;
      const x = 200 + r * Math.sin(angle),
        y = 200 - r * Math.cos(angle);
      const textColor = outer ? "white" : "#142c4c";
      arcs += `<circle tabindex="0" data-group="${j}" data-device="${printerIndex}" cx="200" cy="200" r="${r}" fill="none" stroke="${color}" stroke-width="${width}" pathLength="1" stroke-dasharray="${portion === 1 ? 1 : portion - Math.min(0.002, portion / 10)} 1" transform="rotate(${(start / total) * 360 - 90} 200 200)"><title>${esc(name)} · ${fmt(pages)} pages · ${pct(pages)}</title></circle>`;
      if (portion > 0.085)
        labels += `<text x="${x}" y="${y}" fill="${textColor}" font-size="${outer ? 16 : 13}">${pct(pages)}</text>`;
    }
    for (const { localName, index, list, pages } of rows) {
      segment(index, localName, pages, offset, true, shade(index));
      list.forEach((p, k) => {
        segment(index, p.name, pagesOf(p), offset, false, shade(index, k), printers.indexOf(p));
        offset += pagesOf(p);
      });
    }
    if (!total)
      arcs =
        '<circle cx="200" cy="200" r="154" stroke="#e0e8f2" stroke-width="68" fill="none"/><circle cx="200" cy="200" r="92" stroke="#eef3fa" stroke-width="52" fill="none"/>';
    return `<div class=breakdown><figure><h2>Monthly print usage</h2><svg  viewBox="0 0 400 400" aria-label="Month-to-date share of printed pages by department and printer">${arcs}${labels}<text x="200" y="199" font-size="26">${fmt(total)}</text><text x="200" y="219" font-size="13">Pages this month</text></svg><figcaption>Outer ring · Departments<br>Inner ring · Printers</figcaption></figure>
<div class=scroll><table class=matrix><thead><tr class=group><th>Department</th><th colspan=2>Printers</th><th colspan=3>Monthly pages</th><th>Quota</th></tr><tr>${["Name", "Total / Queue", "Status", "Printed", "Allocated", "Remaining", "Used"].map((s) => "<th>" + s + "</th>").join("")}</tr></thead>${rows.map((r) => `<tbody data-dept="${r.index}">${siteLine(r)}</tbody>`).join("")}<tfoot>${siteLine(combined, true)}</tfoot></table></div></div>`;
  }
  function tableSizeLabel(wide) {
    const path = wide ? "M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" : "M3 9V3h6M15 3h6v6M3 15v6h6M15 21h6v-6";
    return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>${wide ? "Restore layout" : "Expand table"}`;
  }
  function sitePanel() {
    const rows = departments.filter((d) => d.site === selectedSite);
    return `<div class="row pad"><h2>Sites, departments & printers</h2><small>Month to date · ${today}</small></div>
<div class=siteButtons role=group aria-label="Select a site">${sites
      .map((site, i) => {
        const group = departments.filter((d) => d.site === site);
        const n = group.length;
        return `<button aria-pressed="${site === selectedSite}" style="--site:${siteColor(i)}" data-site="${i}">${esc(site)}<small>${n} dept${n === 1 ? "" : "s"} · ${group.reduce((s, d) => s + d.list.length, 0)} printers</small></button>`;
      })
      .join("")}</div>
${rows.length ? `<button class=tableSize>${tableSizeLabel(wide)}</button>${usageRings(rows)}` : "<p class=pad>No departments registered.</p>"}`;
  }
  function ranking(group, rows, description) {
    const ranked = [...rows].sort((a, b) => b.pages - a.pages || a.name.localeCompare(b.name));
    const peak = ranked[0]?.pages || 1;
    const bars = ranked.map(({ name, pages, location, limit, over }) =>
      `<li${over ? ' class="above-monthly"' : ""}><div><strong>${esc(name)}</strong>${location ? `<small>${esc(location)}</small>` : ""}</div><div class=track aria-hidden=true><span style="width:${Math.min(100, (100 * pages) / (limit === 0 ? 1 : limit ?? peak))}%"></span></div><b>${fmt(pages)}${limit == null ? "" : " / " + fmt(limit)}</b></li>`
    ).join("");
    return `<section><div class="row pad"><div><h2>Print usage by ${group}</h2><p>${description}</p></div><small>Month to date &middot; ${today}</small></div>
${bars ? `<ol class=ranking>${bars}</ol>` : "<p class=pad>No registered printers.</p>"}</section>`;
  }
  function siteColor(index) {
    return ["#245bc2", "#087960", "#8144b7", "#b35410", "#b02d69", "#09738c"][index]
      ?? "hsl(" + (index * 137.5) % 360 + " 65% 35%)";
  }

  function factoryUsage() {
    const totals = new Map(sites.map(site => [site, 0]));
    for (const { site, pages } of departments) totals.set(site, totals.get(site) + pages);
    const peak = Math.max(1, ...totals.values());
    const bars = sites.map((site, index) => {
      const pages = totals.get(site);
      return `<li style="--site:${siteColor(index)}"><div><strong>${esc(site)}</strong></div>
        <div class=track aria-hidden=true><span style="width:${100 * pages / peak}%"></span></div>
        <b>${fmt(pages)}</b></li>`;
    });
    return `<section><div class="row pad"><h2>Overall usage by site</h2>
      <small>Pages printed this month &middot; ${today}</small></div>
      <ol class="ranking factory">${bars.join("")}</ol></section>`;
  }
  function printerRanking() {
    const over = new Set(departments.filter(d => d.plans.some(overMonthlyQuota)).map(d => d.id));
    const locations = new Map(departments.map(d => [d.id, `${d.site} / ${d.localName}`]));
    return ranking("printer", printers.map(p => ({
      name: p.name, pages: pagesOf(p), location: locations.get(p.departmentId), over: over.has(p.departmentId),
    })), "Pages printed per printer, highest to lowest");
  }
  function weeklyUsage(activity = []) {
    const heading = '<div class="row pad"><h2>Daily print usage</h2><small>Last 7 days</small></div>';
    if (!activity.length) return `<section>${heading}<p class=pad>No usage data available.</p></section>`;
    const days = activity.slice(-7);
    const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
    const values = days.map(day => Number(day.pages ?? 0));
    const rawStep = Math.max(1, Math.max(...values) / 5);
    const scale = 10 ** Math.floor(Math.log10(rawStep));
    const step = [1, 2, 3, 4, 5, 6, 8, 10].find(n => n * scale >= rawStep) * scale;
    const ticks = Array.from({ length: 6 }, (_, i) => {
      const y = 195 - i * 33;
      return `<path d="M58 ${y}H448"/><text x="50" y="${y + 4}" text-anchor="end">${fmt(i * step)}</text>`;
    });
    const points = days.map(({ day }, i) => ({
      day, pages: values[i], x: 77 + i * 58, y: 195 - values[i] * 33 / step,
    }));
    const summary = points.map(p => p.day + ": " + fmt(p.pages) + " pages").join(", ");
    return `<section class="weekly">${heading}
      <svg viewBox="0 0 464 232" role="img" aria-label="${esc(summary)}">
        <text x="8" y="13">Pages printed</text>
        ${ticks.join("")}
        <polyline points="${points.map(p => p.x + "," + p.y).join(" ")}"/>
        ${points.map(({ day, pages, x, y }) => `<g text-anchor="middle">
          <title>${esc(day)} · ${fmt(pages)} pages</title>
          <circle cx="${x}" cy="${y}" r="4.5"/>
          <text class="daily-value" x="${x}" y="${y - 10}">${fmt(pages)}</text>
          <text x="${x}" y="218">${weekday.format(new Date(day))}</text>
        </g>`).join("")}
      </svg>
    </section>`;
  }
  function statusChart({ counts, total }) {
    const colors = {
      available: "#20a16e",
      disconnected: "#eb890d",
      error: "#df4963",
      never: "#a3aeba",
      unmonitored: "#64748b",
    };
    const states = Object.keys(colors).filter((k) => k !== "unmonitored" || counts[k]);
    let seen = 0;
    const slices = states.map((k) => {
      const start = seen;
      seen += counts[k];
      return colors[k] + " " + (100 * start) / (total || 1) + "% " + (100 * seen) / (total || 1) + "%";
    });
    return `<section><div class="row pad"><h2>Printer status</h2>${canOpenPrinters() ? '<button data-page="master-printers">View agents ↗</button>' : ""}</div>
<div class=ring style="background:${total ? "conic-gradient(" + slices.join(",") + ")" : "#e5ebf3"}"><div><b>${total}</b><small>Registered queues</small></div></div>
<div class=legend>${states.map((k) => `<span><i style="background:${colors[k]}"></i>${printerStatuses[k][0]} <b>${counts[k]}</b></span>`).join("")}</div></section>`;
  }
  function insights({ attention }) {
    return `<section class=pad id=insights tabindex="-1"><h2>Actionable Insights</h2>${
      attention
        ? `<button class=insight ${canOpenPrinters() ? 'data-page="master-printers"' : "disabled"}><i aria-hidden=true>!</i><span>Queues needing attention · ${attention}<small>Agents without a recent healthy check-in or printers reporting errors</small></span><em>→</em></button>`
        : "<p>No monitored queues need attention.</p>"
    }</section>`;
  }
  function options(label, items) {
    return (
      `<option value="">All ${label}</option>` +
      items.map(([value, name]) => `<option value="${esc(value)}">${esc(name)}</option>`).join("")
    );
  }
  function historyCard() {
    return `<section><div class="row pad"><h2>Print History</h2><button data-page="activity">View all jobs ↗</button></div>
<form id=jobFilters>
<input type=search name=search maxlength=200 aria-label="Search user, document or job ID" placeholder="Search user, document or job ID">
<select aria-label="Site" name=site>${options(
      "sites",
      sites.map((s) => [s, s]),
    )}</select>
<select aria-label="Department" name=departmentId></select><select aria-label="Printer" name=queueId></select>
<select aria-label="Status" name=status>${options(
      "statuses",
      ["Printed", "Blocked", "Held", "Unconfirmed"].map((s) => [s, s]),
    )}</select>
<input aria-label="Date" name=date type=date><button type=button id=clear>Clear filters</button></form>
<div class=scroll id=jobRows></div><footer id=jobPager></footer></section>`;
  }
  function updateLists(resetDept) {
    const { site, departmentId, queueId } = get("jobFilters").elements;
    const matches = departments.filter((d) => !site.value || d.site === site.value);
    if (resetDept)
      departmentId.innerHTML = options(
        "departments",
        matches.map((d) => [d.id, site.value ? d.localName : d.name]),
      );
    queueId.innerHTML = options(
      "printers",
      printers
        .filter(
          (p) =>
            (!site.value || matches.some((d) => d.id === p.departmentId)) &&
            (!departmentId.value || String(p.departmentId) === departmentId.value),
        )
        .map((p) => [p.id, p.name]),
    );
  }
  function jobTable({ jobs, hasNext }) {
    currentJobs = jobs;
    const { total = 0, printed = 0, blocked = 0 } = jobs[0] ?? {};
    get("jobRows").innerHTML = jobs.length
      ? `<table><thead><tr><th>Date & time</th><th>User name</th><th>Document name</th><th>Site / Department</th><th>Printer</th><th>Pages printed</th><th>Status</th></tr></thead><tbody>${jobs.map((job, i) => `<tr tabindex=0 data-job="${i}"><td>${esc(displayDate(job.createdAt))}</td><td>${esc(job.employeeName || job.owner)}</td><td>${esc(documentLabel(job))}<small>${esc(job.jobId)}</small></td><td>${esc(job.site || "—")}<small>${esc(job.localName || job.departmentName)}</small></td><td>${esc(job.printer)}</td><td><b${printedPageLabel(job) ? "" : ` class="printed-zero" title="${esc(printedPageReason(job))}"` }>${esc(printedPageLabel(job))}</b>${job.status === "Blocked" ? `<small>${esc(job.pages)} requested</small>` : ""}</td><td>${pill(job.status, job.status === "Blocked" ? "bad" : job.status === "Printed" ? "" : "warn")}</td></tr>`).join("")}</tbody></table>`
      : "<p class=pad>No jobs match these filters.</p>";
    get("jobPager").innerHTML =
      `<span aria-live=polite>${jobs.length ? offset + 1 + "–" + (offset + jobs.length) + " of " : ""}${fmt(total)} jobs · ${fmt(printed || 0)} pages printed · ${fmt(blocked)} blocked</span><div class=row><button id=previous ${offset ? "" : "disabled"}>Previous</button><button id=next ${hasNext ? "" : "disabled"}>Next</button></div>`;
  }
  function monitor(active, delay = 0) {
    clearTimeout(timer);
    const version = ++generation;
    if (!active || !root || !get("jobFilters") || $("overview-dashboard").hidden) return;
    async function refresh() {
      try {
        if (document.hidden) return;
        const params = new URLSearchParams(new FormData(get("jobFilters")));
        params.set("group", "overview");
        params.set("offset", offset);
        const result = await request(adminPath("/jobs?") + params);
        if (version !== generation) return;
        if (!result.jobs.length && offset) {
          offset = 0;
          monitor(true);
          return;
        }
        jobTable(result);
      } catch (error) {
        if (version === generation) get("jobPager").textContent = "Could not refresh history. " + error.message;
      } finally {
        if (version === generation) timer = setTimeout(refresh, 15000);
      }
    }
    timer = setTimeout(refresh, delay);
  }

  function bind() {
    root.addEventListener("click", (event) => {
      const target = event.target.closest("button,tr,circle");
      if (!target) return;
      const { page, site, printer, job } = target.dataset;
      if (page) location.hash = page;
      else if (site !== undefined) {
        selectedSite = sites[site];
        const panel = get("sitePanel");
        panel.innerHTML = sitePanel();
        panel.querySelector("[aria-pressed=true]").focus({ preventScroll: true });
      } else if (target.matches(".tableSize")) {
        wide = get("sitePanel").classList.toggle("wide");
        target.innerHTML = tableSizeLabel(wide);
      } else if (job !== undefined) jobDetailsButton(currentJobs[job]).click();
      else if (printer !== undefined && hasGrant(dashboard, "printers.manage"))
        printerDetails.button(printers[printer]).click();
      else if (target.id === "clear") {
        get("jobFilters").reset();
        updateLists(true);
        offset = 0;
        monitor(true);
      } else if (["next", "previous"].includes(target.id)) {
        offset += target.id === "next" ? 8 : -8;
        get("jobPager")
          .querySelectorAll("button")
          .forEach((button) => (button.disabled = true));
        monitor(true);
      }
    });
    root.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches("tr[tabindex]")) e.target.click();
    });
    function highlight(segment) {
      root.querySelectorAll("#sitePanel tbody").forEach((group) => {
        group.classList.toggle("active", group.dataset.dept === segment?.dataset.group);
        group
          .querySelectorAll("[data-printer]")
          .forEach((row) => row.classList.toggle("selected", row.dataset.printer === segment?.dataset.device));
      });
    }
    for (const type of ["pointerover", "focusin", "click"])
      root.addEventListener(type, (e) => {
        if (e.target.matches("circle[data-group]")) highlight(e.target);
      });
    for (const type of ["pointerout", "focusout"])
      root.addEventListener(type, (e) => {
        if (e.target.matches("circle[data-group]") && e.pointerType !== "touch") highlight(null);
      });
    root.addEventListener("submit", (e) => e.preventDefault());
    root.addEventListener("input", (e) => {
      if (!e.target.closest("#jobFilters")) return;
      if (["site", "departmentId"].includes(e.target.name)) updateLists(e.target.name === "site");
      offset = 0;
      monitor(true, e.target.name === "search" ? portalConfig.filterDelayMs : 0);
    });
  }
  function render(inventory, health, pending, permissions) {
    const host = $("overview-dashboard");
    if (!root) {
      root = host.attachShadow({ mode: "open" });
      bind();
    }
    host.hidden = false;
    access = permissions;
    today = dayFormat.format(new Date());
    printers = inventory;
    const plans = monthlyPlans();
    departments = adminData.departments.map((d, index) => ({
      ...d,
      index,
      ...aggregate(
        printers.filter((p) => p.departmentId === d.id),
        plans.filter((q) => q.departmentId === d.id),
      ),
    }));
    sites = [...new Set([...(adminData.sites ?? []).map((s) => s.name), ...departments.map((d) => d.site)])];
    if (!sites.includes(selectedSite)) selectedSite = sites[0];
    const breakdown = access.showPrinters && access.showVolume;
    const summary = `
${cards(health, pending)}
${breakdown && sites.length ? factoryUsage() : ""}
${breakdown && sites.length ? `<section id=sitePanel class="${wide ? "wide" : ""}">${sitePanel()}</section>` : ""}
<div class=charts>${access.showPrinters ? statusChart(health) : ""}${access.showVolume ? weeklyUsage(adminData.analytics.activity) : ""}</div>
${breakdown ? printerRanking() : ""}
${access.showPrinters ? insights(health) : ""}`;
    // The history form, current page and polling timer survive chart updates.
    const live = root.querySelector?.("#overviewSummary");
    if (live && get("jobFilters")) {
      const scroll = live.querySelector("#sitePanel .scroll");
      const top = scroll?.scrollTop, left = scroll?.scrollLeft;
      live.innerHTML = summary;
      live.querySelector("#sitePanel .scroll")?.scrollTo(left || 0, top || 0);
      const { site, departmentId, queueId } = get("jobFilters").elements;
      if (!get("jobFilters").contains(root.activeElement)) {
        const keep = [site.value, departmentId.value, queueId.value];
        site.innerHTML = options("sites", sites.map(s => [s, s]));
        site.value = keep[0];
        updateLists(true);
        departmentId.value = keep[1];
        updateLists(false);
        queueId.value = keep[2];
      }
      return;
    }
    monitor(false);
    offset = 0;
    root.innerHTML = `<link rel="stylesheet" href="overview-dashboard.css">
<div id="overviewSummary">${summary}</div>${access.showVolume ? historyCard() : ""}`;
    if (access.showVolume) updateLists(true);
  }
  function reset() {
    monitor(false);
    root?.replaceChildren();
    printers = [];
    departments = [];
    sites = [];
    currentJobs = [];
    selectedSite = null;
    wide = false;
  }
  return { render, monitor, reset, weeklyUsage };
})();
