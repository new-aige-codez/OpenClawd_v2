/**
 * OpenClawd Dashboard Client
 * Handles UI interactions and API calls
 */

// State
let currentTab = 'overview';
let logsEventSource = null;
let configCache = null;
let autoScroll = true;
let logLevel = 'all';

// DOM Elements
const elements = {
  systemStatus: null,
  refreshBtn: null,
  tabs: null,
  tabContents: null,
  logsViewer: null,
  configTextarea: null,
  configValidation: null,
  autoScrollCheckbox: null,
  sessionsList: null,
  jobsList: null,
  accountUsage: null,
  providerStatus: null,
};

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  cacheElements();
  setupEventListeners();
  loadOverviewData();
  startStatusPolling();
});

function cacheElements() {
  elements.systemStatus = document.getElementById('system-status');
  elements.refreshBtn = document.getElementById('refresh-btn');
  elements.tabs = document.querySelectorAll('.tab');
  elements.tabContents = document.querySelectorAll('.tab-content');
  elements.logsViewer = document.getElementById('logs-viewer');
  elements.configTextarea = document.getElementById('config-textarea');
  elements.configValidation = document.getElementById('config-validation');
  elements.autoScrollCheckbox = document.getElementById('auto-scroll');
  elements.sessionsList = document.getElementById('sessions-list');
  elements.jobsList = document.getElementById('jobs-list');
  elements.accountUsage = document.getElementById('account-usage');
  elements.providerStatus = document.getElementById('provider-status');
}

function setupEventListeners() {
  // Tab navigation
  elements.tabs.forEach(tab => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });

  // Refresh button
  elements.refreshBtn.addEventListener('click', refreshCurrentTab);

  // Auto-scroll checkbox
  elements.autoScrollCheckbox.addEventListener('change', (e) => {
    autoScroll = e.target.checked;
  });

  // Log level filters
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      logLevel = btn.dataset.level;
      filterLogs();
    });
  });

  // Clear logs button
  document.getElementById('clear-logs-btn').addEventListener('click', clearLogs);

  // Clear sessions button
  document.getElementById('clear-sessions-btn').addEventListener('click', clearAllSessions);

  // Config editor
  elements.configTextarea.addEventListener('input', validateConfig);
  document.getElementById('save-config-btn').addEventListener('click', saveConfig);
  document.getElementById('reset-config-btn').addEventListener('click', resetConfig);

  // Usage period selector
  const usagePeriod = document.getElementById('usage-period');
  if (usagePeriod) {
    usagePeriod.addEventListener('change', loadUsageData);
  }

  // Export usage CSV button
  const exportBtn = document.getElementById('export-usage-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', exportUsageCSV);
  }

  // Overseer Force Check button
  const ovRefreshBtn = document.getElementById('ov-refresh-btn');
  if (ovRefreshBtn) {
    ovRefreshBtn.addEventListener('click', forceOverseerCheck);
  }
}

function switchTab(tab) {
  currentTab = tab;

  // Update tab buttons
  elements.tabs.forEach(t => {
    t.classList.toggle('active', t.dataset.tab === tab);
  });

  // Update tab content
  elements.tabContents.forEach(content => {
    content.classList.toggle('active', content.id === `${tab}-tab`);
  });

  // Load tab-specific data
  switch (tab) {
    case 'overview':
      loadOverviewData();
      break;
    case 'usage':
      loadUsageData();
      break;
    case 'sessions':
      loadSessionsData();
      break;
    case 'jobs':
      loadJobsData();
      break;
    case 'logs':
      connectLogsStream();
      break;
    case 'config':
      loadConfigData();
      break;
    case 'overseer':
      loadOverseerData();
      break;
  }
}

function refreshCurrentTab() {
  elements.refreshBtn.classList.add('spinning');
  setTimeout(() => elements.refreshBtn.classList.remove('spinning'), 500);
  switchTab(currentTab);
}

// API Functions
async function fetchAPI(endpoint, options = {}) {
  try {
    const response = await fetch(endpoint, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } catch (error) {
    console.error(`API error (${endpoint}):`, error);
    throw error;
  }
}

async function loadOverviewData() {
  try {
    const status = await fetchAPI('/api/status');
    updateSystemStatus(status);
    updateOverviewStats(status);

    // Load account usage
    const accounts = await fetchAPI('/api/accounts');
    renderAccountUsage(accounts);

    // Load today's usage summary
    try {
      const usage = await fetchAPI('/api/usage/today');
      updateUsageStats(usage);
    } catch (error) {
      console.error('Error loading usage:', error);
    }
  } catch (error) {
    console.error('Error loading overview:', error);
    showStatus('unhealthy', 'Error');
  }
}

async function loadUsageData() {
  try {
    const period = document.getElementById('usage-period')?.value || 'today';
    let usageEndpoint = '/api/usage/today';

    if (period === 'month') {
      const now = new Date();
      const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      usageEndpoint = `/api/usage/month?month=${yearMonth}`;
    } else if (period === 'all') {
      usageEndpoint = '/api/usage';
    }

    const [usage, dates] = await Promise.all([
      fetchAPI(usageEndpoint),
      fetchAPI('/api/usage/dates'),
    ]);
    updateUsageStats(usage);
    renderUsageDates(dates);
    renderUsageByModel(usage.byModel);
    renderUsageByProvider(usage.byProvider);
  } catch (error) {
    console.error('Error loading usage:', error);
    const totalEl = document.getElementById('usage-total-tokens');
    if (totalEl) totalEl.textContent = 'Error';
    const costEl = document.getElementById('usage-cost');
    if (costEl) costEl.textContent = 'Error';
    const requestsEl = document.getElementById('usage-requests');
    if (requestsEl) requestsEl.textContent = 'Error';
  }
}

function updateUsageStats(usage) {
  // Update total tokens
  const totalTokensEl = document.getElementById('usage-total-tokens');
  if (totalTokensEl) totalTokensEl.textContent = formatNumber(usage.totalTokens);

  // Update input tokens
  const inputTokensEl = document.getElementById('usage-input-tokens');
  if (inputTokensEl) inputTokensEl.textContent = formatNumber(usage.totalInputTokens);

  // Update output tokens
  const outputTokensEl = document.getElementById('usage-output-tokens');
  if (outputTokensEl) outputTokensEl.textContent = formatNumber(usage.totalOutputTokens);

  // Update cost (keep legacy element support)
  const costEl = document.getElementById('usage-cost');
  if (costEl) costEl.textContent = '$' + usage.totalCostUsd.toFixed(4);

  // Update request count (keep legacy element support)
  const requestsEl = document.getElementById('usage-requests');
  if (requestsEl) requestsEl.textContent = usage.requestCount.toLocaleString();
}

function renderUsageDates(dates) {
  if (!dates || dates.length === 0) return;

  const container = document.querySelector('.usage-dates');
  if (container) {
    container.innerHTML = `
      <p>Available: ${dates.dates?.length || 0} days |
      ${dates.months?.length || 0} months of data</p>
    `;
  }
}

function renderUsageByModel(byModel) {
  const container = document.getElementById('usage-by-model');
  if (!byModel || Object.keys(byModel).length === 0) {
    container.innerHTML = '<div class="empty">No usage data yet</div>';
    return;
  }

  const models = Object.entries(byModel).sort((a, b) => b[1].costUsd - a[1].costUsd);

  container.innerHTML = models.map(([model, data]) => `
    <div class="model-usage-item">
      <div class="model-usage-header">
        <span class="model-name">${model}</span>
        <span class="model-cost">$${formatCost(data.costUsd)}</span>
      </div>
      <div class="model-usage-stats">
        <span>📊 ${data.requests} requests</span>
        <span>🔢 ${(data.totalTokens / 1000).toFixed(1)}K tokens</span>
      </div>
    </div>
  `).join('');
}

function renderUsageByProvider(byProvider) {
  const container = document.getElementById('usage-by-provider');
  if (!byProvider || Object.keys(byProvider).length === 0) {
    container.innerHTML = '<div class="empty">No usage data yet</div>';
    return;
  }

  const providers = Object.entries(byProvider).sort((a, b) => b[1].costUsd - a[1].costUsd);

  container.innerHTML = providers.map(([provider, data]) => `
    <div class="provider-usage-item">
      <span class="provider-name">${provider}</span>
      <div class="provider-usage-stats">
        <span>${data.requests} requests</span>
        <span>🔢 ${(data.tokens / 1000).toFixed(1)}K tokens</span>
        <span>$${formatCost(data.costUsd)}</span>
      </div>
    </div>
  `).join('');
}

async function exportUsageCSV() {
  try {
    const period = document.getElementById('usage-period')?.value || 'today';
    let exportUrl = '/api/usage/export';

    if (period === 'month') {
      const now = new Date();
      const startDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      const endDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${lastDay}`;
      exportUrl = `/api/usage/export?startDate=${startDate}&endDate=${endDate}`;
    }

    // Open in new tab/window to download
    window.open(exportUrl, '_blank');
  } catch (error) {
    alert('Failed to export usage data: ' + error.message);
  }
}

function formatNumber(num) {
  if (num >= 1000000) {
    return (num / 1000000).toFixed(1) + 'M';
  } else if (num >= 1000) {
    return (num / 1000).toFixed(1) + 'K';
  }
  return num.toLocaleString();
}

function formatCost(cost) {
  if (cost >= 1) {
    return cost.toFixed(2);
  } else if (cost >= 0.01) {
    return cost.toFixed(4);
  } else if (cost >= 0.0001) {
    return cost.toFixed(6);
  }
  return cost.toFixed(8);
}

function updateSystemStatus(status) {
  const badge = elements.systemStatus;
  badge.className = 'status-badge ' + status.status;
  badge.querySelector('.status-text').textContent =
    status.status.charAt(0).toUpperCase() + status.status.slice(1);
}

function updateOverviewStats(status) {
  document.getElementById('stat-provider').textContent = status.provider || '-';
  document.getElementById('stat-model').textContent = status.model || '-';
  document.getElementById('stat-uptime').textContent = formatUptime(status.uptime);
  document.getElementById('stat-accounts').textContent = status.accountsAvailable || '0';

  // Update provider status section
  elements.providerStatus.innerHTML = `
    <div class="provider-item">
      <span class="provider-name">${status.provider}</span>
      <span class="provider-state ${status.providerAvailable ? 'available' : 'unavailable'}">
        ${status.providerAvailable ? 'Available' : 'Unavailable'}
      </span>
    </div>
  `;
}

function renderAccountUsage(accounts) {
  if (!accounts || accounts.length === 0) {
    elements.accountUsage.innerHTML = '<div class="empty">No accounts configured</div>';
    return;
  }

  elements.accountUsage.innerHTML = accounts.map(account => {
    const used = account.usedToday || 0;
    const limit = account.dailyLimit || 0;
    const percent = limit > 0 ? Math.round((used / limit) * 100) : 0;
    const progressClass = percent >= 90 ? 'danger' : percent >= 70 ? 'warning' : '';

    return `
      <div class="account-item">
        <div class="account-header">
          <span class="account-id">${account.id}</span>
          <span class="account-count">${used}${limit > 0 ? ' / ' + limit : ''} requests</span>
        </div>
        ${limit > 0 ? `
          <div class="account-progress">
            <div class="account-progress-bar ${progressClass}" style="width: ${percent}%"></div>
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

async function loadSessionsData() {
  try {
    const sessions = await fetchAPI('/api/sessions');
    renderSessions(sessions);
  } catch (error) {
    elements.sessionsList.innerHTML = '<div class="empty">Error loading sessions</div>';
  }
}

function renderSessions(sessions) {
  if (!sessions || sessions.length === 0) {
    elements.sessionsList.innerHTML = '<div class="empty">No active sessions</div>';
    return;
  }

  elements.sessionsList.innerHTML = sessions.map(session => `
    <div class="session-item" data-id="${session.id}">
      <div class="session-info">
        <span class="session-id">${session.id}</span>
        <div class="session-meta">
          <span>Started: ${formatTime(session.startedAt)}</span>
          <span>Model: ${session.model}</span>
          ${session.tokensUsed ? `<span>Tokens: ${session.tokensUsed}</span>` : ''}
        </div>
      </div>
      <div class="session-actions">
        <button class="btn btn-secondary" onclick="viewSession('${session.id}')">View</button>
        <button class="btn btn-danger" onclick="deleteSession('${session.id}')">Delete</button>
      </div>
    </div>
  `).join('');
}

async function loadJobsData() {
  try {
    const jobs = await fetchAPI('/api/jobs');
    renderJobs(jobs);
  } catch (error) {
    elements.jobsList.innerHTML = '<div class="empty">Error loading jobs</div>';
  }
}

function renderJobs(jobs) {
  if (!jobs || jobs.length === 0) {
    elements.jobsList.innerHTML = '<div class="empty">No scheduled jobs</div>';
    return;
  }

  elements.jobsList.innerHTML = jobs.map(job => `
    <div class="job-item">
      <div class="job-info">
        <span class="job-name">${job.name}</span>
        <span class="job-schedule">${job.schedule}</span>
      </div>
      <div class="job-status">
        <span class="job-next-run">Next: ${job.nextRun ? formatTime(job.nextRun) : 'Never'}</span>
        <span class="job-state ${job.enabled ? 'enabled' : 'disabled'}">
          ${job.enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>
    </div>
  `).join('');
}

function connectLogsStream() {
  // Close existing connection
  if (logsEventSource) {
    logsEventSource.close();
  }

  // Clear placeholder
  if (elements.logsViewer.querySelector('.placeholder')) {
    elements.logsViewer.innerHTML = '';
  }

  // Connect to SSE stream
  logsEventSource = new EventSource('/api/logs/stream');

  logsEventSource.addEventListener('log', (event) => {
    try {
      const log = JSON.parse(event.data);
      appendLog(log);
    } catch (e) {
      console.error('Failed to parse log event:', e);
    }
  });

  logsEventSource.onerror = () => {
    appendLog({
      level: 'error',
      message: 'Lost connection to log stream. Reconnecting...',
      timestamp: new Date().toISOString()
    });
  };
}

function appendLog(log) {
  const line = document.createElement('div');
  line.className = `log-line ${log.level}`;
  line.dataset.level = log.level;

  const time = log.timestamp ? new Date(log.timestamp).toLocaleTimeString() : '';
  line.innerHTML = `
    <span class="timestamp">${time}</span>
    <span class="level">[${log.level.toUpperCase()}]</span>
    ${escapeHtml(log.message)}
  `;

  elements.logsViewer.appendChild(line);

  // Auto-scroll if enabled
  if (autoScroll) {
    elements.logsViewer.scrollTop = elements.logsViewer.scrollHeight;
  }

  // Limit log lines
  const lines = elements.logsViewer.querySelectorAll('.log-line');
  if (lines.length > 1000) {
    lines[0].remove();
  }
}

function filterLogs() {
  const lines = elements.logsViewer.querySelectorAll('.log-line');
  lines.forEach(line => {
    const level = line.dataset.level;
    const visible = logLevel === 'all' || level === logLevel;
    line.style.display = visible ? '' : 'none';
  });
}

function clearLogs() {
  elements.logsViewer.innerHTML = '<div class="log-line placeholder">Waiting for logs...</div>';
}

async function loadConfigData() {
  try {
    const config = await fetchAPI('/api/config');
    configCache = config;
    elements.configTextarea.value = JSON.stringify(config, null, 2);
    showConfigValidation('', false);
  } catch (error) {
    showConfigValidation('Error loading configuration: ' + error.message, true);
  }
}

function validateConfig() {
  const value = elements.configTextarea.value;

  try {
    const parsed = JSON.parse(value);
    showConfigValidation('Valid JSON', false, 'success');

    // Additional validation
    if (parsed.provider && !['ollama', 'openai', 'anthropic'].includes(parsed.provider)) {
      showConfigValidation('Invalid provider. Must be: ollama, openai, or anthropic', true);
      return false;
    }

    if (parsed.timeout && (typeof parsed.timeout !== 'number' || parsed.timeout < 0)) {
      showConfigValidation('timeout must be a non-negative number', true);
      return false;
    }

    return true;
  } catch (e) {
    showConfigValidation('Invalid JSON: ' + e.message, true);
    return false;
  }
}

async function saveConfig() {
  if (!validateConfig()) {
    return;
  }

  try {
    const config = JSON.parse(elements.configTextarea.value);
    await fetchAPI('/api/config', {
      method: 'PUT',
      body: JSON.stringify(config)
    });
    showConfigValidation('Configuration saved successfully', false, 'success');
    configCache = config;
  } catch (error) {
    showConfigValidation('Failed to save configuration: ' + error.message, true);
  }
}

function resetConfig() {
  if (configCache) {
    elements.configTextarea.value = JSON.stringify(configCache, null, 2);
    showConfigValidation('Configuration reset to last saved value', false, 'success');
  } else {
    loadConfigData();
  }
}

function showConfigValidation(message, isError, type = '') {
  elements.configValidation.textContent = message;
  elements.configValidation.className = 'config-validation';
  if (type) {
    elements.configValidation.classList.add(type);
  }
  if (message) {
    elements.configValidation.classList.add(isError ? 'error' : type);
  }
}

async function deleteSession(sessionId) {
  if (!confirm('Are you sure you want to delete this session?')) {
    return;
  }

  try {
    await fetchAPI(`/api/sessions/${sessionId}`, { method: 'DELETE' });
    loadSessionsData();
  } catch (error) {
    alert('Failed to delete session: ' + error.message);
  }
}

function viewSession(sessionId) {
  // For now, just show an alert. In a full implementation, this would open a modal
  alert(`Session details for ${sessionId} would be shown here`);
}

async function clearAllSessions() {
  if (!confirm('Are you sure you want to clear all sessions?')) {
    return;
  }

  try {
    await fetchAPI('/api/sessions', { method: 'DELETE' });
    loadSessionsData();
  } catch (error) {
    alert('Failed to clear sessions: ' + error.message);
  }
}

// Status polling
function startStatusPolling() {
  setInterval(async () => {
    try {
      const status = await fetchAPI('/api/status');
      updateSystemStatus(status);
    } catch (error) {
      showStatus('unhealthy', 'Connection lost');
    }
  }, 5000);
}

function showStatus(status, text) {
  const badge = elements.systemStatus;
  badge.className = 'status-badge ' + status;
  badge.querySelector('.status-text').textContent = text;
}

// Utility functions
function formatUptime(seconds) {
  if (!seconds) return '-';

  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function formatTime(isoString) {
  if (!isoString) return '-';
  return new Date(isoString).toLocaleString();
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ─── Overseer Tab Functions ────────────────────────────────────────────────────

let overseerRefreshTimer = null;

async function loadOverseerData() {
  try {
    // Use allSettled so one failing endpoint doesn't hide the other
    const [overviewResult, anomaliesResult] = await Promise.allSettled([
      fetchAPI('/api/overseer/overview'),
      fetchAPI('/api/overseer/anomalies'),
    ]);

    // If BOTH failed, treat as offline
    if (overviewResult.status === 'rejected' && anomaliesResult.status === 'rejected') {
      throw overviewResult.reason;
    }

    // Show content, hide offline banner
    document.getElementById('overseer-offline').style.display = 'none';
    document.getElementById('overseer-content').style.display = 'block';

    if (overviewResult.status === 'fulfilled') {
      renderOverseerOverview(overviewResult.value);
    }
    if (anomaliesResult.status === 'fulfilled') {
      renderOverseerAnomalies(anomaliesResult.value);
    }

    startActivityFeedPolling();

    // Start auto-refresh every 30s while tab is active
    clearInterval(overseerRefreshTimer);
    overseerRefreshTimer = setInterval(() => {
      if (currentTab === 'overseer') loadOverseerData();
      else clearInterval(overseerRefreshTimer);
    }, 30000);

  } catch (err) {
    console.error('Overseer fetch error:', err);
    document.getElementById('overseer-offline').style.display = 'flex';
    document.getElementById('overseer-content').style.display = 'none';
  }
}

function renderOverseerOverview(data) {
  // Health
  const score = data.system?.healthScore ?? '--';
  const status = data.system?.status ?? 'unknown';
  document.getElementById('ov-health-score').textContent = score;

  const badge = document.getElementById('ov-health-badge');
  badge.textContent = status.toUpperCase();
  badge.className = 'overseer-badge badge-' + status;

  // Costs
  const spend = data.costs?.dailySpendUsd ?? 0;
  const limit = data.costs?.dailyLimitUsd ?? 25;
  const pct = data.costs?.percentUsed ?? 0;
  document.getElementById('ov-daily-spend').textContent = '$' + spend.toFixed(2);
  document.getElementById('ov-spend-pct').textContent = Math.round(pct);
  document.getElementById('ov-spend-limit').textContent = limit;
  const bar = document.getElementById('ov-spend-bar');
  bar.style.width = Math.min(pct, 100) + '%';
  bar.className = 'account-progress-bar' + (pct >= 90 ? ' danger' : pct >= 70 ? ' warning' : '');

  // Anomalies count
  document.getElementById('ov-anomaly-count').textContent = data.anomalies?.active ?? 0;

  // Circuit breaker
  const cbState = data.circuitBreaker?.state ?? 'CLOSED';
  const cbEl = document.getElementById('ov-cb-state');
  cbEl.textContent = cbState;
  cbEl.style.color = cbState === 'CLOSED' ? 'var(--accent-success)' : cbState === 'OPEN' ? 'var(--accent-danger)' : 'var(--accent-warning)';
  document.getElementById('ov-cb-failures').textContent = data.circuitBreaker?.failures ?? 0;
  document.getElementById('ov-autofix').textContent = data.system?.canExecuteAutoFixes ? 'Yes' : 'No';

  // Monitoring
  document.getElementById('ov-mon-running').textContent = data.monitoring?.running ? 'Yes' : 'No';
  document.getElementById('ov-mon-last').textContent = data.monitoring?.lastCheck
    ? new Date(data.monitoring.lastCheck).toLocaleTimeString()
    : 'Never';
  document.getElementById('ov-mon-checks').textContent = data.monitoring?.checksCompleted ?? 0;

  // Recommendations
  const recs = data.recommendations || [];
  const recsContainer = document.getElementById('ov-recommendations');
  if (recs.length > 0) {
    recsContainer.style.display = 'block';
    document.getElementById('ov-recommendations-list').innerHTML = recs.map(r =>
      `<div class="provider-item" style="margin-bottom:8px;border-left:3px solid var(--accent-warning);padding-left:12px;">${escapeHtml(r)}</div>`
    ).join('');
  } else {
    recsContainer.style.display = 'none';
  }
}

function renderOverseerAnomalies(data) {
  const list = document.getElementById('ov-anomalies-list');
  const anomalies = data.anomalies || [];

  if (anomalies.length === 0) {
    list.innerHTML = '<div class="empty">No anomalies — system looking good ✅</div>';
    return;
  }

  const severityColors = {
    emergency: 'var(--accent-danger)',
    critical: '#ef4444',
    warning: 'var(--accent-warning)',
    info: 'var(--accent-success)',
  };

  list.innerHTML = anomalies.slice(0, 20).map(a => `
    <div class="provider-item" style="margin-bottom:8px;border-left:3px solid ${severityColors[a.severity] || '#888'};">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>${escapeHtml(a.type || 'anomaly')}</strong>
        <span class="overseer-badge badge-${a.severity}" style="font-size:0.7rem;">${(a.severity || '').toUpperCase()}</span>
      </div>
      <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:4px;">${escapeHtml(a.description || '')}</div>
      <div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px;">${a.detectedAt ? new Date(a.detectedAt).toLocaleString() : ''} · ${a.status || ''}</div>
    </div>
  `).join('');
}

async function forceOverseerCheck() {
  const btn = document.getElementById('ov-refresh-btn');
  btn.disabled = true;
  btn.textContent = '⏳ Running...';
  try {
    await fetchAPI('/api/overseer/refresh', { method: 'POST' });
    await loadOverseerData();
  } catch (err) {
    console.error('Force check failed:', err);
  }
  btn.disabled = false;
  btn.textContent = '🔄 Force Check';
}

// ─── Overseer Activity Feed ──────────────────────────────────────────────────

let activityFeedTimer = null;
let lastActivityId = 0;

async function pollActivityFeed() {
  try {
    const data = await fetchAPI(`/api/overseer/activity?since=${lastActivityId}`);
    const entries = data.entries || [];

    if (entries.length > 0) {
      const feed = document.getElementById('ov-activity-feed');

      // Remove "Waiting..." placeholder
      const empty = feed.querySelector('.ov-feed-empty');
      if (empty) empty.remove();

      for (const entry of entries) {
        const el = document.createElement('div');
        el.className = `ov-feed-entry ov-feed-${entry.level}`;

        const time = new Date(entry.timestamp).toLocaleTimeString();
        const levelIcon = { info: 'ℹ️', warn: '⚠️', error: '🔴', success: '✅' }[entry.level] || '•';

        el.innerHTML = `
          <span class="ov-feed-time">${time}</span>
          <span class="ov-feed-icon">${levelIcon}</span>
          <span class="ov-feed-source">[${escapeHtml(entry.source)}]</span>
          <span class="ov-feed-msg">${escapeHtml(entry.message)}</span>
        `;
        feed.appendChild(el);

        // Keep only the last 50 visible entries
        while (feed.children.length > 50) {
          feed.removeChild(feed.firstChild);
        }
      }

      // Auto-scroll to bottom
      feed.scrollTop = feed.scrollHeight;

      // Update last seen ID
      lastActivityId = entries[entries.length - 1].id;
    }

    // Update status indicator
    const status = document.getElementById('ov-feed-status');
    if (status) status.textContent = `Live · ${new Date().toLocaleTimeString()}`;

  } catch (err) {
    // Silently skip — overseer offline handled elsewhere
  }
}

function startActivityFeedPolling() {
  clearInterval(activityFeedTimer);
  lastActivityId = 0; // Reset on tab switch
  // Clear feed
  const feed = document.getElementById('ov-activity-feed');
  if (feed) feed.innerHTML = '<div class="ov-feed-empty">Connecting to overseer...</div>';
  // Initial fetch
  pollActivityFeed();
  // Poll every 5 seconds
  activityFeedTimer = setInterval(() => {
    if (currentTab === 'overseer') pollActivityFeed();
    else clearInterval(activityFeedTimer);
  }, 5000);
}
