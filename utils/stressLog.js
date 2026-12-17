// Optional logs for load tests, switched on with STRESS_LOG=1 in .env (off by default).
// logs/access.log  — one line per request: time, client, method, path, status, size, response time
// logs/metrics.log — every 5 s: memory, CPU, event-loop delay, open connections, WebSocket clients
// Query strings are not written, so no user data or tokens get into the logs.
const fs = require('fs');
const path = require('path');
const { monitorEventLoopDelay } = require('perf_hooks');

const enabled = process.env.STRESS_LOG === '1';
const dir = path.join(__dirname, '..', 'logs');

function accessLog() {
  if (!enabled) return (req, res, next) => next();
  const morgan = require('morgan');
  fs.mkdirSync(dir, { recursive: true });
  morgan.token('path', (req) => (req.originalUrl || req.url).split('?')[0]);
  const stream = fs.createWriteStream(path.join(dir, 'access.log'), { flags: 'a' });
  return morgan(':date[iso] :remote-addr :method :path :status :res[content-length] :response-time', { stream });
}

function startMetrics(server, getWsClients = () => 0) {
  if (!enabled) return;
  fs.mkdirSync(dir, { recursive: true });
  const out = fs.createWriteStream(path.join(dir, 'metrics.log'), { flags: 'a' });
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  let cpu = process.cpuUsage();
  let at = process.hrtime.bigint();
  setInterval(() => {
    const now = process.hrtime.bigint();
    const used = process.cpuUsage(cpu);
    const ms = Number(now - at) / 1e6;
    cpu = process.cpuUsage(); at = now;
    const mem = process.memoryUsage();
    server.getConnections((err, conns) => {
      out.write(JSON.stringify({
        t: new Date().toISOString(),
        cpuPct: Math.round(((used.user + used.system) / 1000 / ms) * 100),
        rssMB: Math.round(mem.rss / 1048576),
        heapMB: Math.round(mem.heapUsed / 1048576),
        loopP99ms: Math.round(loop.percentile(99) / 1e6),
        loopMaxMs: Math.round(loop.max / 1e6),
        conns: err ? null : conns,
        ws: getWsClients(),
      }) + '\n');
      loop.reset();
    });
  }, 5000).unref();
  console.log('[stress-log] writing logs/access.log and logs/metrics.log');
}

module.exports = { accessLog, startMetrics };
