// ─── ClaudeClaw OS: Dashboard HTML ───────────────────────────────────────────
// Single-page dashboard UI served as inline HTML. No external assets.

export function getDashboardHTML(token: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenClawd Dashboard</title>
<style>
  :root { --bg: #0f1117; --card: #1a1d27; --border: #2a2d3a; --text: #e0e0e8;
    --dim: #8888a0; --accent: #6c8aff; --green: #4ade80; --yellow: #facc15;
    --red: #f87171; --font: 'SF Mono', 'Cascadia Code', 'Consolas', monospace; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: var(--font); background: var(--bg); color: var(--text);
    font-size: 13px; line-height: 1.5; padding: 16px; }
  h1 { font-size: 18px; margin-bottom: 16px; color: var(--accent); }
  h2 { font-size: 14px; margin-bottom: 8px; color: var(--dim); text-transform: uppercase;
    letter-spacing: 1px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
    gap: 12px; margin-bottom: 16px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 8px;
    padding: 14px; }
  .card h2 { margin-bottom: 10px; }
  .stat { display: flex; justify-content: space-between; padding: 3px 0;
    border-bottom: 1px solid var(--border); }
  .stat:last-child { border-bottom: none; }
  .stat .label { color: var(--dim); }
  .stat .value { font-weight: 600; }
  .ok { color: var(--green); }
  .warn { color: var(--yellow); }
  .err { color: var(--red); }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 5px 8px; text-align: left; border-bottom: 1px solid var(--border); }
  th { color: var(--dim); font-weight: 500; font-size: 11px; text-transform: uppercase; }
  td { font-size: 12px; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px;
    font-weight: 600; }
  .badge-pending { background: #2563eb22; color: #60a5fa; }
  .badge-running { background: #f59e0b22; color: #fbbf24; }
  .badge-completed { background: #16a34a22; color: #4ade80; }
  .badge-failed { background: #dc262622; color: #f87171; }
  .badge-stuck { background: #a855f722; color: #c084fc; }
  .search { width: 100%; padding: 6px 10px; background: var(--bg); border: 1px solid var(--border);
    border-radius: 6px; color: var(--text); font-family: var(--font); font-size: 12px;
    margin-bottom: 8px; outline: none; }
  .search:focus { border-color: var(--accent); }
  .log-entry { padding: 3px 0; border-bottom: 1px solid var(--border); font-size: 12px; }
  .log-time { color: var(--dim); margin-right: 8px; }
  .log-action { font-weight: 600; margin-right: 6px; }
  .pulse { display: inline-block; width: 8px; height: 8px; border-radius: 50%;
    background: var(--green); margin-right: 6px; animation: pulse 2s infinite; }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.3; } }
  #sse-status { font-size: 11px; color: var(--dim); margin-bottom: 12px; }
  .refresh-btn { background: var(--accent); color: #fff; border: none; border-radius: 4px;
    padding: 4px 12px; cursor: pointer; font-size: 12px; font-family: var(--font); }
  .refresh-btn:hover { opacity: 0.85; }
  .topbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
</style>
</head>
<body>
<div class="topbar">
  <h1><span class="pulse"></span>OpenClawd Dashboard</h1>
  <div>
    <span id="sse-status">connecting...</span>
    <button class="refresh-btn" onclick="refresh()">Refresh</button>
  </div>
</div>

<div class="grid">
  <div class="card" id="system-card">
    <h2>System</h2>
    <div id="system-stats">Loading...</div>
  </div>
  <div class="card" id="budget-card">
    <h2>Budget</h2>
    <div id="budget-stats">Loading...</div>
  </div>
  <div class="card" id="memory-card">
    <h2>Memory</h2>
    <div id="memory-stats">Loading...</div>
  </div>
  <div class="card" id="security-card">
    <h2>Security</h2>
    <div id="security-stats">Loading...</div>
  </div>
</div>

<div class="grid">
  <div class="card">
    <h2>Mission Queue</h2>
    <div id="tasks-container">Loading...</div>
  </div>
  <div class="card">
    <h2>Memory Timeline</h2>
    <input class="search" id="mem-search" placeholder="Search memories..." onkeyup="searchMemory(this.value)">
    <div id="memory-timeline">Loading...</div>
  </div>
</div>

<div class="card" style="margin-bottom: 16px;">
  <h2>Audit Log</h2>
  <div id="audit-log">Loading...</div>
</div>

<script>
const TOKEN = "${token}";
const BASE = location.origin;
const headers = { "Authorization": "Bearer " + TOKEN, "Content-Type": "application/json" };

async function api(path) {
  const res = await fetch(BASE + path, { headers });
  if (!res.ok) throw new Error(res.statusText);
  return res.json();
}

function stat(label, value, cls) {
  return '<div class="stat"><span class="label">' + label + '</span><span class="value ' + (cls||'') + '">' + value + '</span></div>';
}

function badge(status) {
  return '<span class="badge badge-' + status + '">' + status.toUpperCase() + '</span>';
}

async function loadSystem() {
  const d = await api("/api/dashboard/system");
  document.getElementById("system-stats").innerHTML =
    stat("Uptime", d.uptime) +
    stat("Memory", d.memoryUsage) +
    stat("Node", d.nodeVersion) +
    stat("Gemini", d.geminiActive ? "Active" : "Off", d.geminiActive ? "ok" : "dim") +
    stat("Locked", d.locked ? "YES" : "No", d.locked ? "err" : "ok") +
    stat("Queue Depth", d.queueDepth);
}

async function loadBudget() {
  const d = await api("/api/dashboard/budget");
  const cls = d.level === "ok" ? "ok" : d.level === "exceeded" ? "err" : "warn";
  document.getElementById("budget-stats").innerHTML =
    stat("Today", "$" + d.dailySpend.toFixed(4)) +
    stat("Limit", "$" + d.dailyLimit.toFixed(2)) +
    stat("Remaining", "$" + d.remaining.toFixed(4), cls) +
    stat("Requests", d.requests) +
    stat("Status", d.level.toUpperCase(), cls);
}

async function loadMemory() {
  const d = await api("/api/dashboard/memory");
  document.getElementById("memory-stats").innerHTML =
    stat("Total", d.totalCount) +
    stat("Pinned", d.pinnedCount) +
    stat("Avg Importance", d.avgImportance.toFixed(2)) +
    Object.entries(d.embeddingModels||{}).map(function(e) { return stat("Model: " + e[0], e[1]); }).join("");
}

async function loadSecurity() {
  const d = await api("/api/dashboard/security");
  document.getElementById("security-stats").innerHTML =
    stat("Audit Entries", d.total) +
    stat("Last 24h", d.last24h) +
    stat("Last Failed", d.lastFailedAuth || "None", d.lastFailedAuth ? "warn" : "ok") +
    Object.entries(d.byAction||{}).slice(0,5).map(function(e) { return stat(e[0], e[1]); }).join("");
}

async function loadTasks() {
  const d = await api("/api/dashboard/tasks");
  if (!d.tasks || !d.tasks.length) {
    document.getElementById("tasks-container").innerHTML = '<div style="color:var(--dim)">No tasks</div>';
    return;
  }
  var html = '<table><tr><th>Status</th><th>Pri</th><th>Title</th><th>Assignee</th><th>Created</th></tr>';
  d.tasks.forEach(function(t) {
    html += '<tr><td>' + badge(t.status) + '</td><td>' + t.priority + '</td><td>' +
      t.title.slice(0,40) + '</td><td>' + (t.assignee||'-') + '</td><td>' +
      t.createdAt.slice(0,16) + '</td></tr>';
  });
  html += '</table>';
  document.getElementById("tasks-container").innerHTML = html;
}

async function loadAudit() {
  const d = await api("/api/dashboard/audit");
  if (!d.entries || !d.entries.length) {
    document.getElementById("audit-log").innerHTML = '<div style="color:var(--dim)">No entries</div>';
    return;
  }
  var html = '';
  d.entries.forEach(function(e) {
    html += '<div class="log-entry"><span class="log-time">' + e.timestamp.slice(11,19) +
      '</span><span class="log-action">' + e.action + '</span>' + e.detail.slice(0,80) + '</div>';
  });
  document.getElementById("audit-log").innerHTML = html;
}

var searchTimer = null;
async function searchMemory(q) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async function() {
    if (!q || q.length < 2) { loadMemoryTimeline(); return; }
    const d = await api("/api/dashboard/memory/search?q=" + encodeURIComponent(q));
    renderTimeline(d.results || []);
  }, 300);
}

async function loadMemoryTimeline() {
  const d = await api("/api/dashboard/memory/timeline");
  renderTimeline(d.memories || []);
}

function renderTimeline(memories) {
  if (!memories.length) {
    document.getElementById("memory-timeline").innerHTML = '<div style="color:var(--dim)">No memories</div>';
    return;
  }
  var html = '<table><tr><th>Time</th><th>Content</th><th>Imp</th><th>Source</th></tr>';
  memories.forEach(function(m) {
    html += '<tr><td style="white-space:nowrap">' + (m.createdAt||'').slice(0,16) + '</td><td>' +
      (m.content||'').slice(0,60) + '</td><td>' + (m.importance!=null ? m.importance.toFixed(1) : '-') +
      '</td><td>' + (m.source||'-') + '</td></tr>';
  });
  html += '</table>';
  document.getElementById("memory-timeline").innerHTML = html;
}

async function refresh() {
  await Promise.all([loadSystem(), loadBudget(), loadMemory(), loadSecurity(), loadTasks(), loadAudit(), loadMemoryTimeline()]);
}

// SSE real-time updates
var evtSource = null;
function connectSSE() {
  evtSource = new EventSource(BASE + "/api/dashboard/events?token=" + TOKEN);
  evtSource.onopen = function() {
    document.getElementById("sse-status").innerHTML = '<span class="pulse"></span>live';
  };
  evtSource.onmessage = function(e) {
    try {
      var data = JSON.parse(e.data);
      if (data.type === "refresh") refresh();
      if (data.type === "audit") loadAudit();
      if (data.type === "task") loadTasks();
      if (data.type === "memory") { loadMemory(); loadMemoryTimeline(); }
      if (data.type === "budget") loadBudget();
    } catch(ex) {}
  };
  evtSource.onerror = function() {
    document.getElementById("sse-status").innerHTML = 'disconnected';
    evtSource.close();
    setTimeout(connectSSE, 5000);
  };
}

refresh();
connectSSE();
setInterval(refresh, 60000);
</script>
</body>
</html>`;
}
