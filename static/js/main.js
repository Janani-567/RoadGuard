const RoadGuard = (() => {
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const dateLabel = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
  const statusSteps = ["Reported", "Under Review", "In Progress", "Fixed"];

  async function request(url, options = {}) {
    const response = await fetch(url, options);
    const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
    if (!response.ok) throw new Error(data?.error || `Request failed (${response.status}).`);
    return data;
  }

  function initializeCommon() {
    const navToggle = document.querySelector(".nav-toggle");
    navToggle?.addEventListener("click", () => {
      const expanded = navToggle.getAttribute("aria-expanded") === "true";
      navToggle.setAttribute("aria-expanded", String(!expanded));
      document.querySelector(".nav-links")?.classList.toggle("is-open", !expanded);
    });
    const themeToggle = document.querySelector(".theme-toggle");
    if (localStorage.getItem("roadguard-theme") === "dark") document.body.classList.add("dark-theme");
    themeToggle?.addEventListener("click", () => {
      document.body.classList.toggle("dark-theme");
      localStorage.setItem("roadguard-theme", document.body.classList.contains("dark-theme") ? "dark" : "light");
    });
    const languageToggle = document.querySelector(".language-toggle");
    let tamil = localStorage.getItem("roadguard-language") === "ta";
    const updateLanguage = () => {
      document.querySelectorAll("[data-en][data-ta]").forEach(node => { node.textContent = node.dataset[tamil ? "ta" : "en"]; });
      if (languageToggle) languageToggle.textContent = tamil ? "English" : "தமிழ்";
    };
    updateLanguage();
    languageToggle?.addEventListener("click", () => {
      tamil = !tamil;
      localStorage.setItem("roadguard-language", tamil ? "ta" : "en");
      updateLanguage();
    });

    const trackForm = document.querySelector("#track-form");
    trackForm?.addEventListener("submit", async event => {
      event.preventDefault();
      const error = document.querySelector("#track-error");
      const result = document.querySelector("#track-result");
      error.hidden = true;
      result.hidden = true;
      try {
        const code = document.querySelector("#report-code").value.trim();
        const report = await request(`/api/report/${encodeURIComponent(code)}`);
        lastTrackedReport = report;
        result.innerHTML = trackCard(report);
        result.hidden = false;
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    });

    const loginForm = document.querySelector("#login-form");
    loginForm?.addEventListener("submit", async event => {
      event.preventDefault();
      const error = document.querySelector("#login-error");
      error.hidden = true;
      const form = new FormData(loginForm);
      try {
        await request("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.fromEntries(form)) });
        window.location.assign("/dashboard");
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    });

    fetch("/api/stats").then(response => response.json()).then(stats => {
      const total = document.querySelector("#stat-total");
      if (total) {
        total.textContent = stats.total.toLocaleString();
        document.querySelector("#stat-high").textContent = stats.high_severity.toLocaleString();
        document.querySelector("#stat-fixed").textContent = stats.fixed.toLocaleString();
      }
    }).catch(error => console.error("Could not load RoadGuard summary statistics:", error));
  }

  function trackCard(report) {
    const activeIndex = statusSteps.indexOf(report.status);
    const steps = statusSteps.map((status, index) => `<div class="timeline-step ${index <= activeIndex ? "complete" : ""} ${index === activeIndex ? "current" : ""}"><span class="timeline-dot">${index < activeIndex ? '<i class="fa-solid fa-check"></i>' : index + 1}</span><span>${status}</span></div>`).join("");
    return `<article class="track-card"><div class="track-card-head"><div><span class="eyebrow">ROADGUARD REPORT</span><h2>${escapeHtml(report.report_code)}</h2></div><span class="severity-badge severity-${report.severity.toLowerCase()}">${escapeHtml(report.severity)} severity</span></div><div class="track-meta"><span><i class="fa-solid fa-location-dot"></i> ${escapeHtml(report.area_name)}</span><span><i class="fa-regular fa-calendar"></i> Submitted ${dateLabel(report.created_at)}</span></div><div class="timeline">${steps}</div><p class="track-updated"><i class="fa-regular fa-clock"></i> Last updated ${dateLabel(report.updated_at)}</p><button class="button button-outline complaint-button" type="button"><i class="fa-solid fa-file-arrow-down"></i> Download complaint letter</button></article>`;
  }

  document.addEventListener("click", event => {
    if (!event.target.closest(".complaint-button")) return;
    const card = event.target.closest(".track-card");
    const id = card.querySelector("h2").textContent;
    const item = lastTrackedReport;
    if (!item) return;
    const letter = `<!doctype html><html><head><meta charset="utf-8"><title>RoadGuard complaint — ${escapeHtml(item.report_code)}</title><style>body{font:16px/1.7 Georgia,serif;color:#172033;max-width:760px;margin:48px auto;padding:0 30px}header{border-bottom:3px solid #f97316;padding-bottom:14px;margin-bottom:36px}h1{font:700 24px Arial,sans-serif;margin:0;color:#0f172a}header p{font:12px Arial,sans-serif;color:#64748b;margin:4px 0}h2{font-size:18px}table{border-collapse:collapse;width:100%;margin:20px 0}td{padding:9px;border-bottom:1px solid #e2e8f0}td:first-child{font-weight:bold;width:190px}@media print{body{margin:0 auto}}</style></head><body><header><h1>RoadGuard</h1><p>Community road damage report</p></header><p>To<br>The Municipal Commissioner</p><h2>Subject: Request for repair of road damage — ${escapeHtml(item.area_name)}</h2><p>Dear Sir/Madam,</p><p>I am writing to report a pothole at <strong>${escapeHtml(item.area_name)}</strong>. Please inspect the location and arrange repairs at the earliest.</p><table><tr><td>RoadGuard report ID</td><td>${escapeHtml(item.report_code)}</td></tr><tr><td>Location</td><td>${Number(item.latitude).toFixed(6)}, ${Number(item.longitude).toFixed(6)}</td></tr><tr><td>Severity</td><td>${escapeHtml(item.severity)}</td></tr><tr><td>Submitted</td><td>${escapeHtml(dateLabel(item.created_at))}</td></tr></table><p>The report status can be tracked on the RoadGuard platform using the ID above.</p><p>Thank you,<br>${escapeHtml(item.reporter_name || "A concerned resident")}</p></body></html>`;
    const blob = new Blob([letter], { type: "text/html;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `RoadGuard-${id}-complaint.html`;
    link.click();
    URL.revokeObjectURL(link.href);
  });

  let lastTrackedReport = null;
  document.addEventListener("DOMContentLoaded", initializeCommon);
  return { request, escapeHtml, dateLabel };
})();
