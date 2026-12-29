function agentConfigurationStatus({ configVersion, appliedConfigVersion }) {
  if (configVersion === appliedConfigVersion)
    return configVersion === null ? "Local settings" : "Applied · v" + configVersion;
  const expected = configVersion === null ? "local settings" : "v" + configVersion;
  const applied = appliedConfigVersion === null ? "local or unreported" : "v" + appliedConfigVersion;
  return "Pending " + expected + " · last reported " + applied;
}

function metrics(id, records) {
  $(id).replaceChildren(...records.map(([label, value, detail, icon = "chart", onClick, warning], index) => {
    const card = element(onClick ? "button" : "div", "", "metric");
    if (warning) card.classList.add("above-monthly");
    if (onClick) {
      card.type = "button";
      card.setAttribute("aria-haspopup", "dialog");
      card.addEventListener("click", onClick);
    }
    card.dataset.tone = index % 2 ? "mint" : "blue";
    const graphic = element("span", "", "metric-icon");
    graphic.dataset.icon = icon;
    graphic.setAttribute("aria-hidden", "true");
    const content = element("div", "", "metric-content");
    content.append(element("span", label), element("strong", value));
    if (detail) content.append(element("p", detail, "metric-detail"));
    card.append(graphic, content);
    return card;
  }));
}

function detailsList(id, values) {
  const list = element("dl", "", "details-list");
  for (const [label, value] of values) list.append(element("dt", label), element("dd", value ?? "—"));
  $(id).replaceChildren(list);
}

function usageBars(id, records, message) {
  if (!records.length) {
    $(id).replaceChildren(element("p", message, "empty"));
    return;
  }
  const maximum = records.reduce((max, [, value]) => Math.max(max, Number(value)), 1);
  const viewport = element("div", "", "usage-chart-scroll");
  viewport.tabIndex = 0;
  viewport.setAttribute("role", "region");
  viewport.setAttribute("aria-labelledby", id + "-heading");
  const columns = element("ul", "", "dashboard-columns usage-chart-columns");
  for (const [label, pages, detail] of records) {
    const column = element("li", "", "dashboard-column");
    const track = element("div", "", "dashboard-column-track");
    const bar = element("div", "", "dashboard-column-value");
    bar.style.setProperty("--bar-height", Number(pages) / maximum * 100 + "%");
    bar.classList.toggle("usage-chart-zero", BigInt(pages) === 0n);
    bar.append(element("strong", number.format(BigInt(pages))));
    track.append(bar);
    const caption = element("span", label);
    if (detail) caption.append(element("small", detail));
    column.append(track, caption);
    columns.append(column);
  }
  viewport.append(columns);
  $(id).replaceChildren(viewport);
}

function dashboardRing(id, value, caption, segments) {
  drawDashboardRing($(id), value, caption, segments);
}

function drawDashboardRing(ring, value, caption, segments) {
  const total = segments.reduce((sum, [, count]) => sum + count, 0);
  let offset = 0;
  const stops = segments.filter(([, count]) => count > 0).map(([color, count]) => {
    const start = offset;
    offset += count / total * 100;
    return color + " " + start + "% " + offset + "%";
  });
  ring.style.background = stops.length ? "conic-gradient(" + stops.join(", ") + ")" : "";
  const center = element("div", "", "dashboard-ring-center");
  center.append(element("strong", value), element("span", caption));
  ring.replaceChildren(center);
}

const volumeChart = Object.freeze({
  width: 720, height: 320, top: 28, bottom: 32, intervals: 4, pointPadding: 15,
});

function renderPrintVolume(days) {
  const plot = element("div", "", "volume-plot");
  const canvas = document.createElement("canvas");
  plot.append(canvas);
  const { width, height, top, bottom, intervals, pointPadding } = volumeChart;
  const baseline = height - bottom;
  const plotHeight = baseline - top;
  canvas.width = width;
  canvas.height = height;
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d");
  if (ctx && days.length) {
    const style = getComputedStyle($("dashboard-volume"));
    const max = Math.max(1, ...days.map(({ pages }) => Number(pages)));
    const slot = canvas.width / days.length;
    ctx.strokeStyle = style.getPropertyValue("--line");
    ctx.lineWidth = 2;
    for (let row = 0; row <= intervals; row++) {
      const y = baseline - row * plotHeight / intervals;
      ctx.beginPath();
      ctx.moveTo(slot / 2, y);
      ctx.lineTo(canvas.width - slot / 2, y);
      ctx.stroke();
    }
    const points = days.map(({ pages }, i) => [(i + .5) * slot, baseline - Number(pages) / max * (plotHeight - pointPadding)]);
    ctx.strokeStyle = style.getPropertyValue("--brand");
    ctx.lineWidth = 5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    points.slice(1).forEach((point) => ctx.lineTo(...point));
    ctx.stroke();
    ctx.fillStyle = "#fff";
    const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
    for (const [i, [x, y]] of points.entries()) {
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const { day, pages } = days[i];
      const count = BigInt(pages);
      const point = element("span", "", "volume-point");
      point.tabIndex = 0;
      point.style.left = (100 * x / width) + "%";
      point.style.top = (100 * y / height) + "%";
      point.classList.toggle("below", y < height / 2);
      const summary = date.format(new Date(day + "T00:00:00Z")) + " · " +
        number.format(count) + (count === 1n ? " page" : " pages");
      point.setAttribute("role", "img");
      point.setAttribute("aria-label", summary);
      point.append(element("span", summary, "volume-tooltip"));
      plot.append(point);
    }
  }
  const labels = element("ul", "", "dashboard-volume-labels");
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });
  for (const { day, pages } of days) {
    const label = element("li", "");
    label.append(element("span", weekday.format(new Date(day + "T00:00:00Z"))),
      element("strong", number.format(BigInt(pages))));
    labels.append(label);
  }
  $("dashboard-volume").replaceChildren(plot, labels, element("p", "Confirmed printed pages per day · All departments · Sri Lanka time", "dashboard-caption"));
}
