# WatchTower — Reyla Logistics Observability Stack

Reyla Logistics runs three backend services (order, tracking and notification). Each went down at least once last month, and every time the team heard about it from a customer. WatchTower adds metrics, dashboards, alerting and structured logs around those services, so the team sees problems first and gets paged before customers notice.

The service code was not changed. Everything here is configuration, plus two small test tools.

| Part | What was built | Where |
|---|---|---|
| 1. Local environment | One `docker compose up` starts all services and the monitoring stack on a shared network, configured from `.env` | [`app/docker-compose.yml`](app/docker-compose.yml), [`app/.env.example`](app/.env.example) |
| 2. Metrics | Prometheus scrapes every `/metrics` endpoint every 15 s; Blackbox Exporter probes every `/health` endpoint | [`app/prometheus/prometheus.yml`](app/prometheus/prometheus.yml), [`app/blackbox/blackbox.yml`](app/blackbox/blackbox.yml) |
| 3. Dashboards | Grafana with a provisioned dashboard (health, request rate, 5xx %, totals, latency) | [`app/grafana/`](app/grafana/) |
| 4. Alerting | `ServiceDown`, `HighErrorRate` and `ServiceNotScraping`, with unit tests and live tests | [`app/prometheus/alerts.yml`](app/prometheus/alerts.yml), [`app/prometheus/tests/`](app/prometheus/tests/) |
| 5. Logging | `json-file` log driver with rotation; commands to follow all logs and to filter errors | [Log Commands](#log-commands) |
| Bonus | Alertmanager: critical/warning routing, inhibition, delivery to a local webhook receiver | [`app/alertmanager/alertmanager.yml`](app/alertmanager/alertmanager.yml) |

## Table of Contents
- [Architecture Diagram](#architecture-diagram)
- [Setup Instructions](#setup-instructions)
- [Dashboard Walkthrough](#dashboard-walkthrough)
- [Alert Testing Guide](#alert-testing-guide)
- [Log Commands](#log-commands)
- [Bonus — Alertmanager](#bonus--alertmanager)
- [Design Decisions and Known Limitations](#design-decisions-and-known-limitations)
- [Repository Structure](#repository-structure)

---

## Architecture Diagram

```mermaid
flowchart LR
    subgraph services["Reyla services (unchanged)"]
        OS["order-service :3001"]
        TS["tracking-service :3002"]
        NS["notification-service :3003"]
    end

    BB["Blackbox Exporter :9115<br/>HTTP probe, expects 200"]
    PROM["Prometheus :9090<br/>scrapes every 15s<br/>evaluates alerts.yml"]
    GRAF["Grafana :3000<br/>provisioned dashboard"]
    AM["Alertmanager :9093<br/>routing, grouping, inhibition"]
    RX["alert-receiver<br/>local webhook, logs notifications"]
    LOGS["Docker json-file logs<br/>10 MB x 3 per container"]

    PROM -->|"GET /metrics"| OS & TS & NS
    PROM -->|"/probe?target=.../health"| BB
    BB -->|"GET /health"| OS & TS & NS
    GRAF -->|"PromQL queries"| PROM
    PROM -->|"firing / resolved alerts"| AM
    AM -->|"POST /critical, /warning"| RX
    OS & TS & NS -.->|"stdout / stderr"| LOGS
```

**How data flows**
- **Metrics.** Prometheus scrapes `http_requests_total` from each service's `/metrics` endpoint every 15 seconds. The `up` metric records whether each scrape succeeded.
- **Health.** Prometheus asks the Blackbox Exporter to call each service's `/health` endpoint every 15 seconds. `probe_success` is `1` only for an HTTP 200, which is the condition the `ServiceDown` alert needs.
- **Alerts.** Prometheus evaluates the three rules every 15 seconds and sends firing and resolved alerts to Alertmanager. Alertmanager groups them, applies inhibition, and delivers them to a webhook. Locally that webhook is the `alert-receiver` container; in production you point it at Slack or PagerDuty.
- **Dashboards.** Grafana uses Prometheus as its data source. The data source and dashboard are provisioned from files, so nothing has to be imported by hand.
- **Logs.** Every container logs through Docker's `json-file` driver, with rotation.

All containers share the `observability` bridge network and reach each other by service name.

---

## Setup Instructions

### Prerequisites
- Docker with Docker Compose v2 (`docker compose version`). Tested with Docker Desktop on Windows 11.
- Free host ports: 3000, 3001, 3002, 3003, 9090, 9093 and 9115. Any of them can be changed in `.env`.

### 1. Clone the repository
```bash
git clone https://github.com/34Herveonly/AmaliTech-DEG-Project-based-challenges.git
cd AmaliTech-DEG-Project-based-challenges/dev-ops/WatchTower/app
```
All commands in this README are run from this `app/` directory.

### 2. Create your `.env`
```bash
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
```
Open `.env` and set `GF_SECURITY_ADMIN_PASSWORD`. It is **required**: Compose refuses to start without it rather than run Grafana with a blank or published password. The other values (host ports, Grafana user) have working defaults. `.env` is git-ignored.

> Grafana applies the password only when its data volume is first created. To change it later, run `docker compose exec grafana grafana cli admin reset-admin-password <new>`.

### 3. Start the stack
```bash
docker compose up -d --build
docker compose ps
```
This starts eight containers. In testing, all of them reported `(healthy)` about 45 seconds after the command. Image versions are pinned (Prometheus v3.16.0, Grafana 13.3.2, Alertmanager v0.35.1, Blackbox Exporter v0.30.0), so the stack runs exactly what was tested.

### 4. Verify it works

| Check | Where | Expected |
|---|---|---|
| Services | http://localhost:3001/health, :3002/health, :3003/health | `{"status":"ok","service":"..."}` |
| Scrape targets | http://localhost:9090/targets | **6 targets UP**: 3 `/metrics` jobs and 3 `/health` probes |
| Alert rules | http://localhost:9090/alerts | 3 rules, all **inactive** |
| Grafana | http://localhost:3000 | Log in with the user and password from `.env`; the WatchTower dashboard opens as the home page |
| Alertmanager | http://localhost:9093 | UI loads, no alerts |
| Alert receiver | `docker compose logs alert-receiver` | `Listening for Alertmanager webhooks ...` |

![Prometheus targets: all six UP](docs/screenshots/01-prometheus-targets.jpg)

### 5. Stop the stack
```bash
docker compose down        # keep data
docker compose down -v     # also delete Prometheus, Grafana and Alertmanager data
```

---

## Dashboard Walkthrough

**Reyla Logistics — WatchTower Overview** loads automatically as Grafana's home dashboard. Grafana reads it from `app/grafana/dashboards/reyla-overview.json` through `app/grafana/provisioning/`. It refreshes every 10 seconds.

To fill the graphs, send some normal traffic for 90 seconds:

<details>
<summary>Traffic commands (Bash and PowerShell)</summary>

```bash
end=$(( $(date +%s) + 90 ))
while [ "$(date +%s)" -lt "$end" ]; do
  curl -s -o /dev/null http://localhost:3001/orders
  curl -s -o /dev/null -X POST -H 'Content-Type: application/json' -d '{"item":"parcel","quantity":1}' http://localhost:3001/orders
  curl -s -o /dev/null http://localhost:3002/track/SHP-001
  curl -s -o /dev/null -X POST -H 'Content-Type: application/json' -d '{"recipient":"+233244000111","message":"Order out for delivery"}' http://localhost:3003/notify
  sleep 0.3
done
```

```powershell
$end = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $end) {
  Invoke-WebRequest -UseBasicParsing http://localhost:3001/orders | Out-Null
  Invoke-WebRequest -UseBasicParsing -Method Post -ContentType 'application/json' -Body '{"item":"parcel","quantity":1}' http://localhost:3001/orders | Out-Null
  Invoke-WebRequest -UseBasicParsing http://localhost:3002/track/SHP-001 | Out-Null
  Invoke-WebRequest -UseBasicParsing -Method Post -ContentType 'application/json' -Body '{"recipient":"+233244000111","message":"Order out for delivery"}' http://localhost:3003/notify | Out-Null
  Start-Sleep -Milliseconds 300
}
```
</details>

**Healthy system, with traffic:**

![Dashboard: all services healthy](docs/screenshots/02-dashboard-healthy.png)

**During an outage** (`tracking-service` stopped): its health tile turns red **DOWN** and its scrape tile turns orange **NOT SCRAPED**. The other two services are unaffected.

![Dashboard: tracking-service down](docs/screenshots/03-dashboard-outage.png)

### Panels

| Panel | Query (simplified) | What it tells the team |
|---|---|---|
| **Order / Tracking / Notification Service Health** | `probe_success{job="blackbox-health", service="..."}` | **UP** (green) if `/health` answered HTTP 200 on the last probe, otherwise **DOWN** (red). Answers "is the service actually serving?" with the same check that drives `ServiceDown`. |
| **Metrics Scrape Status (Prometheus `up`)** | `up{job=~"order-service\|tracking-service\|notification-service"}` | **SCRAPED** or **NOT SCRAPED** per service. Shows whether monitoring itself can reach the service, and matches `ServiceNotScraping`. |
| **HTTP Request Rate (per service)** | `sum by (job) (rate(http_requests_total{route!~"/metrics\|/health"}[1m]))` | Business requests per second. Prometheus scrapes and health probes are excluded so they don't hide real traffic. A sudden drop to 0 is often the first sign of trouble. |
| **5xx Error Rate (% of requests, per service)** | `sum by (job) (rate(http_requests_total{status=~"5..", route!~"/metrics\|/health"}[5m])) / sum by (job) (rate(http_requests_total{route!~"/metrics\|/health"}[5m]))` | Share of business requests that failed with a server error, over 5 minutes. This is the same calculation as `HighErrorRate`, and the **dashed red line at 5%** is the alert threshold. |
| **Total Requests (one per service)** | `sum(http_requests_total{job="...", route!~"/metrics\|/health"})` | Business requests counted since the service last started. |
| **/health Response Time (per service)** | `probe_duration_seconds{job="blackbox-health"}` | How long `/health` takes to answer. Rising latency is an early warning before a service goes down. |

All panels show `0` instead of "No data" when a service is idle, so a quiet service still appears on every chart.

**5xx Error Rate while the error simulator runs** (see [HighErrorRate](#2-higherrorrate--warning)): the simulator holds steady at about 20%, well above the 5% line, while the real services stay at 0%.

![5xx error rate panel at 20%](docs/screenshots/08-dashboard-5xx.png)

---

## Alert Testing Guide

The rules live in [`app/prometheus/alerts.yml`](app/prometheus/alerts.yml) and are loaded through `rule_files` in `prometheus.yml`. Each rule has a `summary` and a `description` annotation that names the affected service.

| Alert | Condition (requirement) | Expression | `for` | Severity |
|---|---|---|---|---|
| `ServiceDown` | `/health` returns non-200 for more than 1 minute | `probe_success{job="blackbox-health"} == 0` | 1m | critical |
| `HighErrorRate` | More than 5% of requests are 5xx over a 5-minute window | 5xx rate ÷ total rate over `[5m]`, excluding `/metrics` and `/health`, `> 0.05` | 1m | warning |
| `ServiceNotScraping` | No metrics received from a service for more than 2 minutes | `up{job=~"order-service\|tracking-service\|notification-service"} == 0` | 2m | warning |

Each alert was confirmed in two ways:

### Unit tests (promtool)
[`app/prometheus/tests/alerts_test.yml`](app/prometheus/tests/alerts_test.yml) contains 12 test cases that feed synthetic time series into the rules and check exactly when each alert fires, what labels and text it carries, and when it must **not** fire. Examples: a single failed probe, 4% errors, only 4xx errors, no traffic, and `/metrics` traffic diluting the error rate.

```powershell
# PowerShell
docker run --rm -v "${PWD}/prometheus:/prometheus-config:ro" --entrypoint promtool prom/prometheus:v3.16.0 test rules /prometheus-config/tests/alerts_test.yml
```
```bash
# Bash (on Git Bash for Windows, prefix with MSYS_NO_PATHCONV=1)
docker run --rm -v "$PWD/prometheus:/prometheus-config:ro" --entrypoint promtool prom/prometheus:v3.16.0 test rules /prometheus-config/tests/alerts_test.yml
```
Expected output: `SUCCESS`.

### Live tests on the running stack
The timings below were measured on a fresh clone. They are measured from the moment the fault started.

Each alert takes longer than its `for:` duration. The fault is detected at the next scrape or probe (every 15 s) and evaluated at the next rule run (every 15 s). Only then does the `for:` timer start, and then Alertmanager adds its own wait. Alertmanager also sends updates for an alert group, including "resolved", at most every 5 minutes (`group_interval`).

#### 1. ServiceDown — critical
```bash
docker compose stop tracking-service
```

| Time after stop | What happened |
|---|---|
| ~40 s | `ServiceDown` and `ServiceNotScraping` become **PENDING**: the failed probe and failed scrape were detected |
| ~100 s | `ServiceDown` **FIRING**: 1 minute after pending, as required |
| ~130 s | Critical notification delivered to `webhook-critical` (30 s `group_wait` for critical) |

![Prometheus alerts: ServiceDown and ServiceNotScraping pending](docs/screenshots/04-prometheus-alerts-outage.png)

![alert-receiver: ServiceDown firing notification](docs/screenshots/06-receiver-firing.png)

Recovery:
```bash
docker compose start tracking-service
```
The probe succeeds again within about 30–40 s and the alert clears in Prometheus. The **resolved** notification follows at the next 5-minute group interval. In the run shown, the alert was delivered at 16:48:33 and the resolved notice at 16:53:33.

![alert-receiver: ServiceDown resolved notification](docs/screenshots/07-receiver-resolved.png)

> **Why the Blackbox Exporter?** Prometheus can only scrape `/metrics`; it cannot check what `/health` returns. The Blackbox Exporter calls `/health` and reports `probe_success`, so `ServiceDown` tests exactly what the requirement describes: a non-200 from `/health`. It also catches a service that is running but unhealthy while `/metrics` still answers. The unit tests cover that case.

#### 2. HighErrorRate — warning
The Reyla services have no code path that returns HTTP 5xx, and their code must not change. So I added a small test tool: [`tools/error-simulator`](app/tools/error-simulator/server.js). It exposes the same `http_requests_total` metric as the real services, with a configurable share of HTTP 500s (default: 10 req/s, 20% errors). It only runs when you add the overlay file:

```bash
docker compose -f docker-compose.yml -f docker-compose.fault-sim.yml up -d
```

| Time after start | What happened |
|---|---|
| ~70 s | `HighErrorRate` **PENDING** for `service="error-simulator"` |
| ~130 s | **FIRING** with value **19.99%** (the description reads "19.99% of business requests to error-simulator returned an HTTP 5xx error…") |
| ~430 s | Warning notification delivered to `webhook-warning`. Warnings wait 5 minutes (`group_wait`) on purpose, to avoid paging for brief spikes. |

![Prometheus alerts: HighErrorRate firing at 20%](docs/screenshots/09-prometheus-highErrorRate.png)

**The threshold check.** With `SIM_ERROR_RATIO=0.03`, the rate held at 2.99% and the alert stayed inactive.

```bash
SIM_ERROR_RATIO=0.03 docker compose -f docker-compose.yml -f docker-compose.fault-sim.yml up -d
# PowerShell: $env:SIM_ERROR_RATIO="0.03"; docker compose -f docker-compose.yml -f docker-compose.fault-sim.yml up -d
```

Stop the simulator and return to the normal stack:
```bash
docker compose up -d --remove-orphans
```
**Expect the alert to stay FIRING for about 5 more minutes.** The rule looks back over a 5-minute window, so the errors already recorded keep the ratio above 5% until they age out (measured: cleared after about 5 min 10 s). The resolved notification follows at the next group interval.

#### 3. ServiceNotScraping — warning
This fires on the same outage as test 1, because a stopped service can't be scraped:

| Time after stop | What happened |
|---|---|
| ~40 s | **PENDING** |
| ~160 s | **FIRING**: 2 minutes after pending, as required |
| — | **Not delivered**: Alertmanager inhibits it, because `ServiceDown` is already paging for the same service (see [Bonus](#bonus--alertmanager)). It stays visible in Prometheus and in Alertmanager under "Inhibited". |

> **Why `up == 0` and not `absent(up)`?** When a scrape fails, Prometheus still writes `up = 0`. The series never disappears, so a rule based on `absent()` would never fire for a stopped service. `up == 0` sustained for 2 minutes means exactly "no metrics received for 2 minutes".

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

- **Normal events:** one JSON object per line on **stdout**, e.g. startup and `notification_sent` events.
- **Errors:** when a request fails inside Express (for example a request body that is not valid JSON), Express prints a **plain-text stack trace on stderr**. It starts with a line such as `SyntaxError: …` or `URIError: …`, followed by `at …` lines. The services never log `"level":"error"` themselves.

The error filter below is built around that real output.

### 1. View live logs from all services at once

```bash
docker compose logs -f order-service tracking-service notification-service
```

`-f` keeps streaming new lines as they arrive (stop with `Ctrl+C`). Add `--tail 20` to start from the last 20 lines instead of the full history.

Example output, captured while sending two notifications, one malformed order and one malformed tracking URL (stack trace shortened):

```
notification-service  | {"level":"info","service":"notification-service","event":"notification_sent","recipient":"+233244000111","message":"Order ORD-1042 is out for delivery"}
order-service         | SyntaxError: Unexpected token 'p', "{"item": parcel, "q"... is not valid JSON
order-service         |     at JSON.parse (<anonymous>)
order-service         |     at parse (/app/node_modules/body-parser/lib/types/json.js:92:19)
order-service         |     ...
notification-service  | {"level":"info","service":"notification-service","event":"notification_sent","recipient":"+233244000222","message":"Shipment SHP-002 delivered"}
tracking-service      | URIError: Failed to decode param '%E0%A4%A'
```

### 2. Filter logs to show only errors from a specific service

Bash (Linux, macOS, Git Bash on Windows):

```bash
docker compose logs order-service | grep -E '"level":"error"|[A-Za-z]*Error:'
```

PowerShell (Windows):

```powershell
docker compose logs order-service | Select-String -Pattern '"level":"error"|[A-Za-z]*Error:'
```

The pattern matches the first line of every error stack trace (`SyntaxError:`, `URIError:`, `TypeError:`, `PayloadTooLargeError:` …) and would also match JSON lines with `"level":"error"`. It never matches the normal `"level":"info"` lines. Replace `order-service` with any service name.

Example output, after sending malformed JSON bodies to `POST /orders`:

![Error log filter in PowerShell](docs/screenshots/10-error-logs.png)

To include the first lines of each stack trace, add context: `grep -E -A 3 '…'` (Bash) or `Select-String … -Context 0,3` (PowerShell):

```
order-service  | SyntaxError: Unexpected token 'p', "{"item": parcel, "q"... is not valid JSON
order-service  |     at JSON.parse (<anonymous>)
order-service  |     at parse (/app/node_modules/body-parser/lib/types/json.js:92:19)
order-service  |     at /app/node_modules/body-parser/lib/read.js:128:18
```

If a service has had no errors, the command prints nothing, which is the expected result for a healthy service.

**Alternative: filter by stream.** The `json-file` driver records which stream every line came from. `docker logs` (not `docker compose logs`, which merges the streams) can therefore show stderr only, meaning complete error stack traces and nothing else:

```bash
docker logs order-service 2>&1 >/dev/null
```

**To reproduce the errors above:**

```bash
curl -X POST -H "Content-Type: application/json" -d '{"item": parcel, "quantity": 1}' http://localhost:3001/orders   # 400, logs SyntaxError
curl "http://localhost:3002/track/%E0%A4%A"                                                       # 400, logs URIError
```
```powershell
curl.exe -s -X POST -H "Content-Type: application/json" -d '{\"item\": parcel}' http://localhost:3001/orders   # 400, logs SyntaxError
```

> Limitation: errors that Express handles without throwing (e.g. `400 item and quantity are required`, `404 Shipment not found`) are returned to the client but not logged by the services, so no log filter can show them. They are still visible as metrics (`http_requests_total{status="400"}`).

---

## Bonus — Alertmanager

**What was added.** Alertmanager receives every alert from Prometheus and decides who is told, when and how often. It is configured in [`app/alertmanager/alertmanager.yml`](app/alertmanager/alertmanager.yml).

| Route | Receiver | First notification | Reminder while firing |
|---|---|---|---|
| `severity="critical"` (`ServiceDown`) | `webhook-critical` → `http://alert-receiver:9095/critical` | after 30 s | every 15 min |
| `severity="warning"` (`HighErrorRate`, `ServiceNotScraping`) | `webhook-warning` → `http://alert-receiver:9095/warning` | after 5 min | every 1 h |

- **Grouping** by `alertname`, `severity`, `job` and `service`: each service gets its own notification, and a second failing service is never hidden inside the first one's group.
- **Inhibition:** while `ServiceDown` is firing for a service, warnings for the **same** service are muted. In a full outage both `ServiceDown` and `ServiceNotScraping` are true, and the on-call engineer needs one page, not two. Muted alerts remain visible.
- **`send_resolved: true`:** the team is also told when the problem is over.

**Delivery.** Both receivers post to `alert-receiver`, a small, dependency-free container ([`tools/alert-receiver/server.js`](app/tools/alert-receiver/server.js)) that writes one JSON line per alert. It has no host port and only receives from inside the network. To see notifications:
```bash
docker compose logs -f alert-receiver
```
For production, replace the two URLs in `alertmanager.yml` with real endpoints (a Slack incoming webhook, PagerDuty, OpsGenie…); nothing else changes.

During the outage test, Alertmanager shows `ServiceDown` routed to `webhook-critical`. `ServiceNotScraping` for the same service only appears when **Inhibited** is ticked:

![Alertmanager: ServiceNotScraping inhibited by ServiceDown](docs/screenshots/05-alertmanager-inhibited.png)

**Why this bonus.** For a last-mile delivery company, a down tracking service means drivers and customers are blind right now. That needs to reach a person within minutes, not wait on a dashboard. Alertmanager turns the three rules into actionable, de-duplicated notifications: urgent pages for outages, calmer grouped messages for degradations, and no duplicate pages for the same incident.

Check the routing without triggering anything (on Git Bash for Windows, run `export MSYS_NO_PATHCONV=1` first):
```bash
docker compose exec alertmanager amtool config routes test --config.file=/etc/alertmanager/alertmanager.yml severity=critical   # webhook-critical
docker compose exec alertmanager amtool config routes test --config.file=/etc/alertmanager/alertmanager.yml severity=warning    # webhook-warning
```

---

## Design Decisions and Known Limitations

**Decisions**
- **Service code untouched.** Everything that needed behaviour the services don't have, such as 5xx responses and a webhook endpoint, was built as a separate test tool instead of being added to the services.
- **The fault simulation is opt-in.** The error simulator and its scrape job exist only in `docker-compose.fault-sim.yml`. The normal stack never sees fake traffic, and Prometheus logs no errors for a missing target.
- **Error rate excludes `/metrics` and `/health`.** Prometheus scrapes and health probes are requests too. Without the exclusion they would dilute the error ratio, and a service failing every customer request could stay below 5%.
- **Fail-fast configuration.** Ports have defaults, but the Grafana password does not, and images are pinned versions rather than `:latest`.

**Known limitations**
- **Total Requests resets when a service restarts.** The counter lives in the service's memory, so after a restart (or while the service is down and has no current data) the panel shows `0`. The request-rate panel is unaffected, because `rate()` handles resets.
- **No P95 latency.** The services expose only a request counter, no duration histogram, so request latency percentiles can't be computed without changing the services. The dashboard shows `/health` response time from the Blackbox Exporter instead.
- **Requests rejected before routing aren't counted.** Requests that fail while the body is being parsed (malformed JSON) never reach the services' metrics middleware. They appear in the logs (see [Log Commands](#log-commands)) but not in `http_requests_total`.
- **Notifications stay local.** The receiver only logs; connecting real Slack or PagerDuty endpoints is a one-line change per receiver.
- **Container names are fixed** (`order-service`, `prometheus`, …), so only one copy of the stack can run on a host at a time.

---

## Repository Structure

```
dev-ops/WatchTower/
├── README.md
├── docs/screenshots/                    # images used in this README
└── app/
    ├── docker-compose.yml               # full stack: 3 services + monitoring
    ├── docker-compose.fault-sim.yml     # opt-in overlay: error simulator (HighErrorRate test)
    ├── .env.example                     # copy to .env (git-ignored)
    ├── order-service/                   # unchanged
    ├── tracking-service/                # unchanged
    ├── notification-service/            # unchanged
    ├── prometheus/
    │   ├── prometheus.yml               # scrape jobs, /health probes, rule file
    │   ├── alerts.yml                   # ServiceDown, HighErrorRate, ServiceNotScraping
    │   ├── tests/alerts_test.yml        # promtool unit tests (12 cases)
    │   └── fault-sim/error-simulator.yml  # scrape job used only by the overlay
    ├── blackbox/blackbox.yml            # http_health_200 probe module
    ├── alertmanager/alertmanager.yml    # routing, grouping, inhibition, receivers
    ├── grafana/
    │   ├── provisioning/datasources/prometheus.yml
    │   ├── provisioning/dashboards/dashboard.yml
    │   └── dashboards/reyla-overview.json
    └── tools/
        ├── error-simulator/server.js    # fake service with configurable HTTP 500 share
        └── alert-receiver/server.js     # local webhook endpoint for Alertmanager
```
