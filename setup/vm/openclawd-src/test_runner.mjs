// OpenClawd Automated Test Runner
const BASE = "http://localhost:3001";
const results = [];

async function test(id, name, fn) {
  try {
    const result = await fn();
    const ok = result.ok !== false;
    results.push({ id, name, status: ok ? "✅ PASS" : "❌ FAIL", detail: result.detail ?? "" });
  } catch (e) {
    results.push({ id, name, status: "❌ ERROR", detail: e.message.slice(0, 120) });
  }
}

async function GET(path, expectStatus = 200) {
  const r = await fetch(BASE + path, { signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  if (r.status !== expectStatus) return { ok: false, detail: `Expected ${expectStatus}, got ${r.status}: ${text.slice(0, 100)}` };
  return { ok: true, detail: text.slice(0, 100), json };
}

async function POST(path, body, expectStatus = 200) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await r.text();
  if (r.status !== expectStatus) return { ok: false, detail: `Expected ${expectStatus}, got ${r.status}: ${text.slice(0,100)}` };
  return { ok: true, detail: text.slice(0, 100) };
}

// ── Section 1: Chat & Streaming ──────────────────────────────────────────────
await test("1.6", "Non-streaming chat /api/chat", async () => {
  const r = await POST("/api/chat", { message: "Reply with exactly: PONG", sessionId: "t_chat_1" });
  if (!r.ok) return r;
  const j = JSON.parse(r.detail + (r.detail.length === 100 ? "..." : "").replace("...",""));
  return { ok: true, detail: r.detail };
});

await test("1.7", "Streaming chat /api/chat/stream", async () => {
  const r = await fetch(BASE + "/api/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Say yes", sessionId: "t_stream_1" }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) return { ok: false, detail: `Status ${r.status}` };
  const reader = r.body.getReader();
  let buf = "";
  let chunks = 0;
  while (chunks < 5) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += new TextDecoder().decode(value);
    chunks++;
  }
  reader.cancel();
  const hasData = buf.includes("data:");
  return { ok: hasData, detail: hasData ? buf.slice(0, 100) : "No SSE data lines received" };
});

// ── Section 2: Dashboard API ─────────────────────────────────────────────────
await test("2.2", "Health check /health", () => GET("/health"));
await test("2.3", "Ready check /ready", () => GET("/ready"));
await test("2.4", "Status API /api/status", async () => {
  const r = await GET("/api/status");
  if (!r.ok) return r;
  const j = r.json;
  const hasFields = j?.provider && j?.model && typeof j?.uptime === "number";
  return { ok: hasFields, detail: `provider=${j?.provider} model=${j?.model} uptime=${j?.uptime}s` };
});
await test("2.5", "Sessions list /api/sessions", () => GET("/api/sessions"));
await test("2.8", "Jobs list /api/jobs", async () => {
  const r = await GET("/api/jobs");
  if (!r.ok) return r;
  const hasJobs = Array.isArray(r.json) && r.json.length > 0;
  return { ok: hasJobs, detail: `${r.json?.length} jobs: ${r.json?.map(j=>j.name).join(", ")}` };
});
await test("13.1", "Logs /api/logs", () => GET("/api/logs"));

// ── Section 4: Accounts ──────────────────────────────────────────────────────
await test("4.1", "Accounts /api/accounts", () => GET("/api/accounts"));
await test("4.2", "Status shows accountsAvailable", async () => {
  const r = await GET("/api/status");
  if (!r.ok) return r;
  const has = typeof r.json?.accountsAvailable !== "undefined";
  return { ok: has, detail: `accountsAvailable=${r.json?.accountsAvailable}` };
});

// ── Section 5: Usage ─────────────────────────────────────────────────────────
await test("5.1", "Usage today /api/usage/today", () => GET("/api/usage/today"));
await test("5.2", "Usage month /api/usage/month", () => GET("/api/usage/month"));
await test("5.3", "Usage dates /api/usage/dates", () => GET("/api/usage/dates"));
await test("5.4", "Usage export /api/usage/export", () => GET("/api/usage/export"));

// ── Section 6: TTS ───────────────────────────────────────────────────────────
await test("6.1", "TTS status /api/tts/status", () => GET("/api/tts/status"));

// ── Section 7: Webhooks ──────────────────────────────────────────────────────
await test("7.1", "Webhook list /hooks", () => GET("/hooks"));
await test("7.2", "Webhook logs /hooks/logs", () => GET("/hooks/logs"));

// ── Section 8: WhatsApp verify ───────────────────────────────────────────────
await test("8.1", "WhatsApp verify token", async () => {
  const r = await fetch(BASE + "/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=NOTSET&hub.challenge=PING123", {
    signal: AbortSignal.timeout(5000),
  });
  // Expect either 200 (with WHATSAPP_VERIFY_TOKEN set) or 403 (token mismatch) — NOT 500
  const ok = r.status === 200 || r.status === 403;
  return { ok, detail: `Got ${r.status} (expected 200 or 403, not 500)` };
});

// ── Section 9: Cron/Jobs check ───────────────────────────────────────────────
await test("9.1", "Jobs have required fields", async () => {
  const r = await GET("/api/jobs");
  if (!r.ok) return r;
  const jobs = r.json;
  const allValid = jobs.every(j => j.name && j.schedule && typeof j.enabled === "boolean");
  return { ok: allValid, detail: JSON.stringify(jobs[0] ?? {}).slice(0,100) };
});

// ── Section 12: Talk mode / WS ──────────────────────────────────────────────
await test("12.1", "WS talk endpoint returns 426 Upgrade Required", async () => {
  const r = await fetch(BASE + "/ws/talk", { signal: AbortSignal.timeout(5000) });
  return { ok: r.status === 426, detail: `Got ${r.status} (expected 426)` };
});

// ── Section 2 continued: Dashboard pages serve HTML ─────────────────────────
await test("2.1a", "Dashboard HTML / serves", async () => {
  const r = await fetch(BASE + "/", { signal: AbortSignal.timeout(5000) });
  const text = await r.text();
  const ok = r.status === 200 && text.includes("<html");
  return { ok, detail: ok ? "Dashboard HTML returned" : `Status ${r.status}` };
});
await test("2.1b", "Chat HTML /chat serves", async () => {
  const r = await fetch(BASE + "/chat", { signal: AbortSignal.timeout(5000) });
  const text = await r.text();
  const ok = r.status === 200 && text.includes("<html");
  return { ok, detail: ok ? "Chat HTML returned" : `Status ${r.status}` };
});

// ── Print results ────────────────────────────────────────────────────────────
console.log("\n" + "═".repeat(70));
console.log("  OpenClawd Test Results");
console.log("═".repeat(70));
const pass = results.filter(r => r.status.startsWith("✅")).length;
const fail = results.filter(r => !r.status.startsWith("✅")).length;
for (const r of results) {
  console.log(`${r.status}  [${r.id}] ${r.name}`);
  if (!r.status.startsWith("✅") || process.env.VERBOSE) {
    console.log(`        ${r.detail}`);
  }
}
console.log("═".repeat(70));
console.log(`  ${pass} passed, ${fail} failed out of ${results.length} tests`);
console.log("═".repeat(70) + "\n");
process.exit(fail > 0 ? 1 : 0);
