// =============================================================================
// error-simulator — test tool for the HighErrorRate alert (NOT a Reyla service)
//
// The three Reyla services have no request path that returns HTTP 5xx, and
// their code must not be changed. To prove HighErrorRate fires end-to-end,
// this tool pretends to be a service under load and exposes the same metric
// the real services expose:
//
//   http_requests_total{method="GET", route="/simulated", status="200"|"500"}
//
// Prometheus scrapes it like any other service (job "error-simulator"), so the
// real alert rule, Alertmanager routing and Grafana panel all react to it.
//
// Settings (environment variables):
//   SIM_REQUESTS_PER_SECOND  simulated requests per second   (default 10)
//   SIM_ERROR_RATIO          share of them that are HTTP 500 (default 0.2 = 20%)
//
// It is only started by the overlay docker-compose.fault-sim.yml:
//   docker compose -f docker-compose.yml -f docker-compose.fault-sim.yml up -d
// =============================================================================

const http = require('http');

const PORT = 9200;
const RPS = Number(process.env.SIM_REQUESTS_PER_SECOND ?? 10);
const ERROR_RATIO = Number(process.env.SIM_ERROR_RATIO ?? 0.2);

if (!(RPS > 0) || !(ERROR_RATIO >= 0 && ERROR_RATIO <= 1)) {
  console.error(JSON.stringify({ level: 'error', service: 'error-simulator',
    msg: 'SIM_REQUESTS_PER_SECOND must be > 0 and SIM_ERROR_RATIO between 0 and 1' }));
  process.exit(1);
}

// Both series exist from the start at 0. Prometheus' rate() only sees
// increases between two scrapes, so a counter that first appears with
// errors already counted would hide that first burst.
const counts = { 200: 0, 500: 0 };
let okDue = 0;
let errorsDue = 0;

const TICK_MS = 100;
setInterval(() => {
  const requests = RPS * (TICK_MS / 1000);
  errorsDue += requests * ERROR_RATIO;
  okDue += requests * (1 - ERROR_RATIO);
  const errors = Math.floor(errorsDue);
  const oks = Math.floor(okDue);
  counts[500] += errors;
  counts[200] += oks;
  errorsDue -= errors;
  okDue -= oks;
}, TICK_MS);

const server = http.createServer((req, res) => {
  if (req.url === '/metrics') {
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' });
    res.end([
      '# HELP http_requests_total Total HTTP requests (simulated)',
      '# TYPE http_requests_total counter',
      `http_requests_total{method="GET",route="/simulated",status="200"} ${counts[200]}`,
      `http_requests_total{method="GET",route="/simulated",status="500"} ${counts[500]}`,
      '',
    ].join('\n'));
    return;
  }
  res.writeHead(404).end();
});

server.listen(PORT, () => console.log(JSON.stringify({
  level: 'info', service: 'error-simulator',
  msg: `Simulating ${RPS} req/s with ${(ERROR_RATIO * 100).toFixed(1)}% HTTP 500 on :${PORT}/metrics`,
})));

// Node ignores SIGTERM when it runs as PID 1; exit promptly on `docker stop`.
process.on('SIGTERM', () => server.close(() => process.exit(0)));
