// ─── ClaudeClaw OS: Dashboard HTML + JS (8-tab SPA) ──────────────────────────
// JS served as /dashboard.js (same origin) to avoid inline script blocking.

export function getDashboardHTML(_token: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PiClawd</title>
<style>
:root {
  --bg: #0a0a0f; --card: #1a1a2e; --card2: #16213e; --border: #2a2d3a;
  --text: #e0e0e8; --dim: #6b7280; --accent: #6c8aff; --accent2: #818cf8;
  --green: #4ade80; --yellow: #facc15; --red: #f87171; --purple: #c084fc;
  --cyan: #22d3ee; --orange: #fb923c;
  --font: 'SF Mono','Cascadia Code','Consolas',monospace;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: var(--font); background: var(--bg); color: var(--text);
  font-size: 13px; line-height: 1.5; min-height: 100vh; }
a { color: var(--accent); text-decoration: none; }

/* ── Layout ── */
.app { display: flex; flex-direction: column; height: 100vh; }
.topbar { display: flex; align-items: center; gap: 12px; padding: 10px 16px;
  background: var(--card); border-bottom: 1px solid var(--border); flex-shrink: 0; }
.topbar h1 { font-size: 15px; color: var(--accent); white-space: nowrap; }
.topbar-right { display: flex; align-items: center; gap: 10px; margin-left: auto; }
.sse-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dim);
  animation: none; flex-shrink: 0; }
.sse-dot.live { background: var(--green); animation: pulse 2s infinite; }
.sse-label { font-size: 11px; color: var(--dim); }
.blur-btn, .refresh-btn { background: transparent; border: 1px solid var(--border);
  color: var(--dim); border-radius: 4px; padding: 3px 9px; cursor: pointer;
  font-size: 11px; font-family: var(--font); transition: color .15s, border-color .15s; }
.blur-btn:hover, .refresh-btn:hover { color: var(--text); border-color: var(--accent); }
.blur-btn.active { color: var(--accent); border-color: var(--accent); }

/* ── Tabs ── */
.tabs { display: flex; background: var(--card); border-bottom: 1px solid var(--border);
  overflow-x: auto; flex-shrink: 0; padding: 0 16px; gap: 0; }
.tab { padding: 10px 16px; cursor: pointer; font-size: 12px; color: var(--dim);
  white-space: nowrap; border-bottom: 2px solid transparent; transition: color .15s; }
.tab:hover { color: var(--text); }
.tab.active { color: var(--accent); border-bottom-color: var(--accent); }
.tab-content { flex: 1; overflow-y: auto; padding: 16px; display: none; }
.tab-content.active { display: block; }

/* ── Cards & grid ── */
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 14px; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 14px; }
.grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 14px; }
@media (max-width: 700px) { .grid-2, .grid-3 { grid-template-columns: 1fr; } }
.card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 14px; }
.card h2 { font-size: 11px; color: var(--dim); text-transform: uppercase;
  letter-spacing: 1px; margin-bottom: 10px; }
.card-wide { background: var(--card); border: 1px solid var(--border); border-radius: 8px;
  padding: 14px; margin-bottom: 14px; }
.card-wide h2 { font-size: 11px; color: var(--dim); text-transform: uppercase;
  letter-spacing: 1px; margin-bottom: 10px; }

/* ── Stat rows ── */
.stat { display: flex; justify-content: space-between; padding: 3px 0;
  border-bottom: 1px solid var(--border); }
.stat:last-child { border-bottom: none; }
.stat .lbl { color: var(--dim); }
.stat .val { font-weight: 600; }
.ok { color: var(--green); }
.warn { color: var(--yellow); }
.err { color: var(--red); }
.info { color: var(--cyan); }
.muted { color: var(--dim); }

/* ── Tables ── */
table { width: 100%; border-collapse: collapse; }
th, td { padding: 5px 8px; text-align: left; border-bottom: 1px solid var(--border); }
th { color: var(--dim); font-weight: 500; font-size: 11px; text-transform: uppercase; }
td { font-size: 12px; }
tr:last-child td { border-bottom: none; }
.td-mono { font-family: var(--font); }

/* ── Badges ── */
.badge { display: inline-block; padding: 1px 7px; border-radius: 4px; font-size: 11px; font-weight: 600; }
.badge-pending { background: #2563eb22; color: #60a5fa; }
.badge-running { background: #f59e0b22; color: #fbbf24; }
.badge-completed { background: #16a34a22; color: #4ade80; }
.badge-failed { background: #dc262622; color: #f87171; }
.badge-stuck { background: #a855f722; color: #c084fc; }
.badge-cancelled { background: #6b728022; color: #9ca3af; }
.badge-active { background: #16a34a22; color: #4ade80; }
.badge-inactive { background: #6b728022; color: #9ca3af; }
.badge-user { background: #2563eb22; color: #60a5fa; }
.badge-assistant { background: #7c3aed22; color: #a78bfa; }
.badge-system { background: #6b728022; color: #9ca3af; }

/* ── Status dot ── */
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
.dot-green { background: var(--green); }
.dot-red { background: var(--red); }
.dot-yellow { background: var(--yellow); }
.dot-dim { background: var(--dim); }

/* ── Importance bar ── */
.imp-bar { display: inline-block; height: 6px; border-radius: 3px; vertical-align: middle; }

/* ── Buttons ── */
.btn-sm { padding: 5px 10px; border-radius: 4px; border: 1px solid #444; background: #1e293b;
  color: #e2e8f0; cursor: pointer; font-size: 12px; white-space: nowrap; }
.btn-sm:hover { background: #334155; }
.btn-sm.btn-ok { border-color: #166534; background: #052e16; color: #4ade80; }
.btn-sm.btn-ok:hover { background: #14532d; }
.btn-sm.btn-err { border-color: #991b1b; background: #2d0a0a; color: #f87171; }
.btn-sm.btn-err:hover { background: #450a0a; }
.btn-sm.btn-warn { border-color: #92400e; background: #1c0a00; color: #fbbf24; }
.btn-sm.btn-warn:hover { background: #3b1800; }
.btn-xs { padding: 2px 6px; border-radius: 3px; border: 1px solid #444; background: #1e293b;
  color: #e2e8f0; cursor: pointer; font-size: 11px; white-space: nowrap; }
.btn-xs:hover { background: #334155; }
.btn-xs.btn-ok { border-color: #166534; background: #052e16; color: #4ade80; }
.btn-xs.btn-err { border-color: #991b1b; background: #2d0a0a; color: #f87171; }
.btn-xs.btn-warn { border-color: #92400e; background: #1c0a00; color: #fbbf24; }

/* ── Search / input ── */
.search-row { display: flex; gap: 8px; margin-bottom: 10px; }
.search { flex: 1; padding: 6px 10px; background: var(--bg); border: 1px solid var(--border);
  border-radius: 6px; color: var(--text); font-family: var(--font); font-size: 12px; outline: none; }
.search:focus { border-color: var(--accent); }
.filter-sel { padding: 6px 8px; background: var(--bg); border: 1px solid var(--border);
  border-radius: 6px; color: var(--text); font-size: 12px; outline: none; }
.filter-sel:focus { border-color: var(--accent); }

/* ── Conversation ── */
.msg { padding: 6px 0; border-bottom: 1px solid var(--border); display: grid;
  grid-template-columns: 90px 80px 1fr; gap: 8px; align-items: start; }
.msg:last-child { border-bottom: none; }
.msg-time { color: var(--dim); font-size: 11px; white-space: nowrap; padding-top: 1px; }
.msg-content { font-size: 12px; line-height: 1.5; word-break: break-word; }
.blurred .msg-content, .blurred .val, .blurred .imp-content { filter: blur(5px); }

/* ── Hive mind feed ── */
.hive-entry { padding: 5px 0; border-bottom: 1px solid var(--border); display: flex; gap: 10px; align-items: flex-start; }
.hive-entry:last-child { border-bottom: none; }
.hive-agent { color: var(--accent); font-weight: 600; font-size: 11px; min-width: 80px; }
.hive-action { color: var(--yellow); font-size: 11px; min-width: 60px; }
.hive-summary { font-size: 12px; color: var(--text); flex: 1; }
.hive-time { color: var(--dim); font-size: 11px; white-space: nowrap; }

/* ── Agent cards ── */
.agent-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; margin-bottom: 14px; }
.agent-card { background: var(--card2); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
.agent-card-title { font-weight: 600; font-size: 13px; margin-bottom: 4px; display: flex; align-items: center; gap: 6px; }
.agent-card-meta { color: var(--dim); font-size: 11px; margin-bottom: 8px; }

/* ── Charts ── */
.chart-wrap { position: relative; height: 180px; margin-bottom: 14px; }

/* ── Loading / empty ── */
.loading { color: var(--dim); font-size: 12px; }
.empty { color: var(--dim); font-size: 12px; padding: 10px 0; }

/* ── Animations ── */
@keyframes pulse { 0%,100%{opacity:1}50%{opacity:.3} }
</style>
</head>
<body>
<div class="app" id="app">

<!-- Top bar -->
<div class="topbar">
  <h1>&#9670; PiClawd</h1>
  <div class="topbar-right">
    <span class="sse-dot" id="sse-dot"></span>
    <span class="sse-label" id="sse-label">connecting...</span>
    <button class="blur-btn" id="blur-btn" onclick="toggleBlur()" title="Privacy blur">Blur</button>
    <button class="refresh-btn" onclick="refreshActive()">Refresh</button>
  </div>
</div>

<!-- Tab nav -->
<div class="tabs">
  <div class="tab active" onclick="switchTab('overview')">Overview</div>
  <div class="tab" onclick="switchTab('conversation')">Conversation</div>
  <div class="tab" onclick="switchTab('memory')">Memory</div>
  <div class="tab" onclick="switchTab('tokens')">Tokens</div>
  <div class="tab" onclick="switchTab('audit')">Audit</div>
  <div class="tab" onclick="switchTab('agents')">Agents</div>
  <div class="tab" onclick="switchTab('tasks')">Tasks</div>
  <div class="tab" onclick="switchTab('hive')">Hive Mind</div>
</div>

<!-- ══════════════════════════════════════════════════════════ TAB: Overview -->
<div class="tab-content active" id="tab-overview">
  <div class="grid">
    <div class="card">
      <h2>System</h2>
      <div id="sys-stats"><span class="loading">Loading...</span></div>
    </div>
    <div class="card">
      <h2>Budget</h2>
      <div id="bud-stats"><span class="loading">Loading...</span></div>
    </div>
    <div class="card">
      <h2>Memory</h2>
      <div id="mem-stats"><span class="loading">Loading...</span></div>
    </div>
    <div class="card">
      <h2>Security</h2>
      <div id="sec-stats"><span class="loading">Loading...</span></div>
    </div>
    <div class="card">
      <h2>Ollama</h2>
      <div id="ollama-stats"><span class="loading">Loading...</span></div>
    </div>
  </div>
  <div class="card-wide">
    <h2>7-Day Token Usage</h2>
    <div class="chart-wrap"><canvas id="overview-chart"></canvas></div>
  </div>
</div>

<!-- ══════════════════════════════════════════════════════ TAB: Conversation -->
<div class="tab-content" id="tab-conversation">
  <div class="card-wide">
    <div class="search-row">
      <select class="filter-sel" id="conv-agent-filter" onchange="loadConversation()">
        <option value="">All agents</option>
      </select>
      <input class="search" id="conv-search" placeholder="Filter messages..." oninput="filterConversation()">
    </div>
    <div id="conv-messages"><span class="loading">Loading...</span></div>
  </div>
</div>

<!-- ═══════════════════════════════════════════════════════════ TAB: Memory -->
<div class="tab-content" id="tab-memory">
  <div class="search-row" style="margin-bottom:14px">
    <input class="search" id="mem-search" placeholder="Search memories..." oninput="debouncedMemSearch()">
    <select class="filter-sel" id="mem-sort" onchange="loadMemoryTimeline()">
      <option value="recent">Recent</option>
      <option value="importance">Importance</option>
      <option value="salience">Salience</option>
    </select>
  </div>
  <div class="card-wide">
    <div id="mem-timeline"><span class="loading">Loading...</span></div>
  </div>
</div>

<!-- ═══════════════════════════════════════════════════════════ TAB: Tokens -->
<div class="tab-content" id="tab-tokens">
  <div class="grid-2">
    <div class="card">
      <h2>7-Day Token Usage</h2>
      <div class="chart-wrap"><canvas id="token-line-chart"></canvas></div>
    </div>
    <div class="card">
      <h2>This Month by Model</h2>
      <div class="chart-wrap"><canvas id="token-bar-chart"></canvas></div>
    </div>
  </div>
  <div class="card-wide">
    <h2>Per-Model Breakdown (This Month)</h2>
    <div id="token-model-table"><span class="loading">Loading...</span></div>
  </div>
</div>

<!-- ═══════════════════════════════════════════════════════════ TAB: Audit -->
<div class="tab-content" id="tab-audit">
  <div class="search-row" style="margin-bottom:14px">
    <input class="search" id="audit-search" placeholder="Filter by action or user..." oninput="filterAudit()">
    <select class="filter-sel" id="audit-action-filter" onchange="filterAudit()">
      <option value="">All actions</option>
      <option value="auth_success">auth_success</option>
      <option value="auth_failure">auth_failure</option>
      <option value="pin_lock">pin_lock</option>
      <option value="kill_phrase_triggered">kill_phrase</option>
      <option value="exfiltration_blocked">exfil_blocked</option>
    </select>
  </div>
  <div class="card-wide">
    <div id="audit-entries"><span class="loading">Loading...</span></div>
  </div>
</div>

<!-- ═══════════════════════════════════════════════════════════ TAB: Agents -->
<div class="tab-content" id="tab-agents">
  <div id="agent-cards"><span class="loading">Loading...</span></div>
  <div class="card-wide">
    <h2>Agent Message History</h2>
    <div id="agent-history-table"><span class="loading">Select an agent above to view history</span></div>
  </div>
</div>

<!-- ═══════════════════════════════════════════════════════════ TAB: Tasks -->
<div class="tab-content" id="tab-tasks">
  <div class="card-wide">
    <h2>Mission Queue</h2>
    <div class="search-row" style="gap:8px;align-items:center;flex-wrap:wrap">
      <select class="filter-sel" id="task-status-filter" onchange="loadTasks()">
        <option value="">All</option>
        <option value="pending">Pending</option>
        <option value="running">Running</option>
        <option value="completed">Completed</option>
        <option value="failed">Failed</option>
        <option value="stuck">Stuck</option>
      </select>
      <button class="btn-sm" onclick="toggleNewTaskForm()" id="new-task-btn">+ New Task</button>
    </div>
    <!-- New task form (hidden by default) -->
    <div id="new-task-form" style="display:none;padding:12px 0;border-bottom:1px solid #333;margin-bottom:12px">
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end">
        <div style="flex:2;min-width:160px">
          <label style="font-size:11px;color:#888;display:block;margin-bottom:4px">Title *</label>
          <input id="nt-title" type="text" placeholder="Task title" style="width:100%;background:#1a1a2e;border:1px solid #444;color:#e2e8f0;padding:6px 8px;border-radius:4px;font-size:13px">
        </div>
        <div style="flex:3;min-width:180px">
          <label style="font-size:11px;color:#888;display:block;margin-bottom:4px">Description</label>
          <input id="nt-desc" type="text" placeholder="Optional description" style="width:100%;background:#1a1a2e;border:1px solid #444;color:#e2e8f0;padding:6px 8px;border-radius:4px;font-size:13px">
        </div>
        <div style="min-width:100px">
          <label style="font-size:11px;color:#888;display:block;margin-bottom:4px">Priority</label>
          <select id="nt-priority" style="background:#1a1a2e;border:1px solid #444;color:#e2e8f0;padding:6px 8px;border-radius:4px;font-size:13px">
            <option value="normal">Normal</option>
            <option value="high">High</option>
            <option value="critical">Critical</option>
            <option value="low">Low</option>
          </select>
        </div>
        <div style="min-width:100px">
          <label style="font-size:11px;color:#888;display:block;margin-bottom:4px">Assign to</label>
          <input id="nt-assignee" type="text" placeholder="local / thinkstation" style="width:100%;background:#1a1a2e;border:1px solid #444;color:#e2e8f0;padding:6px 8px;border-radius:4px;font-size:13px">
        </div>
        <button class="btn-sm" onclick="submitNewTask()" style="height:32px">Create</button>
        <button class="btn-sm" onclick="toggleNewTaskForm()" style="height:32px;background:#333">Cancel</button>
      </div>
      <div id="nt-error" style="color:#f87171;font-size:12px;margin-top:6px;display:none"></div>
    </div>
    <div id="task-list"><span class="loading">Loading...</span></div>
    <!-- Task detail panel (shown when a row is clicked) -->
    <div id="task-detail" style="display:none;margin-top:16px;padding:12px;background:#0f172a;border-radius:6px;border:1px solid #333">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <strong id="td-title" style="font-size:14px"></strong>
        <button class="btn-sm" onclick="closeTaskDetail()" style="background:#333">Close</button>
      </div>
      <div id="td-meta" style="font-size:12px;color:#888;margin-bottom:10px"></div>
      <div id="td-desc" style="font-size:13px;margin-bottom:10px;white-space:pre-wrap"></div>
      <div id="td-result" style="font-size:12px;margin-bottom:10px;white-space:pre-wrap;color:#86efac"></div>
      <div id="td-error" style="font-size:12px;margin-bottom:10px;white-space:pre-wrap;color:#f87171"></div>
      <div id="td-actions" style="display:flex;gap:6px;flex-wrap:wrap"></div>
    </div>
  </div>
  <div class="card-wide">
    <h2>Scheduled Jobs (Cron)</h2>
    <div id="cron-list"><span class="loading">Loading...</span></div>
  </div>
</div>

<!-- ═══════════════════════════════════════════════════════ TAB: Hive Mind -->
<div class="tab-content" id="tab-hive">
  <div class="card-wide">
    <h2>Cross-Agent Activity Feed</h2>
    <div id="hive-feed"><span class="loading">Loading...</span></div>
  </div>
</div>

</div><!-- .app -->

<noscript><div style="color:#f87171;padding:20px;font-family:monospace">JavaScript is disabled. Enable JS to use the dashboard.</div></noscript>
<script src="/dashboard.js"></script>
</body>
</html>`;
}

export function getDashboardJS(): string {
  return `
// ── Error catcher (shows errors in System card instead of silent failure) ──
window.onerror = function(msg, src, line) {
  var el = document.getElementById('sys-stats');
  if (el) el.innerHTML = '<span style="color:#f87171;font-size:11px">JS Error L' + line + ': ' + msg + '</span>';
  return false;
};

const TOKEN = new URLSearchParams(location.search).get('token') || '';
const BASE = location.origin;
const HDR = { 'Authorization': 'Bearer ' + TOKEN };

// ── State ──────────────────────────────────────────────────────────────────
let activeTab = 'overview';
let blurEnabled = false;
let overviewChart = null;
let tokenLineChart = null;
let tokenBarChart = null;
let allAuditEntries = [];
let allConvMessages = [];
let convSearchTimer = null;
let memSearchTimer = null;
let agentSelected = null;

// ── Chart.js lazy loader ──────────────────────────────────────────────────
let _chartJsReady = typeof Chart !== 'undefined';
let _chartJsLoading = null;
function loadChartJs() {
  if (_chartJsReady) return Promise.resolve();
  if (_chartJsLoading) return _chartJsLoading;
  _chartJsLoading = new Promise(function(resolve, reject) {
    var s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js';
    s.onload = function() { _chartJsReady = true; resolve(); };
    s.onerror = function() { reject(new Error('Chart.js CDN unavailable')); };
    document.head.appendChild(s);
  });
  return _chartJsLoading;
}

// ── API (8s timeout, auth via header) ─────────────────────────────────────
async function api(path) {
  const res = await fetch(BASE + path, { headers: HDR, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
  return res.json();
}

// ── Tab switching ──────────────────────────────────────────────────────────
function switchTab(name) {
  document.querySelectorAll('.tab').forEach(function(t, i) {
    var tabs = ['overview','conversation','memory','tokens','audit','agents','tasks','hive'];
    t.classList.toggle('active', tabs[i] === name);
  });
  document.querySelectorAll('.tab-content').forEach(function(c) { c.classList.remove('active'); });
  document.getElementById('tab-' + name).classList.add('active');
  activeTab = name;
  refreshActive();
}

function refreshActive() {
  var loaders = {
    overview: loadOverview,
    conversation: loadConversation,
    memory: loadMemoryTimeline,
    tokens: loadTokens,
    audit: loadAudit,
    agents: loadAgents,
    tasks: loadTasks,
    hive: loadHive,
  };
  (loaders[activeTab] || function() {})();
}

// ── Privacy blur ──────────────────────────────────────────────────────────
function toggleBlur() {
  blurEnabled = !blurEnabled;
  document.getElementById('app').classList.toggle('blurred', blurEnabled);
  var btn = document.getElementById('blur-btn');
  btn.classList.toggle('active', blurEnabled);
  btn.textContent = blurEnabled ? 'Unblur' : 'Blur';
}

// ── Helpers ────────────────────────────────────────────────────────────────
function esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function stat(label, value, cls) {
  return '<div class="stat"><span class="lbl">' + esc(label) + '</span>' +
    '<span class="val' + (cls ? ' ' + cls : '') + '">' + esc(String(value)) + '</span></div>';
}

function badge(status) {
  return '<span class="badge badge-' + esc(status) + '">' + esc(status.toUpperCase()) + '</span>';
}

function impBar(val) {
  var pct = Math.round((val || 0) * 100);
  var color = val >= 0.7 ? '#4ade80' : val >= 0.4 ? '#facc15' : '#f87171';
  return '<span class="imp-bar" style="width:' + pct + 'px;background:' + color + '" title="' + pct + '%"></span>';
}

function timeFmt(iso) {
  if (!iso) return '-';
  return iso.slice(0, 16).replace('T', ' ');
}

function empty(text) {
  return '<div class="empty">' + esc(text || 'No data') + '</div>';
}

// ── Overview ───────────────────────────────────────────────────────────────
async function loadOverview() {
  await Promise.all([loadSystem(), loadBudget(), loadMemoryStats(), loadSecurityStats(), loadOverviewChart(), loadOllamaStats()]);
}

async function loadOllamaStats() {
  try {
    var d = await api('/api/dashboard/ollama');
    var modelList = d.models && d.models.length ? d.models.join(', ') : '—';
    var statusCls = d.reachable ? 'ok' : 'err';
    var statusTxt = d.reachable ? 'Online' : 'Offline';
    var pullLine = '';
    if (d.pullingModel) {
      var pct = d.pullProgress !== null ? d.pullProgress + '%' : '…';
      pullLine = stat('Pulling', d.pullingModel + ' ' + pct, 'warn');
    }
    document.getElementById('ollama-stats').innerHTML =
      stat('Status', statusTxt, statusCls) +
      stat('Models', modelList) +
      pullLine +
      stat('Checked', d.checkedAt ? d.checkedAt.slice(11,19) : '—') +
      (d.error ? stat('Error', d.error.slice(0,40), 'err') : '');
  } catch(e) { document.getElementById('ollama-stats').innerHTML = empty('Error: ' + e.message); }
}

async function loadSystem() {
  try {
    var d = await api('/api/dashboard/system');
    document.getElementById('sys-stats').innerHTML =
      stat('Uptime', d.uptime) +
      stat('Memory', d.memoryUsage) +
      stat('Heap', d.heapUsed) +
      stat('Node', d.nodeVersion) +
      stat('PID', d.pid) +
      stat('Queue', d.queueDepth) +
      stat('Gemini', d.geminiActive ? 'Active' : 'Off', d.geminiActive ? 'ok' : 'muted') +
      stat('Locked', d.locked ? 'YES' : 'No', d.locked ? 'err' : 'ok');
  } catch(e) { document.getElementById('sys-stats').innerHTML = empty('Error: ' + e.message); }
}

async function loadBudget() {
  try {
    var d = await api('/api/dashboard/budget');
    var cls = d.level === 'ok' ? 'ok' : d.level === 'exceeded' ? 'err' : 'warn';
    document.getElementById('bud-stats').innerHTML =
      stat('Today', '$' + (d.dailySpend||0).toFixed(4)) +
      stat('Limit', '$' + (d.dailyLimit||0).toFixed(2)) +
      stat('Remaining', '$' + (d.remaining||0).toFixed(4), cls) +
      stat('Requests', d.requests||0) +
      stat('Status', (d.level||'ok').toUpperCase(), cls);
  } catch(e) { document.getElementById('bud-stats').innerHTML = empty('Error: ' + e.message); }
}

async function loadMemoryStats() {
  try {
    var d = await api('/api/dashboard/memory');
    document.getElementById('mem-stats').innerHTML =
      stat('Total', d.totalCount||0) +
      stat('Pinned', d.pinnedCount||0) +
      stat('Avg Importance', (d.avgImportance||0).toFixed(2)) +
      Object.entries(d.embeddingModels||{}).map(function(e) { return stat('Model: '+e[0], e[1]); }).join('');
  } catch(e) { document.getElementById('mem-stats').innerHTML = empty('Error: ' + e.message); }
}

async function loadSecurityStats() {
  try {
    var d = await api('/api/dashboard/security');
    document.getElementById('sec-stats').innerHTML =
      stat('Audit Entries', d.total||0) +
      stat('Last 24h', d.last24h||0) +
      stat('Last Failed', d.lastFailedAuth||'None', d.lastFailedAuth ? 'warn' : 'ok') +
      Object.entries(d.byAction||{}).slice(0,4).map(function(e) { return stat(e[0], e[1]); }).join('');
  } catch(e) { document.getElementById('sec-stats').innerHTML = empty('Error: ' + e.message); }
}

async function loadOverviewChart() {
  try {
    var d = await api('/api/dashboard/tokens');
    try { await loadChartJs(); } catch { return; }
    var labels = d.days.map(function(x) { return x.date.slice(5); });
    var data = d.days.map(function(x) { return x.tokens; });
    var ctx = document.getElementById('overview-chart').getContext('2d');
    if (overviewChart) overviewChart.destroy();
    overviewChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [{
          label: 'Tokens',
          data: data,
          borderColor: '#6c8aff',
          backgroundColor: 'rgba(108,138,255,0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 3,
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: '#6b7280', font: { size: 11 } }, grid: { color: '#2a2d3a' } },
          y: { ticks: { color: '#6b7280', font: { size: 11 } }, grid: { color: '#2a2d3a' }, beginAtZero: true }
        }
      }
    });
  } catch(e) {}
}

// ── Conversation ──────────────────────────────────────────────────────────
async function loadConversation() {
  try {
    var agentId = document.getElementById('conv-agent-filter').value;
    var path = '/api/dashboard/conversation' + (agentId ? '?agent=' + encodeURIComponent(agentId) + '&limit=100' : '?limit=100');
    var d = await api(path);
    allConvMessages = d.messages || [];
    if (document.getElementById('conv-agent-filter').options.length === 1) {
      var agents = Array.from(new Set(allConvMessages.map(function(m) { return m.agentId; }).filter(Boolean)));
      agents.forEach(function(id) {
        var opt = document.createElement('option');
        opt.value = id; opt.textContent = id;
        document.getElementById('conv-agent-filter').appendChild(opt);
      });
    }
    renderConversation(allConvMessages);
  } catch(e) { document.getElementById('conv-messages').innerHTML = empty('Error loading messages'); }
}

function renderConversation(messages) {
  if (!messages.length) { document.getElementById('conv-messages').innerHTML = empty('No messages'); return; }
  var html = '';
  messages.forEach(function(m) {
    html += '<div class="msg">' +
      '<span class="msg-time">' + esc(timeFmt(m.timestamp)) + '</span>' +
      badge(m.role||'user') +
      '<span class="msg-content imp-content">' + esc((m.content||'').slice(0,200)) + '</span></div>';
  });
  document.getElementById('conv-messages').innerHTML = html;
}

function filterConversation() {
  clearTimeout(convSearchTimer);
  convSearchTimer = setTimeout(function() {
    var q = (document.getElementById('conv-search').value||'').toLowerCase();
    if (!q) { renderConversation(allConvMessages); return; }
    renderConversation(allConvMessages.filter(function(m) { return (m.content||'').toLowerCase().includes(q); }));
  }, 200);
}

// ── Memory ────────────────────────────────────────────────────────────────
function debouncedMemSearch() {
  clearTimeout(memSearchTimer);
  memSearchTimer = setTimeout(loadMemoryTimeline, 300);
}

async function loadMemoryTimeline() {
  try {
    var q = (document.getElementById('mem-search').value||'').trim();
    var sort = (document.getElementById('mem-sort').value||'recent');
    var d;
    if (q.length >= 2) {
      d = await api('/api/dashboard/memory/search?q=' + encodeURIComponent(q));
      renderMemory(d.results||[], true);
    } else {
      d = await api('/api/dashboard/memory/timeline');
      var mems = d.memories||[];
      if (sort === 'importance') mems = mems.slice().sort(function(a,b) { return (b.importance||0)-(a.importance||0); });
      else if (sort === 'salience') mems = mems.slice().sort(function(a,b) { return (b.salience||0)-(a.salience||0); });
      renderMemory(mems, false);
    }
  } catch(e) { document.getElementById('mem-timeline').innerHTML = empty('Error'); }
}

function renderMemory(mems, isSearch) {
  if (!mems.length) { document.getElementById('mem-timeline').innerHTML = empty('No memories'); return; }
  var html = '<table><tr><th>Time</th><th>Content</th><th>Imp</th><th>Sal</th><th>Pinned</th><th>Source</th></tr>';
  mems.forEach(function(m) {
    html += '<tr>' +
      '<td class="td-mono" style="white-space:nowrap">' + esc(timeFmt(m.createdAt)) + '</td>' +
      '<td class="imp-content">' + esc((m.content||'').slice(0,80)) + '</td>' +
      '<td style="white-space:nowrap">' + impBar(m.importance) + ' ' + esc((m.importance!=null?m.importance.toFixed(2):'-')) + '</td>' +
      '<td>' + esc(m.salience!=null?m.salience.toFixed(1):'-') + '</td>' +
      '<td>' + (m.pinned ? '<span class="ok">&#9679;</span>' : '<span class="muted">&#9675;</span>') + '</td>' +
      '<td class="muted">' + esc(m.source||'-') + '</td></tr>';
  });
  html += '</table>';
  document.getElementById('mem-timeline').innerHTML = html;
}

// ── Tokens ────────────────────────────────────────────────────────────────
async function loadTokens() {
  try {
    var d = await api('/api/dashboard/tokens');
    try { await loadChartJs(); } catch {
      document.getElementById('token-model-table').innerHTML = empty('Chart.js unavailable (CDN blocked)');
      return;
    }

    var labels7 = d.days.map(function(x) { return x.date.slice(5); });
    var tokens7 = d.days.map(function(x) { return x.tokens; });
    var ctx1 = document.getElementById('token-line-chart').getContext('2d');
    if (tokenLineChart) tokenLineChart.destroy();
    tokenLineChart = new Chart(ctx1, {
      type: 'line',
      data: {
        labels: labels7,
        datasets: [{ label: 'Tokens', data: tokens7, borderColor: '#22d3ee',
          backgroundColor: 'rgba(34,211,238,0.1)', fill: true, tension: 0.3, pointRadius: 4 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: '#6b7280', font:{size:11} }, grid: { color: '#2a2d3a' } },
          y: { ticks: { color: '#6b7280', font:{size:11} }, grid: { color: '#2a2d3a' }, beginAtZero: true }
        }
      }
    });

    var models = Object.keys(d.byModel||{});
    var modelTokens = models.map(function(m) { return (d.byModel[m].totalTokens||0); });
    var colors = ['#6c8aff','#22d3ee','#4ade80','#facc15','#fb923c','#c084fc','#f87171'];
    var ctx2 = document.getElementById('token-bar-chart').getContext('2d');
    if (tokenBarChart) tokenBarChart.destroy();
    tokenBarChart = new Chart(ctx2, {
      type: 'bar',
      data: {
        labels: models.map(function(m) { return m.length > 18 ? m.slice(-18) : m; }),
        datasets: [{ label: 'Tokens', data: modelTokens,
          backgroundColor: models.map(function(_,i) { return colors[i%colors.length]+'99'; }),
          borderColor: models.map(function(_,i) { return colors[i%colors.length]; }),
          borderWidth: 1 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: '#6b7280', font:{size:10}, maxRotation: 30 }, grid: { color: '#2a2d3a' } },
          y: { ticks: { color: '#6b7280', font:{size:11} }, grid: { color: '#2a2d3a' }, beginAtZero: true }
        }
      }
    });

    if (!models.length) {
      document.getElementById('token-model-table').innerHTML = empty('No data this month');
    } else {
      var html = '<table><tr><th>Model</th><th>Requests</th><th>Input Tokens</th><th>Output Tokens</th><th>Cost</th></tr>';
      models.forEach(function(m) {
        var s = d.byModel[m];
        html += '<tr><td class="td-mono">' + esc(m) + '</td><td>' + esc(s.requests) + '</td>' +
          '<td>' + esc((s.inputTokens||0).toLocaleString()) + '</td>' +
          '<td>' + esc((s.outputTokens||0).toLocaleString()) + '</td>' +
          '<td class="ok">$' + esc((s.costUsd||0).toFixed(4)) + '</td></tr>';
      });
      html += '</table>';
      document.getElementById('token-model-table').innerHTML = html;
    }
  } catch(e) {
    document.getElementById('token-model-table').innerHTML = empty('Error: ' + e.message);
  }
}

// ── Audit ─────────────────────────────────────────────────────────────────
async function loadAudit() {
  try {
    var d = await api('/api/dashboard/audit?limit=100');
    allAuditEntries = d.entries||[];
    filterAudit();
  } catch(e) { document.getElementById('audit-entries').innerHTML = empty('Error'); }
}

function filterAudit() {
  var q = (document.getElementById('audit-search').value||'').toLowerCase();
  var action = document.getElementById('audit-action-filter').value;
  var entries = allAuditEntries;
  if (action) entries = entries.filter(function(e) { return (e.action||'').includes(action); });
  if (q) entries = entries.filter(function(e) { return (e.action+' '+(e.detail||'')+' '+(e.userId||'')).toLowerCase().includes(q); });
  renderAudit(entries);
}

function renderAudit(entries) {
  if (!entries.length) { document.getElementById('audit-entries').innerHTML = empty('No entries'); return; }
  var html = '<table><tr><th>Time</th><th>Action</th><th>User</th><th>Detail</th></tr>';
  entries.forEach(function(e) {
    var isBlock = (e.action||'').includes('block') || (e.action||'').includes('fail') || (e.action||'').includes('kill');
    html += '<tr' + (isBlock?' style="color:var(--red)"':'') + '>' +
      '<td class="td-mono" style="white-space:nowrap">' + esc(timeFmt(e.timestamp)) + '</td>' +
      '<td><strong>' + esc(e.action||'-') + '</strong></td>' +
      '<td class="muted">' + esc(e.userId||'-') + '</td>' +
      '<td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
      esc((e.detail||'').slice(0,120)) + '</td></tr>';
  });
  html += '</table>';
  document.getElementById('audit-entries').innerHTML = html;
}

// ── Agents ────────────────────────────────────────────────────────────────
async function loadAgents() {
  try {
    var d = await api('/api/dashboard/agents');
    var agents = d.agents||[];
    if (!agents.length) {
      document.getElementById('agent-cards').innerHTML = empty('No agents configured');
      return;
    }
    var html = '<div class="agent-grid">';
    agents.forEach(function(a) {
      var online = a.status === 'active';
      var dotCls = online ? 'dot-green' : 'dot-dim';
      html += '<div class="agent-card" onclick="selectAgent(' + JSON.stringify(a.id) + ')" style="cursor:pointer">' +
        '<div class="agent-card-title"><span class="dot ' + dotCls + '"></span>' + esc(a.name||a.id) + '</div>' +
        '<div class="agent-card-meta">' + esc(a.personality||'default') + ' &bull; ' + esc(a.model||'default') + '</div>' +
        stat('Status', a.status, online ? 'ok' : 'muted') +
        stat('Sessions', a.sessionCount||0) +
        stat('Messages', a.messageCount||0) +
        stat('Last Active', timeFmt(a.lastActivity)) +
        (a.tokenUsage ? stat('Requests', a.tokenUsage.requestCount||0) : '') +
        '</div>';
    });
    html += '</div>';
    document.getElementById('agent-cards').innerHTML = html;
  } catch(e) { document.getElementById('agent-cards').innerHTML = empty('Error loading agents'); }
}

async function selectAgent(id) {
  agentSelected = id;
  try {
    var d = await api('/api/dashboard/conversation?agent=' + encodeURIComponent(id) + '&limit=50');
    var messages = d.messages||[];
    if (!messages.length) {
      document.getElementById('agent-history-table').innerHTML = empty('No messages for ' + id);
      return;
    }
    var html = '<table><tr><th>Time</th><th>Role</th><th>Content</th></tr>';
    messages.forEach(function(m) {
      html += '<tr><td class="td-mono" style="white-space:nowrap">' + esc(timeFmt(m.timestamp)) + '</td>' +
        '<td>' + badge(m.role||'user') + '</td>' +
        '<td class="imp-content" style="max-width:500px">' + esc((m.content||'').slice(0,150)) + '</td></tr>';
    });
    html += '</table>';
    document.getElementById('agent-history-table').innerHTML = html;
  } catch(e) { document.getElementById('agent-history-table').innerHTML = empty('Error'); }
}

// ── Tasks ─────────────────────────────────────────────────────────────────
var taskCache = [];

// Event delegation — avoids inline onclick with quote-escaping issues
document.addEventListener('click', function(ev) {
  var btn = ev.target.closest ? ev.target.closest('[data-task-action]') : null;
  var row = ev.target.closest ? ev.target.closest('[data-task-id]') : null;
  if (btn && btn.dataset.taskAction) {
    ev.stopPropagation();
    taskAction(btn.dataset.taskAction, btn.dataset.taskId);
  } else if (row && row.tagName === 'TR' && row.dataset.taskId) {
    openTaskDetail(row.dataset.taskId);
  }
});

async function loadTasks() {
  try {
    var status = document.getElementById('task-status-filter').value;
    var path = '/api/dashboard/tasks' + (status ? '?status=' + status : '');
    var d = await api(path);
    var tasks = d.tasks||[];
    taskCache = tasks;
    if (!tasks.length) {
      document.getElementById('task-list').innerHTML = empty('No tasks');
    } else {
      var html = '<table><tr><th>Status</th><th>Pri</th><th>Title</th><th>Assignee</th><th>Created</th><th>Actions</th></tr>';
      tasks.forEach(function(t) {
        var id = esc(t.id);
        var actions = '';
        if (t.status === 'pending') {
          actions += '<button class="btn-xs" data-task-action="start" data-task-id="' + id + '">Start</button> ';
        }
        if (t.status === 'running' || t.status === 'pending') {
          actions += '<button class="btn-xs btn-ok" data-task-action="complete" data-task-id="' + id + '">Done</button> ';
          actions += '<button class="btn-xs btn-err" data-task-action="fail" data-task-id="' + id + '">Fail</button> ';
        }
        if (t.status !== 'completed' && t.status !== 'cancelled') {
          actions += '<button class="btn-xs btn-warn" data-task-action="cancel" data-task-id="' + id + '">Cancel</button>';
        }
        html += '<tr style="cursor:pointer" data-task-id="' + id + '">' +
          '<td>' + badge(t.status) + '</td>' +
          '<td class="muted">' + esc(t.priority||'-') + '</td>' +
          '<td>' + esc((t.title||'').slice(0,50)) + '</td>' +
          '<td class="muted">' + esc(t.assignee||'-') + '</td>' +
          '<td class="td-mono muted" style="white-space:nowrap">' + esc(timeFmt(t.createdAt)) + '</td>' +
          '<td>' + actions + '</td></tr>';
      });
      html += '</table>';
      document.getElementById('task-list').innerHTML = html;
    }
  } catch(e) { document.getElementById('task-list').innerHTML = empty('Error loading tasks'); }

  try {
    var cd = await api('/api/dashboard/cron');
    var jobs = cd.jobs||[];
    if (!jobs.length) {
      document.getElementById('cron-list').innerHTML = empty('No scheduled jobs');
    } else {
      var cronHtml = '<table><tr><th>Job</th><th>Schedule</th><th>Enabled</th><th>Runs</th><th>Last Run</th><th>Next Run</th></tr>';
      jobs.forEach(function(j) {
        cronHtml += '<tr>' +
          '<td><strong>' + esc(j.name) + '</strong>' + (j.description ? '<br><span class="muted" style="font-size:11px">' + esc(j.description) + '</span>' : '') + '</td>' +
          '<td class="td-mono">' + esc(j.schedule) + '</td>' +
          '<td>' + (j.enabled ? '<span class="ok">Yes</span>' : '<span class="muted">No</span>') + '</td>' +
          '<td class="muted">' + esc(j.runCount||0) + '</td>' +
          '<td class="td-mono muted">' + esc(timeFmt(j.lastRun)) + '</td>' +
          '<td class="td-mono info">' + esc(timeFmt(j.nextRun)) + '</td></tr>';
      });
      cronHtml += '</table>';
      document.getElementById('cron-list').innerHTML = cronHtml;
    }
  } catch(e) { document.getElementById('cron-list').innerHTML = empty('Error loading cron jobs'); }
}

function toggleNewTaskForm() {
  var form = document.getElementById('new-task-form');
  var btn = document.getElementById('new-task-btn');
  var visible = form.style.display !== 'none';
  form.style.display = visible ? 'none' : 'block';
  btn.textContent = visible ? '+ New Task' : '× New Task';
  if (!visible) document.getElementById('nt-title').focus();
}

async function submitNewTask() {
  var title = document.getElementById('nt-title').value.trim();
  var desc = document.getElementById('nt-desc').value.trim();
  var priority = document.getElementById('nt-priority').value;
  var assignee = document.getElementById('nt-assignee').value.trim();
  var errEl = document.getElementById('nt-error');
  errEl.style.display = 'none';
  if (!title) { errEl.textContent = 'Title is required'; errEl.style.display = 'block'; return; }
  try {
    var res = await fetch(BASE + '/api/dashboard/tasks', {
      method: 'POST',
      headers: Object.assign({'Content-Type':'application/json'}, HDR),
      body: JSON.stringify({ title: title, description: desc||undefined, priority: priority, assignee: assignee||undefined })
    });
    if (!res.ok) { var e = await res.json(); errEl.textContent = e.error||'Error'; errEl.style.display='block'; return; }
    document.getElementById('nt-title').value = '';
    document.getElementById('nt-desc').value = '';
    document.getElementById('nt-assignee').value = '';
    toggleNewTaskForm();
    loadTasks();
  } catch(e) { errEl.textContent = 'Network error'; errEl.style.display='block'; }
}

async function taskAction(action, id, ev) {
  if (ev) ev.stopPropagation();
  try {
    var res = await fetch(BASE + '/api/dashboard/tasks/' + action, {
      method: 'POST',
      headers: Object.assign({'Content-Type':'application/json'}, HDR),
      body: JSON.stringify({ id: id })
    });
    if (res.ok) { loadTasks(); closeTaskDetail(); }
  } catch(e) {}
}

function openTaskDetail(id) {
  var task = null;
  for (var i = 0; i < taskCache.length; i++) { if (taskCache[i].id === id) { task = taskCache[i]; break; } }
  if (!task) return;
  document.getElementById('td-title').textContent = task.title;
  document.getElementById('td-meta').textContent =
    'ID: ' + task.id + '  |  Status: ' + task.status + '  |  Priority: ' + task.priority +
    '  |  Assignee: ' + (task.assignee||'unassigned') +
    '  |  Created: ' + timeFmt(task.createdAt) +
    (task.startedAt ? '  |  Started: ' + timeFmt(task.startedAt) : '') +
    (task.completedAt ? '  |  Completed: ' + timeFmt(task.completedAt) : '');
  document.getElementById('td-desc').textContent = task.description || '';
  document.getElementById('td-result').textContent = task.result ? 'Result: ' + task.result : '';
  document.getElementById('td-error').textContent = task.error ? 'Error: ' + task.error : '';
  var tid = esc(task.id);
  var actions = '';
  if (task.status === 'pending') {
    actions += '<button class="btn-sm" data-task-action="start" data-task-id="' + tid + '">Start</button>';
  }
  if (task.status === 'running' || task.status === 'pending') {
    actions += '<button class="btn-sm btn-ok" data-task-action="complete" data-task-id="' + tid + '">Mark Complete</button>';
    actions += '<button class="btn-sm btn-err" data-task-action="fail" data-task-id="' + tid + '">Mark Failed</button>';
  }
  if (task.status !== 'completed' && task.status !== 'cancelled') {
    actions += '<button class="btn-sm btn-warn" data-task-action="cancel" data-task-id="' + tid + '">Cancel</button>';
  }
  document.getElementById('td-actions').innerHTML = actions;
  document.getElementById('task-detail').style.display = 'block';
  document.getElementById('task-detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closeTaskDetail() {
  document.getElementById('task-detail').style.display = 'none';
}

// ── Hive Mind ─────────────────────────────────────────────────────────────
async function loadHive() {
  try {
    var d = await api('/api/dashboard/hive?limit=80');
    var entries = d.entries||[];
    if (!entries.length) {
      document.getElementById('hive-feed').innerHTML = empty('No hive activity yet');
      return;
    }
    var html = '';
    entries.forEach(function(e) {
      html += '<div class="hive-entry">' +
        '<span class="hive-time">' + esc(timeFmt(e.createdAt)) + '</span>' +
        '<span class="hive-agent">' + esc(e.agentId) + '</span>' +
        '<span class="hive-action">' + esc(e.action) + '</span>' +
        '<span class="hive-summary imp-content">' + esc((e.summary||e.memoryId||'').slice(0,120)) + '</span>' +
        '</div>';
    });
    document.getElementById('hive-feed').innerHTML = html;
  } catch(e) { document.getElementById('hive-feed').innerHTML = empty('Error loading hive activity'); }
}

// ── SSE ────────────────────────────────────────────────────────────────────
function connectSSE() {
  var es = new EventSource(BASE + '/api/dashboard/events?token=' + encodeURIComponent(TOKEN));
  var dot = document.getElementById('sse-dot');
  var lbl = document.getElementById('sse-label');
  es.onopen = function() {
    dot.classList.add('live');
    lbl.textContent = 'live';
  };
  es.onmessage = function(ev) {
    try {
      var data = JSON.parse(ev.data);
      if (data.type === 'refresh') refreshActive();
      if (data.type === 'audit' && activeTab === 'audit') loadAudit();
      if (data.type === 'task' && activeTab === 'tasks') loadTasks();
      if (data.type === 'memory' && (activeTab === 'memory' || activeTab === 'overview')) { loadMemoryStats(); if(activeTab==='memory') loadMemoryTimeline(); }
      if (data.type === 'budget' && activeTab === 'overview') loadBudget();
      if (data.type === 'agent' && activeTab === 'agents') loadAgents();
      if (data.type === 'hive' && activeTab === 'hive') loadHive();
      if (data.type === 'ollama_health' && activeTab === 'overview') loadOllamaStats();
      if (data.type === 'message' && activeTab === 'conversation') loadConversation();
    } catch(_) {}
  };
  es.onerror = function() {
    dot.classList.remove('live');
    lbl.textContent = 'disconnected';
    es.close();
    setTimeout(connectSSE, 5000);
  };
}

// ── Init ───────────────────────────────────────────────────────────────────
loadOverview();
setTimeout(connectSSE, 2000);
setInterval(function() { if(activeTab==='overview') loadOverview(); }, 30000);
setInterval(function() { refreshActive(); }, 60000);
`;
}
