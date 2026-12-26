'use strict';

/**
 * AirIsDrop — Admin Audit Console Client
 * Strict XSS-safe rendering: uses createElement + textContent only.
 * Never persists or displays plaintext passwords or raw credentials.
 */
(function () {
  const SESSION_TOKEN_KEY = 'airisdrop_admin_audit_token';
  const SESSION_ROLE_KEY = 'airisdrop_admin_audit_role';

  const API_BASE = (function () {
    if (window.__AIRISDROP_API_BASE) return String(window.__AIRISDROP_API_BASE).replace(/\/+$/, '');
    if (window.AIRISDROP_API_BASE) return String(window.AIRISDROP_API_BASE).replace(/\/+$/, '');
    return window.location.origin;
  })();

  const state = {
    token: sessionStorage.getItem(SESSION_TOKEN_KEY) || '',
    activeTab: 'frontend',
    cache: {},
  };

  const loginSection = document.getElementById('admin-login-section');
  const dashboardSection = document.getElementById('admin-dashboard-section');
  const loginForm = document.getElementById('admin-login-form');
  const emailInput = document.getElementById('admin-email');
  const passwordInput = document.getElementById('admin-password');
  const loginError = document.getElementById('admin-login-error');
  const logoutBtn = document.getElementById('btn-admin-logout');
  const guestLinks = document.getElementById('admin-guest-links');
  const refreshBtn = document.getElementById('btn-refresh-audit');
  const sessionMeta = document.getElementById('admin-session-meta');
  const statusBanner = document.getElementById('audit-status-banner');
  const panelRoot = document.getElementById('audit-panel-root');
  const tabButtons = Array.from(document.querySelectorAll('.audit-tab'));

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function showBanner(msg) {
    if (!msg) {
      statusBanner.classList.add('hidden');
      statusBanner.textContent = '';
      return;
    }
    statusBanner.textContent = msg;
    statusBanner.classList.remove('hidden');
  }

  function setAuthenticatedView(isAuthed) {
    if (isAuthed) {
      loginSection.classList.add('hidden');
      dashboardSection.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');
      if (guestLinks) guestLinks.classList.add('hidden');
      sessionMeta.textContent = 'Role: ' + (sessionStorage.getItem(SESSION_ROLE_KEY) || 'admin_auditor') + ' | Redacted Read-Only Audit Mode';
    } else {
      dashboardSection.classList.add('hidden');
      logoutBtn.classList.add('hidden');
      if (guestLinks) guestLinks.classList.remove('hidden');
      loginSection.classList.remove('hidden');
      sessionMeta.textContent = '';
      clearEl(panelRoot);
    }
  }

  async function apiFetch(path, options) {
    const opts = options || {};
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (state.token) {
      headers.Authorization = 'Bearer ' + state.token;
    }
    const resp = await fetch(API_BASE + path, Object.assign({}, opts, { headers }));
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.detail || data.error || ('HTTP ' + resp.status));
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  function renderKeyValueCards(items) {
    const grid = makeEl('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-5');
    items.forEach(function (item) {
      const card = makeEl('div', 'p-3.5 rounded-lg bg-slate-950 border border-slate-800 min-w-0');
      card.appendChild(makeEl('div', 'text-xs uppercase tracking-wider text-slate-400', item.label));
      card.appendChild(makeEl('div', 'text-lg font-bold text-white mt-1 break-all', item.value));
      grid.appendChild(card);
    });
    return grid;
  }

  function renderTable(headers, rows) {
    const wrap = makeEl('div', 'overflow-x-auto border border-slate-800 rounded-lg');
    const table = makeEl('table', 'w-full text-left text-sm');
    const thead = makeEl('thead', 'bg-slate-950 text-slate-300 text-xs uppercase');
    const headTr = document.createElement('tr');
    headers.forEach(function (h) {
      headTr.appendChild(makeEl('th', 'px-3 py-2.5 border-b border-slate-800', h));
    });
    thead.appendChild(headTr);
    table.appendChild(thead);

    const tbody = makeEl('tbody', 'divide-y divide-slate-800/80');
    rows.forEach(function (row) {
      const tr = document.createElement('tr');
      row.forEach(function (cell) {
        tr.appendChild(makeEl('td', 'px-3 py-2 text-slate-200 break-all', cell));
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderFrontendTab(data) {
    clearEl(panelRoot);
    const s = data.summary || {};
    panelRoot.appendChild(renderKeyValueCards([
      { label: 'HTML Pages', value: s.htmlPagesCount },
      { label: 'Zero Tailwind CDN', value: s.zeroRuntimeTailwindCdn ? 'PASS' : 'FAIL (' + s.tailwindCdnHits + ')' },
      { label: 'Compiled CSS Linked', value: s.compiledCssLinked + '/' + s.htmlPagesCount },
      { label: 'CSP Configured', value: s.cspConfigured ? 'YES' : 'NO' },
    ]));
    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mb-2', 'Page Asset Audit'));
    panelRoot.appendChild(renderTable(
      ['Page', 'Compiled CSS', 'Runtime Tailwind CDN'],
      (data.pages || []).map(function (p) {
        return [p.page, p.hasCompiledCss ? 'YES' : 'NO', p.hasTailwindCdn ? 'YES (FAIL)' : 'NO (OK)'];
      })
    ));
  }

  function renderBackendTab(data) {
    clearEl(panelRoot);
    const rt = data.runtime || {};
    const m = data.metrics || {};
    const dlq = data.webhookRetryQueue?.stats || {};
    const bio = data.biometricTelemetry || {};
    const bands = bio.matchBands || {};
    const pt = bio.pipelineTransitions || {};
    panelRoot.appendChild(renderKeyValueCards([
      { label: 'MySQL Connected', value: data.database?.connected ? 'OK (' + data.database.latencyMs + 'ms)' : 'DOWN' },
      { label: 'Uptime / RSS', value: (rt.uptimeSeconds || 0) + 's / ' + (rt.rssMb || 0) + ' MB' },
      { label: '401 / 403 / 413 / 5xx', value: [m.status401 || 0, m.status403 || 0, m.status413 || 0, m.status5xx || 0].join(' / ') },
      { label: 'Webhook Queue / DLQ', value: (dlq.pending || 0) + ' pending / ' + (dlq.dlq || 0) + ' DLQ' },
      { label: 'Biometric Checks / Spoofs', value: (bio.totalVerifications || 0) + ' checks / ' + (bio.spoofBlocked || 0) + ' spoof' },
      { label: 'Match Bands (<70/85/95/+)', value: [bands.lt_0_70 || 0, bands['0_70_to_0_85'] || 0, bands['0_85_to_0_95'] || 0, bands.gte_0_95 || 0].join(' / ') },
      { label: 'Bio Avg Latency', value: (bio.avgLatencyMs || 0) + ' ms' },
      { label: 'Lockouts / Replays', value: (bio.lockoutTriggered || 0) + ' / ' + (bio.replayBlocked || 0) },
      { label: 'Pipeline (Hib/Rel/Mis/Exp)', value: [pt.hibernate_waits || 0, pt.gesture_releases || 0, pt.identity_mismatches || 0, pt.expired_status_blocks || 0].join(' / ') },
    ]));
    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mb-2', 'Recent Redacted Logs'));
    panelRoot.appendChild(renderTable(
      ['Timestamp', 'Level', 'Message', 'Request ID'],
      (data.recentLogs || []).slice(0, 20).map(function (l) {
        return [l.timestamp || '', l.level || '', l.message || '', l.requestId || ''];
      })
    ));
  }

  function renderDatabaseTab(data) {
    clearEl(panelRoot);
    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mb-2', 'Core Table Row Counts'));
    panelRoot.appendChild(renderTable(
      ['Table', 'Exists', 'Rows', 'Note'],
      (data.tableCounts || []).map(function (t) {
        return [t.table, t.exists ? 'YES' : 'NO', t.rows, t.note || '-'];
      })
    ));
    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2', 'Masked User Summary (No Secrets/Hashes)'));
    panelRoot.appendChild(renderTable(
      ['ID', 'Username', 'Masked Email', 'Plan', 'Role'],
      (data.maskedUsers || []).map(function (u) {
        return [u.id, u.username, u.emailMasked, u.planTier, u.role];
      })
    ));
  }

  function renderRepoTab(data) {
    clearEl(panelRoot);
    panelRoot.appendChild(renderKeyValueCards([
      { label: 'HEAD Commit', value: data.headCommit || 'unknown' },
      { label: 'Route Modules', value: (data.routeModules || []).length },
      { label: 'Public JS Modules', value: data.publicJsCount || 0 },
      { label: 'Active Invariants', value: (data.invariants || []).length },
    ]));
    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mb-2', 'Invariant Scorecard'));
    panelRoot.appendChild(renderTable(
      ['ID', 'Status', 'Description'],
      (data.invariants || []).map(function (inv) {
        return [inv.id, inv.status, inv.label];
      })
    ));
  }

  async function loadTab(tab, forceRefresh) {
    state.activeTab = tab;
    tabButtons.forEach(function (btn) {
      const isSelected = btn.getAttribute('data-audit-tab') === tab;
      btn.className = isSelected
        ? 'audit-tab px-4 py-2 min-h-[44px] rounded-lg text-sm font-semibold bg-indigo-600 text-white'
        : 'audit-tab px-4 py-2 min-h-[44px] rounded-lg text-sm font-semibold bg-slate-800 text-slate-300 hover:text-white';
    });

    showBanner('');
    clearEl(panelRoot);
    panelRoot.appendChild(makeEl('div', 'text-sm text-slate-400', 'Loading ' + tab + ' audit...'));

    try {
      const data = (!forceRefresh && state.cache[tab])
        ? state.cache[tab]
        : await apiFetch('/api/admin/audit/' + tab);
      state.cache[tab] = data;

      if (tab === 'frontend') renderFrontendTab(data);
      else if (tab === 'backend') renderBackendTab(data);
      else if (tab === 'database') renderDatabaseTab(data);
      else if (tab === 'repo') renderRepoTab(data);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        sessionStorage.removeItem(SESSION_ROLE_KEY);
        state.token = '';
        setAuthenticatedView(false);
        return;
      }
      clearEl(panelRoot);
      showBanner('Audit request failed: ' + err.message);
    }
  }

  loginForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    loginError.classList.add('hidden');
    loginError.textContent = '';

    const email = (emailInput.value || '').trim();
    const password = passwordInput.value || '';
    passwordInput.value = ''; // clear immediately; never keep plaintext password in DOM

    try {
      const res = await apiFetch('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ email: email, password: password }),
      });
      state.token = res.adminToken;
      sessionStorage.setItem(SESSION_TOKEN_KEY, res.adminToken);
      sessionStorage.setItem(SESSION_ROLE_KEY, res.role || 'admin_auditor');
      setAuthenticatedView(true);
      await loadTab('frontend', true);
    } catch (err) {
      loginError.textContent = err.message || 'Authentication failed';
      loginError.classList.remove('hidden');
    }
  });

  logoutBtn.addEventListener('click', function () {
    state.token = '';
    state.cache = {};
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
    sessionStorage.removeItem(SESSION_ROLE_KEY);
    setAuthenticatedView(false);
  });

  refreshBtn.addEventListener('click', function () {
    state.cache = {};
    loadTab(state.activeTab, true);
  });

  tabButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      const tab = btn.getAttribute('data-audit-tab');
      if (tab) loadTab(tab, false);
    });
  });

  if (state.token) {
    setAuthenticatedView(true);
    loadTab('frontend', true);
  } else {
    setAuthenticatedView(false);
  }
})();
