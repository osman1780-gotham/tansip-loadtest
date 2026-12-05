'use strict';

const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');

const PORT = Number(process.env.PORT || 8080);

// Everything about the target is fixed here, server side. The page cannot change it.
const TARGET = 'https://tansip.vercel.app';
const PLAN_SECONDS = 60;
const MAX_VUS = 300;
const COOLDOWN_MS = 30 * 1000;
const SUMMARY_PATH = '/tmp/k6-summary.json';
const SCRIPT_PATH = '/app/load.js';

// Must match the stages in load.js
const SEGMENTS = [
  { from: 0, to: 60, label: '300 مستخدم وهمي شغالين', vus: 300 },
];

let run = null; // { startedAt, child, stopped, finishedAt, result, error }
let lastFinishAt = 0;

function now() {
  return Date.now();
}

function state() {
  const s = {
    target: TARGET,
    planSeconds: PLAN_SECONDS,
    maxVus: MAX_VUS,
    cooldownSeconds: Math.round(COOLDOWN_MS / 1000),
    status: 'idle',
    elapsed: 0,
    progress: 0,
    stage: '',
    liveVus: 0,
    result: null,
    error: null,
    cooldownLeft: 0,
  };

  if (run && run.finishedAt) {
    s.status = run.stopped ? 'stopped' : 'done';
    s.elapsed = Math.round((run.finishedAt - run.startedAt) / 1000);
    s.progress = 100;
    s.result = run.result || null;
    s.error = run.error || null;
  } else if (run) {
    const el = (now() - run.startedAt) / 1000;
    s.status = 'running';
    s.elapsed = Math.round(el * 10) / 10;
    s.progress = Math.min(99, Math.round((el / PLAN_SECONDS) * 100));
    const seg = SEGMENTS.find((x) => el >= x.from && el < x.to) || SEGMENTS[SEGMENTS.length - 1];
    s.stage = seg.label;
    s.liveVus = seg.vus;
  } else if (lastFinishAt && now() - lastFinishAt < COOLDOWN_MS) {
    s.status = 'cooldown';
    s.cooldownLeft = Math.ceil((COOLDOWN_MS - (now() - lastFinishAt)) / 1000);
  }

  return s;
}

function readSummary() {
  let raw;
  try {
    raw = fs.readFileSync(SUMMARY_PATH, 'utf8');
  } catch (e) {
    return null;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  const m = (data && data.metrics) || {};
  const num = (metric, key, dflt) => {
    const mm = m[metric];
    if (!mm || !mm.values) return dflt;
    const v = mm.values[key];
    return typeof v === 'number' && isFinite(v) ? v : dflt;
  };
  const requests = num('http_reqs', 'count', 0);
  const rps = num('http_reqs', 'rate', 0);
  const dur = m['http_req_duration'] && m['http_req_duration'].values ? m['http_req_duration'].values : {};
  const failed = num('http_req_failed', 'rate', 0);
  const checks = m.checks && m.checks.values ? m.checks.values : {};
  const codes = {};
  const groups = (data && data.root_group && data.root_group.checks) || [];
  for (const c of groups) {
    const match = String(c.name || '').match(/ (200|429|4xx|5xx|0)$/);
    if (match) codes[match[1]] = (codes[match[1]] || 0) + (c.passes || 0);
  }
  return {
    codes,
    requests: Math.round(requests),
    rps: Math.round(rps * 10) / 10,
    avgMs: Math.round((dur.avg || 0) * 10) / 10,
    p95Ms: Math.round((dur['p(95)'] || 0) * 10) / 10,
    maxMs: Math.round((dur.max || 0) * 10) / 10,
    failRate: Math.round(failed * 10000) / 100,
    vusMax: Math.round(num('vus_max', 'max', 0)),
    checkPass: checks.passes || 0,
    checkFail: checks.fails || 0,
  };
}

function startRun() {
  try {
    fs.unlinkSync(SUMMARY_PATH);
  } catch (e) {
    /* no stale summary */
  }

  const child = spawn('k6', ['run', '--quiet', '--no-usage-report', SCRIPT_PATH], {
    cwd: '/app',
    env: Object.assign({}, process.env, { K6_NO_USAGE_REPORT: 'true' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  run = { startedAt: now(), child, stopped: false, finishedAt: 0, result: null, error: null };

  let tail = '';
  const keep = (buf) => {
    tail = (tail + buf.toString()).slice(-4000);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);

  const finish = (code, signal) => {
    if (!run || run.child !== child) return;
    run.finishedAt = now();
    lastFinishAt = run.finishedAt;
    run.result = readSummary();
    if (!run.result) {
      run.error = 'k6 ended (' + (signal || 'code ' + code) + ') without a summary';
    }
    console.log('run finished', JSON.stringify({ code, signal, stopped: run.stopped, result: run.result }));
    if (tail) console.log('k6 tail:', tail.slice(-1500));
  };

  child.on('exit', finish);
  child.on('error', (err) => {
    if (!run || run.child !== child) return;
    run.finishedAt = now();
    lastFinishAt = run.finishedAt;
    run.error = 'could not start k6: ' + err.message;
    console.log('k6 spawn error', err.message);
  });

  // Hard stop at the plan length no matter what.
  setTimeout(() => {
    if (run && run.child === child && !run.finishedAt) {
      try {
        child.kill('SIGTERM');
      } catch (e) {
        /* already gone */
      }
    }
  }, (PLAN_SECONDS + 15) * 1000);
}

function stopRun() {
  if (!run || run.finishedAt) return false;
  run.stopped = true;
  try {
    run.child.kill('SIGTERM');
  } catch (e) {
    /* already gone */
  }
  return true;
}

const PAGE = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>اختبار تحمّل موقع tansip</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: radial-gradient(1200px 600px at 50% -10%, #1b2a4a 0%, #0b1020 55%, #070a14 100%);
    color: #eef2ff; font-family: "Segoe UI", Tahoma, "Noto Kufi Arabic", system-ui, sans-serif;
    padding: 24px;
  }
  .card {
    width: 100%; max-width: 720px; background: rgba(18, 24, 43, .86);
    border: 1px solid rgba(120, 150, 255, .18); border-radius: 22px;
    padding: 28px 26px 24px; box-shadow: 0 24px 60px rgba(0, 0, 0, .45);
  }
  h1 { font-size: 22px; margin: 0 0 6px; font-weight: 700; }
  .sub { margin: 0 0 22px; color: #9fb0d6; font-size: 14px; line-height: 1.7; }
  .sub code { color: #cfe0ff; background: rgba(90, 130, 255, .12); padding: 2px 6px; border-radius: 6px; direction: ltr; display: inline-block; }
  .big {
    width: 100%; border: 0; border-radius: 16px; padding: 18px 20px; font-size: 19px; font-weight: 700;
    cursor: pointer; color: #06101f; background: linear-gradient(180deg, #7ee0a5, #34c47a);
    transition: transform .08s ease, filter .15s ease; font-family: inherit;
  }
  .big:hover { filter: brightness(1.05); }
  .big:active { transform: translateY(1px); }
  .big[disabled] { cursor: not-allowed; background: #2a3350; color: #7d8bb0; }
  .stop {
    width: 100%; margin-top: 10px; border: 1px solid rgba(255, 120, 120, .5); border-radius: 14px;
    padding: 13px 18px; font-size: 15px; font-weight: 600; cursor: pointer; font-family: inherit;
    background: rgba(255, 90, 90, .12); color: #ffb4b4;
  }
  .stop[disabled] { opacity: .35; cursor: not-allowed; }
  .bar { height: 10px; border-radius: 99px; background: rgba(120, 150, 255, .14); overflow: hidden; margin: 20px 0 8px; }
  .bar > i { display: block; height: 100%; width: 0%; border-radius: 99px; background: linear-gradient(90deg, #4f8dff, #7ee0a5); transition: width .6s ease; }
  .row { display: flex; justify-content: space-between; font-size: 13px; color: #9fb0d6; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-top: 20px; }
  .cell { background: rgba(10, 16, 32, .7); border: 1px solid rgba(120, 150, 255, .14); border-radius: 14px; padding: 14px; }
  .cell .k { font-size: 12px; color: #8fa0c8; margin-bottom: 8px; }
  .cell .v { font-size: 22px; font-weight: 700; direction: ltr; text-align: right; }
  .cell .v small { font-size: 12px; color: #8fa0c8; font-weight: 400; }
  .note { margin-top: 18px; font-size: 12.5px; color: #8293b8; line-height: 1.8; }
  .hide { display: none; }
  .err { margin-top: 14px; color: #ffb4b4; font-size: 13px; }
  .codes { margin-top: 14px; font-size: 13px; color: #a9b8dc; direction: rtl; }
</style>
</head>
<body>
<main class="card">
  <h1>اختبار تحمّل موقع tansip</h1>
  <p class="sub">دوس الزرار، والاختبار يشتغل من السيرفر على <code>tansip.vercel.app</code> بس: قراءة صفحة الرئيسية وإحصائيات الموقع، من غير أي تسجيل أو ربط أجهزة. المدة 60 ثانية، والحمل 300 مستخدم وهمي على طول.</p>

  <button id="go" class="big">ابدأ الاختبار</button>
  <button id="stop" class="stop" disabled>وقّف الاختبار</button>

  <div class="bar"><i id="fill"></i></div>
  <div class="row"><span id="stage">جاهز</span><span id="pct">0%</span></div>

  <div id="grid" class="grid hide">
    <div class="cell"><div class="k">متوسط الطلبات في الثانية</div><div class="v" id="rps">-</div></div>
    <div class="cell"><div class="k">متوسط زمن الرد</div><div class="v" id="avg">-</div></div>
    <div class="cell"><div class="k">زمن الرد p95</div><div class="v" id="p95">-</div></div>
    <div class="cell"><div class="k">نسبة الطلبات الفاشلة</div><div class="v" id="fail">-</div></div>
    <div class="cell"><div class="k">إجمالي الطلبات</div><div class="v" id="reqs">-</div></div>
    <div class="cell"><div class="k">أعلى عدد مستخدمين وهميين</div><div class="v" id="vus">-</div></div>
  </div>

  <div id="codes" class="codes hide"></div>
  <div id="err" class="err hide"></div>
  <p class="note">الأرقام من أداة اختبار واحدة على سيرفر صغير، يعني قدرة توليد الحمل محدودة: لو الموقع استحمل، فده مؤشر كويس مش ضمان، ولو اتعب فده مش حكم نهائي على الموقع.</p>
</main>
<script>
  const go = document.getElementById('go');
  const stop = document.getElementById('stop');
  const fill = document.getElementById('fill');
  const stage = document.getElementById('stage');
  const pct = document.getElementById('pct');
  const grid = document.getElementById('grid');
  const err = document.getElementById('err');
  const el = (id) => document.getElementById(id);
  let polling = null;

  function show(d) {
    fill.style.width = (d.progress || 0) + '%';
    pct.textContent = (d.progress || 0) + '%';

    if (d.status === 'running') {
      stage.textContent = d.stage + ' · ' + d.elapsed + ' ث';
      go.disabled = true; go.textContent = 'الاختبار شغال...';
      stop.disabled = false;
    } else if (d.status === 'cooldown') {
      stage.textContent = 'استنى ' + d.cooldownLeft + ' ثانية قبل تشغيل تاني';
      go.disabled = true; go.textContent = 'استنى ' + d.cooldownLeft + ' ث';
      stop.disabled = true;
    } else if (d.status === 'done' || d.status === 'stopped') {
      stage.textContent = d.status === 'done' ? 'خلص الاختبار' : 'اتوقف الاختبار';
      go.disabled = false; go.textContent = 'ابدأ الاختبار تاني';
      stop.disabled = true;
    } else {
      stage.textContent = 'جاهز';
      go.disabled = false; go.textContent = 'ابدأ الاختبار';
      stop.disabled = true;
    }

    if (d.result) {
      grid.classList.remove('hide');
      el('rps').innerHTML = d.result.rps + ' <small>req/s</small>';
      el('avg').innerHTML = d.result.avgMs + ' <small>ms</small>';
      el('p95').innerHTML = d.result.p95Ms + ' <small>ms</small>';
      el('fail').innerHTML = d.result.failRate + ' <small>%</small>';
      el('reqs').textContent = d.result.requests.toLocaleString('en-US');
      el('vus').textContent = d.result.vusMax;
    }

    const codes = d.result && d.result.codes ? d.result.codes : null;
    if (codes && Object.keys(codes).length) {
      const parts = [];
      if (codes['200']) parts.push('رد 200: ' + codes['200'].toLocaleString('en-US'));
      if (codes['429']) parts.push('رفض 429: ' + codes['429'].toLocaleString('en-US'));
      if (codes['4xx']) parts.push('خطأ 4xx: ' + codes['4xx'].toLocaleString('en-US'));
      if (codes['5xx']) parts.push('خطأ 5xx: ' + codes['5xx'].toLocaleString('en-US'));
      if (codes['0']) parts.push('من غير رد: ' + codes['0'].toLocaleString('en-US'));
      el('codes').textContent = parts.join(' · ');
      el('codes').classList.remove('hide');
    }

    if (d.error) { err.textContent = d.error; err.classList.remove('hide'); }
    else { err.classList.add('hide'); }
  }

  async function tick() {
    try {
      const r = await fetch('/api/state', { cache: 'no-store' });
      const d = await r.json();
      show(d);
      if (d.status === 'running' || d.status === 'cooldown') {
        if (!polling) polling = setInterval(tick, 1000);
      } else if (polling) { clearInterval(polling); polling = null; }
    } catch (e) { /* keep trying */ }
  }

  go.addEventListener('click', async () => {
    go.disabled = true;
    err.classList.add('hide');
    try {
      const r = await fetch('/api/run', { method: 'POST' });
      const d = await r.json();
      if (!r.ok) { err.textContent = d.error || 'مش عارف أبدأ'; err.classList.remove('hide'); go.disabled = false; return; }
      show(d);
      if (!polling) polling = setInterval(tick, 1000);
    } catch (e) { go.disabled = false; }
  });

  stop.addEventListener('click', async () => {
    stop.disabled = true;
    try { await fetch('/api/stop', { method: 'POST' }); } catch (e) {}
    tick();
  });

  tick();
</script>
</body>
</html>`;

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;

    if (path === '/health') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('ok');
    }

    if (path === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(PAGE);
    }

    if (path === '/api/state' && req.method === 'GET') {
      return json(res, 200, state());
    }

    if (path === '/api/run' && req.method === 'POST') {
      if (run && !run.finishedAt) return json(res, 409, { error: 'فيه اختبار شغال دلوقتي', state: state() });
      if (lastFinishAt && now() - lastFinishAt < COOLDOWN_MS) {
        return json(res, 429, { error: 'استنى شوية قبل تشغيل اختبار جديد', state: state() });
      }
      startRun();
      return json(res, 200, state());
    }

    if (path === '/api/stop' && req.method === 'POST') {
      const stopped = stopRun();
      return json(res, 200, { stopped, state: state() });
    }

    json(res, 404, { error: 'not found' });
  } catch (e) {
    console.log('handler error', e && e.message);
    try {
      json(res, 500, { error: 'internal error' });
    } catch (e2) {
      /* headers already sent */
    }
  }
});

server.requestTimeout = 20000;
server.headersTimeout = 25000;

server.listen(PORT, '0.0.0.0', () => {
  console.log('load test page on port ' + PORT + ' targeting ' + TARGET);
});
