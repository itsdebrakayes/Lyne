/**
 * cluster.js — the API's entry point: WEB_CONCURRENCY copies of src/index.js
 * on one machine, sharing its port.
 *
 * One Node process uses one CPU however many the droplet has. Each worker here
 * is a whole API; the primary only forks them, replaces any that die, keeps
 * the rate limits' counts (so a limit means the same with four workers as with
 * one) and picks the one worker that runs the timed jobs, or every reminder
 * and sweep would run once per worker.
 *
 * WEB_CONCURRENCY unset or 1 runs src/index.js in this process, exactly as
 * before this file existed.
 */
const cluster = require('cluster');

const WORKERS = Math.max(1, Math.min(16, Number(process.env.WEB_CONCURRENCY) || 1));

if (WORKERS === 1 || !cluster.isPrimary) {
  require('./index');
} else {
  const { ClusterMemoryStorePrimary } = require('@express-rate-limit/cluster-memory-store');
  new ClusterMemoryStorePrimary().init();

  let jobsWorker = null;
  let stopping = false;
  const restarts = [];

  /* The jobs go to the first worker listening, and when it stops, to its replacement. */
  const fork = () => {
    const worker = cluster.fork();
    worker.once('listening', () => {
      if (!jobsWorker) {
        jobsWorker = worker;
        worker.send('lyne:run-jobs');
      }
    });
  };

  console.log(`[cluster] starting ${WORKERS} API workers`);
  for (let i = 0; i < WORKERS; i += 1) fork();

  cluster.on('exit', (worker, code, signal) => {
    if (jobsWorker === worker) jobsWorker = null;
    if (stopping) return;
    console.error(`[cluster] worker ${worker.process.pid} stopped (${signal || code}); starting another`);
    /* A worker that dies at boot would otherwise be restarted in a tight loop. */
    const now = Date.now();
    restarts.push(now);
    while (restarts.length && now - restarts[0] > 60_000) restarts.shift();
    setTimeout(fork, restarts.length > WORKERS * 3 ? 10_000 : 500);
  });

  const stop = (signal) => {
    stopping = true;
    for (const w of Object.values(cluster.workers || {})) w?.process.kill(signal);
    setTimeout(() => process.exit(0), 10_000).unref();
    cluster.on('exit', () => { if (!Object.keys(cluster.workers || {}).length) process.exit(0); });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}
