document.addEventListener("DOMContentLoaded", () => {
  if (document.querySelector("#login-form")) return;
  const tableBody = document.querySelector("#reports-body");
  if (!tableBody) return;
  const state = { reports: [], sort: "created_at", descending: true, charts: [], markers: [], heat: null };
  const map = L.map("dashboard-map").setView([11.315, 77.675], 11);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
  const color = { High: "#dc2626", Medium: "#f97316", Low: "#16a34a", Fixed: "#64748b" };

  const markerIcon = tint => L.divIcon({
    className: "report-marker-icon",
    html: `<span style="background:${tint}"><i class="fa-solid fa-road"></i></span>`,
    iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -15]
  });
  async function loadReports() {
    const query = new URLSearchParams();
    [["severity", "#filter-severity"], ["status", "#filter-status"], ["start", "#filter-start"], ["end", "#filter-end"]].forEach(([key, selector]) => {
      const value = document.querySelector(selector).value;
      if (value) query.set(key, value);
    });
    try {
      state.reports = await RoadGuard.request(`/api/reports?${query}`);
      renderAll();
    } catch (error) {
      const message = document.querySelector("#dashboard-message");
      message.textContent = error.message;
      message.hidden = false;
    }
  }
  function renderAll() {
    renderTable();
    renderMap();
    renderStats();
    renderCharts();
    document.querySelector("#report-count").textContent = `${state.reports.length} report${state.reports.length === 1 ? "" : "s"} matching filters`;
  }
  function renderTable() {
    const term = document.querySelector("#table-search").value.trim().toLowerCase();
    const reports = state.reports.filter(report => `${report.report_code} ${report.area_name} ${report.status} ${report.severity} ${report.report_source}`.toLowerCase().includes(term));
    reports.sort((a, b) => {
      const left = a[state.sort], right = b[state.sort];
      return (typeof left === "number" ? left - right : String(left).localeCompare(String(right))) * (state.descending ? -1 : 1);
    });
    tableBody.innerHTML = reports.map(report => `<tr><td><a class="table-report-id" href="/track?report=${encodeURIComponent(report.report_code)}">${RoadGuard.escapeHtml(report.report_code)}</a></td><td><strong>${RoadGuard.escapeHtml(report.area_name)}</strong><small>${report.latitude.toFixed(4)}, ${report.longitude.toFixed(4)} · ${report.report_source === "vehicle" ? "Vehicle camera" : "Manual"}</small></td><td><span class="severity-badge severity-${report.severity.toLowerCase()}">${RoadGuard.escapeHtml(report.severity)}</span></td><td><span class="priority-value">${report.priority_score}</span></td><td>${new Date(report.created_at).toLocaleDateString()}</td><td><select class="status-select" data-code="${RoadGuard.escapeHtml(report.report_code)}" aria-label="Update status for ${RoadGuard.escapeHtml(report.report_code)}">${["Reported", "Under Review", "In Progress", "Fixed"].map(status => `<option ${status === report.status ? "selected" : ""}>${status}</option>`).join("")}</select></td></tr>`).join("");
  }
  function renderMap() {
    state.markers.forEach(marker => map.removeLayer(marker));
    state.markers = [];
    const points = [];
    state.reports.forEach(report => {
      const tint = report.status === "Fixed" ? color.Fixed : color[report.severity];
      const marker = L.marker([report.latitude, report.longitude], { icon: markerIcon(tint) }).addTo(map);
      marker.bindPopup(`<div class="map-popup">${report.result_image_url || report.image_url ? `<img src="${RoadGuard.escapeHtml(report.result_image_url || report.image_url)}" alt="Road report">` : ""}<strong>${RoadGuard.escapeHtml(report.area_name)}</strong><span>${RoadGuard.escapeHtml(report.severity)} severity · ${RoadGuard.escapeHtml(report.status)}</span><small>${RoadGuard.escapeHtml(report.report_code)} · Priority ${report.priority_score} · ${report.report_source === "vehicle" ? "Vehicle camera" : "Manual"}</small></div>`);
      state.markers.push(marker);
      if (report.status !== "Fixed") points.push([report.latitude, report.longitude, Math.min(1, 0.4 + report.priority_score * 0.1)]);
    });
    if (state.heat) map.removeLayer(state.heat);
    state.heat = L.heatLayer(points, { radius: 28, blur: 20, maxZoom: 15 });
    if (document.querySelector("#heat-toggle").checked) state.heat.addTo(map);
  }
  function renderStats() {
    const total = state.reports.length;
    const high = state.reports.filter(report => report.severity === "High" && report.status !== "Fixed").length;
    const fixed = state.reports.filter(report => report.status === "Fixed").length;
    document.querySelector("#dashboard-stats").innerHTML = [
      ["Total reports", total, "fa-clipboard-list", "orange"],
      ["Urgent open issues", high, "fa-triangle-exclamation", "red"],
      ["Fixed", fixed, "fa-circle-check", "green"],
      ["Awaiting review", state.reports.filter(report => report.status === "Reported" || report.status === "Under Review").length, "fa-clock", "blue"]
    ].map(([label, value, icon, tint]) => `<article class="dashboard-stat"><span class="stat-icon ${tint}"><i class="fa-solid ${icon}"></i></span><span><strong>${value}</strong><small>${label}</small></span></article>`).join("");
  }
  function chart(id, type, labels, values, colors, options = {}) {
    const canvas = document.querySelector(`#${id}`);
    if (!canvas || typeof Chart === "undefined") return;
    if (state.charts[id]) state.charts[id].destroy();
    state.charts[id] = new Chart(canvas, {
      type, data: { labels, datasets: [{ data: values, backgroundColor: colors, borderColor: type === "line" ? "#f97316" : colors, borderWidth: type === "line" ? 3 : 0, fill: false, tension: 0.35 }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: type === "doughnut" } }, scales: type === "doughnut" ? {} : { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false } } }, ...options }
    });
  }
  function renderCharts() {
    chart("severity-chart", "doughnut", ["High", "Medium", "Low"], ["High", "Medium", "Low"].map(value => state.reports.filter(item => item.severity === value).length), [color.High, color.Medium, color.Low]);
    const days = Array.from({ length: 7 }, (_, index) => {
      const day = new Date(); day.setDate(day.getDate() - 6 + index);
      return day.toISOString().slice(0, 10);
    });
    chart("daily-chart", "line", days.map(day => new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })), days.map(day => state.reports.filter(item => item.created_at.slice(0, 10) === day).length), ["#f97316"]);
    chart("status-chart", "bar", ["Reported", "Under Review", "In Progress", "Fixed"], ["Reported", "Under Review", "In Progress", "Fixed"].map(status => state.reports.filter(item => item.status === status).length), ["#64748b", "#f59e0b", "#3b82f6", "#16a34a"]);
  }

  document.querySelectorAll("#filter-severity, #filter-status, #filter-start, #filter-end").forEach(input => input.addEventListener("change", loadReports));
  document.querySelector("#clear-filters").addEventListener("click", () => {
    document.querySelectorAll("#filter-severity, #filter-status, #filter-start, #filter-end").forEach(input => { input.value = ""; });
    loadReports();
  });
  document.querySelector("#table-search").addEventListener("input", renderTable);
  document.querySelectorAll("[data-sort]").forEach(button => button.addEventListener("click", () => {
    state.descending = state.sort === button.dataset.sort ? !state.descending : true;
    state.sort = button.dataset.sort;
    renderTable();
  }));
  document.querySelector("#heat-toggle").addEventListener("change", event => {
    if (event.target.checked) state.heat.addTo(map);
    else map.removeLayer(state.heat);
  });
  tableBody.addEventListener("change", async event => {
    const select = event.target.closest(".status-select");
    if (!select) return;
    select.disabled = true;
    try {
      const updated = await RoadGuard.request(`/api/report/${encodeURIComponent(select.dataset.code)}/status`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: select.value }) });
      if (updated.email_notification && !updated.email_notification.sent) {
        const notification = document.querySelector("#notification-status");
        notification.textContent = updated.email_notification.configured ? "Status updated, but the email alert could not be sent. Check the server log." : "Status updated. Email alerts are not configured; see the README setup instructions.";
        notification.classList.add("notification-warning");
      }
      await loadReports();
    } catch (error) {
      window.alert(error.message);
      select.disabled = false;
    }
  });
  document.querySelector("#export-csv").addEventListener("click", async () => {
    try {
      const response = await fetch("/api/reports/export.csv");
      if (!response.ok) throw new Error((await response.json()).error || "CSV export failed.");
      const blob = await response.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "roadguard-reports.csv";
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (error) { window.alert(error.message); }
  });
  document.querySelector("#logout-button").addEventListener("click", async () => {
    try {
      await RoadGuard.request("/api/logout", { method: "POST" });
      window.location.assign("/dashboard");
    } catch (error) { window.alert(error.message); }
  });
  RoadGuard.request("/api/admin/notifications").then(status => {
    const notification = document.querySelector("#notification-status");
    notification.textContent = status.configured ? "Email alerts are configured for new reports and status changes." : "Email alerts are not configured; see the README setup instructions.";
    notification.classList.toggle("notification-warning", !status.configured);
  }).catch(error => console.error("Could not check email notification configuration:", error));
  loadReports();
});
