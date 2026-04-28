// OpenClawd API Test Runner — exhaustive
const BASE = 'http://localhost:3001';

const tests = [
  // Infrastructure
  ['Health check',        'GET',    '/health',         null, 200],
  ['Ready check',         'GET',    '/ready',          null, 200],
  // Dashboard APIs
  ['API Status',          'GET',    '/api/status',     null, 200],
  ['API Sessions',        'GET',    '/api/sessions',   null, 200],
  ['API Config GET',      'GET',    '/api/config',     null, 200],
  ['API Logs',            'GET',    '/api/logs',       null, 200],
  ['API Jobs',            'GET',    '/api/jobs',       null, 200],
  ['API Accounts',        'GET',    '/api/accounts',   null, 200],
  // Usage
  ['Usage Today',         'GET',    '/api/usage/today', null, 200],
  ['Usage Month',         'GET',    '/api/usage/month', null, 200],
  ['Usage All',           'GET',    '/api/usage',       null, 200],
  ['Usage Dates',         'GET',    '/api/usage/dates', null, 200],
  ['Usage Export CSV',    'GET',    '/api/usage/export', null, 200],
  // Chat
  ['Chat Non-Streaming',  'POST',   '/api/chat',  JSON.stringify({message:'say ok'}), 200],
  ['Chat History',        'GET',    '/api/chat/history?sessionId=auto1', null, 200],
  ['Session Delete',      'DELETE', '/api/chat/session?sessionId=auto1', null, 200],
  // TTS
  ['TTS Status',          'GET',    '/api/tts/status', null, 200],
  // Webhooks (expect 503)
  ['Webhook List',        'GET',    '/hooks',      null, 503],
  ['Webhook Logs',        'GET',    '/hooks/logs', null, 503],
  // WhatsApp (expect 503)
  ['WhatsApp Verify',     'GET',    '/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=x&hub.challenge=y', null, 503],
  // Talk mode (expect 426)
  ['WS Talk Info',        'GET',    '/ws/talk',    null, 426],
  // Static files
  ['Dashboard HTML',      'GET',    '/',              null, 200],
  ['Chat HTML',           'GET',    '/chat',          null, 200],
  ['Dashboard CSS',       'GET',    '/dashboard.css', null, 200],
  ['Dashboard JS',        'GET',    '/dashboard.js',  null, 200],
  ['Chat CSS',            'GET',    '/chat.css',      null, 200],
  ['Chat JS',             'GET',    '/chat.js',       null, 200],
];

async function runTests() {
  let pass = 0, fail = 0;
  const results = [];

  for (const [name, method, path, body, expected] of tests) {
    try {
      const opts = { method, headers: {} };
      if (body) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = body;
      }
      const r = await fetch(BASE + path, opts);
      if (r.status === expected) {
        results.push(`PASS | ${name} | ${r.status}`);
        pass++;
      } else {
        const t = await r.text().catch(() => '');
        results.push(`FAIL | ${name} | got ${r.status} expected ${expected} | ${t.slice(0,80)}`);
        fail++;
      }
    } catch (e) {
      results.push(`FAIL | ${name} | ${e.message}`);
      fail++;
    }
  }

  // Streaming chat test
  try {
    const r = await fetch(BASE + '/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'say hello', sessionId: 'stream-test' }),
    });
    if (r.status === 200) {
      const text = await r.text();
      const hasData = text.includes('data:');
      results.push(hasData ? 'PASS | Chat Streaming SSE | 200 + SSE data' : 'FAIL | Chat Streaming SSE | 200 but no SSE data');
      if (hasData) pass++; else fail++;
    } else {
      results.push(`FAIL | Chat Streaming SSE | ${r.status}`);
      fail++;
    }
  } catch (e) {
    results.push(`FAIL | Chat Streaming SSE | ${e.message}`);
    fail++;
  }

  results.push('');
  results.push(`TOTAL: ${pass} PASS / ${fail} FAIL / ${pass + fail} TESTS`);
  console.log(results.join('\n'));
}

runTests();
