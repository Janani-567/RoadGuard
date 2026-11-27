import csv
import io
import logging
import math
import os
import random
import smtplib
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from functools import wraps
from pathlib import Path

from flask import Flask, jsonify, make_response, render_template, request, session, url_for
from flask_cors import CORS
from PIL import Image, ImageDraw
from werkzeug.utils import secure_filename


ROOT = Path(__file__).resolve().parent
DATABASE = ROOT / "roadguard.db"
UPLOAD_DIR = ROOT / "static" / "uploads"
RESULT_DIR = ROOT / "static" / "results"
MODEL_PATH = ROOT / "model" / "best.pt"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
STATUSES = ("Reported", "Under Review", "In Progress", "Fixed")
SEVERITY_WEIGHTS = {"Low": 1, "Medium": 2, "High": 3}

app = Flask(__name__)
app.config.update(
    SECRET_KEY=os.environ.get("ROADGUARD_SECRET_KEY", "roadguard-demo-change-this-secret"),
    MAX_CONTENT_LENGTH=MAX_IMAGE_BYTES,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
)
CORS(app)
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


@contextmanager
def get_db():
    connection = sqlite3.connect(DATABASE)
    connection.row_factory = sqlite3.Row
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def init_db():
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    RESULT_DIR.mkdir(parents=True, exist_ok=True)
    (ROOT / "model").mkdir(parents=True, exist_ok=True)
    with get_db() as db:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                report_code TEXT NOT NULL UNIQUE,
                image_path TEXT NOT NULL,
                result_image_path TEXT NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                area_name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                reporter_name TEXT NOT NULL DEFAULT '',
                reporter_phone TEXT NOT NULL DEFAULT '',
                pothole_count INTEGER NOT NULL,
                confidence REAL NOT NULL,
                severity TEXT NOT NULL,
                priority_score INTEGER NOT NULL,
                duplicate_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'Reported',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        columns = {row["name"] for row in db.execute("PRAGMA table_info(reports)")}
        if "report_source" not in columns:
            db.execute("ALTER TABLE reports ADD COLUMN report_source TEXT NOT NULL DEFAULT 'manual'")
        if db.execute("SELECT COUNT(*) FROM reports").fetchone()[0] == 0:
            seed_reports(db)


def seed_reports(db):
    locations = [
        ("Erode Bus Stand Road", 11.3410, 77.7172, "High", "In Progress"),
        ("Perundurai Main Road", 11.2755, 77.5832, "Medium", "Under Review"),
        ("Brough Road, Erode", 11.3406, 77.7288, "Low", "Reported"),
        ("Perundurai Bypass", 11.2750, 77.5895, "High", "Reported"),
        ("Thindal Road", 11.3181, 77.6742, "Medium", "Fixed"),
        ("Surampatti Valasu", 11.3526, 77.7284, "Low", "Under Review"),
        ("Erode - Perundurai Road", 11.3021, 77.6405, "High", "In Progress"),
        ("Karungalpalayam Road", 11.3470, 77.7356, "Medium", "Reported"),
        ("Vijayamangalam Road", 11.2678, 77.6012, "Low", "Fixed"),
        ("Perundurai GH Road", 11.2764, 77.5758, "High", "Under Review"),
    ]
    now = datetime.now(timezone.utc)
    for index, (area, lat, lon, severity, status) in enumerate(locations):
        created = (now - timedelta(days=index % 7, hours=index * 2)).isoformat()
        code = f"RG-DEMO-{index + 1:04d}"
        duplicate_count = random.randint(0, 3)
        db.execute(
            """INSERT INTO reports
            (report_code,image_path,result_image_path,latitude,longitude,area_name,description,
             reporter_name,reporter_phone,pothole_count,confidence,severity,priority_score,
             duplicate_count,status,created_at,updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                code, "", "", lat, lon, area, "Seeded demo report near " + area,
                "RoadGuard Citizen", "", 2 if severity == "High" else 1,
                round(random.uniform(0.78, 0.98), 2), severity,
                SEVERITY_WEIGHTS[severity] + duplicate_count, duplicate_count, status, created, created,
            ),
        )


def load_detector():
    if not MODEL_PATH.is_file():
        app.logger.info("YOLO model not found at %s; using the demo detector.", MODEL_PATH)
        return None
    try:
        from ultralytics import YOLO
        return YOLO(str(MODEL_PATH))
    except (ImportError, OSError, RuntimeError) as exc:
        app.logger.exception("Unable to load YOLO model; using the demo detector: %s", exc)
        return None


DETECTOR = load_detector()


def detect_potholes(image):
    width, height = image.size
    detections = []
    if DETECTOR is not None:
        results = DETECTOR.predict(image, verbose=False)
        for result in results:
            if result.boxes is None:
                continue
            for box in result.boxes:
                coordinates = box.xyxy[0].tolist()
                confidence = float(box.conf[0].item())
                x1, y1, x2, y2 = [max(0, min(int(value), limit)) for value, limit in zip(
                    coordinates, (width, height, width, height)
                )]
                if x2 > x1 and y2 > y1:
                    detections.append((x1, y1, x2, y2, confidence))
    else:
        box_width = random.randint(max(35, width // 9), max(36, width // 3))
        box_height = random.randint(max(30, height // 10), max(31, height // 3))
        x1 = random.randint(0, max(0, width - box_width))
        y1 = random.randint(0, max(0, height - box_height))
        detections.append((x1, y1, x1 + box_width, y1 + box_height, round(random.uniform(0.72, 0.97), 2)))
    return detections


def haversine_meters(lat1, lon1, lat2, lon2):
    radius = 6_371_000
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lon2 - lon1)
    value = math.sin(d_phi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    return radius * 2 * math.atan2(math.sqrt(value), math.sqrt(1 - value))


def severity_for(detections, image):
    image_area = image.width * image.height
    damaged_percent = sum((x2 - x1) * (y2 - y1) for x1, y1, x2, y2, _ in detections) / image_area * 100
    if damaged_percent < 5:
        severity = "Low"
    elif damaged_percent <= 15:
        severity = "Medium"
    else:
        severity = "High"
    # Multiple damaged areas raise severity by one level when combined area is meaningful.
    if len(detections) >= 3 and damaged_percent >= 3:
        severity = {"Low": "Medium", "Medium": "High", "High": "High"}[severity]
    return severity


def report_json(row):
    report = dict(row)
    report["image_url"] = url_for("static", filename=report["image_path"], _external=False) if report["image_path"] else ""
    report["result_image_url"] = url_for("static", filename=report["result_image_path"], _external=False) if report["result_image_path"] else ""
    return report


def admin_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not session.get("admin"):
            return jsonify({"error": "Admin login required."}), 401
        return view(*args, **kwargs)
    return wrapped


def notification_settings():
    host = os.environ.get("ROADGUARD_SMTP_HOST", "").strip()
    username = os.environ.get("ROADGUARD_SMTP_USER", "").strip()
    password = os.environ.get("ROADGUARD_SMTP_PASSWORD", "")
    recipient = os.environ.get("ROADGUARD_NOTIFICATION_EMAIL", "").strip()
    sender = os.environ.get("ROADGUARD_SMTP_FROM", "").strip() or username
    try:
        port = int(os.environ.get("ROADGUARD_SMTP_PORT", "587"))
    except ValueError:
        return None
    if not all((host, username, password, recipient, sender)) or not 1 <= port <= 65535:
        return None
    return host, port, username, password, recipient, sender


def send_email_notification(subject, body):
    settings = notification_settings()
    if settings is None:
        app.logger.warning("Email notification was not sent because SMTP settings are incomplete or invalid.")
        return {"sent": False, "configured": False}

    host, port, username, password, recipient, sender = settings
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = sender
    message["To"] = recipient
    message.set_content(body)
    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, timeout=10) as smtp:
                smtp.login(username, password)
                smtp.send_message(message)
        else:
            with smtplib.SMTP(host, port, timeout=10) as smtp:
                smtp.starttls()
                smtp.login(username, password)
                smtp.send_message(message)
    except (OSError, smtplib.SMTPException):
        app.logger.exception("Unable to send RoadGuard email notification")
        return {"sent": False, "configured": True}
    return {"sent": True, "configured": True}


@app.errorhandler(413)
def too_large(_error):
    return jsonify({"error": "Image is too large. Maximum upload size is 10 MB."}), 413


@app.get("/")
def home():
    return render_template("index.html")


@app.get("/report")
def report_page():
    return render_template("report.html")


@app.get("/track")
def track_page():
    return render_template("track.html")


@app.get("/dashboard")
def dashboard_page():
    if not session.get("admin"):
        return render_template("login.html")
    return render_template("dashboard.html")


@app.get("/api/stats")
def stats():
    with get_db() as db:
        result = db.execute(
            """SELECT COUNT(*) AS total,
            SUM(CASE WHEN severity='High' THEN 1 ELSE 0 END) AS high_severity,
            SUM(CASE WHEN status='Fixed' THEN 1 ELSE 0 END) AS fixed FROM reports"""
        ).fetchone()
    return jsonify({key: result[key] or 0 for key in ("total", "high_severity", "fixed")})


@app.post("/api/report")
def create_report():
    uploaded = request.files.get("image")
    if not uploaded or not uploaded.filename:
        return jsonify({"error": "Please choose a road image to upload."}), 400
    report_source = request.form.get("report_source", "manual")
    if report_source not in ("manual", "vehicle"):
        return jsonify({"error": "Choose a valid report source."}), 400
    if Path(uploaded.filename).suffix.lower() not in ALLOWED_EXTENSIONS:
        return jsonify({"error": "Unsupported image type. Upload JPG, PNG, or WEBP."}), 400
    try:
        latitude = float(request.form.get("latitude", ""))
        longitude = float(request.form.get("longitude", ""))
        if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            raise ValueError
    except (TypeError, ValueError):
        return jsonify({"error": "Enter a valid GPS location before submitting."}), 400
    try:
        image_bytes = uploaded.read()
        image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        image.load()
    except (OSError, Image.DecompressionBombError):
        return jsonify({"error": "The uploaded file is not a valid image."}), 400
    if image.width < 32 or image.height < 32:
        return jsonify({"error": "Please upload a road photo at least 32 x 32 pixels."}), 400
    if image.width * image.height > 40_000_000:
        return jsonify({"error": "Image dimensions are too large to process safely."}), 400

    detections = detect_potholes(image)
    if not detections:
        return jsonify({"error": "No potholes were detected. Try a clearer road photo with damage in view."}), 422
    severity = severity_for(detections, image)
    confidence = round(sum(item[4] for item in detections) / len(detections), 3)
    code = "RG-" + uuid.uuid4().hex[:8].upper()
    stem = secure_filename(Path(uploaded.filename).stem)[:40] or "road"
    original_name = f"{stem}-{code.lower()}{Path(uploaded.filename).suffix.lower()}"
    result_name = f"{stem}-{code.lower()}-result.jpg"
    image_path = f"uploads/{original_name}"
    result_path = f"results/{result_name}"
    result_image = image.copy()
    drawer = ImageDraw.Draw(result_image)
    line_width = max(3, image.width // 250)
    for x1, y1, x2, y2, score in detections:
        drawer.rectangle((x1, y1, x2, y2), outline="#f97316", width=line_width)
        label = f"Pothole {score:.0%}"
        drawer.rectangle((x1, max(0, y1 - 24), x1 + 115, y1), fill="#f97316")
        drawer.text((x1 + 4, max(0, y1 - 21)), label, fill="white")

    try:
        UPLOAD_DIR.joinpath(original_name).write_bytes(image_bytes)
        result_image.save(RESULT_DIR / result_name, format="JPEG", quality=90)
    except OSError:
        (UPLOAD_DIR / original_name).unlink(missing_ok=True)
        (RESULT_DIR / result_name).unlink(missing_ok=True)
        app.logger.exception("Unable to store report images")
        return jsonify({"error": "The report image could not be stored. Please try again."}), 500
    now = datetime.now(timezone.utc).isoformat()
    try:
        with get_db() as db:
            rows = db.execute("SELECT * FROM reports").fetchall()
            duplicate = next(
                (row for row in rows if haversine_meters(latitude, longitude, row["latitude"], row["longitude"]) <= 20),
                None,
            )
            if duplicate:
                new_count = duplicate["duplicate_count"] + 1
                priority = SEVERITY_WEIGHTS[duplicate["severity"]] + new_count
                db.execute(
                    "UPDATE reports SET duplicate_count=?, priority_score=?, updated_at=? WHERE id=?",
                    (new_count, priority, now, duplicate["id"]),
                )
                (UPLOAD_DIR / original_name).unlink(missing_ok=True)
                (RESULT_DIR / result_name).unlink(missing_ok=True)
                return jsonify({
                    "duplicate": True,
                    "message": "Thanks for confirming this road damage. Your report was added to the existing location.",
                    "report": report_json(db.execute("SELECT * FROM reports WHERE id=?", (duplicate["id"],)).fetchone()),
                }), 200
            priority = SEVERITY_WEIGHTS[severity]
            area_name = request.form.get("area_name", "").strip()[:160]
            if not area_name:
                area_name = (
                    f"Vehicle camera at {latitude:.5f}, {longitude:.5f}"
                    if report_source == "vehicle" else "Unnamed road"
                )
            cursor = db.execute(
                """INSERT INTO reports
                (report_code,image_path,result_image_path,latitude,longitude,area_name,description,
                 reporter_name,reporter_phone,pothole_count,confidence,severity,priority_score,
                 duplicate_count,status,created_at,updated_at,report_source)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    code, image_path, result_path, latitude, longitude,
                    area_name,
                    request.form.get("description", "").strip()[:2000],
                    request.form.get("reporter_name", "").strip()[:120],
                    request.form.get("reporter_phone", "").strip()[:40],
                    len(detections), confidence, severity, priority, 0, "Reported", now, now,
                    report_source,
                ),
            )
            report = report_json(db.execute("SELECT * FROM reports WHERE id=?", (cursor.lastrowid,)).fetchone())
    except sqlite3.Error:
        for path in (UPLOAD_DIR / original_name, RESULT_DIR / result_name):
            path.unlink(missing_ok=True)
        app.logger.exception("Unable to save report")
        return jsonify({"error": "The report could not be saved. Please try again."}), 500
    notification = send_email_notification(
        f"RoadGuard: new {severity.lower()} severity report {report['report_code']}",
        (
            f"A new {report_source} road-damage report was submitted.\n\n"
            f"Report ID: {report['report_code']}\n"
            f"Area: {report['area_name']}\n"
            f"Location: {latitude}, {longitude}\n"
            f"Severity: {severity}\n"
            f"Potholes detected: {len(detections)}\n"
            f"Confidence: {confidence:.0%}\n"
        ),
    )
    return jsonify({
        "message": "Pothole report created successfully.",
        "report": report,
        "email_notification": notification,
    }), 201


@app.get("/api/reports")
@admin_required
def list_reports():
    clauses, values = [], []
    severity = request.args.get("severity")
    status = request.args.get("status")
    start, end = request.args.get("start"), request.args.get("end")
    if severity in ("Low", "Medium", "High"):
        clauses.append("severity=?")
        values.append(severity)
    if status in STATUSES:
        clauses.append("status=?")
        values.append(status)
    if start:
        clauses.append("date(created_at)>=date(?)")
        values.append(start)
    if end:
        clauses.append("date(created_at)<=date(?)")
        values.append(end)
    query = "SELECT * FROM reports" + (" WHERE " + " AND ".join(clauses) if clauses else "") + " ORDER BY created_at DESC"
    with get_db() as db:
        reports = [report_json(row) for row in db.execute(query, values).fetchall()]
    return jsonify(reports)


@app.get("/api/report/<report_code>")
def get_report(report_code):
    with get_db() as db:
        row = db.execute("SELECT * FROM reports WHERE report_code=?", (report_code.upper(),)).fetchone()
    if not row:
        return jsonify({"error": "We couldn't find a report with that ID."}), 404
    return jsonify(report_json(row))


@app.put("/api/report/<report_code>/status")
@admin_required
def update_status(report_code):
    data = request.get_json(silent=True) or {}
    status = data.get("status")
    if status not in STATUSES:
        return jsonify({"error": "Choose a valid report status."}), 400
    now = datetime.now(timezone.utc).isoformat()
    with get_db() as db:
        previous = db.execute(
            "SELECT * FROM reports WHERE report_code=?", (report_code.upper(),)
        ).fetchone()
        if previous is None:
            return jsonify({"error": "Report not found."}), 404
        db.execute(
            "UPDATE reports SET status=?, updated_at=? WHERE report_code=?",
            (status, now, report_code.upper()),
        )
        row = db.execute("SELECT * FROM reports WHERE report_code=?", (report_code.upper(),)).fetchone()
    notification = {"sent": False, "configured": notification_settings() is not None}
    if previous["status"] != status:
        notification = send_email_notification(
            f"RoadGuard: report {report_code.upper()} is {status.lower()}",
            (
                f"The repair status for report {report_code.upper()} has changed.\n\n"
                f"Area: {row['area_name']}\n"
                f"Previous status: {previous['status']}\n"
                f"New status: {status}\n"
                f"Severity: {row['severity']}\n"
            ),
        )
    return jsonify({**report_json(row), "email_notification": notification})


@app.get("/api/admin/notifications")
@admin_required
def notification_status():
    return jsonify({"configured": notification_settings() is not None})


@app.get("/api/reports/export.csv")
@admin_required
def export_reports():
    with get_db() as db:
        rows = db.execute("SELECT * FROM reports ORDER BY created_at DESC").fetchall()
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["Report ID", "Source", "Area", "Latitude", "Longitude", "Severity", "Status", "Potholes", "Confidence", "Priority", "Duplicates", "Created"])
    for row in rows:
        writer.writerow([row[key] for key in ("report_code", "report_source", "area_name", "latitude", "longitude", "severity", "status", "pothole_count", "confidence", "priority_score", "duplicate_count", "created_at")])
    response = make_response(output.getvalue())
    response.headers["Content-Type"] = "text/csv; charset=utf-8"
    response.headers["Content-Disposition"] = "attachment; filename=roadguard-reports.csv"
    return response


@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    username = os.environ.get("ROADGUARD_ADMIN_USER", "admin")
    password = os.environ.get("ROADGUARD_ADMIN_PASSWORD", "admin123")
    if data.get("username") != username or data.get("password") != password:
        return jsonify({"error": "Incorrect username or password."}), 401
    session.clear()
    session["admin"] = True
    return jsonify({"message": "Signed in successfully."})


@app.post("/api/logout")
@admin_required
def logout():
    session.clear()
    return jsonify({"message": "Signed out."})


init_db()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5000")), debug=os.environ.get("FLASK_DEBUG") == "1")
