// ─── ClaudeClaw OS: War Room Cinematic UI ────────────────────────────────────
// Dark-themed HTML interface for the War Room multi-agent voice council.

export function getWarRoomHTML(dashboardToken: string, wsUrl: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>War Room - OpenClawd</title>
<style>
  :root { --bg: #0a0a0f; --panel: #12121a; --border: #1e1e2e; --text: #c8c8d8;
    --dim: #606078; --gold: #d4a847; --red: #c44040; --green: #40a860;
    --blue: #4080c4; --purple: #8060c0; --font: 'SF Mono','Cascadia Code',monospace; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: var(--font); background: var(--bg); color: var(--text);
    font-size: 13px; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }

  .header { background: var(--panel); border-bottom: 1px solid var(--gold);
    padding: 12px 20px; display: flex; justify-content: space-between; align-items: center; }
  .header h1 { font-size: 16px; color: var(--gold); letter-spacing: 2px; text-transform: uppercase; }
  .header .status { font-size: 11px; color: var(--dim); }

  .main { display: flex; flex: 1; overflow: hidden; }

  .sidebar { width: 220px; background: var(--panel); border-right: 1px solid var(--border);
    padding: 12px; overflow-y: auto; }
  .sidebar h3 { font-size: 11px; color: var(--dim); text-transform: uppercase;
    letter-spacing: 1px; margin-bottom: 8px; }

  .agent-card { background: var(--bg); border: 1px solid var(--border); border-radius: 6px;
    padding: 8px 10px; margin-bottom: 6px; cursor: pointer; transition: border-color 0.2s; }
  .agent-card:hover { border-color: var(--gold); }
  .agent-card.active { border-color: var(--gold); background: #1a1a28; }
  .agent-card.pinned { border-color: var(--red); }
  .agent-card .title { font-size: 12px; font-weight: 600; color: var(--gold); }
  .agent-card .name { font-size: 11px; color: var(--dim); }
  .agent-card .expertise { font-size: 10px; color: var(--dim); margin-top: 3px; }

  .council { flex: 1; display: flex; flex-direction: column; }
  .transcript { flex: 1; overflow-y: auto; padding: 16px 20px; }
  .msg { margin-bottom: 12px; padding: 8px 12px; border-left: 3px solid var(--border);
    background: var(--panel); border-radius: 0 6px 6px 0; animation: fadeIn 0.3s; }
  .msg .speaker { font-weight: 600; font-size: 12px; margin-bottom: 2px; }
  .msg .speaker.hand { color: var(--gold); }
  .msg .speaker.maester { color: var(--blue); }
  .msg .speaker.spider { color: var(--purple); }
  .msg .speaker.builder { color: var(--green); }
  .msg .speaker.coin { color: #e8a040; }
  .msg .speaker.commander { color: var(--red); }
  .msg .speaker.user { color: var(--text); }
  .msg .text { font-size: 13px; line-height: 1.5; }
  .msg .meta { font-size: 10px; color: var(--dim); margin-top: 3px; }
  @keyframes fadeIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }

  .controls { background: var(--panel); border-top: 1px solid var(--border);
    padding: 12px 20px; display: flex; gap: 8px; align-items: center; }
  .controls input { flex: 1; background: var(--bg); border: 1px solid var(--border);
    border-radius: 6px; padding: 8px 12px; color: var(--text); font-family: var(--font);
    font-size: 13px; outline: none; }
  .controls input:focus { border-color: var(--gold); }
  .controls button { background: var(--gold); color: #000; border: none; border-radius: 6px;
    padding: 8px 16px; font-family: var(--font); font-size: 12px; font-weight: 600;
    cursor: pointer; }
  .controls button:hover { opacity: 0.85; }
  .controls .mode-btn { background: var(--border); color: var(--dim); padding: 6px 10px;
    font-size: 11px; }
  .controls .mode-btn.active { background: var(--gold); color: #000; }

  .pulse-ring { display: inline-block; width: 10px; height: 10px; border-radius: 50%;
    background: var(--green); margin-right: 6px; position: relative; }
  .pulse-ring::after { content: ''; position: absolute; inset: -3px; border-radius: 50%;
    border: 2px solid var(--green); opacity: 0.4; animation: ring 2s infinite; }
  @keyframes ring { 0%,100% { transform: scale(1); opacity: 0.4; } 50% { transform: scale(1.3); opacity: 0; } }
  .offline .pulse-ring { background: var(--red); }
  .offline .pulse-ring::after { border-color: var(--red); }
</style>
</head>
<body>

<div class="header">
  <h1>War Room</h1>
  <div class="status" id="connection-status">
    <span class="pulse-ring"></span> Connecting...
  </div>
</div>

<div class="main">
  <div class="sidebar">
    <h3>Council</h3>
    <div id="agents-list"></div>
    <h3 style="margin-top: 16px;">Routing</h3>
    <div id="routing-controls" style="margin-top: 4px;">
      <button class="mode-btn active" onclick="setMode('auto')">Auto</button>
      <button class="mode-btn" onclick="setMode('broadcast')">Broadcast</button>
      <button class="mode-btn" onclick="setMode('prefix')">@Prefix</button>
    </div>
    <h3 style="margin-top: 16px;">Session</h3>
    <div id="session-info" style="font-size: 11px; color: var(--dim);"></div>
  </div>

  <div class="council">
    <div class="transcript" id="transcript"></div>
    <div class="controls">
      <input id="msg-input" placeholder="Speak to the council..." onkeydown="if(event.key==='Enter')sendMsg()">
      <button onclick="sendMsg()">Send</button>
    </div>
  </div>
</div>

<script>
const TOKEN = "${dashboardToken}";
const WS_URL = "${wsUrl}";
const agents = [
  {id:"hand",title:"Hand of the King",name:"Lord Coordinator",expertise:"strategy, coordination"},
  {id:"maester",title:"Grand Maester",name:"Maester Knowledge",expertise:"memory, research, facts"},
  {id:"spider",title:"Master of Whisperers",name:"Lord Spider",expertise:"security, intelligence"},
  {id:"builder",title:"Master of Works",name:"Lord Builder",expertise:"engineering, code"},
  {id:"coin",title:"Master of Coin",name:"Lord Treasury",expertise:"budget, costs, analytics"},
  {id:"commander",title:"Lord Commander",name:"Ser Sentinel",expertise:"operations, monitoring"},
];
let activeAgent = "hand";
let pinnedAgent = null;
let currentMode = "auto";
let msgCount = 0;

function renderAgents() {
  const el = document.getElementById("agents-list");
  el.innerHTML = agents.map(a => {
    const cls = [
      "agent-card",
      a.id === activeAgent ? "active" : "",
      a.id === pinnedAgent ? "pinned" : "",
    ].filter(Boolean).join(" ");
    return '<div class="' + cls + '" onclick="pinAgent(\\'' + a.id + '\\')">' +
      '<div class="title">' + a.title + '</div>' +
      '<div class="name">' + a.name + '</div>' +
      '<div class="expertise">' + a.expertise + '</div></div>';
  }).join("");
}

function addMessage(speaker, text, agentId) {
  const el = document.getElementById("transcript");
  const div = document.createElement("div");
  div.className = "msg";
  const cls = agentId || "user";
  div.innerHTML = '<div class="speaker ' + cls + '">' + speaker + '</div>' +
    '<div class="text">' + text + '</div>' +
    '<div class="meta">' + new Date().toLocaleTimeString() + '</div>';
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
  msgCount++;
  updateSession();
}

function sendMsg() {
  const input = document.getElementById("msg-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  addMessage("You", text, "user");
  // In production, this sends to the voice bridge WebSocket
  // For now, simulate a routed response
  setTimeout(function() {
    addMessage(agents.find(a => a.id === activeAgent).title, "Acknowledged. The council deliberates.", activeAgent);
  }, 500);
}

function pinAgent(id) {
  if (pinnedAgent === id) {
    pinnedAgent = null;
    addMessage("System", "Agent unpinned. Routing mode: " + currentMode, null);
  } else {
    pinnedAgent = id;
    activeAgent = id;
    addMessage("System", "Pinned to " + agents.find(a => a.id === id).title, null);
  }
  renderAgents();
}

function setMode(mode) {
  currentMode = mode;
  document.querySelectorAll(".mode-btn").forEach(b => b.classList.remove("active"));
  event.target.classList.add("active");
  if (mode !== "pinned") pinnedAgent = null;
  addMessage("System", "Routing mode: " + mode, null);
  renderAgents();
}

function updateSession() {
  document.getElementById("session-info").innerHTML =
    "Messages: " + msgCount + "<br>Mode: " + currentMode +
    (pinnedAgent ? "<br>Pinned: " + pinnedAgent : "");
}

renderAgents();
updateSession();
document.getElementById("connection-status").innerHTML = '<span class="pulse-ring"></span> Ready';
document.getElementById("msg-input").focus();
</script>
</body>
</html>`;
}
