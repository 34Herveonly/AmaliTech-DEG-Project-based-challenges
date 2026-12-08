// =============================================================================
// alert-receiver — local webhook endpoint for Alertmanager (NOT a Reyla service)
//
// Alertmanager delivers notifications by HTTP POST to a webhook URL. Without a
// real endpoint (Slack, PagerDuty, ...) there is nothing to receive them, so
// this container stands in for one and writes every notification to its log:
//
//   docker compose logs -f alert-receiver
//
// Paths:
//   POST /critical  receiver "webhook-critical" (severity=critical)
//   POST /warning   receiver "webhook-warning"  (severity=warning, catch-all)
//   GET  /health    liveness check
//
// One log line per alert in each notification, for example:
//   {"time":"...","receiver":"webhook-critical","status":"firing",
//    "alertname":"ServiceDown","service":"order-service","severity":"critical",
//    "summary":"order-service is down: /health is failing", ...}
//
// To send real notifications, point the URLs in alertmanager/alertmanager.yml
// at your provider instead; this container can then be removed.
// =============================================================================

const http = require('http');

const PORT = 9095;
const MAX_BODY_BYTES = 1024 * 1024;
const RECEIVERS = { '/critical': 'webhook-critical', '/warning': 'webhook-warning' };

const log = (entry) => console.log(JSON.stringify({ time: new Date().toISOString(), ...entry }));

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200).end('ok');
    return;
  }

  const receiver = RECEIVERS[req.url];
  if (req.method !== 'POST' || !receiver) {
    res.writeHead(404).end();
    return;
  }

  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      res.writeHead(413).end();
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (err) {
      log({ level: 'error', receiver, msg: `invalid JSON payload: ${err.message}` });
      res.writeHead(400).end();
      return;
    }

    for (const alert of payload.alerts ?? []) {
      const labels = alert.labels ?? {};
      log({
        level: 'info',
        receiver,
        status: alert.status,
        alertname: labels.alertname,
        service: labels.service,
        severity: labels.severity,
        summary: alert.annotations?.summary,
        startsAt: alert.startsAt,
        endsAt: alert.status === 'resolved' ? alert.endsAt : undefined,
      });
    }
    res.writeHead(200).end();
  });
});

server.listen(PORT, () => log({
  level: 'info', service: 'alert-receiver',
  msg: `Listening for Alertmanager webhooks on :${PORT}/critical and :${PORT}/warning`,
}));

// Node ignores SIGTERM when it runs as PID 1; exit promptly on `docker stop`.
process.on('SIGTERM', () => server.close(() => process.exit(0)));
