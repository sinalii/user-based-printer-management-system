function createNotifications() {
  let notificationTimer;
  let notificationSequence = 0;
  let items = [];
  let saving = false;
  const readAll = $("notifications-read-all");

  function updateCount(count) {
    const button = $("notifications-button");
    if (count) button.dataset.count = String(count);
    else delete button.dataset.count;
    button.title = count ? "Notifications (" + count + ")" : "Notifications";
    button.setAttribute("aria-label", button.title);
    text("notification-heading", button.title);
    readAll.hidden = !count;
  }

  function clearNotifications() {
    notificationSequence++;
    items = [];
    saving = false;
    clearTimeout(notificationTimer);
    $("notifications-button").hidden = true;
    updateCount(0);
    $("notification-data").replaceChildren();
    text("notification-status", "");
    if ($("notifications").open) $("notifications").close();
  }

  function destination(target) {
    switch (target) {
      case "quota-approvals":
      case "request": return ["requests", "requests-table"];
      case "manager-approvals": return ["requests", "account-requests"];
      case "directory-sync": return ["settings", "directory-health"];
      case "print-alerts": return ["activity", "activity"];
      case "quota": return ["overview", dashboard.role === "manager" ? "quota-summary" : "organisation-quota-section"];
      case "printer-approvals": return ["master-printers", "pending-printers"];
      case "printer":
        if (hasGrant(dashboard, "printers.manage", "agents.manage")) return ["master-printers", "printer-inventory"];
        return ["overview", "organisation-printer-status"];
      case "printer-health": return ["overview", "organisation-printer-status"];
      default: return ["overview", "heading"];
    }
  }

  function openNotification({ target, id, active }) {
    const [page, section] = destination(target);
    $("notifications").close();
    if (target === "quota-approvals" || target === "request") {
      $("request-filter").value = active && target === "quota-approvals" ? "pending" : "";
      renderQuotaRequests();
    }
    if (target === "print-alerts") {
      for (const field of ["job-search", "job-printer", "job-department", "job-decision"]) $(field).value = "";
      $("job-period").value = active ? "today" : "month";
      adminJobs.reset(0);
    }
    // Run the router even when the user is already on this page.
    if (location.hash !== "#" + page) history.pushState(null, "", "#" + page);
    route();
    if (target === "printer-approvals" || target === "printer") {
      selectPrinterTab(target === "printer" ? "registered" : "pending");
      load();
    }
    const container = $(section);
    let focus = container.closest("section") || container;
    if (id != null) {
      const match = Array.from(container.querySelectorAll("tbody tr, [data-quota-id]")).find(node => {
        if (target === "printer") return node.dataset.printerId === String(id);
        if (target === "quota") return node.dataset.quotaId === String(id);
        return node.cells?.[0]?.textContent === String(id);
      });
      if (match) focus = match;
    }
    if (!focus.getClientRects().length) focus = $("heading");
    focus.tabIndex = -1;
    focus.focus({ preventScroll: true });
    focus.scrollIntoView({ block: "center" });
  }

  function renderItems() {
    updateCount(items.filter(item => !item.read).length);
    text("notification-status", items.length ? "" : "No current notifications.");
    readAll.disabled = saving;
    $("notification-data").replaceChildren(...items.map(item => {
      const row = element("li", "");
      const link = element("button", "", "notification-link");
      link.type = "button";
      link.dataset.unread = String(!item.read);
      link.addEventListener("click", () => {
        if (!item.read) markRead([item]);
        openNotification(item);
      });
      const state = item.read ? "Read" : "Unread";
      const title = item.active ? item.title : item.title.replace("alerts today", "alerts");
      link.append(element("strong", title), element("span", item.detail));
      const info = [item.active ? "" : "History", item.time && displayDate(item.time)].filter(Boolean).join(" | ");
      if (info) link.append(element("small", info));
      link.setAttribute("aria-label", [state, title, item.detail, info].filter(Boolean).join(". "));
      row.append(link);
      return row;
    }));
  }

  async function markRead(entries) {
    if (saving) return;
    // Acknowledge the snapshot only. A new arrival during the refresh stays unread.
    const unread = entries.filter(entry => !entry.read);
    if (!unread.length) return;
    const version = ++notificationSequence;
    clearTimeout(notificationTimer);
    saving = true;
    for (const entry of unread) entry.read = true;
    renderItems();
    try {
      await request("/api/dashboard/notifications/read", {
        method: "PATCH", body: { ids: unread.map(entry => entry.notificationId) },
      });
    } catch (error) {
      if (version !== notificationSequence) return;
      if (error.status === 401 || error.status === 403) return showAccess();
      for (const entry of unread) entry.read = false;
      renderItems();
      text("notification-status", "Could not save read status. Please try again.");
    } finally {
      if (version === notificationSequence) {
        saving = false;
        refreshNotifications();
      }
    }
  }

  readAll.addEventListener("click", () => markRead(items));

  async function refreshNotifications() {
    if (saving) return;
    clearTimeout(notificationTimer);
    if (!["admin", "executive", "manager"].includes(dashboard?.role)) {
      clearNotifications();
      return;
    }
    const sequence = ++notificationSequence;
    const button = $("notifications-button");
    try {
      const { enabled, items: incoming } = await request("/api/dashboard/notifications");
      if (sequence !== notificationSequence) return;
      button.hidden = !enabled;
      if (!enabled && $("notifications").open) $("notifications").close();
      items = enabled ? incoming : [];
      renderItems();
    } catch (error) {
      if (sequence !== notificationSequence) return;
      if (error.status === 401 || error.status === 403) {
        showAccess();
        text("auth-status", "Sign in again to continue.");
        return;
      }

      text("notification-status", "Could not refresh notifications. Please try again.");
    } finally {
      if (sequence === notificationSequence) notificationTimer = setTimeout(refreshNotifications, portalConfig.notificationIntervalMs);
    }
  }

  $("notifications-button").addEventListener("click", () => {
    $("notifications").showModal();
    markRead(items.slice());
    refreshNotifications();
  });

  return { clear: clearNotifications, refresh: refreshNotifications };
}
