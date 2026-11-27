document.addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector("#report-form");
  const fileInput = document.querySelector("#image-input");
  const zone = document.querySelector("#upload-zone");
  const preview = document.querySelector("#image-preview");
  const placeholder = document.querySelector(".upload-placeholder");
  const removeButton = document.querySelector("#remove-image");
  const errorBox = document.querySelector("#form-error");
  const resultBox = document.querySelector("#report-result");
  const latInput = document.querySelector("#latitude");
  const lonInput = document.querySelector("#longitude");
  const locationMessage = document.querySelector("#location-message");
  const map = L.map("report-map").setView([11.341, 77.717], 12);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
  let marker;

  function setLocation(lat, lon) {
    latInput.value = Number(lat).toFixed(6);
    lonInput.value = Number(lon).toFixed(6);
    locationMessage.textContent = `Location selected: ${Number(lat).toFixed(4)}, ${Number(lon).toFixed(4)}`;
    if (marker) marker.setLatLng([lat, lon]);
    else marker = L.marker([lat, lon], { draggable: true }).addTo(map);
    marker.on("dragend", () => {
      const point = marker.getLatLng();
      latInput.value = point.lat.toFixed(6);
      lonInput.value = point.lng.toFixed(6);
    });
  }
  map.on("click", event => setLocation(event.latlng.lat, event.latlng.lng));
  document.querySelector("#locate-me").addEventListener("click", () => {
    if (!navigator.geolocation) {
      locationMessage.textContent = "Location is not supported by this browser. Tap the map instead.";
      return;
    }
    locationMessage.textContent = "Finding your location…";
    navigator.geolocation.getCurrentPosition(position => {
      const { latitude, longitude } = position.coords;
      setLocation(latitude, longitude);
      map.setView([latitude, longitude], 16);
    }, error => {
      locationMessage.textContent = error.code === 1 ? "Location permission was denied. Tap the map to choose a location." : "Could not get your location. Tap the map to choose one.";
    }, { enableHighAccuracy: true, timeout: 12000 });
  });
  [latInput, lonInput].forEach(input => input.addEventListener("change", () => {
    const lat = Number(latInput.value), lon = Number(lonInput.value);
    if (latInput.value && lonInput.value && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      setLocation(lat, lon);
      map.setView([lat, lon], 15);
    }
  }));

  function showPreview(file) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      errorBox.textContent = "Image is too large. Maximum upload size is 10 MB.";
      errorBox.hidden = false;
      fileInput.value = "";
      return;
    }
    const url = URL.createObjectURL(file);
    preview.src = url;
    preview.hidden = false;
    placeholder.hidden = true;
    removeButton.hidden = false;
  }
  fileInput.addEventListener("change", () => showPreview(fileInput.files[0]));
  removeButton.addEventListener("click", event => {
    event.preventDefault();
    fileInput.value = "";
    preview.hidden = true;
    preview.removeAttribute("src");
    placeholder.hidden = false;
    removeButton.hidden = true;
  });
  ["dragenter", "dragover"].forEach(name => zone.addEventListener(name, event => { event.preventDefault(); zone.classList.add("dragging"); }));
  ["dragleave", "drop"].forEach(name => zone.addEventListener(name, event => { event.preventDefault(); zone.classList.remove("dragging"); }));
  zone.addEventListener("drop", event => {
    const file = event.dataTransfer.files[0];
    if (file) {
      const transfer = new DataTransfer();
      transfer.items.add(file);
      fileInput.files = transfer.files;
      showPreview(file);
    }
  });

  const vehicleVideo = document.querySelector("#vehicle-preview");
  const vehicleStart = document.querySelector("#start-vehicle-scan");
  const vehicleStop = document.querySelector("#stop-vehicle-scan");
  const vehicleLocation = document.querySelector("#vehicle-location");
  const vehicleStatus = document.querySelector("#vehicle-scan-status");
  const vehicleCount = document.querySelector("#vehicle-capture-count");
  let vehicleStream = null;
  let vehicleWatch = null;
  let vehicleTimer = null;
  let vehiclePosition = null;
  let vehicleActive = false;
  let captureInProgress = false;

  async function captureVehicleFrame() {
    if (!vehicleActive || captureInProgress || document.hidden || !vehiclePosition) return;
    if (vehicleVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      vehicleStatus.textContent = "Waiting for the camera to be ready…";
      return;
    }
    captureInProgress = true;
    vehicleStatus.textContent = "Checking a road frame with AI…";
    try {
      const maxWidth = 1280;
      const scale = Math.min(1, maxWidth / vehicleVideo.videoWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(vehicleVideo.videoWidth * scale);
      canvas.height = Math.round(vehicleVideo.videoHeight * scale);
      canvas.getContext("2d").drawImage(vehicleVideo, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(imageBlob => imageBlob ? resolve(imageBlob) : reject(new Error("Could not capture a camera frame.")), "image/jpeg", 0.82);
      });
      const formData = new FormData();
      const { latitude, longitude } = vehiclePosition.coords;
      const areaName = document.querySelector("#vehicle-area-name").value.trim();
      formData.append("image", blob, "vehicle-frame.jpg");
      formData.append("latitude", String(latitude));
      formData.append("longitude", String(longitude));
      formData.append("area_name", areaName || `Vehicle camera at ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`);
      formData.append("description", "Automatically captured using vehicle camera mode.");
      formData.append("report_source", "vehicle");
      const response = await RoadGuard.request("/api/report", { method: "POST", body: formData });
      vehicleCount.textContent = String(Number(vehicleCount.textContent) + 1);
      vehicleStatus.textContent = response.duplicate
        ? `Nearby damage confirmed at ${response.report.area_name}. Scanning continues.`
        : `${response.report.severity} severity damage reported (${response.report.report_code}). Scanning continues.`;
    } catch (error) {
      vehicleStatus.textContent = error.message.includes("No potholes were detected")
        ? "No pothole detected in this frame. Automatic scanning continues."
        : `Frame could not be submitted: ${error.message}`;
    } finally {
      captureInProgress = false;
    }
  }

  function stopVehicleScan(message = "Automatic scanning is off. Camera and location have been released.") {
    vehicleActive = false;
    window.clearInterval(vehicleTimer);
    vehicleTimer = null;
    if (vehicleWatch !== null) navigator.geolocation.clearWatch(vehicleWatch);
    vehicleWatch = null;
    vehicleStream?.getTracks().forEach(track => track.stop());
    vehicleStream = null;
    vehicleVideo.srcObject = null;
    vehiclePosition = null;
    vehicleStart.hidden = false;
    vehicleStop.hidden = true;
    document.querySelector("#camera-placeholder").hidden = false;
    document.querySelector("#live-indicator").hidden = true;
    vehicleStatus.textContent = message;
    vehicleLocation.textContent = "GPS location required to start";
  }

  vehicleStart.addEventListener("click", async () => {
    vehicleStart.disabled = true;
    vehicleStatus.textContent = "Requesting camera access…";
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access requires a supported browser and a secure connection (HTTPS or localhost).");
      if (!navigator.geolocation) throw new Error("GPS location is not supported by this browser.");
      vehicleStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      vehicleVideo.srcObject = vehicleStream;
      await vehicleVideo.play();
      vehicleActive = true;
      vehicleStart.hidden = true;
      vehicleStop.hidden = false;
      document.querySelector("#camera-placeholder").hidden = true;
      document.querySelector("#live-indicator").hidden = false;
      vehicleStatus.textContent = "Waiting for a GPS fix before the first capture…";
      vehicleWatch = navigator.geolocation.watchPosition(position => {
        vehiclePosition = position;
        vehicleLocation.textContent = `${position.coords.latitude.toFixed(5)}, ${position.coords.longitude.toFixed(5)} · ±${Math.round(position.coords.accuracy)} m`;
        if (!vehicleTimer) {
          captureVehicleFrame();
          vehicleTimer = window.setInterval(captureVehicleFrame, 30000);
        }
      }, error => {
        vehiclePosition = null;
        vehicleLocation.textContent = error.code === 1 ? "Location permission denied" : "Waiting for GPS signal…";
        vehicleStatus.textContent = error.code === 1
          ? "Location permission is required for vehicle reports. Stop and allow location access to retry."
          : "Waiting for GPS. Keep scanning active while parked until location is available.";
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
    } catch (error) {
      stopVehicleScan(error.message);
    } finally {
      vehicleStart.disabled = false;
    }
  });
  vehicleStop.addEventListener("click", () => stopVehicleScan());
  window.addEventListener("pagehide", () => stopVehicleScan("Scanning stopped because the page was closed."));

  form.addEventListener("submit", async event => {
    event.preventDefault();
    errorBox.hidden = true;
    resultBox.hidden = true;
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    submit.querySelector(".button-label").hidden = true;
    submit.querySelector(".button-loading").hidden = false;
    try {
      const response = await RoadGuard.request("/api/report", { method: "POST", body: new FormData(form) });
      renderResult(response);
      resultBox.hidden = false;
      resultBox.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } finally {
      submit.disabled = false;
      submit.querySelector(".button-label").hidden = false;
      submit.querySelector(".button-loading").hidden = true;
    }
  });

  function renderResult(response) {
    const report = response.report;
    const duplicateNotice = response.duplicate ? `<div class="duplicate-notice"><i class="fa-solid fa-circle-info"></i> ${RoadGuard.escapeHtml(response.message)}</div>` : "";
    resultBox.innerHTML = `<article class="result-card">${duplicateNotice}<div class="result-image-wrap"><img src="${RoadGuard.escapeHtml(report.result_image_url || report.image_url)}" alt="AI annotated pothole detection for report ${RoadGuard.escapeHtml(report.report_code)}"></div><div class="result-details"><span class="eyebrow">${response.duplicate ? "LOCATION REPORT UPDATED" : "ANALYSIS COMPLETE"}</span><h2>${response.duplicate ? "Thanks for adding your voice." : "Your report is on the map."}</h2><p>Report ID <strong class="report-id">${RoadGuard.escapeHtml(report.report_code)}</strong></p><div class="result-metrics"><div><strong>${report.pothole_count}</strong><span>Pothole${report.pothole_count === 1 ? "" : "s"} found</span></div><div><strong>${Math.round(report.confidence * 100)}%</strong><span>AI confidence</span></div><div><span class="severity-badge severity-${report.severity.toLowerCase()}">${RoadGuard.escapeHtml(report.severity)} severity</span></div></div><p class="result-summary">${RoadGuard.escapeHtml(report.area_name)} · Reported ${RoadGuard.dateLabel(report.created_at)}</p><a class="button button-outline" href="/track?report=${encodeURIComponent(report.report_code)}">Track report status <i class="fa-solid fa-arrow-right"></i></a></div></article>`;
    resultBox.querySelector(".button")?.addEventListener("click", () => {
      sessionStorage.setItem("roadguard-track-code", report.report_code);
    });
  }

  const params = new URLSearchParams(window.location.search);
  if (params.get("lat") && params.get("lon")) {
    setLocation(Number(params.get("lat")), Number(params.get("lon")));
    map.setView([Number(params.get("lat")), Number(params.get("lon"))], 15);
  }
});
