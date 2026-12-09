# MEDICOPTER — User Guide

This guide explains how patients and operators use the live MEDICOPTER system in plain English.

---

## 1. For Patients (`patient_app/` Android App)

### 1.1 Signing In & Out
1. Open the **MEDICOPTER Patient** app.
2. Enter your registered 10-digit Indian mobile number (with `+91`) and tap **Send OTP**.
3. Enter the 6-digit SMS code received from Firebase.
   - *Note*: Your mobile number must be enrolled as an active patient record on the server; unrecognized accounts will see an access notice rather than fake data.
4. To sign out safely at any time, open **Profile & Help** and tap **Sign Out** (clears local session state and disconnects tracking sockets).

### 1.2 Requesting a Medicine Delivery
1. From Home or **My Requests**, tap **Request Medicine**.
2. Fill in:
   - **Medicine Name** (required, 2–120 chars), optional **Strength** (e.g. `500 mg`), **Form** (Tablet, Capsule, Syrup, Injection, Drops, Cream, Other), **Quantity & Unit**.
   - **Delivery Address**, **Locality**, and valid 6-digit Indian **PIN Code** (plus optional Landmark/Instructions).
3. Tap **Submit Request**. Duplicate taps while submitting are blocked safely.
4. Track approval progress under **My Requests** (`Pending Review` -> `Under Review` -> `Approved`).

### 1.3 Tracking a Linked Delivery
1. Once an operator approves your request and assigns a mission, your request displays the **Delivery ID** (e.g. `DEL-20261209-...`) and a **Track Delivery** button.
2. Tap **Track Delivery** (or open Home when a delivery is active) to see:
   - Server-confirmed status stage (`Assigned` -> `Approved` -> `Dispatched` -> `In Transit` -> `Arrived` -> `Completed`).
   - Live aircraft marker when active telemetry and GPS fix are fresh (**LIVE**).
   - If the link drops or telemetry ages out, the app labels coordinates clearly as **STALE** or **OFFLINE** (last known location only — never fake movement).
3. Completed or cancelled deliveries move cleanly into **Delivery History**, and **Notifications** log status transitions.

---

## 2. For Operators & Admins (`dashboard/` Web Console)

### 2.1 Signing In & Configuring Settings (`#/settings`)
1. Open the dashboard (`https://medicopter.pages.dev` or local `http://localhost:8787`).
2. Go to **Settings** (`#/settings`).
3. Enter your **Operator Token** and click **Sign In** (exchanges the credential for a 12-hour HMAC session token).
4. Optional settings stored per browser:
   - **Home Location & Geofence Radius (m)** — sets the map home pin & circular geofence ring (`<= 10000 m`).
   - **Auto-Refresh Interval (`refreshMs`)** — `0` (Socket.IO push only) or `1000`–`60000` ms REST fallback interval.
   - **Battery Cell Count** — leave blank unless confirmed; set `3` for calibrated 3S LiPo battery percentage/thresholds.
   - **Language** (`English` / `हिन्दी`) and **Theme** (`Light` / `Dark`) toggles in the top header.
5. Check **Connection Diagnostics** cards to verify REST API, Socket.IO, MongoDB Atlas, ESP32 WebSocket state, RSSI, and last packet timestamp.

### 2.2 Managing Medicine Requests (`#/missions` -> `Medicine Requests` tab)
1. Click **Mission Control** (`#/missions`) in the left sidebar and choose the **Medicine Requests** tab.
2. Filter requests by status (`Pending Review`, `Under Review`, `Approved`, `Rejected`, `Fulfilled`, `Cancelled`), search by request ID or medicine name, or filter by date range.
3. Click **View Details** on any request to inspect medicine details, patient display name + masked phone (`+91****1234`), delivery address, PIN code, and timeline.
4. Click **Start Review**, **Approve Request**, or **Reject Request** (with optional operator note and confirmation prompt).
   - Approving marks a request eligible for pharmacy preparation and delivery assignment; it does **not** automatically dispatch or arm a drone.

### 2.3 Creating Missions & Assigning Deliveries (`#/missions`)
1. First, ensure an eligible route exists in the **Operations** tab:
   - Either enter coordinates manually in the mission form, OR click on the map (**Set Target**) and click **Use Selected Map Pin** to save a mission preset (`OP-001`, destination name, coordinates, payload name, priority, drone ID `MEDICOPTER-01`).
2. Switch to the **Delivery Operations** tab (`Operations | Medicine Requests | Delivery Operations`):
   - Select an **Approved Medicine Request** in **New Delivery Assignment**.
   - Carefully compare the displayed postal delivery address/PIN against your selected **Authorized Drone** (`MEDICOPTER-01`) and **Compatible Saved Mission** coordinates.
   - Check the required verification box confirming you visually verified the mission coordinates match the requested delivery address.
   - Click **Assign Delivery** -> backend creates a linked `assigned` delivery (`DEL-...`).
3. Manage delivery stages from **Active Delivery Overview**:
   - Click **Manage** on a delivery row and step only through permitted transitions:
     - `Assigned` -> `Approve Delivery` or `Cancel Delivery`
     - `Approved` -> `Mark Dispatched` or `Cancel Delivery`
     - `Dispatched` -> `Mark In Transit` / `Mark Arrived` / `Mark Completed` / `Cancel Delivery`
     - `In Transit` -> `Mark Arrived` / `Mark Completed` / `Cancel Delivery`
     - `Arrived` -> `Mark Completed` or `Cancel Delivery`
   - Completion (`Mark Completed`, requires confirmation) automatically marks the linked medicine request **Fulfilled**.
   - Cancellation (`Cancel Delivery`, requires confirmation) keeps the medicine request **Approved** and clears its active link so you can reassign later.

### 2.4 Monitoring Drone Telemetry, Stage Stepper & Payload (`#/dashboard`, `#/gps`, `#/telemetry`, `#/hardware`)
- **Dashboard Overview (`#/dashboard`)**: Displays 6 uniform KPI cards: **Flight Stage**, **Battery**, **Altitude (MSL)**, **Ground Speed**, **GPS Position**, and **Medicine Payload** (`PRESENT` in green when `GPIO33` is LOW, `ABSENT` in red when `HIGH`, `UNKNOWN` / `STALE` in amber if invalid/aged > 5 s).
- **Stage Stepper (`#/missions` -> `Operations`)**: Clearly separates **Completed** (green check + actual recorded completion timestamp), **Current** (blue highlight), and **Upcoming** stages without fabricating missing timestamps.
- **Physical Flight Control**: Mission command buttons (`Start`, `Pause`, `RTL`, `Emergency Stop`, `Payload Release`) remain visibly locked; operate physical aircraft maneuvers and payload release via the **FlySky FS-i6S** controller (`SWA` / Channel 7 for hook servo).

### 2.5 Viewing Live Video (`#/live-video`)
1. Click **Live Video** directly under Mission Control in the sidebar.
2. In **Backend WSS Relay** mode, opening `#/live-video` subscribes your browser cleanly, prompting the backend to send `START_STREAM` to `MEDICOPTER-01` ESP32-CAM.
3. Status pills distinguish true camera state:
   - **Camera Offline** — ESP32-CAM WebSocket disconnected.
   - **Connected - Ready** — Camera authenticated on `/camera`, awaiting video demand or first frame.
   - **LIVE** — Fresh JPEG frames arriving and rendering on screen (displayed along with resolution and live FPS).
   - **Stale Frame Warning** — Connected camera has stopped sending fresh frames past `CAMERA_STALE_THRESHOLD_MS` (older images are cleared rather than shown as live).
4. Navigating away or closing the tab sends `STOP_STREAM` automatically when no operator is watching.

### 2.6 Flight History & Alerts (`#/history`, `#/alerts`)
- **Flight History**: Records real completed flights only (`armed === true` + climb/ground-speed evidence followed by `disarmed`), exportable as CSV. Click **Details** to open the inspection drawer; click **Close** (`×`) or press `Escape` to dismiss.
- **Alerts**: Filter by **All**, **Unread**, **Critical**, **Warning**, or **Resolved**. Click **Details** for full hardware/mission metadata (dismiss with **Close** / `Escape`). Click **Mark Read** or **Mark All as Read** — UI updates wait for confirmed backend `PATCH` success and report any partial or network failure clearly.
