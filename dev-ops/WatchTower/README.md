# WatchTower — Reyla Logistics Observability Stack

This repository contains the completed observability challenge for Reyla Logistics. The three existing backend services (order, tracking, and notification) are wired up with a full monitoring stack using Prometheus, Grafana, and Alertmanager — so the team can see what is happening inside their system at any time, and get notified before customers do.

## Table of Contents
- [Architecture Diagram](#architecture-diagram)
- [Setup Instructions](#setup-instructions)
- [Dashboard Walkthrough](#dashboard-walkthrough)
- [Alert Testing Guide](#alert-testing-guide)
- [Log Commands](#log-commands)
- [Bonus — Alertmanager](#bonus--alertmanager-webhook-routing)
- [Repository Structure](#repository-structure)

---

## Architecture Diagram

```mermaid
flowchart TD
    subgraph services["Node.js Services (Reyla Logistics)"]
        OS["order-service\n:3001 · /metrics · /health"]
        TS["tracking-service\n:3002 · /metrics · /health"]
        NS["notification-service\n:3003 · /metrics · /health"]
    end

    OS -->|scrape /metrics every 15s| PROM
    TS -->|scrape /metrics every 15s| PROM
    NS -->|scrape /metrics every 15s| PROM

    PROM["Prometheus :9090\nevaluates alert rules"]

    PROM -->|datasource| GRAF["Grafana :3000\nauto-provisioned dashboards"]
    PROM -->|firing alerts| AM["Alertmanager :9093\nroutes critical / warning"]
    AM -->|webhook / email| NOTIF["Alert delivery\nwebhook · email"]

    OS & TS & NS -->|stdout logs| LOG["Docker JSON log driver\nstructured · max 10 MB"]

    style services fill:#E1F5EE,stroke:#0F6E56,color:#085041
    style PROM fill:#FAEEDA,stroke:#854F0B,color:#633806
    style GRAF fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    style AM fill:#FAECE7,stroke:#993C1D,color:#712B13
    style NOTIF fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    style LOG fill:#E6F1FB,stroke:#185FA5,color:#0C447C
```

**Data flows:**
- Each service exposes a `/metrics` endpoint in Prometheus format. Prometheus scrapes all three every 15 seconds.
- Prometheus evaluates alert rules continuously. When a rule fires, it forwards the alert to Alertmanager.
- Alertmanager deduplicates and routes alerts to the configured webhook or email receiver.
- Grafana reads from Prometheus as its data source and renders the pre-built dashboard automatically on startup via provisioning — no manual import required.
- All service stdout is captured by Docker's JSON log driver, structured and capped at 10 MB per file.

---

## Setup Instructions

### Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and [Docker Compose](https://docs.docker.com/compose/install/) installed
- Ports 3001, 3002, 3003, 9090, 9093, and 3000 free on your machine

### 1. Clone the repository

```bash
git clone https://github.com/YOUR_USERNAME/watchtower.git
cd watchtower
```

### 2. Configure environment variables

```bash
cp app/.env.example app/.env
```

Then open `app/.env` and set `GF_SECURITY_ADMIN_PASSWORD` to a password of your choice. It is required: `docker compose` refuses to start without it. The port values are the defaults and can be changed if a port is already in use on your machine. `app/.env` is git-ignored and must never be committed.

### 3. Start the full stack

```bash
cd app
docker compose up --build -d
```

This starts all three services, Prometheus, Grafana, and Alertmanager in one command.

### 4. Verify everything is running

| Service | URL | What to check |
|---|---|---|
| order-service | http://localhost:3001/health | Returns `{ "status": "ok" }` |
| tracking-service | http://localhost:3002/health | Returns `{ "status": "ok" }` |
| notification-service | http://localhost:3003/health | Returns `{ "status": "ok" }` |
| Prometheus | http://localhost:9090/targets | All three services show **UP** in green |
| Grafana | http://localhost:3000 | Dashboard loads automatically (log in with `GF_SECURITY_ADMIN_USER` / `GF_SECURITY_ADMIN_PASSWORD` from your `app/.env`) |
| Alertmanager | http://localhost:9093 | UI is accessible, no active alerts at startup |

### 5. Stop the stack

```bash
docker compose down
```

To also remove volumes (wipes Grafana and Prometheus data):

```bash
docker compose down -v
```

---

## Dashboard Walkthrough

The Grafana dashboard loads automatically at http://localhost:3000 when the stack starts. No manual import steps are needed — this is handled via Grafana provisioning (`grafana/provisioning/`).

### Panel 1 — Service health status

Three stat panels, one per service. Each queries the `up` metric from Prometheus:
- `up{job="order-service"}`
- `up{job="tracking-service"}`
- `up{job="notification-service"}`

A value of `1` renders as a green **UP**. A value of `0` renders as a red **DOWN**. This gives the team an instant at-a-glance answer to "is everything running?" without needing to open a terminal.

### Panel 2 — HTTP request rate

A time-series line chart showing requests per second for each service over the last hour:

```
rate(http_requests_total[1m])
```

One line per service (grouped by `job` label). This panel helps the team spot traffic spikes, unexpected drops, or a service receiving zero traffic — all of which can indicate a problem before errors start appearing.

### Panel 3 — 5xx error rate

A time-series line chart tracking the rate of server-side errors per service over a 5-minute window:

```
rate(http_requests_total{status=~"5.."}[5m])
```

This panel connects directly to the `HighErrorRate` alert — if any line on this chart climbs above 5% of total traffic, an alert will fire. It makes the alert condition visible before it becomes a notification.

### Panel 4 — P95 response latency

Tracks the 95th percentile response time per service:

```
histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m]))
```

> **Note:** The current services use basic counters and do not expose a histogram metric, so this panel will show "No data" until histogram instrumentation is added to the Express apps. The panel is included to make it easy to enable once the services are updated.

### Panel 5 — Total request count

Stat panels showing the cumulative total requests received per service:

```
sum(http_requests_total) by (job)
```

Useful for capacity planning and for confirming that load is distributed as expected across services.

---

## Alert Testing Guide

All three alert rules are defined in `app/prometheus/alerts.yml` and loaded automatically by Prometheus. You can view the current alert state at any time at http://localhost:9090/alerts.

### Alert 1 — ServiceDown (severity: critical)

**Condition:** Any service's `/health` endpoint returns non-200 for more than 1 minute.

**How to test:**

```bash
# Stop one service
docker compose stop order-service

# Wait ~60 seconds, then check the alerts page
open http://localhost:9090/alerts
```

The `ServiceDown` alert will move from **Pending** to **Firing** after 1 minute. Alertmanager will receive the alert and route it to the configured webhook receiver. You can confirm delivery at http://localhost:9093.

**To resolve:** Restart the service and the alert will automatically resolve.

```bash
docker compose start order-service
```

---

### Alert 2 — HighErrorRate (severity: warning)

**Condition:** More than 5% of requests result in 5xx errors over a 5-minute window.

**How to test:**

The services do not generate 5xx errors naturally. To trigger this alert, you can send requests to an endpoint that does not exist (which some frameworks return as 500) or temporarily inject an error route into the service for testing:

```bash
# Send 100 requests that will return errors (adjust the URL to match your service behaviour)
for i in $(seq 1 100); do curl -s http://localhost:3001/force-error > /dev/null; done
```

Wait 5 minutes and check http://localhost:9090/alerts. If the error rate exceeds 5% of total traffic over that window, the alert will fire.

> **Note:** Because the apps handle unknown routes gracefully (often returning 404 rather than 500), the most reliable way to test this in a real environment would be to temporarily modify the service to return 500 on a specific route and send traffic to it, then revert.

---

### Alert 3 — ServiceNotScraping (severity: warning)

**Condition:** Prometheus has not received metrics from a service for more than 2 minutes.

**How to test:**

This alert fires when Prometheus cannot reach a service's `/metrics` endpoint at all — which happens naturally when you stop a service:

```bash
docker compose stop tracking-service
```

Wait 2–4 minutes. Check http://localhost:9090/alerts — you will see both `ServiceDown` and `ServiceNotScraping` fire for the stopped service. The `ServiceNotScraping` alert specifically fires when the time series goes fully stale (no data at all), which is distinct from a service returning errors.

**To resolve:**

```bash
docker compose start tracking-service
```

---

## Log Commands

### How logging is configured

Every container in `docker-compose.yml` uses Docker's **`json-file` log driver** (shared `x-logging` block):

| Option | Value | Effect |
|---|---|---|
| `driver` | `json-file` | Each line a container writes is stored as a JSON object with the text, the stream it came from (`stdout`/`stderr`) and a timestamp |
| `max-size` / `max-file` | `10m` / `3` | Log files rotate at 10 MB and only 3 are kept, so each container uses at most ~30 MB of disk |
| `labels` | `com.docker.compose.service` | Adds the Compose service name to every stored entry, e.g. `"attrs":{"com.docker.compose.service":"order-service"}` |

You can confirm the driver with `docker inspect order-service --format '{{.HostConfig.LogConfig.Type}}'` (prints `json-file`), and see the service attribute on each line with `docker logs --details order-service`.

**What the services write.** The service code was not changed, so the logs show exactly what it already emits:

- **Normal events** — one JSON object per line on **stdout**, e.g. startup and `notification_sent` events.
- **Errors** — when a request fails inside Express (for example a request body that is not valid JSON), Express prints a **plain-text stack trace on stderr**: a header line such as `SyntaxError: …` or `URIError: …`, followed by `at …` lines. The services never log `"level":"error"` themselves.

The error filter below is built around that real output.

### View live logs from all services at once

Run from the `app/` directory:

```bash
docker compose logs -f order-service tracking-service notification-service
```

`-f` keeps streaming new lines as they arrive (stop with `Ctrl+C`). Add `--tail 20` to start from the last 20 lines instead of the full history.

Example output — captured while sending two notifications, one malformed order and one malformed tracking URL (stack trace shortened):

```
notification-service  | {"level":"info","service":"notification-service","event":"notification_sent","recipient":"+233244000111","message":"Order ORD-1042 is out for delivery"}
order-service         | SyntaxError: Unexpected token 'p', "{"item": parcel, "q"... is not valid JSON
order-service         |     at JSON.parse (<anonymous>)
order-service         |     at parse (/app/node_modules/body-parser/lib/types/json.js:92:19)
order-service         |     ...
notification-service  | {"level":"info","service":"notification-service","event":"notification_sent","recipient":"+233244000222","message":"Shipment SHP-002 delivered"}
tracking-service      | URIError: Failed to decode param '%E0%A4%A'
```

### Filter logs to show only errors from a specific service

Bash (Linux, macOS, Git Bash on Windows):

```bash
docker compose logs order-service | grep -E '"level":"error"|[A-Za-z]*Error:'
```

PowerShell (Windows):

```powershell
docker compose logs order-service | Select-String -Pattern '"level":"error"|[A-Za-z]*Error:'
```

The pattern matches the header line of every error stack trace (`SyntaxError:`, `URIError:`, `TypeError:`, `PayloadTooLargeError:` …) and would also match JSON lines with `"level":"error"`. It never matches the normal `"level":"info"` lines. Replace `order-service` with any service name.

Example output (after sending one request with a malformed JSON body):

```
order-service  | SyntaxError: Unexpected token 'p', "{"item": parcel, "q"... is not valid JSON
```

To include the first lines of each stack trace, add context: `grep -E -A 3 '…'` (Bash) or `Select-String … -Context 0,3` (PowerShell):

```
order-service  | SyntaxError: Unexpected token 'p', "{"item": parcel, "q"... is not valid JSON
order-service  |     at JSON.parse (<anonymous>)
order-service  |     at parse (/app/node_modules/body-parser/lib/types/json.js:92:19)
order-service  |     at /app/node_modules/body-parser/lib/read.js:128:18
```

If a service has had no errors, the command prints nothing — the expected result for a healthy service.

**Alternative — filter by stream.** Because the `json-file` driver records which stream every line came from, `docker logs` (not `docker compose logs`, which merges the streams) can show stderr only — i.e. complete error stack traces and nothing else:

```bash
docker logs order-service 2>&1 >/dev/null
```

**To reproduce the errors above:**

```bash
curl -X POST -H "Content-Type: application/json" -d '{"item": parcel, "quantity": 1}' http://localhost:3001/orders   # 400, logs SyntaxError
curl "http://localhost:3002/track/%E0%A4%A"                                                       # 400, logs URIError
```

> Limitation: errors Express handles without throwing (e.g. `400 item and quantity are required`, `404 Shipment not found`) are returned to the client but not logged by the services, so no log filter can show them. They are still visible as metrics (`http_requests_total{status="400"}`).

---

## Bonus — Alertmanager webhook routing

Alertmanager has been added to the stack as a bonus feature. It is configured in `app/alertmanager/alertmanager.yml` and receives all firing alerts from Prometheus.

**What it does:**
- `severity: critical` alerts (such as `ServiceDown`) are routed to a webhook receiver. In production, this would point to a Slack incoming webhook, PagerDuty, or a similar on-call tool. For local testing, the placeholder URL is set to https://webhook.site, which lets you inspect incoming payloads in a browser.
- `severity: warning` alerts are grouped and sent after a 5-minute delay to avoid noise from transient issues.

**Why this was added:** In a real last-mile delivery operation like Reyla's, a `ServiceDown` alert needs to wake someone up immediately — not sit in a dashboard waiting to be noticed. Alertmanager provides the routing, grouping, and silencing logic to make that possible without flooding the team with duplicate notifications.

---

## Repository structure

```
watchtower/
├── app/
│   ├── docker-compose.yml
│   ├── .env.example
│   ├── order-service/
│   ├── tracking-service/
│   ├── notification-service/
│   ├── prometheus/
│   │   ├── prometheus.yml
│   │   └── alerts.yml
│   ├── alertmanager/
│   │   └── alertmanager.yml
│   └── grafana/
│       ├── provisioning/
│       │   ├── datasources/
│       │   │   └── prometheus.yml
│       │   └── dashboards/
│       │       └── dashboard.yml
│       └── dashboards/
│           └── reyla-overview.json
└── README.md
```