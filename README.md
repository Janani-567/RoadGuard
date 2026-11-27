# RoadGuard

RoadGuard is a local-first pothole reporting demo. Citizens can manually submit a road photo and GPS location, or securely mount a phone in a vehicle and start periodic camera scans. Both sources use the same YOLO detection, duplicate matching, SQLite database, authority map, and repair tracking flow. Without `model/best.pt`, the app uses a visible-in-logs demo detector so the complete flow still works.

## Run locally

1. Use Python 3.10 or newer.
2. From this folder, install dependencies: `pip install -r requirements.txt`
3. (Optional) place your Ultralytics-compatible pothole model at `model/best.pt`.
4. Start the server: `python app.py`
5. Open `http://127.0.0.1:5000`.

The database (`roadguard.db`) and upload/result folders are created automatically. A fresh database is seeded with ten sample reports around Erode and Perundurai. Delete `roadguard.db` to recreate the demo data. The optional model should be trained to detect potholes; its detections are interpreted as pothole bounding boxes.

## Demo credentials

- Username: `admin`
- Password: `admin123`

Set `ROADGUARD_ADMIN_USER`, `ROADGUARD_ADMIN_PASSWORD`, and `ROADGUARD_SECRET_KEY` environment variables to override demo defaults. This demo login is intended for local/hackathon use, not production deployment.

## Vehicle camera mode

Open **Report damage** on a camera-capable phone using `localhost` or HTTPS, then securely mount the phone and start scanning while parked. Allow camera and location access. The browser keeps the live video on-device and submits one still JPEG frame every 30 seconds with the latest GPS fix. Stop scanning to release the camera and GPS. The user must start scanning explicitly; the page does not record in the background. Do not interact with the phone while driving. Camera access through a web browser requires a secure context (HTTPS or localhost), and the page must remain open during a scan.

## Email notifications (optional SMTP setup)

New reports and repair-status changes send email when SMTP is configured. Set these environment variables before starting the server:

- `ROADGUARD_SMTP_HOST` — SMTP server hostname
- `ROADGUARD_SMTP_PORT` — SMTP port (defaults to `587`; port `465` uses implicit TLS)
- `ROADGUARD_SMTP_USER` and `ROADGUARD_SMTP_PASSWORD` — SMTP credentials
- `ROADGUARD_NOTIFICATION_EMAIL` — authority inbox for alerts
- `ROADGUARD_SMTP_FROM` — optional sender address (defaults to the SMTP username)

For example, in PowerShell set the values for the current terminal session with `$env:ROADGUARD_SMTP_HOST = "smtp.example.com"` and the corresponding port, credential, recipient, and sender values. Use an app password where your email provider requires one. Without complete settings, reports and repairs still save normally; the dashboard indicates that email alerts are not configured. SMTP delivery failures are logged and do not discard saved reports or status changes.

## Demo flow

1. Select **Report damage** to upload a photo and provide GPS coordinates using the location button or map, or start the parked-and-mounted vehicle camera scan.
2. Submit to view the annotated image, detection count, confidence, severity, and report ID. Reports within 20 metres of an active report increment that location's duplicate count.
3. Open **Track a report** and search by the report ID.
4. Open **Authority dashboard**, sign in, filter/map reports, identify manual versus vehicle reports, update status, receive configured email alerts, and export a CSV.

## Stack

Flask + flask-cors, SQLite, Ultralytics YOLOv8 (optional model file), Pillow annotations, vanilla HTML/CSS/JavaScript, Leaflet/OpenStreetMap, Leaflet.heat, and Chart.js via CDN.
