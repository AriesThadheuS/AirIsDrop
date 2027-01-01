'use strict';

/**
 * AirIsDrop — Admin Audit Console Client
 * Strict XSS-safe rendering: uses createElement + textContent only.
 * Never persists or displays plaintext passwords or raw credentials.
 */
(function () {
  const SESSION_TOKEN_KEY = 'airisdrop_admin_audit_token';
  const SESSION_ROLE_KEY = 'airisdrop_admin_audit_role';
  const AI_MODEL_KEY = 'airisdrop_admin_ai_model';

  const FRONTEND_BUILD = '20261228-18';
  const API_BASE = (function () {
    if (window.__AIRISDROP_API_BASE) return String(window.__AIRISDROP_API_BASE).replace(/\/+$/, '');
    if (window.AIRISDROP_API_BASE) return String(window.AIRISDROP_API_BASE).replace(/\/+$/, '');
    return window.location.origin;
  })();

  const DEFAULT_ALL_MODELS = [
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'qwen/qwen3-32b',
  ];

  const state = {
    token: sessionStorage.getItem(SESSION_TOKEN_KEY) || '',
    debugToken: '',
    lastDiagnostic: null,
    activeTab: 'frontend',
    selectedModel: sessionStorage.getItem(AI_MODEL_KEY) || 'gemini-2.5-flash',
    availableModels: DEFAULT_ALL_MODELS.slice(),
    cache: {},
  };

  const loginSection = document.getElementById('admin-login-section');
  const dashboardSection = document.getElementById('admin-dashboard-section');
  const loginForm = document.getElementById('admin-login-form');
  const submitBtn = document.getElementById('btn-admin-submit');
  const apiDot = document.getElementById('admin-api-status-dot');
  const apiText = document.getElementById('admin-api-status-text');
  const emailInput = document.getElementById('admin-email');
  const passwordInput = document.getElementById('admin-password');
  const loginError = document.getElementById('admin-login-error');
  const logoutBtn = document.getElementById('btn-admin-logout');
  const guestLinks = document.getElementById('admin-guest-links');
  const refreshBtn = document.getElementById('btn-refresh-audit');
  const telegramToggleBtn = document.getElementById('btn-telegram-toggle');
  const sessionMeta = document.getElementById('admin-session-meta');
  const statusBanner = document.getElementById('audit-status-banner');
  const panelRoot = document.getElementById('audit-panel-root');
  const debugTokenInput = document.getElementById('admin-debug-token');
  const testRbacBtn = document.getElementById('btn-test-rbac');
  const clearDebugBtn = document.getElementById('btn-clear-debug-token');
  const copyDiagBtn = document.getElementById('btn-copy-admin-diag');
  const diagStatusEl = document.getElementById('admin-diag-status');
  const deployCommitEl = document.getElementById('deploy-commit-sha');
  const deployTimestampEl = document.getElementById('deploy-timestamp');
  const deployHealthEl = document.getElementById('deploy-health-badge');
  const deployRefreshBtn = document.getElementById('btn-deploy-refresh');
  const aiTabLabelEl = document.getElementById('admin-ai-tab-label');
  const aiProvenanceEl = document.getElementById('admin-ai-provenance');
  const aiModelSelectEl = document.getElementById('admin-ai-model-select');
  const aiFetchModelsBtn = document.getElementById('btn-fetch-ai-models');
  const aiAuditBtn = document.getElementById('btn-audit-with-ai');
  const aiFixBtn = document.getElementById('btn-fix-with-ai');
  const aiPromptAuditBtn = document.getElementById('btn-prompt-audit');
  const aiOutputEl = document.getElementById('admin-ai-output');
  const tabButtons = Array.from(document.querySelectorAll('.audit-tab'));

  function getEffectiveModels(extraModels) {
    const merged = [];
    const seen = new Set();
    const pushId = (m) => {
      const id = typeof m === 'string' ? m.trim() : String(m?.id || '').trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        merged.push(id);
      }
    };
    if (Array.isArray(extraModels)) extraModels.forEach(pushId);
    pushId(state.selectedModel);
    (state.availableModels || []).forEach(pushId);
    DEFAULT_ALL_MODELS.forEach(pushId);
    return merged;
  }

  function getActiveProviderHint() {
    const slots = state.latestPool?.slots || [];
    const active = slots.find((s) => s.hasKey && s.state === 'ACTIVE') || slots.find((s) => s.hasKey);
    return active?.provider || (/^(llama|qwen|mixtral)/i.test(state.selectedModel) ? 'groq' : 'gemini');
  }

  function syncModelSelectors(modelList) {
    const ids = getEffectiveModels(modelList);
    state.availableModels = ids;
    const targets = [
      aiModelSelectEl,
      document.getElementById('gemini-pool-model-select'),
      document.getElementById('admin-ai-inline-model-select'),
    ].filter(Boolean);
    targets.forEach(function (sel) {
      clearEl(sel);
      ids.forEach(function (id) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = id;
        opt.style.backgroundColor = '#0f172a';
        opt.style.color = '#f8fafc';
        if (id === state.selectedModel) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.value = state.selectedModel;
    });
  }

  function setSelectedModel(modelId) {
    const clean = String(modelId || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';
    state.selectedModel = clean;
    try { sessionStorage.setItem(AI_MODEL_KEY, clean); } catch (_) {}
    syncModelSelectors();
    if (aiProvenanceEl && (aiProvenanceEl.textContent === 'ready' || aiProvenanceEl.textContent.includes('·'))) {
      aiProvenanceEl.textContent = getActiveProviderHint() + ' · ' + clean;
    }
  }

  async function fetchAvailableModels(slotIndex) {
    try {
      const q = (slotIndex !== undefined && slotIndex !== null) ? ('?slotIndex=' + encodeURIComponent(String(slotIndex))) : '';
      const res = await apiFetch('/api/admin/gemini-pool/models' + q);
      if (Array.isArray(res.models) && res.models.length > 0) {
        const provLabel = res.provider === 'groq' ? 'Groq' : 'Gemini';
        const fetchedIds = res.models.map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean);
        if (fetchedIds.length > 0 && !fetchedIds.includes(state.selectedModel)) {
          state.selectedModel = fetchedIds[0];
          try { sessionStorage.setItem(AI_MODEL_KEY, state.selectedModel); } catch (_) {}
        }
        syncModelSelectors(res.models);
        if (aiProvenanceEl) aiProvenanceEl.textContent = (res.provider || getActiveProviderHint()) + ' · ' + state.selectedModel;
        showBanner('Fetched ' + res.models.length + ' ' + provLabel + ' model(s) (' + (res.source || 'curated') + '). Active model: ' + state.selectedModel);
      }
    } catch (err) {
      showBanner('Model fetch failed: ' + err.message);
    }
  }

  if (aiModelSelectEl) {
    syncModelSelectors();
    aiModelSelectEl.addEventListener('change', function () {
      setSelectedModel(aiModelSelectEl.value);
    });
  }
  if (aiFetchModelsBtn) {
    aiFetchModelsBtn.addEventListener('click', function () {
      fetchAvailableModels();
    });
  }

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
    const targetUrl = API_BASE + path;
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (state.token) {
      headers.Authorization = 'Bearer ' + state.token;
    } else if (state.debugToken) {
      headers['X-Admin-Debug-Token'] = state.debugToken;
    }
    const reqInit = Object.assign({ cache: 'no-store' }, opts, { headers });
    const method = String(reqInit.method || 'GET').toUpperCase();
    const canRetryTransient = method === 'GET' || path === '/api/admin/ai/audit-tab' || path === '/api/admin/ai/fix-tab';

    let resp;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        resp = await fetch(targetUrl, reqInit);
        if ((resp.status === 502 || resp.status === 503) && canRetryTransient && attempt === 0 && !reqInit.signal?.aborted) {
          await new Promise(function (r) { setTimeout(r, 1500); });
          continue;
        }
        break;
      } catch (netErr) {
        if (netErr?.name === 'AbortError') throw netErr;
        if (canRetryTransient && attempt === 0 && !reqInit.signal?.aborted) {
          await new Promise(function (r) { setTimeout(r, 1500); });
          continue;
        }
        const diag = {
          status: 0,
          code: 'NETWORK_OR_CORS_ERROR',
          timestamp: new Date().toISOString(),
          serviceId: 'srv-dc6fr497lnhs73f1e7hg',
          route: path,
          targetUrl: targetUrl,
          apiBase: API_BASE,
          origin: window.location.origin,
          online: typeof navigator !== 'undefined' ? navigator.onLine : true,
        };
        state.lastDiagnostic = diag;
        const err = new Error('0 NETWORK_OR_CORS_ERROR: ' + (netErr?.message || 'Backend unreachable'));
        err.status = 0;
        err.code = 'NETWORK_OR_CORS_ERROR';
        err.diagnostic = diag;
        throw err;
      }
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const code = data.code || data.error_type || ('HTTP_' + resp.status);
      const diag = {
        status: resp.status,
        code: code,
        timestamp: new Date().toISOString(),
        serviceId: 'srv-dc6fr497lnhs73f1e7hg',
        route: path,
        targetUrl: targetUrl,
        apiBase: API_BASE,
        origin: window.location.origin,
        online: typeof navigator !== 'undefined' ? navigator.onLine : true,
      };
      state.lastDiagnostic = diag;
      const msg = resp.status + ' ' + code + (data.detail ? ' — ' + data.detail : '');
      const err = new Error(msg);
      err.status = resp.status;
      err.code = code;
      err.data = data;
      err.diagnostic = diag;
      throw err;
    }
    state.lastDiagnostic = {
      status: resp.status,
      code: 'OK',
      timestamp: new Date().toISOString(),
      serviceId: 'srv-dc6fr497lnhs73f1e7hg',
      route: path,
      targetUrl: targetUrl,
      apiBase: API_BASE,
      origin: window.location.origin,
      online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    };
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
    const passLabel = typeof s.passingChecks === 'number' ? (s.passingChecks + '/' + s.totalChecks) : (s.compiledCssLinked + '/' + s.htmlPagesCount);
    panelRoot.appendChild(renderKeyValueCards([
      { label: 'HTML Pages', value: s.htmlPagesCount },
      { label: 'Zero Tailwind CDN', value: s.zeroRuntimeTailwindCdn ? 'PASS' : 'FAIL (' + s.tailwindCdnHits + ')' },
      { label: 'Compiled CSS Linked', value: s.compiledCssLinked + '/' + s.htmlPagesCount },
      { label: 'Checks Passing', value: passLabel },
      { label: 'CSP Configured', value: s.cspConfigured ? 'YES' : 'NO' },
    ]));
    if (Array.isArray(data.failingChecks) && data.failingChecks.length > 0) {
      const failBox = makeEl('div', 'p-3 rounded-lg bg-rose-950/35 border border-rose-700/60 mb-3 text-xs space-y-1');
      failBox.appendChild(makeEl('div', 'font-bold text-rose-300', 'Failing Check Diagnostics (' + data.failingChecks.length + ')'));
      data.failingChecks.forEach(function (fc) {
        failBox.appendChild(makeEl('div', 'text-rose-200 font-mono',
          '[' + (fc.statusCode || 500) + '] ' + fc.name + ' (' + fc.endpoint + '): ' + fc.reason));
      });
      panelRoot.appendChild(failBox);
    }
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
      { label: 'DB Connected', value: data.database?.connected ? 'OK (' + data.database.latencyMs + 'ms)' : 'DOWN' },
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

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SECRET_CLIENT_RE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|.*tfstate.*|terraform\.tfvars|.*service-account.*\.json|node_modules\/)/i;

  function makeSvgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (k) {
      el.setAttribute(k, String(attrs[k]));
    });
    return el;
  }

  function redactClientFolderFiles(fileList) {
    const files = [];
    let skippedSecrets = 0;
    Array.from(fileList || []).forEach(function (f) {
      const rel = f.webkitRelativePath || f.name || '';
      if (!rel || SECRET_CLIENT_RE.test(rel)) {
        skippedSecrets += 1;
        return;
      }
      if (files.length < 250) {
        const dot = rel.lastIndexOf('.');
        files.push({
          path: rel.slice(0, 160),
          ext: dot >= 0 ? rel.slice(dot + 1, dot + 12) : '',
          role: rel.includes('server/') ? 'backend' : (rel.includes('public/') ? 'frontend' : 'config'),
        });
      }
    });
    return { files, skippedSecrets };
  }

  function renderStudioTab(data) {
    clearEl(panelRoot);
    const graph = data.graph || {};
    const faults = data.faults || graph.faults || [];
    const pool = data.geminiPool || {};
    const synthesisMode = data.synthesisMode || graph.synthesisMode || 'deterministic-fallback';
    const fallbackReason = data.fallbackReason || graph.fallbackReason || null;
    const attemptedSlots = data.attemptedSlots || graph.attemptedSlots || [];
    const activeProvider = data.provider || graph.provider || (synthesisMode.startsWith('groq') ? 'groq' : 'gemini');
    const isAiLive = /-live$|-rotated$/.test(synthesisMode);
    const slotNum = typeof graph.slotUsed === 'number'
      ? (graph.slotUsed + 1)
      : (typeof graph.geminiSlotUsed === 'number' ? (graph.geminiSlotUsed + 1) : ((pool.activeIndex || 0) + 1));

    panelRoot.appendChild(renderKeyValueCards([
      { label: 'Synthesis Provenance', value: isAiLive ? ('LIVE ' + activeProvider.toUpperCase() + ' · SLOT #' + slotNum) : ('FALLBACK ONLY · ' + (fallbackReason || 'OFFLINE')) },
      { label: 'Scanned Files', value: data.scan?.filesCount || graph.scannedFilesCount || 0 },
      { label: 'RED Fault Nodes', value: (graph.nodes || []).filter(function (n) { return n.fault; }).length },
      { label: 'Multi-API Pool', value: (pool.activeCount || 0) + '/' + (pool.configuredSlots || 0) + ' ACTIVE (' + (pool.cooldownCount || 0) + ' cooldown)' },
    ]));

    // Autonomous Folder-Path Scanner Bar (Workspace-Contained)
    const agentBar = makeEl('div', 'mb-4 p-3 rounded-xl bg-slate-950 border border-indigo-500/40 space-y-2');
    agentBar.appendChild(makeEl('div', 'text-xs font-bold uppercase tracking-wider text-indigo-300', 'Autonomous Folder-Path Agent (Multi-API Gemini + Groq Rotation)'));
    const agentRow = makeEl('div', 'flex flex-wrap items-center gap-2');
    const folderPathInput = makeEl('input', 'admin-input flex-1 min-w-[200px]');
    folderPathInput.id = 'agent-folder-path';
    folderPathInput.type = 'text';
    folderPathInput.placeholder = 'Workspace path (e.g. D:\\AirIsDrop, ., server, public, sql)';
    folderPathInput.value = state.agentFolderPath || data.scan?.folderPath || 'D:\\AirIsDrop';
    const scanBtn = makeEl('button', 'admin-btn-ai', 'Scan & Synthesize (Multi-API)');
    scanBtn.id = 'btn-agent-scan';
    scanBtn.type = 'button';
    agentRow.appendChild(folderPathInput);
    agentRow.appendChild(scanBtn);
    ['D:\\AirIsDrop', '.', 'server', 'public', 'sql'].forEach(function (preset) {
      const pBtn = makeEl('button', 'admin-btn-ghost', preset === '.' ? 'Root (.)' : preset);
      pBtn.type = 'button';
      pBtn.addEventListener('click', function () {
        folderPathInput.value = preset;
        state.agentFolderPath = preset;
      });
      agentRow.appendChild(pBtn);
    });
    agentBar.appendChild(agentRow);
    panelRoot.appendChild(agentBar);

    // Synthesis Provenance & Active Slot / 24h Refill Strip
    const provBar = makeEl('div', 'mb-4 p-3 rounded-lg border flex flex-wrap items-center justify-between gap-3 ' +
      (isAiLive ? 'bg-emerald-950/30 border-emerald-600/50 text-emerald-200' : 'bg-amber-950/40 border-amber-600/60 text-amber-200'));
    const provText = makeEl('div', 'text-xs font-mono space-y-0.5');
    provText.appendChild(makeEl('div', 'font-bold',
      isAiLive
        ? ('SYNTHESIS: ' + synthesisMode.toUpperCase() + ' (' + activeProvider + ' · Slot #' + slotNum + ' · ' + (graph.modelUsed || state.selectedModel) + ')')
        : ('FALLBACK ONLY — Reason: ' + (fallbackReason || 'UNCONFIGURED'))));
    if (attemptedSlots.length > 0) {
      provText.appendChild(makeEl('div', 'text-[11px] opacity-85', 'Attempted: ' + attemptedSlots.join(' -> ')));
    }
    const synthNowBtn = makeEl('button', 'px-3.5 py-2 min-h-[44px] rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold transition', 'Synthesize via Multi-API Pool');
    synthNowBtn.type = 'button';
    provBar.appendChild(provText);
    provBar.appendChild(synthNowBtn);
    panelRoot.appendChild(provBar);

    if (Array.isArray(graph.geminiInsights) && graph.geminiInsights.length > 0) {
      const insBox = makeEl('div', 'mb-4 p-3 rounded-lg bg-slate-950 border border-cyan-500/30 space-y-1');
      insBox.appendChild(makeEl('div', 'text-xs font-bold uppercase tracking-wider text-cyan-300', 'Gemini Live Architecture Insights'));
      graph.geminiInsights.forEach(function (line) {
        insBox.appendChild(makeEl('div', 'text-xs text-slate-200', '• ' + line));
      });
      panelRoot.appendChild(insBox);
    }

    // Controls: Folder Upload + Zoom + Pause/Replay
    const toolbar = makeEl('div', 'flex flex-wrap items-center justify-between gap-3 mb-4 p-3 rounded-lg bg-slate-950 border border-slate-800');
    const uploadWrap = makeEl('div', 'flex flex-wrap items-center gap-2');
    const folderInput = document.createElement('input');
    folderInput.type = 'file';
    folderInput.multiple = true;
    folderInput.setAttribute('webkitdirectory', '');
    folderInput.className = 'hidden';
    const uploadBtn = makeEl('button', 'px-3.5 py-2 min-h-[44px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition', 'Upload AirIsDrop Project Folder');
    uploadBtn.type = 'button';
    const uploadHint = makeEl('span', 'text-xs text-slate-400', 'Client-side strips .env, PEMs, keys & node_modules');
    uploadWrap.appendChild(folderInput);
    uploadWrap.appendChild(uploadBtn);
    uploadWrap.appendChild(uploadHint);

    const viewWrap = makeEl('div', 'flex flex-wrap items-center gap-2');
    const pauseBtn = makeEl('button', 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold', 'Pause Pulses');
    pauseBtn.type = 'button';
    const zoomInBtn = makeEl('button', 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold', 'Zoom +');
    zoomInBtn.type = 'button';
    const zoomOutBtn = makeEl('button', 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold', 'Zoom -');
    zoomOutBtn.type = 'button';
    const zoomResetBtn = makeEl('button', 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold', 'Reset');
    zoomResetBtn.type = 'button';
    viewWrap.appendChild(pauseBtn);
    viewWrap.appendChild(zoomInBtn);
    viewWrap.appendChild(zoomOutBtn);
    viewWrap.appendChild(zoomResetBtn);
    toolbar.appendChild(uploadWrap);
    toolbar.appendChild(viewWrap);
    panelRoot.appendChild(toolbar);

    // Fault Bar (Red pulse badges)
    const inspector = makeEl('div', 'mt-4 p-4 rounded-xl bg-slate-950 border border-slate-800');
    function showInspector(item, kind) {
      clearEl(inspector);
      inspector.appendChild(makeEl('div', 'text-xs uppercase tracking-wider ' + (item.fault ? 'text-rose-400 font-bold' : 'text-indigo-400 font-semibold'),
        (kind === 'edge' ? 'Edge Inspector' : 'Node Inspector') + (item.fault ? ' — FAULT DETECTED' : '')));
      inspector.appendChild(makeEl('h4', 'text-base font-bold text-white mt-1', item.label || item.id));
      if (item.purpose) inspector.appendChild(makeEl('p', 'text-sm text-slate-300 mt-1', item.purpose));
      if (item.file || item.symbol || item.analyzedBy) {
        const metaBox = makeEl('div', 'mt-2 p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono space-y-1');
        if (item.file) metaBox.appendChild(makeEl('div', 'text-cyan-300', 'File: ' + item.file + (item.symbol ? ' | Symbol: ' + item.symbol : '')));
        if (item.reason) metaBox.appendChild(makeEl('div', item.fault ? 'text-rose-300' : 'text-slate-300', 'Reason: ' + item.reason));
        if (item.fixLocation) metaBox.appendChild(makeEl('div', 'text-amber-300', 'Where to Fix: ' + item.fixLocation));
        if (item.fixHint) metaBox.appendChild(makeEl('div', 'text-emerald-300', 'Fix Hint: ' + item.fixHint));
        if (item.analyzedBy) metaBox.appendChild(makeEl('div', 'text-slate-400', 'Analyzed By: ' + item.analyzedBy));
        inspector.appendChild(metaBox);
      }
      if (item.geminiNote) inspector.appendChild(makeEl('p', 'text-xs text-cyan-300 mt-1 font-mono', 'AI Note: ' + item.geminiNote));
      if (kind === 'node') {
        const actRow = makeEl('div', 'flex flex-wrap gap-2 mt-3');
        const genPromptBtn = makeEl('button', 'admin-btn-ai', 'Generate Prompt for Node');
        genPromptBtn.type = 'button';
        genPromptBtn.addEventListener('click', function () {
          const folder = state.agentFolderPath || data.scan?.folderPath || 'D:\\AirIsDrop';
          const isStaging = item.id === 'staging-store';
          const isSignal = item.id === 'ws-signal';
          const expectedGreen = isStaging
            ? 'stagingAdapter.getStagingStatus() reports durable=true (DURABLE_GCS or DURABLE_S3), zero STAGING_MEMORY_FALLBACK, and kill -9 recovery = 0 data loss.'
            : (isSignal
              ? 'REDIS_ENABLED=true + REDIS_URL configured -> @socket.io/redis-adapter (MULTI_POD_REDIS) + atomic Redis INCR nonces.'
              : 'Node healthy, /health/ready=200, requireAdminPortal RBAC enforced, Deadfall 0 CULPRIT.');
          const actualDrift = item.fault
            ? ('[RED] ' + (item.reason || 'Fault detected') + ' | file=' + (item.file || 'unknown'))
            : 'GREEN (no active drift detected)';
          const rootCause = (isStaging || isSignal)
            ? 'Config/Env Drift on Render srv-dc6fr497lnhs73f1e7hg (code wiring already implemented; set required Render env vars & redeploy).'
            : ('Inspect ' + (item.file || folder) + ' (' + (item.symbol || item.id) + ').');
          const fixSteps = isStaging
            ? '1. Set STAGING_GCS_BUCKET (or STAGING_S3_BUCKET + creds) and STAGING_FAIL_CLOSED_IN_PROD=true on Render.\n2. Manual Deploy Render srv-dc6fr497lnhs73f1e7hg.\n3. Verify /health/ready reports staging.durable=true.'
            : (isSignal
              ? '1. Set REDIS_ENABLED=true and REDIS_URL in Render Environment.\n2. Manual Deploy Render srv-dc6fr497lnhs73f1e7hg.\n3. Verify /health/ready reports signaling.status=MULTI_POD_REDIS.'
              : ('1. Inspect ' + (item.fixLocation || item.file || folder) + '.\n2. Apply minimal patch and verify /health/ready + Deadfall 0 CULPRIT.'));
          const pText = [
            'Act as a Principal Full-Stack Security, Distributed Systems & Reliability Architect (14+ yrs) on AirIsDrop.',
            'Scope: folder="' + folder + '" | target="' + (item.label || item.id) + ' (' + item.id + ')"',
            'EXPECTED_GREEN_STATE: ' + expectedGreen,
            'ACTUAL_RED_DRIFT: ' + actualDrift,
            'ROOT_CAUSE_BREAKDOWN: ' + rootCause,
            'SMART_14YR_REMEDIATION_STEPS:\n' + fixSteps,
            'EXACT_COMMANDS:\nnpm run ci:verify-pipeline\nnpm run test:staging\nnpm run test:redis\nnode server/tests/admin_audit_console.test.cjs\nnode server/tests/deadfall_adversarial_audit.test.cjs\ncurl -sS https://airisdrop-1.onrender.com/health/ready',
            'INVARIANTS: Never expose raw secrets; preserve requireAdminPortal RBAC (401/403), parameterized SQL (WHERE id = ? OR firebase_uid = ?), utf8mb4_0900_ai_ci, and Deadfall 0 CULPRIT.'
          ].join('\n\n');
          const existing = inspector.querySelector('.admin-prompt-card');
          if (existing) existing.remove();
          inspector.appendChild(renderPromptBox('Node Architect Prompt (' + item.id + ' · 14+ yr Copy-Ready)', pText, Boolean(item.fault)));
        });
        const fixAssistBtn = makeEl('button', 'admin-btn-fix', 'Fix Assist');
        fixAssistBtn.type = 'button';
        fixAssistBtn.addEventListener('click', async function () {
          try {
            const res = await apiFetch('/api/admin/agent/fix-assist', {
              method: 'POST',
              body: JSON.stringify({ folderPath: state.agentFolderPath || '.', nodeId: item.id, confirm: false }),
            });
            const existing = inspector.querySelector('.admin-prompt-card');
            if (existing) existing.remove();
            inspector.appendChild(renderPromptBox(res.plan?.title || 'Fix Assist Plan', res.generatedPrompt || '', false));
          } catch (err) {
            showBanner('Fix Assist failed: ' + err.message);
          }
        });
        actRow.appendChild(genPromptBtn);
        actRow.appendChild(fixAssistBtn);
        inspector.appendChild(actRow);
      }
      if (Array.isArray(item.routes) && item.routes.length) {
        inspector.appendChild(makeEl('div', 'text-xs font-semibold text-slate-400 mt-3', 'Active Routes / Modules'));
        const ul = makeEl('ul', 'mt-1 space-y-1 text-xs font-mono text-cyan-300');
        item.routes.forEach(function (r) { ul.appendChild(makeEl('li', '', '• ' + r)); });
        inspector.appendChild(ul);
      }
      if (Array.isArray(item.formulas) && item.formulas.length) {
        inspector.appendChild(makeEl('div', 'text-xs font-semibold text-slate-400 mt-3', 'Strategies & Formulas'));
        const ulF = makeEl('ul', 'mt-1 space-y-1 text-xs font-mono text-emerald-300');
        item.formulas.forEach(function (f) { ulF.appendChild(makeEl('li', '', '▸ ' + f)); });
        inspector.appendChild(ulF);
      }
      const relatedFaults = faults.filter(function (flt) { return flt.nodeId === item.id; });
      if (relatedFaults.length) {
        inspector.appendChild(makeEl('div', 'text-xs font-semibold text-rose-400 mt-3', 'Active Fault Diagnostics'));
        relatedFaults.forEach(function (flt) {
          inspector.appendChild(makeEl('div', 'mt-1 p-2 rounded bg-rose-950/60 border border-rose-700 text-xs text-rose-200',
            '[' + flt.severity + '] ' + flt.code + ': ' + flt.message));
        });
      }
    }

    if (faults.length > 0) {
      const faultStrip = makeEl('div', 'flex flex-wrap gap-2 mb-4');
      faults.forEach(function (flt) {
        const badge = makeEl('button', 'px-3 py-1.5 rounded-full text-xs font-semibold border border-rose-500/60 bg-rose-950/70 text-rose-200 animate-pulse',
          '⚠ ' + flt.code + ' (' + flt.nodeId + ')');
        badge.type = 'button';
        badge.addEventListener('click', function () {
          const targetNode = (graph.nodes || []).find(function (n) { return n.id === flt.nodeId; });
          if (targetNode) showInspector(targetNode, 'node');
        });
        faultStrip.appendChild(badge);
      });
      panelRoot.appendChild(faultStrip);
    }

    // Eraser.io-style Interactive SVG Canvas
    const canvasWrap = makeEl('div', 'overflow-auto border border-slate-800 rounded-xl bg-slate-950 p-2');
    const svg = makeSvgEl('svg', { viewBox: '0 0 1120 350', class: 'w-full min-w-[780px] h-auto select-none' });
    const viewport = makeSvgEl('g', { transform: 'scale(1)' });
    svg.appendChild(viewport);

    (graph.lanes || []).forEach(function (lane) {
      viewport.appendChild(makeSvgEl('rect', {
        x: lane.x, y: 16, width: 244, height: 318, rx: 14,
        fill: '#0f172a', stroke: '#1e293b', 'stroke-width': 1.5,
      }));
      const t = makeSvgEl('text', { x: lane.x + 14, y: 42, fill: '#94a3b8', 'font-size': 12, 'font-weight': 'bold' });
      t.textContent = lane.title;
      viewport.appendChild(t);
    });

    const nodeById = {};
    (graph.nodes || []).forEach(function (n) { nodeById[n.id] = n; });
    const animEls = [];

    (graph.edges || []).forEach(function (edge) {
      const a = nodeById[edge.from];
      const b = nodeById[edge.to];
      if (!a || !b) return;
      const x1 = a.x + 200;
      const y1 = a.y + 40;
      const x2 = b.x;
      const y2 = b.y + 40;
      const mx = Math.round((x1 + x2) / 2);
      const d = 'M ' + x1 + ' ' + y1 + ' C ' + mx + ' ' + y1 + ', ' + mx + ' ' + y2 + ', ' + x2 + ' ' + y2;
      const pathEl = makeSvgEl('path', {
        d: d, fill: 'none',
        stroke: edge.fault ? '#f43f5e' : '#38bdf8',
        'stroke-width': edge.fault ? 2.5 : 2,
        'stroke-dasharray': '6 5',
        class: 'cursor-pointer',
      });
      const anim = makeSvgEl('animate', {
        attributeName: 'stroke-dashoffset', from: '22', to: '0', dur: edge.fault ? '0.7s' : '1.4s', repeatCount: 'indefinite',
      });
      pathEl.appendChild(anim);
      animEls.push(anim);
      pathEl.addEventListener('click', function () {
        showInspector({
          id: edge.id, label: edge.from + ' -> ' + edge.to + ' (' + edge.label + ')',
          fault: edge.fault,
          purpose: 'Animated data/control flow edge between ' + edge.from + ' and ' + edge.to + '.',
          routes: [edge.label],
          formulas: ['Click connected nodes for exact cryptographic/CV formulas'],
        }, 'edge');
      });
      viewport.appendChild(pathEl);
    });

    (graph.nodes || []).forEach(function (node) {
      const g = makeSvgEl('g', { class: 'cursor-pointer' });
      const rect = makeSvgEl('rect', {
        x: node.x, y: node.y, width: 200, height: 80, rx: 12,
        fill: node.fault ? '#2d0a16' : '#111827',
        stroke: node.fault ? '#f43f5e' : '#6366f1',
        'stroke-width': node.fault ? 2.5 : 1.5,
      });
      if (node.fault) {
        const pulse = makeSvgEl('animate', {
          attributeName: 'stroke-opacity', values: '1;0.3;1', dur: '1.1s', repeatCount: 'indefinite',
        });
        rect.appendChild(pulse);
        animEls.push(pulse);
      }
      const title = makeSvgEl('text', { x: node.x + 12, y: node.y + 30, fill: '#f8fafc', 'font-size': 13, 'font-weight': 'bold' });
      title.textContent = node.label;
      const sub = makeSvgEl('text', { x: node.x + 12, y: node.y + 52, fill: node.fault ? '#fda4af' : '#94a3b8', 'font-size': 11 });
      sub.textContent = node.sublabel || '';
      g.appendChild(rect);
      g.appendChild(title);
      g.appendChild(sub);
      g.addEventListener('click', function () { showInspector(node, 'node'); });
      viewport.appendChild(g);
    });

    canvasWrap.appendChild(svg);
    panelRoot.appendChild(canvasWrap);

    // Legend + Default Inspector
    panelRoot.appendChild(makeEl('div', 'mt-2 text-xs text-slate-400', 'Legend: Cyan pulse = healthy flow | Red pulse = active fault/fallback | Click any node or edge to inspect routes & formulas.'));
    if ((graph.nodes || []).length > 0) showInspector(graph.nodes[0], 'node');
    panelRoot.appendChild(inspector);

    if (graph.generatedPrompt) {
      panelRoot.appendChild(renderPromptBox(
        'Autonomous Folder Agent Prompt (' + (data.scan?.folderPath || state.agentFolderPath || '.') + ' · Copy-Ready)',
        graph.generatedPrompt,
        faults.length > 0
      ));
    }

    const histList = data.history || state.agentHistory || [];
    const histBox = makeEl('div', 'mt-4 p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2');
    histBox.appendChild(makeEl('div', 'text-xs font-bold uppercase tracking-wider text-slate-300', 'Persisted Agent Investigations (' + histList.length + ')'));
    if (histList.length === 0) {
      histBox.appendChild(makeEl('div', 'text-xs text-slate-400', 'Run Scan & Synthesize to persist folder audit investigations.'));
    } else {
      histList.slice(0, 6).forEach(function (run) {
        const row = makeEl('div', 'p-2.5 rounded-lg bg-slate-900 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs');
        row.appendChild(makeEl('div', 'font-mono text-slate-200',
          '[' + (run.provider || 'deterministic') + ' · ' + (run.modelUsed || '-') + '] folder=' + run.folderPath +
          ' · RED=' + (run.redNodeCount || 0) + ' · ' + (run.createdAt || '')));
        const cpRunBtn = makeEl('button', 'admin-btn-copy', 'Copy Prompt');
        cpRunBtn.type = 'button';
        cpRunBtn.addEventListener('click', async function () {
          try {
            await navigator.clipboard.writeText(run.generatedPrompt || '');
            cpRunBtn.textContent = 'Copied!';
            setTimeout(function () { cpRunBtn.textContent = 'Copy Prompt'; }, 1500);
          } catch (_) {}
        });
        row.appendChild(cpRunBtn);
        histBox.appendChild(row);
      });
    }
    panelRoot.appendChild(histBox);

    scanBtn.addEventListener('click', async function () {
      const targetFolder = (folderPathInput.value || '.').trim() || '.';
      state.agentFolderPath = targetFolder;
      scanBtn.disabled = true;
      scanBtn.textContent = 'Scanning…';
      try {
        const res = await apiFetch('/api/admin/agent/scan-and-analyze', {
          method: 'POST',
          body: JSON.stringify({ folderPath: targetFolder, model: state.selectedModel }),
        });
        state.agentHistory = res.history || [];
        const merged = Object.assign({}, res, { geminiPool: data.geminiPool || {} });
        state.cache.studio = merged;
        renderStudioTab(merged);
      } catch (err) {
        showBanner('Folder scan failed: ' + err.message);
        scanBtn.disabled = false;
        scanBtn.textContent = 'Scan & Synthesize (Multi-API)';
      }
    });

    let zoom = 1;
    let paused = false;
    zoomInBtn.addEventListener('click', function () { zoom = Math.min(1.6, zoom + 0.15); viewport.setAttribute('transform', 'scale(' + zoom.toFixed(2) + ')'); });
    zoomOutBtn.addEventListener('click', function () { zoom = Math.max(0.7, zoom - 0.15); viewport.setAttribute('transform', 'scale(' + zoom.toFixed(2) + ')'); });
    zoomResetBtn.addEventListener('click', function () { zoom = 1; viewport.setAttribute('transform', 'scale(1)'); });
    pauseBtn.addEventListener('click', function () {
      paused = !paused;
      pauseBtn.textContent = paused ? 'Replay Pulses' : 'Pause Pulses';
      if (paused && svg.pauseAnimations) svg.pauseAnimations();
      else if (!paused && svg.unpauseAnimations) svg.unpauseAnimations();
    });

    uploadBtn.addEventListener('click', function () { folderInput.click(); });
    async function runSynthesis(filesList) {
      try {
        const res = await apiFetch('/api/admin/audit/diagram-synthesize', {
          method: 'POST',
          body: JSON.stringify({
            files: Array.isArray(filesList || state.lastManifestFiles) ? (filesList || state.lastManifestFiles) : [],
            model: state.selectedModel || 'gemini-2.5-flash',
          }),
        });
        state.cache.studio = res;
        renderStudioTab(res);
      } catch (err) {
        showBanner('Diagram synthesis failed: ' + err.message);
      }
    }
    synthNowBtn.addEventListener('click', function () {
      showBanner('Synthesizing live architecture via Gemini 24h Key Pool...');
      runSynthesis(state.lastManifestFiles || []);
    });
    folderInput.addEventListener('change', async function () {
      const redacted = redactClientFolderFiles(folderInput.files);
      state.lastManifestFiles = redacted.files;
      showBanner('Synthesizing diagram from ' + redacted.files.length + ' redacted files (' + redacted.skippedSecrets + ' secret/excluded paths stripped locally)...');
      await runSynthesis(redacted.files);
    });
  }

  function getPoolSignature(pool) {
    if (!pool || !Array.isArray(pool.slots)) return '';
    return JSON.stringify({
      totalSlots: pool.totalSlots,
      configuredSlots: pool.configuredSlots,
      activeCount: pool.activeCount,
      cooldownCount: pool.cooldownCount,
      activeIndex: pool.activeIndex,
      storageMode: pool.storageMode,
      vaultKeyConfigured: pool.vaultKeyConfigured,
      slots: pool.slots.map((s) => [s.slotIndex, s.label, s.fingerprint, s.state, s.source, s.isCurrent]),
    });
  }

  function renderGeminiTab(data) {
    clearEl(panelRoot);
    const pool = data.pool || data;
    const storageMode = pool.storageMode || pool.persistenceSource || 'memory-ephemeral';
    const vaultConfigured = Boolean(pool.vaultKeyConfigured);
    const vaultStatus = pool.vaultStatus || (vaultConfigured ? 'READY' : 'MISSING_SECRET');
    panelRoot.appendChild(renderKeyValueCards([
      { label: 'Configured Slots', value: (pool.configuredSlots || 0) + '/' + (pool.totalSlots || 5) },
      { label: 'Active / Cooldown', value: (pool.activeCount || 0) + ' / ' + (pool.cooldownCount || 0) },
      { label: 'Persisted / RAM-Only', value: (pool.persistedCount || 0) + ' MySQL / ' + (pool.memoryOnlyCount || 0) + ' RAM' },
      { label: 'Vault Status', value: vaultStatus + ' (' + storageMode + ')' },
    ]));

    if (vaultStatus === 'DB_UNAVAILABLE' || vaultStatus === 'UNCONFIGURED' || (pool.activeCount === 0 && pool.configuredSlots === 0)) {
      const errBadge = makeEl('div', 'mb-3 p-3 rounded-lg border border-rose-600/70 bg-rose-950/50 text-rose-100 text-xs font-mono flex items-start gap-2');
      const badgeIcon = makeEl('span', 'text-rose-400 font-bold text-sm flex-shrink-0', '⛔');
      const badgeText = makeEl('div', '');
      badgeText.appendChild(makeEl('div', 'font-bold text-rose-200 mb-1',
        'GEMINI VAULT: ' + (vaultStatus === 'DB_UNAVAILABLE' ? 'DB_UNAVAILABLE — Key pool cannot load keys from Supabase PostgreSQL.' :
          vaultStatus === 'UNCONFIGURED' ? 'UNCONFIGURED — No Gemini API keys configured.' :
          'NO ACTIVE SLOTS — Gemini pool has 0 configured slots.')));
      badgeText.appendChild(makeEl('div', 'text-rose-300',
        'Action: Set GEMINI_API_KEYS on Render → Manual Deploy → verify active/total > 0 here.'));
      errBadge.appendChild(badgeIcon);
      errBadge.appendChild(badgeText);
      panelRoot.insertBefore(errBadge, panelRoot.firstChild);
    }
    if (!vaultConfigured || storageMode === 'memory-ephemeral' || (pool.unsealFailures || 0) > 0) {
      const warnBox = makeEl('div', 'mb-4 p-3 rounded-lg border border-amber-600/60 bg-amber-950/40 text-amber-200 text-xs font-mono space-y-1.5');
      const reasons = [];
      if (!vaultConfigured) reasons.push('GEMINI_KEY_VAULT_SECRET is unset (vaultStatus=' + vaultStatus + ').');
      if (storageMode === 'memory-ephemeral') reasons.push('storageMode=memory-ephemeral (RAM-only slots do NOT survive Render restarts).');
      if ((pool.unsealFailures || 0) > 0) reasons.push(pool.unsealFailures + ' stored slot(s) failed to unseal with current vault key.');
      warnBox.appendChild(makeEl('div', 'font-bold text-amber-100', 'VAULT PERSISTENCE WARNING: ' + reasons.join(' | ')));
      warnBox.appendChild(makeEl('div', 'text-amber-200',
        'Render Setup (srv-dc6fr497lnhs73f1e7hg): Set GEMINI_KEY_VAULT_SECRET in Environment using:'));
      warnBox.appendChild(makeEl('div', 'p-2 rounded bg-slate-950 border border-amber-700/50 text-cyan-200 select-all',
        'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'));
      warnBox.appendChild(makeEl('div', 'text-amber-200',
        'After saving GEMINI_KEY_VAULT_SECRET and redeploying Render, re-save your Gemini keys here so they persist to Aiven MySQL (RAM-only slots do not migrate automatically).'));
      panelRoot.appendChild(warnBox);
    }

    const ctrl = makeEl('div', 'flex flex-wrap items-center justify-between gap-3 mb-4 p-3 rounded-lg bg-slate-950 border border-slate-800');
    const left = makeEl('div', 'flex flex-wrap items-center gap-2');
    left.appendChild(makeEl('label', 'text-xs font-semibold text-slate-300', 'Pool Slot Count (5–10):'));
    const countSel = document.createElement('select');
    countSel.className = 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-sm text-white';
    for (let n = 5; n <= 10; n++) {
      const opt = document.createElement('option');
      opt.value = String(n);
      opt.textContent = n + ' Slots';
      if (n === (pool.totalSlots || 5)) opt.selected = true;
      countSel.appendChild(opt);
    }
    left.appendChild(countSel);

    const modelSel = document.createElement('select');
    modelSel.id = 'gemini-pool-model-select';
    modelSel.className = 'admin-select-dark min-h-[44px]';
    getEffectiveModels().forEach(function (mId) {
      const opt = document.createElement('option');
      opt.value = mId;
      opt.textContent = mId;
      opt.style.backgroundColor = '#0f172a';
      opt.style.color = '#f8fafc';
      if (mId === state.selectedModel) opt.selected = true;
      modelSel.appendChild(opt);
    });
    modelSel.value = state.selectedModel;
    modelSel.addEventListener('change', function () { setSelectedModel(modelSel.value); });
    const fetchModelsBtn = makeEl('button', 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-200 border border-cyan-700/50 text-xs font-semibold', 'Fetch Available Models');
    fetchModelsBtn.type = 'button';
    fetchModelsBtn.addEventListener('click', function () { fetchAvailableModels(); });
    left.appendChild(modelSel);
    left.appendChild(fetchModelsBtn);

    const actions = makeEl('div', 'flex flex-wrap items-center gap-2');
    const rotateBtn = makeEl('button', 'px-3.5 py-2 min-h-[44px] rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold', 'Rotate Active Key');
    rotateBtn.type = 'button';
    const resetCooldownBtn = makeEl('button', 'px-3.5 py-2 min-h-[44px] rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-200 border border-amber-600/40 text-xs font-semibold', 'Reset Cooldowns');
    resetCooldownBtn.type = 'button';
    const saveBtn = makeEl('button', 'admin-btn-vault px-4 py-2 min-h-[44px] rounded-lg text-white text-xs font-semibold', 'Save Pool Keys (Encrypted Vault)');
    saveBtn.type = 'button';
    actions.appendChild(rotateBtn);
    actions.appendChild(resetCooldownBtn);
    actions.appendChild(saveBtn);
    ctrl.appendChild(left);
    ctrl.appendChild(actions);
    panelRoot.appendChild(ctrl);

    const rowsWrap = makeEl('div', 'space-y-2.5');
    rowsWrap.id = 'admin-gemini-slots';
    const slotInputs = [];
    function drawRows(count) {
      clearEl(rowsWrap);
      slotInputs.length = 0;
      const existing = pool.slots || [];
      for (let i = 0; i < count; i++) {
        const s = existing[i] || { slotIndex: i, label: 'Account Slot ' + (i + 1), keyMask: 'unassigned', state: 'ACTIVE', remainingCooldownSec: 0 };
        const isCooldown = s.state === 'COOLDOWN_24H';
        const row = makeEl('div', 'grid grid-cols-1 md:grid-cols-12 gap-2 items-center p-3 rounded-lg border ' + (isCooldown ? 'border-rose-600/60 bg-rose-950/30' : 'border-slate-800 bg-slate-950'));
        const badge = makeEl('div', 'md:col-span-2 text-xs font-bold ' + (s.isCurrent ? 'text-cyan-300' : 'text-slate-300'),
          'Slot #' + (i + 1) + (s.isCurrent ? ' ★' : ''));
        const labelInput = document.createElement('input');
        labelInput.type = 'text';
        labelInput.name = 'gemini_slot_label_' + i;
        labelInput.autocomplete = 'off';
        labelInput.setAttribute('data-lpignore', 'true');
        labelInput.setAttribute('data-form-type', 'other');
        labelInput.value = s.label || ('Account Slot ' + (i + 1));
        labelInput.placeholder = 'Account label';
        labelInput.className = 'admin-input md:col-span-3 px-3 py-2 min-h-[44px] rounded bg-slate-900 border border-slate-700 text-xs text-white';

        const keyWrap = makeEl('div', 'md:col-span-4 flex items-center gap-1.5');
        const keyInput = document.createElement('input');
        keyInput.type = 'password';
        keyInput.name = 'gemini_slot_key_' + i;
        keyInput.autocomplete = 'new-password';
        keyInput.setAttribute('data-lpignore', 'true');
        keyInput.setAttribute('data-1p-ignore', 'true');
        keyInput.setAttribute('data-form-type', 'other');
        const hasKey = Boolean(s.hasKey || s.configured || s.assigned);
        keyInput.placeholder = hasKey ? ('Saved in Vault (' + s.keyMask + ') — paste to replace') : 'Paste Gemini API key for slot #' + (i + 1);
        keyInput.className = 'admin-input flex-1 px-3 py-2 min-h-[44px] rounded bg-slate-900 border border-slate-700 text-xs text-white';
        const toggleBtn = makeEl('button', 'px-2.5 py-2 min-h-[44px] rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold shrink-0', 'Show');
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', function () {
          const showing = keyInput.type === 'text';
          keyInput.type = showing ? 'password' : 'text';
          toggleBtn.textContent = showing ? 'Show' : 'Hide';
        });
        keyWrap.appendChild(keyInput);
        keyWrap.appendChild(toggleBtn);
        if (hasKey) {
          const pingBtn = makeEl('button', 'px-2.5 py-2 min-h-[44px] rounded bg-cyan-900/70 hover:bg-cyan-800 border border-cyan-600/50 text-cyan-100 text-xs font-semibold shrink-0', 'Test Slot');
          pingBtn.type = 'button';
          pingBtn.addEventListener('click', async function () {
            pingBtn.disabled = true;
            pingBtn.textContent = 'Pinging…';
            try {
              const pingRes = await apiFetch('/api/admin/gemini-pool/test-slot', {
                method: 'POST',
                body: JSON.stringify({ slotIndex: i }),
              });
              if (pingRes.ok) {
                showBanner('Slot #' + (i + 1) + ' Gemini Ping OK (' + pingRes.keyMask + ', verifiedAt=' + (pingRes.verifiedAt || 'now') + ')');
                if (pingRes.status) {
                  state.cache.gemini = { pool: pingRes.status };
                  renderGeminiTab({ pool: pingRes.status });
                }
              } else {
                showBanner('Slot #' + (i + 1) + ' Gemini Ping: ' + (pingRes.code || 'ERROR') + ' — ' + (pingRes.message || 'Check key'));
                const refreshed = await apiFetch('/api/admin/gemini-pool/status');
                state.cache.gemini = refreshed;
                renderGeminiTab(refreshed);
              }
            } catch (err) {
              showBanner('Slot #' + (i + 1) + ' ping failed: ' + err.message);
            } finally {
              pingBtn.disabled = false;
              pingBtn.textContent = 'Test Slot';
            }
          });
          keyWrap.appendChild(pingBtn);
        }

        const slotMetaParts = [
          isCooldown
            ? ('COOLDOWN_24H (' + s.remainingCooldownSec + 's) ' + (s.lastErrorCode || ''))
            : (hasKey ? ('ACTIVE · assigned (' + s.keyMask + ')') : 'ACTIVE · unassigned'),
        ];
        if (s.source && s.source !== 'unassigned') slotMetaParts.push('src=' + s.source);
        if (hasKey && s.provider) slotMetaParts.push('prov=' + String(s.provider).toUpperCase());
        if (hasKey && s.source !== 'env') slotMetaParts.push(s.persistedInVault ? 'VAULT_PERSISTED' : 'MEMORY_ONLY');
        if (s.fingerprint) slotMetaParts.push('fp=' + s.fingerprint);
        if (s.verifiedAt) slotMetaParts.push('verified');
        const stateEl = makeEl('div', 'md:col-span-3 text-xs font-mono ' + (isCooldown ? 'text-rose-300' : (hasKey ? 'text-emerald-300' : 'text-slate-400')), slotMetaParts.join(' · '));

        row.appendChild(badge);
        row.appendChild(labelInput);
        row.appendChild(keyWrap);
        row.appendChild(stateEl);
        rowsWrap.appendChild(row);
        slotInputs.push({ slotIndex: i, labelInput, keyInput });
      }
    }

    drawRows(Number(countSel.value));
    countSel.addEventListener('change', function () { drawRows(Number(countSel.value)); });
    panelRoot.appendChild(rowsWrap);

    saveBtn.addEventListener('click', async function () {
      const payloadSlots = slotInputs.map(function (item) {
        const keyVal = (item.keyInput.value || '').trim();
        return { slotIndex: item.slotIndex, label: (item.labelInput.value || '').trim(), apiKey: keyVal || undefined };
      });
      try {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving Encrypted Vault…';
        const res = await apiFetch('/api/admin/gemini-pool/slots', {
          method: 'POST',
          body: JSON.stringify({ slotCount: Number(countSel.value), slots: payloadSlots }),
        });
        slotInputs.forEach(function (item) { item.keyInput.value = ''; });
        state.cache.gemini = res;
        state.latestPool = res.pool;
        const slotSummary = (res.slotResults || []).map(function (r) {
          return '#' + (r.slotIndex + 1) + ':' + r.status + (r.status === 'FAILED' ? '(' + (r.reason || 'ERR') + ')' : '·' + r.keyMask);
        }).join(', ');
        showBanner('HTTP 200 OK · vaultStatus=' + (res.pool?.vaultStatus || 'UNKNOWN') +
          ' · storageMode=' + (res.pool?.storageMode || 'unknown') +
          ' · persistedCount=' + (res.persistedCount ?? 0) +
          ' · memoryOnlyCount=' + (res.memoryOnlyCount ?? 0) +
          (res.vaultError ? ' · vaultError=' + res.vaultError : '') +
          (slotSummary ? ' · [' + slotSummary + ']' : '') +
          ' (zero raw keys echoed).');
        renderGeminiTab(res);
      } catch (err) {
        if (err.code === 'GEMINI_KEY_VAULT_SECRET_MISSING') {
          showBanner('503 GEMINI_KEY_VAULT_SECRET_MISSING — Set GEMINI_KEY_VAULT_SECRET on Render (srv-dc6fr497lnhs73f1e7hg) and redeploy to persist encrypted keys in MySQL vault.');
        } else {
          showBanner('Failed to save slots: ' + err.message);
        }
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Pool Keys (Encrypted Vault)';
      }
    });

    rotateBtn.addEventListener('click', async function () {
      try {
        const res = await apiFetch('/api/admin/gemini-pool/rotate', { method: 'POST', body: '{}' });
        state.cache.gemini = { pool: res.status };
        renderGeminiTab({ pool: res.status });
      } catch (err) {
        showBanner('Rotate failed: ' + err.message);
      }
    });

    resetCooldownBtn.addEventListener('click', async function () {
      try {
        const res = await apiFetch('/api/admin/gemini-pool/reset-cooldowns', { method: 'POST', body: '{}' });
        state.cache.gemini = { pool: res.pool };
        showBanner('Reset ' + (res.resetCount || 0) + ' slot cooldown(s); ' + res.pool.activeCount + '/' + res.pool.configuredSlots + ' ACTIVE.');
        renderGeminiTab({ pool: res.pool });
      } catch (err) {
        showBanner('Cooldown reset failed: ' + err.message);
      }
    });
  }

  function renderProvisioningTab(data) {
    clearEl(panelRoot);
    const users = data.users || [];
    const rolePresent = data.roleColumnPresent !== false;
    panelRoot.appendChild(renderKeyValueCards([
      { label: 'Visible Users', value: users.length },
      { label: 'Provisioning RBAC', value: 'admin_auditor' },
      { label: 'users.role Column', value: rolePresent ? 'PRESENT' : 'FALLBACK (user)' },
      { label: 'PII Masking', value: 'ACTIVE' },
    ]));

    const grid = makeEl('div', 'grid grid-cols-1 lg:grid-cols-2 gap-5 mb-6');

    // Card 1: Add Admin Form
    const adminCard = makeEl('form', 'p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3');
    adminCard.setAttribute('autocomplete', 'off');
    adminCard.appendChild(makeEl('h3', 'text-sm font-bold text-white', 'Add Admin Operator (MySQL admin_users)'));
    const admEmail = document.createElement('input');
    admEmail.type = 'email';
    admEmail.required = true;
    admEmail.placeholder = 'new-operator@domain';
    admEmail.className = 'w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    const admPass = document.createElement('input');
    admPass.type = 'password';
    admPass.required = true;
    admPass.autocomplete = 'new-password';
    admPass.placeholder = 'Temporary password (min 8 chars)';
    admPass.className = 'w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    const admLabel = document.createElement('input');
    admLabel.type = 'text';
    admLabel.placeholder = 'Role label (e.g. Security Auditor)';
    admLabel.className = 'w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    const admBtn = makeEl('button', 'px-4 py-2 min-h-[44px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold', 'Provision Admin');
    admBtn.type = 'submit';
    const admMsg = makeEl('div', 'text-xs text-slate-300 font-mono hidden');
    adminCard.appendChild(admEmail);
    adminCard.appendChild(admPass);
    adminCard.appendChild(admLabel);
    adminCard.appendChild(admBtn);
    adminCard.appendChild(admMsg);

    adminCard.addEventListener('submit', async function (e) {
      e.preventDefault();
      const email = (admEmail.value || '').trim();
      const password = admPass.value || '';
      const label = (admLabel.value || '').trim();
      admPass.value = '';
      admMsg.classList.remove('hidden');
      try {
        const res = await apiFetch('/api/admin/admins', {
          method: 'POST',
          body: JSON.stringify({ email, password, label }),
        });
        admMsg.className = 'text-xs text-emerald-300 font-mono';
        admMsg.textContent = '201 CREATED: ' + res.admin.emailMasked + ' (' + res.admin.role + ')';
        admEmail.value = '';
        admLabel.value = '';
      } catch (err) {
        admMsg.className = 'text-xs text-rose-300 font-mono';
        admMsg.textContent = 'Provision Admin Failed: ' + err.message;
        showBanner('Add Admin failed: ' + err.message);
      }
    });

    // Card 2: Add User Form
    const userCard = makeEl('form', 'p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3');
    userCard.setAttribute('autocomplete', 'off');
    userCard.appendChild(makeEl('h3', 'text-sm font-bold text-white', 'Add User (Aiven MySQL defaultdb.users)'));
    const usrName = document.createElement('input');
    usrName.type = 'text';
    usrName.placeholder = 'Username (optional)';
    usrName.className = 'w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    const usrEmail = document.createElement('input');
    usrEmail.type = 'email';
    usrEmail.required = true;
    usrEmail.placeholder = 'user@domain';
    usrEmail.className = 'w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    const usrPass = document.createElement('input');
    usrPass.type = 'password';
    usrPass.required = true;
    usrPass.autocomplete = 'new-password';
    usrPass.placeholder = 'Initial password (min 6 chars)';
    usrPass.className = 'w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    const selRow = makeEl('div', 'grid grid-cols-2 gap-2');
    const usrPlan = document.createElement('select');
    usrPlan.className = 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    ['FREE', 'PRO', 'ENTERPRISE'].forEach(function (p) {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = 'Plan: ' + p;
      usrPlan.appendChild(opt);
    });
    const usrRole = document.createElement('select');
    usrRole.className = 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    ['user', 'supervisor'].forEach(function (r) {
      const opt = document.createElement('option');
      opt.value = r;
      opt.textContent = 'Role: ' + r;
      usrRole.appendChild(opt);
    });
    selRow.appendChild(usrPlan);
    selRow.appendChild(usrRole);
    const usrBtn = makeEl('button', 'px-4 py-2 min-h-[44px] rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold', 'Provision User');
    usrBtn.type = 'submit';
    const usrMsg = makeEl('div', 'text-xs text-slate-300 font-mono hidden');
    userCard.appendChild(usrName);
    userCard.appendChild(usrEmail);
    userCard.appendChild(usrPass);
    userCard.appendChild(selRow);
    userCard.appendChild(usrBtn);
    userCard.appendChild(usrMsg);

    userCard.addEventListener('submit', async function (e) {
      e.preventDefault();
      const username = (usrName.value || '').trim();
      const email = (usrEmail.value || '').trim();
      const password = usrPass.value || '';
      const planTier = usrPlan.value;
      const role = usrRole.value;
      usrPass.value = '';
      usrMsg.classList.remove('hidden');
      try {
        const res = await apiFetch('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({ username, email, password, planTier, role }),
        });
        usrMsg.className = 'text-xs text-emerald-300 font-mono';
        usrMsg.textContent = '201 CREATED: ' + res.user.username + ' (' + res.user.emailMasked + ')';
        usrName.value = '';
        usrEmail.value = '';
        const refreshed = await apiFetch('/api/admin/users');
        state.cache.provisioning = refreshed;
        renderProvisioningTab(refreshed);
      } catch (err) {
        usrMsg.className = 'text-xs text-rose-300 font-mono';
        usrMsg.textContent = 'Provision User Failed: ' + err.message;
        showBanner('Add User failed: ' + err.message);
      }
    });

    grid.appendChild(adminCard);
    grid.appendChild(userCard);
    panelRoot.appendChild(grid);

    // Filterable Masked Users Directory
    const filterBar = makeEl('div', 'flex flex-wrap items-center gap-2 mb-3');
    const filterInput = document.createElement('input');
    filterInput.type = 'text';
    filterInput.placeholder = 'Filter users by username or email...';
    filterInput.className = 'flex-1 min-w-[200px] px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-xs text-white';
    const filterBtn = makeEl('button', 'px-4 py-2 min-h-[44px] rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold', 'Filter Users');
    filterBtn.type = 'button';
    filterBtn.addEventListener('click', async function () {
      try {
        const q = encodeURIComponent((filterInput.value || '').trim());
        const res = await apiFetch('/api/admin/users' + (q ? '?q=' + q : ''));
        state.cache.provisioning = res;
        renderProvisioningTab(res);
      } catch (err) {
        showBanner('User filter failed: ' + err.message);
      }
    });
    filterBar.appendChild(filterInput);
    filterBar.appendChild(filterBtn);
    panelRoot.appendChild(filterBar);

    panelRoot.appendChild(renderTable(
      ['ID', 'Username', 'Masked Email', 'Plan', 'Role'],
      users.map(function (u) {
        return [u.id, u.username, u.emailMasked, u.planTier, u.role];
      })
    ));
  }

  function updateTelegramToggleUi(tg) {
    if (!telegramToggleBtn || !tg) return;
    state.telegramRemoteEnabled = Boolean(tg.remoteEnabled);
    state.latestTelegram = tg;
    telegramToggleBtn.textContent = tg.remoteEnabled
      ? 'Telegram Remote: ON (@AirIsDrop_Admin_bot)'
      : 'Telegram Remote: OFF (Desktop Monitor Only)';
    telegramToggleBtn.title = [
      'Webhook: ' + (tg.webhookRegistered ? 'REGISTERED' : 'UNREGISTERED'),
      'Allowed chats: ' + (tg.allowedChatsCount || 0),
      tg.lastWebhookError ? ('Webhook err: ' + tg.lastWebhookError) : null,
      tg.lastSendError ? ('Send err: ' + tg.lastSendError) : null,
    ].filter(Boolean).join(' | ');
    telegramToggleBtn.className = tg.remoteEnabled
      ? 'px-3.5 py-2 min-h-[44px] rounded-lg border border-emerald-500/50 bg-emerald-950/50 text-emerald-200 text-xs font-semibold transition'
      : 'px-3.5 py-2 min-h-[44px] rounded-lg border border-rose-500/50 bg-rose-950/50 text-rose-200 text-xs font-semibold transition';
  }

  async function syncTelegramAndEvents() {
    if (document.hidden || (!state.token && !state.debugToken)) return;
    try {
      const res = await apiFetch('/api/admin/audit/events?mode=poll');
      if (res.telegram) updateTelegramToggleUi(res.telegram);
      if (res.geminiPool) {
        const incoming = res.geminiPool;
        const prev = state.latestPool;
        // Never wipe already-hydrated slots with an unhydrated 0-slot snapshot during transient reload races
        if (prev && prev.hydratedFromVault && prev.configuredSlots > 0 && !incoming.hydratedFromVault && incoming.configuredSlots === 0) {
          return;
        }
        const prevSig = getPoolSignature(prev);
        const nextSig = getPoolSignature(incoming);
        state.latestPool = incoming;
        state.cache.gemini = { pool: incoming };
        if (state.activeTab === 'gemini' && prevSig !== nextSig) {
          const slotsWrap = document.getElementById('admin-gemini-slots');
          const userEditing = slotsWrap && (
            slotsWrap.contains(document.activeElement) ||
            Array.from(slotsWrap.querySelectorAll('input[type="password"], input[name^="gemini_slot_key_"]')).some((el) => Boolean(el.value && el.value.trim()))
          );
          if (!userEditing) {
            renderGeminiTab({ pool: incoming });
          }
        }
      }
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        sessionStorage.removeItem(SESSION_ROLE_KEY);
        state.token = '';
        state.debugToken = '';
        if (debugTokenInput) debugTokenInput.value = '';
        setAuthenticatedView(false);
      }
    }
  }

  if (telegramToggleBtn) {
    telegramToggleBtn.addEventListener('click', async function () {
      try {
        const nextEnabled = !state.telegramRemoteEnabled;
        const res = await apiFetch('/api/admin/telegram/toggle', {
          method: 'POST',
          body: JSON.stringify({ enabled: nextEnabled }),
        });
        updateTelegramToggleUi(res.telegram);
        showBanner('Telegram Remote Access updated: ' + res.telegram.modeLabel);
      } catch (err) {
        showBanner('Telegram toggle failed: ' + err.message);
      }
    });
  }

  function renderDeepFlowTab(data) {
    clearEl(panelRoot);
    const wiring = data.wiring || {};
    const deepFlows = data.deepFlows || {};
    const flows = deepFlows.flows || [];
    const summary = deepFlows.summary || {};

    panelRoot.appendChild(renderKeyValueCards([
      { label: 'End-to-End Wiring', value: (wiring.perfectCount || 0) + '/' + (wiring.totalCount || 0) + ' HEALTHY' },
      { label: 'Deep-Flow Checks', value: (summary.perfect || 0) + ' PERFECT / ' + (summary.error || 0) + ' ERROR' },
      { label: 'Commit Audit', value: state.lastCommitJob ? (state.lastCommitJob.synthesisMode || 'DONE') : 'READY' },
      { label: 'Onion Probe', value: state.lastProbe ? (state.lastProbe.passed ? 'PASSED' : state.lastProbe.failedCount + ' FAULT(S)') : 'NOT RUN' },
    ]));

    // Action Bar: Commit & Gemini Pipeline Audit + Test Current Workflow (Playwright/Crypto Probe)
    const bar = makeEl('div', 'flex flex-wrap items-center justify-between gap-3 mb-5 p-3 rounded-lg bg-slate-950 border border-slate-800');
    const left = makeEl('div', 'flex flex-wrap items-center gap-2');
    const commitBtn = makeEl('button', 'px-3.5 py-2 min-h-[44px] rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold', 'Run Commit & Gemini Audit');
    commitBtn.type = 'button';

    const fixtureSel = document.createElement('select');
    fixtureSel.className = 'px-3 py-2 min-h-[44px] rounded-lg bg-slate-900 border border-slate-700 text-xs text-white';
    ['image', 'pdf', 'video'].forEach(function (f) {
      const opt = document.createElement('option');
      opt.value = f;
      opt.textContent = 'Fixture: ' + f.toUpperCase();
      fixtureSel.appendChild(opt);
    });
    const probeBtn = makeEl('button', 'px-3.5 py-2 min-h-[44px] rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold', 'Test Current Workflow');
    probeBtn.type = 'button';
    left.appendChild(commitBtn);
    left.appendChild(fixtureSel);
    left.appendChild(probeBtn);
    bar.appendChild(left);
    panelRoot.appendChild(bar);

    // GitHub-Commit-Style Deep-Flow Checks + Policy-Gated Auto-Fix
    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mb-2', 'GitHub-Style Deep-Flow Status Checks & Autonomous Agent'));
    const flowGrid = makeEl('div', 'space-y-2 mb-6');
    flows.forEach(function (fl) {
      const isOk = fl.status === 'perfect';
      const row = makeEl('div', 'flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border ' +
        (isOk ? 'border-emerald-700/50 bg-emerald-950/20' : 'border-rose-600/60 bg-rose-950/30'));
      const info = makeEl('div', 'min-w-0 flex-1');
      info.appendChild(makeEl('div', 'text-xs font-bold ' + (isOk ? 'text-emerald-300' : 'text-rose-300'),
        (isOk ? '✓ PERFECT · ' : '✕ ERROR · ') + fl.name));
      info.appendChild(makeEl('div', 'text-[11px] font-mono text-slate-400 mt-0.5', fl.route + ' | ' + fl.formula));
      if (fl.rootCause) {
        info.appendChild(makeEl('div', 'text-xs text-rose-200 mt-1', 'Root Cause: ' + fl.rootCause));
      }
      row.appendChild(info);
      if (!isOk) {
        const fixBtn = makeEl('button', 'px-3 py-1.5 min-h-[36px] rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shrink-0', 'Agent Auto-Fix');
        fixBtn.type = 'button';
        fixBtn.addEventListener('click', async function () {
          try {
            const res = await apiFetch('/api/admin/audit/agent/remediate', {
              method: 'POST',
              body: JSON.stringify({ flowId: fl.id }),
            });
            showBanner('Deep-Flow Agent (' + res.mode + '): ' + (res.detail || res.message));
          } catch (err) {
            showBanner('Agent remediation failed: ' + err.message);
          }
        });
        row.appendChild(fixBtn);
      }
      flowGrid.appendChild(row);
    });
    panelRoot.appendChild(flowGrid);

    // Interactive Onion (🧅) Concentric Fault Visualizer
    const onionSection = makeEl('div', 'p-4 rounded-xl bg-slate-950 border border-slate-800 mb-5');
    onionSection.appendChild(makeEl('h3', 'text-sm font-bold text-white mb-2', 'Onion (🧅) Concentric Fault Drill-Down Visualizer'));
    const onionDetail = makeEl('div', 'p-3 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-200 font-mono', 'Click "Test Current Workflow" or any concentric ring to inspect route, formula & remediation.');
    const probe = state.lastProbe;
    if (probe && Array.isArray(probe.onionLayers)) {
      const onionWrap = makeEl('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4 items-center');
      const svg = makeSvgEl('svg', { viewBox: '0 0 320 320', class: 'w-full max-w-[300px] mx-auto select-none' });
      const layers = probe.onionLayers;
      layers.forEach(function (layer, idx) {
        const radius = 148 - idx * 21;
        const circle = makeSvgEl('circle', {
          cx: 160, cy: 160, r: radius,
          fill: layer.fault ? 'rgba(244, 63, 94, 0.16)' : 'rgba(16, 185, 129, 0.08)',
          stroke: layer.fault ? '#f43f5e' : '#10b981',
          'stroke-width': layer.fault ? 2.5 : 1.5,
          class: 'cursor-pointer',
        });
        if (layer.fault) {
          circle.appendChild(makeSvgEl('animate', {
            attributeName: 'stroke-opacity', values: '1;0.3;1', dur: '1s', repeatCount: 'indefinite',
          }));
        }
        circle.addEventListener('click', function () {
          clearEl(onionDetail);
          onionDetail.appendChild(makeEl('div', 'font-bold ' + (layer.fault ? 'text-rose-300' : 'text-emerald-300'),
            'Ring ' + layer.ring + ': ' + layer.label + (layer.errorCode ? ' [' + layer.errorCode + ']' : ' [OK]')));
          onionDetail.appendChild(makeEl('div', 'mt-1 text-cyan-300', 'Route: ' + layer.route));
          onionDetail.appendChild(makeEl('div', 'mt-1 text-emerald-300', 'Formula: ' + layer.formula));
          onionDetail.appendChild(makeEl('div', 'mt-1 text-slate-300', 'Remediation: ' + layer.remediation));
        });
        svg.appendChild(circle);
      });
      onionWrap.appendChild(svg);
      onionWrap.appendChild(onionDetail);
      onionSection.appendChild(onionWrap);
    } else {
      onionSection.appendChild(onionDetail);
    }
    panelRoot.appendChild(onionSection);

    // Wiring Matrix Table
    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mb-2', 'End-to-End Codebase Wiring Matrix'));
    panelRoot.appendChild(renderTable(
      ['ID', 'Layer', 'Target', 'Status'],
      (wiring.matrix || []).map(function (m) {
        return [m.id, m.layer, m.target, m.status === 'perfect' ? 'PERFECT' : 'ERROR'];
      })
    ));

    const tg = state.latestTelegram;
    if (tg) {
      panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2',
        'Telegram Bot Liveness & Who Started It (' + (tg.botUsername || '@AirIsDrop_Admin_bot') + ')'));
      panelRoot.appendChild(renderKeyValueCards([
        { label: 'Webhook Registered', value: tg.webhookRegistered ? 'YES' : 'NO' },
        { label: 'Pending Updates', value: tg.pendingUpdateCount || 0 },
        { label: 'Last Update', value: tg.lastUpdateAt || 'none' },
        { label: 'Recorded Sessions', value: (tg.startedBy || []).length },
      ]));
      panelRoot.appendChild(renderTable(
        ['Chat (Masked)', 'User', 'Allowlisted', 'Starts', 'Last Action'],
        (tg.startedBy || []).map(function (s) {
          return [s.chatIdMasked, s.usernameMasked || s.firstNameMasked || '-', s.allowlisted ? 'YES' : 'NO', s.totalStarts, s.lastAction];
        })
      ));
    }

    commitBtn.addEventListener('click', async function () {
      showBanner('Running Commit & Gemini 24h Pool Pipeline Audit...');
      try {
        const res = await apiFetch('/api/admin/audit/commit-run', {
          method: 'POST',
          body: JSON.stringify({ files: state.lastManifestFiles || [] }),
        });
        state.lastCommitJob = res;
        state.cache.deepflow = { wiring: res.wiring, deepFlows: res.deepFlows };
        showBanner('Commit Audit ' + res.jobId + ' complete (' + res.synthesisMode + (res.failingHop ? ' | Failing Hop: ' + res.failingHop.hop : ' | All Hops Healthy') + ').');
        renderDeepFlowTab(state.cache.deepflow);
      } catch (err) {
        showBanner('Commit Audit failed: ' + err.message);
      }
    });

    probeBtn.addEventListener('click', async function () {
      showBanner('Running Test Current Workflow (' + fixtureSel.value.toUpperCase() + ' AES-256-GCM probe)...');
      try {
        const res = await apiFetch('/api/admin/audit/workflow-test', {
          method: 'POST',
          body: JSON.stringify({ fixtureType: fixtureSel.value }),
        });
        state.lastProbe = res;
        showBanner('Workflow Probe ' + res.probeId + ': ' + (res.passed ? 'PASSED' : res.failedCount + ' Onion Ring Fault(s)'));
        renderDeepFlowTab(data);
      } catch (err) {
        showBanner('Workflow Probe failed: ' + err.message);
      }
    });
  }

  function renderObservabilityTab(data) {
    clearEl(panelRoot);
    const p1 = data.pillar1_redUse || {};
    const p2 = data.pillar2_health || {};
    const p3 = data.pillar3_fallbacks || {};
    const p5 = data.pillar5_sloAlerts || {};
    const p6 = data.pillar6_reconciliation || {};
    const p7 = data.pillar7_edgeRum || {};
    const p8 = data.pillar8_incidentPlaybook || {};
    const matrix = data.matrix || {};
    const aiven = data.aiven || {};

    if (matrix.telegram) updateTelegramToggleUi(matrix.telegram);

    if (matrix.semanticDegraded || p3.stagingDegraded || p3.redisDegraded || (p5.alerts || []).length > 0) {
      const tgErr = matrix.telegram?.lastWebhookError || matrix.telegram?.lastSendError || '';
      const alertBox = makeEl('div', 'mb-4 p-3 rounded-lg border border-amber-500/70 bg-amber-950/50 text-amber-200 text-xs font-mono');
      alertBox.textContent = 'DEGRADED / LOGIC-BROKEN ALERT: semanticDegraded=' + Boolean(matrix.semanticDegraded) +
        ' | stagingDegraded=' + Boolean(p3.stagingDegraded) +
        ' | redisDegraded=' + Boolean(p3.redisDegraded) +
        ' | sloAlerts=' + (p5.alerts || []).length +
        (tgErr ? (' | telegramErr=' + tgErr) : '');
      panelRoot.appendChild(alertBox);
    }

    // System health summary banner
    (function () {
      var _integrations = (matrix.integrations) || [];
      var _hasDown = _integrations.some(function (i) { return i.status === 'DOWN'; });
      var _hasDeg = _integrations.some(function (i) { return i.status === 'DEGRADED' || i.status === 'UNCONFIGURED'; });
      var _ovr = _hasDown ? 'DOWN' : (_hasDeg ? 'DEGRADED' : (_integrations.length ? 'HEALTHY' : 'UNKNOWN'));
      var _cls = _hasDown
        ? 'mb-4 p-3 rounded-lg border border-rose-600/70 bg-rose-950/40 text-rose-100 text-sm font-bold flex items-center justify-between gap-3'
        : (_hasDeg
          ? 'mb-4 p-3 rounded-lg border border-amber-600/60 bg-amber-950/40 text-amber-100 text-sm font-bold flex items-center justify-between gap-3'
          : 'mb-4 p-3 rounded-lg border border-emerald-600/50 bg-emerald-950/30 text-emerald-100 text-sm font-bold flex items-center justify-between gap-3');
      var _icon = _hasDown ? '🔴' : (_hasDeg ? '🟡' : '🟢');
      var _upCount = _integrations.filter(function (i) { return i.status === 'UP'; }).length;
      var _banner = makeEl('div', _cls);
      _banner.appendChild(makeEl('span', '', _icon + ' System Status: ' + _ovr + (_integrations.length ? ' (' + _upCount + '/' + _integrations.length + ' UP)' : '')));
      var _ts = makeEl('span', 'text-xs font-normal opacity-80', 'Updated: ' + new Date().toLocaleTimeString());
      _banner.appendChild(_ts);
      panelRoot.appendChild(_banner);
    })();
    panelRoot.appendChild(renderKeyValueCards([
      { label: 'RED (RPS / 5xx / p95)', value: (p1.rps || 0) + ' / ' + (p1.errorRatePct || 0) + '% / ' + (p1.p95LatencyMs || 0) + 'ms' },
      { label: 'Readiness / Semantic', value: (p2.ready ? 'READY' : 'NOT READY') + ' / ' + (matrix.semanticDegraded ? 'DEGRADED' : 'HEALTHY') },
      { label: 'Biometrics (Active / Total)', value: (aiven.biometrics?.active ?? 0) + ' / ' + (aiven.biometrics?.total ?? 0) },
      { label: 'Redis Keys (Revoked / Pres)', value: (aiven.redis?.revokedKeysCount ?? 0) + ' / ' + (aiven.redis?.presenceKeysCount ?? 0) },
    ]));

    if (Array.isArray(matrix.integrations)) {
      panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-4 mb-2', 'Connected Integration Inventory & Env-Driven Health Matrix'));
      panelRoot.appendChild(renderTable(
        ['Integration', 'Status', 'Posture / TLS / Config', 'Latency'],
        matrix.integrations.map(function (it) {
          const lat = (it.latencyMs !== null && it.latencyMs !== undefined) ? (it.latencyMs + 'ms') : (it.latencyLabel || 'unavailable');
          return [it.name, it.status, it.posture, lat];
        })
      ));
    }

    if (Array.isArray(matrix.funnel)) {
      panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2', 'Semantic 3-Point Invariant Funnel Matrix'));
      panelRoot.appendChild(renderTable(
        ['Stage', 'Status', 'Failure Codes'],
        matrix.funnel.map(function (f) {
          return [f.stage, f.status, (f.failureCodes && f.failureCodes.length) ? f.failureCodes.join(', ') : 'NONE'];
        })
      ));
    }

    if (Array.isArray(matrix.protocolGuards)) {
      panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2', 'Navigation & Protocol Guard Inspector'));
      panelRoot.appendChild(renderTable(
        ['Guard / Invariant', 'Status'],
        matrix.protocolGuards.map(function (g) {
          return [g.guard, g.status];
        })
      ));
    }

    if (Array.isArray(matrix.invariantSummary)) {
      panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2', 'Invariant Drift & Negative-Check Summary'));
      panelRoot.appendChild(renderTable(
        ['Suite', 'Coverage', 'Status'],
        matrix.invariantSummary.map(function (s) {
          return [s.suite, s.coverage, s.status];
        })
      ));
    }

    // Guarded Aiven & Redis State Inspection / CRUD
    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2', 'Guarded Aiven MySQL & Redis State Console'));
    const crudRow = makeEl('div', 'flex flex-wrap items-center gap-2 mb-3');
    const sessInput = document.createElement('input');
    sessInput.type = 'text';
    sessInput.placeholder = 'Session ID (to revoke / clear presence)';
    sessInput.className = 'px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-slate-100 min-w-[220px]';
    const revBtn = makeEl('button', 'admin-btn-fix', 'Revoke Session');
    revBtn.type = 'button';
    revBtn.addEventListener('click', async function () {
      const sid = sessInput.value.trim();
      if (!sid) return showBanner('Enter a valid sessionId to revoke.');
      if (!window.confirm('Confirm revoking session ***' + sid.slice(-8) + ' across MySQL + Redis?')) return;
      try {
        await apiFetch('/api/admin/state/session/revoke', { method: 'POST', body: JSON.stringify({ sessionId: sid, confirm: true }) });
        showBanner('Session ***' + sid.slice(-8) + ' revoked across MySQL + Redis.');
        loadTab('observability', true);
      } catch (e) { showBanner('Revoke failed: ' + e.message); }
    });
    const clrBtn = makeEl('button', 'admin-btn-ghost', 'Clear Redis Presence');
    clrBtn.type = 'button';
    clrBtn.addEventListener('click', async function () {
      const sid = sessInput.value.trim();
      if (!sid) return showBanner('Enter a valid sessionId to clear presence.');
      if (!window.confirm('Confirm clearing Redis p2p:presence for ***' + sid.slice(-8) + '?')) return;
      try {
        await apiFetch('/api/admin/state/presence/clear', { method: 'POST', body: JSON.stringify({ sessionId: sid, confirm: true }) });
        showBanner('Cleared Redis p2p:presence for ***' + sid.slice(-8));
        loadTab('observability', true);
      } catch (e) { showBanner('Clear presence failed: ' + e.message); }
    });
    const reconBtn = makeEl('button', 'admin-btn-secondary', 'Reconcile Audit Drift');
    reconBtn.type = 'button';
    reconBtn.addEventListener('click', async function () {
      try {
        const preview = await apiFetch('/api/admin/state/reconcile-audit', { method: 'POST', body: JSON.stringify({ dryRun: true }) });
        if ((preview.orphanedCount || 0) === 0) {
          return showBanner('Reconciliation balanced: 0 orphaned completed transfers.');
        }
        if (!window.confirm('Backfill ' + preview.orphanedCount + ' orphaned completed transfer(s) into transfer_audit_history?')) return;
        const applied = await apiFetch('/api/admin/state/reconcile-audit', { method: 'POST', body: JSON.stringify({ dryRun: false, confirm: true }) });
        showBanner('Reconciled ' + (applied.backfilledCount || 0) + ' completed transfer(s) into transfer_audit_history.');
        loadTab('observability', true);
      } catch (e) { showBanner('Reconcile failed: ' + e.message); }
    });
    crudRow.appendChild(sessInput);
    crudRow.appendChild(revBtn);
    crudRow.appendChild(clrBtn);
    crudRow.appendChild(reconBtn);
    panelRoot.appendChild(crudRow);

    if (Array.isArray(aiven.sessions) && aiven.sessions.length > 0) {
      panelRoot.appendChild(renderTable(
        ['Session (Masked)', 'Status', 'Plan', 'Updated'],
        aiven.sessions.map(function (s) {
          return [s.sessionMasked, s.status, s.planTier, s.updatedAt || '-'];
        })
      ));
    }

    if (Array.isArray(matrix.errorTimeline) && matrix.errorTimeline.length > 0) {
      panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2', 'Actionable Error Timeline'));
      panelRoot.appendChild(renderTable(
        ['Error Code', 'Route / Category', 'Count', 'gitSha', 'Last Seen', 'Remediation Hint'],
        matrix.errorTimeline.map(function (e) {
          return [e.errorCode, e.routeContext || 'core', e.count, e.gitSha, e.lastSeenAt, e.remediationHint];
        })
      ));
    }

    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2', 'Silent-Failure Detector Matrix (Pillar 8)'));
    panelRoot.appendChild(renderTable(
      ['Pattern', 'Status', 'Detail'],
      (p8.silentFailures || []).map(function (sf) {
        return [sf.pattern, sf.triggered ? sf.severity : 'OK', sf.detail];
      })
    ));

    panelRoot.appendChild(makeEl('h3', 'text-sm font-semibold text-slate-300 mt-5 mb-2', 'Dependency Health Map (Pillar 2)'));
    const deps = p2.dependencies || {};
    panelRoot.appendChild(renderTable(
      ['Dependency', 'Status'],
      Object.keys(deps).map(function (k) {
        return [k, deps[k]?.status || JSON.stringify(deps[k])];
      })
    ));
  }

  async function refreshDeployStrip() {
    if (!state.token && !state.debugToken) return;
    try {
      const d = await apiFetch('/api/admin/deploy/status');
      if (deployCommitEl) deployCommitEl.textContent = 'Render: ' + (d.headCommit || 'unknown') + ' · UI: ' + FRONTEND_BUILD;
      if (deployTimestampEl) deployTimestampEl.textContent = 'deployed: ' + (d.deployedAt || 'unknown');
      if (deployHealthEl) deployHealthEl.textContent = 'Render (' + (d.serviceId || 'srv-dc6fr497lnhs73f1e7hg') + ') + Firebase: ONLINE';
    } catch (_) {
      if (deployHealthEl) deployHealthEl.textContent = 'Deploy status: unavailable';
    }
  }

  function stopAiTimer() {
    if (state.aiTimerId) {
      clearInterval(state.aiTimerId);
      state.aiTimerId = null;
    }
  }

  function showAiAgentRunning(mode, onRetry) {
    if (!aiOutputEl) return null;
    stopAiTimer();
    if (state.aiAbortCtrl) {
      try { state.aiAbortCtrl.abort(); } catch (_) {}
    }
    const ctrl = new AbortController();
    state.aiAbortCtrl = ctrl;
    const startedAt = Date.now();
    const stages = ['Vault Key Check', 'Gemini API Call', 'Flow/Diagram Diff', 'Prompt Synthesis'];

    clearEl(aiOutputEl);
    aiOutputEl.classList.remove('hidden');
    if (aiProvenanceEl) aiProvenanceEl.textContent = 'running (' + mode + ')…';

    const topRow = makeEl('div', 'flex flex-wrap items-center justify-between gap-2 mb-3');
    const titleEl = makeEl('div', 'font-bold text-cyan-300',
      'Agent Running · ' + mode.toUpperCase() + ' [' + state.activeTab + '] · model=' + state.selectedModel);
    const rightMeta = makeEl('div', 'flex items-center gap-2');
    const timerEl = makeEl('span', 'admin-deploy-chip', '0.0s');
    const cancelBtn = makeEl('button', 'px-2.5 py-1 rounded bg-rose-900/70 hover:bg-rose-800 border border-rose-600/50 text-rose-100 text-xs font-semibold', 'Cancel');
    cancelBtn.type = 'button';
    rightMeta.appendChild(timerEl);
    rightMeta.appendChild(cancelBtn);
    topRow.appendChild(titleEl);
    topRow.appendChild(rightMeta);
    aiOutputEl.appendChild(topRow);

    const stageRow = makeEl('div', 'grid grid-cols-2 sm:grid-cols-4 gap-2');
    const stageEls = stages.map(function (st, idx) {
      const box = makeEl('div', 'p-2 rounded border text-[11px] font-mono ' + (idx === 0 ? 'border-cyan-500 bg-cyan-950/40 text-cyan-200' : 'border-slate-800 bg-slate-950 text-slate-400'),
        (idx + 1) + '. ' + st);
      stageRow.appendChild(box);
      return box;
    });
    aiOutputEl.appendChild(stageRow);

    state.aiTimerId = setInterval(function () {
      const elapsedSec = (Date.now() - startedAt) / 1000;
      timerEl.textContent = elapsedSec.toFixed(1) + 's';
      const activeStage = Math.min(3, Math.floor(elapsedSec / 0.6));
      stageEls.forEach(function (el, idx) {
        el.className = 'p-2 rounded border text-[11px] font-mono ' + (
          idx < activeStage
            ? 'border-emerald-600/60 bg-emerald-950/30 text-emerald-300'
            : (idx === activeStage ? 'border-cyan-500 bg-cyan-950/40 text-cyan-200' : 'border-slate-800 bg-slate-950 text-slate-400')
        );
      });
    }, 100);

    cancelBtn.addEventListener('click', function () {
      stopAiTimer();
      ctrl.abort();
      if (aiProvenanceEl) aiProvenanceEl.textContent = 'cancelled';
      clearEl(aiOutputEl);
      aiOutputEl.appendChild(makeEl('div', 'text-amber-300 font-semibold mb-2', 'AI ' + mode + ' cancelled by operator.'));
      if (typeof onRetry === 'function') {
        const retryBtn = makeEl('button', 'admin-btn-ai', 'Retry ' + mode.toUpperCase());
        retryBtn.type = 'button';
        retryBtn.addEventListener('click', onRetry);
        aiOutputEl.appendChild(retryBtn);
      }
    });

    return ctrl;
  }

  function renderPromptBox(titleText, promptText, isWarning) {
    const card = makeEl('div', 'admin-prompt-card' + (isWarning ? ' is-warning' : ''));
    const head = makeEl('div', 'admin-prompt-header');
    head.appendChild(makeEl('div', 'admin-prompt-title', titleText));
    const cpBtn = makeEl('button', 'admin-copy-btn', 'Copy Prompt');
    cpBtn.type = 'button';
    cpBtn.addEventListener('click', async function () {
      try {
        await navigator.clipboard.writeText(promptText || '');
        cpBtn.textContent = 'Copied!';
        setTimeout(function () { cpBtn.textContent = 'Copy Prompt'; }, 1800);
      } catch (_) {
        cpBtn.textContent = 'Copy Failed';
      }
    });
    head.appendChild(cpBtn);
    card.appendChild(head);
    card.appendChild(makeEl('pre', 'admin-prompt-body', promptText || ''));
    return card;
  }

  function renderAiErrorCard(err, mode, onRetry) {
    stopAiTimer();
    if (!aiOutputEl) return;
    clearEl(aiOutputEl);
    aiOutputEl.classList.remove('hidden');
    const data = err?.data || {};
    const diag = data.diagnosis || {};
    const up = diag.upstreamError || {};
    const statusLabel = data.status || err?.code || 'AI_ERROR';
    const actualProvider = up.provider || diag.provider || getActiveProviderHint();
    const actualModel = up.modelUsed || diag.modelUsed || state.selectedModel;
    const provTitle = actualProvider === 'groq' ? 'Groq' : 'Gemini';
    if (Array.isArray(diag.availableModels) && diag.availableModels.length > 0) {
      syncModelSelectors(diag.availableModels);
    }
    if (aiProvenanceEl) aiProvenanceEl.textContent = actualProvider + ' · ' + actualModel + ' (' + (diag.provenance || statusLabel) + ')';

    aiOutputEl.appendChild(makeEl('div', 'text-sm font-bold text-rose-200 mb-2',
      'Live ' + provTitle + ' ' + mode.toUpperCase() + ' Blocked: ' + statusLabel + (data.fallbackReason ? ' (' + data.fallbackReason + ')' : '')));
    if (up.message || up.status) {
      aiOutputEl.appendChild(makeEl('div', 'p-3 rounded-lg bg-rose-950/60 border border-rose-500/60 text-rose-100 text-xs sm:text-sm font-mono mb-3 leading-relaxed',
        'Upstream [' + actualProvider + ' · ' + (up.apiVersion || 'v1beta') + ' · ' + actualModel + ' · ' + (up.status || data.fallbackReason || 'ERROR') + ']: ' + (up.message || '')));
    }
    if (/API key not valid/i.test(up.message || '')) {
      aiOutputEl.appendChild(makeEl('div', 'p-2.5 rounded-lg bg-amber-950/60 border border-amber-500/60 text-amber-100 text-xs sm:text-sm mb-3',
        'Provider Hint: If you pasted a Groq key (gsk_...), re-save it in Gemini 24h Key Pool so auto-detection routes it to Groq OpenAI-Compat instead of Gemini v1beta.'));
    }
    const netDiag = err?.diagnostic || state.lastDiagnostic;
    if (err?.code === 'NETWORK_OR_CORS_ERROR' || err?.status === 0) {
      const netBox = makeEl('div', 'p-3 rounded-lg bg-slate-950 border border-amber-600/60 text-amber-100 text-xs font-mono mb-3 space-y-1');
      netBox.appendChild(makeEl('div', 'font-bold text-amber-300', 'Network / CORS Preflight Diagnostics'));
      netBox.appendChild(makeEl('div', '', 'targetUrl: ' + (netDiag?.targetUrl || API_BASE)));
      netBox.appendChild(makeEl('div', '', 'apiBase:   ' + (netDiag?.apiBase || API_BASE) + ' | origin: ' + (netDiag?.origin || window.location.origin)));
      netBox.appendChild(makeEl('div', '', 'online:    ' + String(netDiag?.online ?? navigator.onLine) + ' | serviceId: srv-dc6fr497lnhs73f1e7hg'));
      aiOutputEl.appendChild(netBox);
    }
    aiOutputEl.appendChild(makeEl('div', 'text-slate-100 text-sm mb-3 leading-relaxed',
      data.actionRequired || err?.message || 'Unable to reach AI provider.'));

    const btnRow = makeEl('div', 'flex flex-wrap items-center gap-2 mb-3');
    const inlineModelSel = document.createElement('select');
    inlineModelSel.id = 'admin-ai-inline-model-select';
    inlineModelSel.className = 'admin-select-dark';
    getEffectiveModels(diag.availableModels).forEach(function (mId) {
      const opt = document.createElement('option');
      opt.value = mId;
      opt.textContent = mId;
      opt.style.backgroundColor = '#0f172a';
      opt.style.color = '#f8fafc';
      if (mId === state.selectedModel) opt.selected = true;
      inlineModelSel.appendChild(opt);
    });
    inlineModelSel.value = state.selectedModel;
    inlineModelSel.addEventListener('change', function () { setSelectedModel(inlineModelSel.value); });
    btnRow.appendChild(inlineModelSel);

    if (typeof onRetry === 'function') {
      const retryBtn = makeEl('button', 'admin-btn-ai', 'Retry In-Place');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', onRetry);
      btnRow.appendChild(retryBtn);
      if (err?.code === 'NETWORK_OR_CORS_ERROR' || err?.status === 0) {
        const wakeBtn = makeEl('button', 'admin-btn-secondary', 'Wake Render & Retry');
        wakeBtn.type = 'button';
        wakeBtn.addEventListener('click', async function () {
          wakeBtn.disabled = true;
          wakeBtn.textContent = 'Waking Render…';
          try {
            await fetch(API_BASE + '/health/live', { cache: 'no-store' });
          } catch (_) {}
          onRetry();
        });
        btnRow.appendChild(wakeBtn);
      }
    }
    const goPoolBtn = makeEl('button', 'admin-btn-vault', 'Open Key Pool (No Reload)');
    goPoolBtn.type = 'button';
    goPoolBtn.addEventListener('click', function () { loadTab('gemini', false); });
    btnRow.appendChild(goPoolBtn);
    aiOutputEl.appendChild(btnRow);

    const fallbackPromptText = diag.generatedPrompt || (
      (err?.code === 'NETWORK_OR_CORS_ERROR' || err?.status === 0)
        ? ('Act as a Principal Security & Network Reliability Engineer (14+ yrs) on AirIsDrop. Diagnose 0 NETWORK_OR_CORS_ERROR on ' +
          (netDiag?.targetUrl || API_BASE) + ' from origin ' + (netDiag?.origin || window.location.origin) +
          '. Verify Render srv-dc6fr497lnhs73f1e7hg /health/live, OPTIONS preflight Access-Control-Allow-Origin & Access-Control-Allow-Headers, and preserve requireAdminPortal RBAC + zero raw key leakage.')
        : ''
    );
    if (fallbackPromptText) {
      aiOutputEl.appendChild(renderPromptBox(
        'Fallback Diagnostic + Copyable 14+ yr Prompt (provenance: ' + (diag.provenance || 'diagnostic-blocked') + ')',
        fallbackPromptText,
        true
      ));
    }
  }

  function renderAiDiagnosisCard(diagnosis, fixPreviewPlan) {
    stopAiTimer();
    if (!aiOutputEl || !diagnosis) return;
    clearEl(aiOutputEl);
    aiOutputEl.classList.remove('hidden');
    if (aiProvenanceEl) {
      aiProvenanceEl.textContent = (diagnosis.provider || 'gemini') + ' · ' + (diagnosis.model || state.selectedModel) + ' (' + diagnosis.provenance + ' · ' + (diagnosis.latencyMs || 0) + 'ms)';
    }

    const head = makeEl('div', 'flex flex-wrap items-center justify-between gap-2 mb-3');
    const provHeading = (diagnosis.provider === 'groq' ? 'Groq' : 'Gemini');
    head.appendChild(makeEl('div', 'font-bold text-cyan-300',
      'Live ' + provHeading + ' ' + (diagnosis.mode || 'audit').toUpperCase() + ' [' + diagnosis.tab + '] · ' + diagnosis.provenance + ' · Slot #' + (diagnosis.slotNumber || 1) + ' · ' + (diagnosis.model || state.selectedModel) + ' (' + (diagnosis.latencyMs || 0) + 'ms)'));
    head.appendChild(makeEl('span', 'admin-deploy-chip', 'severity: ' + (diagnosis.severity || 'INFO')));
    aiOutputEl.appendChild(head);

    aiOutputEl.appendChild(makeEl('div', 'text-slate-100 mb-3', diagnosis.summary || ''));

    // Positives vs Negatives grid
    const pnGrid = makeEl('div', 'grid grid-cols-1 md:grid-cols-2 gap-3 mb-3');
    const posBox = makeEl('div', 'p-3 rounded-lg bg-emerald-950/25 border border-emerald-700/50');
    posBox.appendChild(makeEl('div', 'text-xs font-bold text-emerald-300 mb-1.5', 'Positives (Verified Working)'));
    const posList = makeEl('ul', 'list-disc pl-4 space-y-1 text-xs text-slate-200');
    (diagnosis.positives || []).forEach(function (p) { posList.appendChild(makeEl('li', '', p)); });
    if ((diagnosis.positives || []).length === 0) posList.appendChild(makeEl('li', 'text-slate-400', 'None reported.'));
    posBox.appendChild(posList);

    const negBox = makeEl('div', 'p-3 rounded-lg bg-rose-950/25 border border-rose-700/50');
    negBox.appendChild(makeEl('div', 'text-xs font-bold text-rose-300 mb-1.5', 'Negatives (Defects / Drift / Risks)'));
    const negList = makeEl('ul', 'list-disc pl-4 space-y-1 text-xs text-slate-200');
    (diagnosis.negatives || []).forEach(function (n) { negList.appendChild(makeEl('li', '', n)); });
    if ((diagnosis.negatives || []).length === 0) negList.appendChild(makeEl('li', 'text-emerald-300', 'Zero defects flagged.'));
    negBox.appendChild(negList);
    pnGrid.appendChild(posBox);
    pnGrid.appendChild(negBox);
    aiOutputEl.appendChild(pnGrid);

    // Expected vs Actual Flow & Diagram Delta
    const fc = diagnosis.flowComparison || {};
    const flowBox = makeEl('div', 'p-3 rounded-lg bg-slate-950 border border-slate-800 mb-3 text-xs font-mono space-y-1');
    flowBox.appendChild(makeEl('div', 'font-bold ' + (fc.mismatchDetected ? 'text-amber-300' : 'text-emerald-300'),
      'Expected vs Actual Flow & Diagram Delta' + (fc.mismatchDetected ? ' [MISMATCH DETECTED]' : ' [ALIGNED]')));
    flowBox.appendChild(makeEl('div', 'text-emerald-300', 'Expected: ' + (fc.expectedFlow || '-')));
    flowBox.appendChild(makeEl('div', fc.mismatchDetected ? 'text-rose-300' : 'text-cyan-300', 'Actual:   ' + (fc.actualFlow || '-')));
    if (fc.culpritHop) flowBox.appendChild(makeEl('div', 'text-amber-300', 'Culprit Hop: ' + fc.culpritHop));
    flowBox.appendChild(makeEl('div', 'text-slate-300', 'Delta: ' + (fc.diagramDelta || '-')));
    aiOutputEl.appendChild(flowBox);

    // Root cause, impact & remediation steps
    const rcBox = makeEl('div', 'p-3 rounded-lg bg-slate-950 border border-slate-800 mb-3 text-xs space-y-1.5');
    rcBox.appendChild(makeEl('div', 'text-slate-200', 'Root Cause: ' + (diagnosis.rootCause || '-')));
    rcBox.appendChild(makeEl('div', 'text-slate-300', 'Impact: ' + (diagnosis.impact || '-')));
    if (Array.isArray(diagnosis.remediationSteps) && diagnosis.remediationSteps.length > 0) {
      const stepsUl = makeEl('ul', 'list-disc pl-4 space-y-1 text-slate-300 pt-1');
      diagnosis.remediationSteps.forEach(function (st) { stepsUl.appendChild(makeEl('li', '', st)); });
      rcBox.appendChild(stepsUl);
    }
    aiOutputEl.appendChild(rcBox);

    // Generated 14+ yr Architect Prompt with Copy button
    aiOutputEl.appendChild(renderPromptBox(
      'Generated Architect Prompt (14+ yr · Copy-Ready)',
      diagnosis.generatedPrompt || '',
      false
    ));

    // Confirmed Fix action if preview plan was returned
    if (fixPreviewPlan && fixPreviewPlan.plan) {
      const plan = fixPreviewPlan.plan;
      const confirmBtn = makeEl('button', 'admin-btn-fix', 'Confirm & Apply Safe Fix (' + (plan.title || diagnosis.tab) + ')');
      confirmBtn.type = 'button';
      confirmBtn.addEventListener('click', async function () {
        try {
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Applying…';
          const applied = await apiFetch('/api/admin/ai/fix-tab', {
            method: 'POST',
            body: JSON.stringify({ tab: diagnosis.tab, actionId: plan.actionId, confirm: true }),
          });
          showBanner('Applied [' + applied.tab + ']: ' + (applied.outcome?.detail || 'Done'));
          loadTab(diagnosis.tab, true);
        } catch (err) {
          showBanner('Apply fix failed: ' + err.message);
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Confirm & Apply Safe Fix';
        }
      });
      aiOutputEl.appendChild(confirmBtn);
    }
  }

  async function runAiAudit() {
    const ctrl = showAiAgentRunning('audit', runAiAudit);
    try {
      const res = await apiFetch('/api/admin/ai/audit-tab', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({ tab: state.activeTab, model: state.selectedModel }),
      });
      renderAiDiagnosisCard(res.diagnosis, null);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      renderAiErrorCard(err, 'audit', runAiAudit);
    }
  }

  async function runAiFixPreview() {
    const ctrl = showAiAgentRunning('fix', runAiFixPreview);
    try {
      const res = await apiFetch('/api/admin/ai/fix-tab', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({ tab: state.activeTab, model: state.selectedModel, confirm: false }),
      });
      renderAiDiagnosisCard(res.diagnosis, res);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      renderAiErrorCard(err, 'fix', runAiFixPreview);
    }
  }

  if (deployRefreshBtn) {
    deployRefreshBtn.addEventListener('click', function () {
      refreshDeployStrip();
      state.cache = {};
      loadTab(state.activeTab, true);
    });
  }

  function openPromptAuditPanel() {
    if (!aiOutputEl) return;
    stopAiTimer();
    clearEl(aiOutputEl);
    aiOutputEl.classList.remove('hidden');
    aiOutputEl.appendChild(makeEl('div', 'font-bold text-indigo-300 mb-2', '14+ yr Requirement & Prompt Audit Engine'));
    const ta = document.createElement('textarea');
    ta.rows = 4;
    ta.placeholder = 'Paste a feature requirement or agent prompt to audit against AirIsDrop RBAC, MySQL, XSS, and Deadfall invariants...';
    ta.className = 'w-full p-2.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white mb-2';
    const runBtn = makeEl('button', 'admin-btn-ai', 'Run Prompt Audit');
    runBtn.type = 'button';
    aiOutputEl.appendChild(ta);
    aiOutputEl.appendChild(runBtn);

    runBtn.addEventListener('click', async function executePromptAudit() {
      const requirementText = (ta.value || '').trim();
      if (!requirementText) {
        showBanner('Enter a requirement or prompt text first.');
        return;
      }
      const ctrl = showAiAgentRunning('prompt_audit', executePromptAudit);
      try {
        const res = await apiFetch('/api/admin/ai/prompt-audit', {
          method: 'POST',
          signal: ctrl.signal,
          body: JSON.stringify({ requirementText }),
        });
        const rep = res.report || {};
        stopAiTimer();
        clearEl(aiOutputEl);
        if (aiProvenanceEl) aiProvenanceEl.textContent = rep.provenance + ' · Slot #' + (rep.slotNumber || 1) + ' · ' + (rep.latencyMs || 0) + 'ms';
        aiOutputEl.appendChild(makeEl('div', 'font-bold text-cyan-300 mb-2',
          'Prompt Audit Report (' + rep.provenance + ', Slot #' + (rep.slotNumber || 1) + ')'));
        aiOutputEl.appendChild(makeEl('div', 'text-slate-100 text-xs mb-2', rep.summary || ''));
        aiOutputEl.appendChild(makeEl('div', 'text-xs font-mono mb-2 ' + (rep.culpritCheck?.status === 'RISK_DETECTED' ? 'text-rose-300' : 'text-emerald-300'),
          'Culprit Check: ' + (rep.culpritCheck?.status || 'PASS') + ((rep.culpritCheck?.risks || []).length ? ' — ' + rep.culpritCheck.risks.join('; ') : '')));
        const fc = rep.flowComparison || {};
        aiOutputEl.appendChild(makeEl('div', 'p-2 rounded bg-slate-950 border border-slate-800 text-xs font-mono mb-2 text-slate-300',
          'Expected: ' + (fc.expectedFlow || '-') + ' | Actual: ' + (fc.actualFlow || '-') + ' | Delta: ' + (fc.diagramDelta || '-')));
        aiOutputEl.appendChild(renderPromptBox(
          'Ready-to-Build Agent Prompt',
          rep.readyToBuildPrompt || '',
          false
        ));
      } catch (err) {
        if (err?.name === 'AbortError') return;
        renderAiErrorCard(err, 'prompt_audit', executePromptAudit);
      }
    });
  }

  if (aiAuditBtn) aiAuditBtn.addEventListener('click', runAiAudit);
  if (aiFixBtn) aiFixBtn.addEventListener('click', runAiFixPreview);
  if (aiPromptAuditBtn) aiPromptAuditBtn.addEventListener('click', openPromptAuditPanel);

  async function loadTab(tab, forceRefresh) {
    state.activeTab = tab;
    if (aiTabLabelEl) aiTabLabelEl.textContent = tab;
    if (aiOutputEl) {
      aiOutputEl.classList.add('hidden');
      clearEl(aiOutputEl);
    }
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
      let data;
      if (!forceRefresh && tab !== 'gemini' && state.cache[tab]) {
        data = state.cache[tab];
      } else if (tab === 'studio') {
        const [diagRes, histRes] = await Promise.all([
          apiFetch('/api/admin/audit/diagram-synthesize', { method: 'POST', body: JSON.stringify({ files: [], model: state.selectedModel }) }),
          apiFetch('/api/admin/agent/history?limit=10').catch(() => ({ history: [] })),
        ]);
        state.agentHistory = histRes.history || [];
        diagRes.history = state.agentHistory;
        data = diagRes;
      } else if (tab === 'gemini') {
        data = await apiFetch('/api/admin/gemini-pool/status');
      } else if (tab === 'provisioning') {
        data = await apiFetch('/api/admin/users');
      } else if (tab === 'deepflow') {
        const [wiring, deepFlows, tg] = await Promise.all([
          apiFetch('/api/admin/audit/wiring'),
          apiFetch('/api/admin/audit/deep-flows'),
          apiFetch('/api/admin/telegram/status'),
        ]);
        updateTelegramToggleUi(tg.telegram);
        data = { wiring, deepFlows };
      } else if (tab === 'observability') {
        const [obsData, matrixData, aivenData] = await Promise.all([
          apiFetch('/api/admin/audit/observability'),
          apiFetch('/api/admin/integrations/matrix').catch(() => null),
          apiFetch('/api/admin/state/aiven?page=1&limit=10').catch(() => null),
        ]);
        data = Object.assign({}, obsData, { matrix: matrixData || {}, aiven: aivenData || {} });
      } else {
        data = await apiFetch('/api/admin/audit/' + tab);
      }
      state.cache[tab] = data;

      if (tab === 'frontend') renderFrontendTab(data);
      else if (tab === 'backend') renderBackendTab(data);
      else if (tab === 'database') renderDatabaseTab(data);
      else if (tab === 'repo') renderRepoTab(data);
      else if (tab === 'studio') renderStudioTab(data);
      else if (tab === 'gemini') renderGeminiTab(data);
      else if (tab === 'provisioning') renderProvisioningTab(data);
      else if (tab === 'deepflow') renderDeepFlowTab(data);
      else if (tab === 'observability') renderObservabilityTab(data);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        sessionStorage.removeItem(SESSION_ROLE_KEY);
        state.token = '';
        state.debugToken = '';
        if (debugTokenInput) debugTokenInput.value = '';
        setAuthenticatedView(false);
        return;
      }
      clearEl(panelRoot);
      var errStatus = err.status || err.diagnostic?.status || 0;
      var errCode = err.code || err.diagnostic?.code || 'UNKNOWN';
      var errTs = err.diagnostic?.timestamp || new Date().toISOString();
      var errLayer = err.diagnostic?.route || tab;
      showBanner('[' + errStatus + '] ' + errCode + ' on /' + errLayer + ' — ' + (err.message || 'unknown error') + ' — ' + errTs);
      var errBox = makeEl('div', 'p-4 rounded-lg border border-rose-600/70 bg-rose-950/40 text-rose-100 text-xs font-mono space-y-1.5');
      errBox.appendChild(makeEl('div', 'font-bold text-rose-200 mb-1', '⛔ Tab Load Failed: ' + tab));
      errBox.appendChild(makeEl('div', '', 'HTTP Status: ' + errStatus));
      errBox.appendChild(makeEl('div', '', 'Error Code: ' + errCode));
      errBox.appendChild(makeEl('div', '', 'Route: ' + errLayer));
      errBox.appendChild(makeEl('div', '', 'Timestamp: ' + errTs));
      errBox.appendChild(makeEl('div', '', 'Detail: ' + (err.message || 'unknown')));
      panelRoot.appendChild(errBox);
    }
  }

  loginForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    loginError.classList.add('hidden');
    loginError.textContent = '';

    const email = (emailInput.value || '').trim();
    const password = passwordInput.value || '';
    passwordInput.value = ''; // clear immediately; never keep plaintext password in DOM
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Authenticating…';
    }

    try {
      const res = await apiFetch('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ email: email, password: password }),
      });
      state.token = res.adminToken;
      sessionStorage.setItem(SESSION_TOKEN_KEY, res.adminToken);
      sessionStorage.setItem(SESSION_ROLE_KEY, res.role || 'admin_auditor');
      setAuthenticatedView(true);
      await Promise.all([loadTab('frontend', true), syncTelegramAndEvents(), refreshDeployStrip()]);
    } catch (err) {
      loginError.textContent = err.message || 'Authentication failed';
      loginError.classList.remove('hidden');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Authenticate Admin Session';
      }
    }
  });

  // Live Render/API health dot check (non-blocking)
  (async function checkApiStatus() {
    if (!apiDot || !apiText) return;
    try {
      const resp = await fetch(API_BASE + '/api/health');
      if (resp.ok) {
        apiDot.className = 'admin-status-dot is-online';
        apiText.textContent = 'API Online';
      } else {
        apiDot.className = 'admin-status-dot is-offline';
        apiText.textContent = 'API ' + resp.status;
      }
    } catch (_) {
      apiDot.className = 'admin-status-dot is-offline';
      apiText.textContent = 'API Unreachable';
    }
  })();

  logoutBtn.addEventListener('click', function () {
    state.token = '';
    state.debugToken = '';
    state.cache = {};
    if (debugTokenInput) debugTokenInput.value = '';
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
    sessionStorage.removeItem(SESSION_ROLE_KEY);
    setAuthenticatedView(false);
  });

  if (testRbacBtn && debugTokenInput) {
    testRbacBtn.addEventListener('click', async function () {
      const candidate = (debugTokenInput.value || '').trim();
      if (!candidate) {
        if (diagStatusEl) {
          diagStatusEl.textContent = 'Enter a X-Admin-Debug-Token first (memory only).';
          diagStatusEl.classList.remove('hidden');
        }
        return;
      }
      state.debugToken = candidate;
      state.token = '';
      try {
        const res = await apiFetch('/api/admin/audit/backend');
        if (diagStatusEl) {
          diagStatusEl.textContent = 'RBAC OK (200) · authMode=' + (res.adminAuth?.authMode || 'debug_token') + ' · db=' + Boolean(res.database?.connected);
          diagStatusEl.classList.remove('hidden');
        }
        setAuthenticatedView(true);
        sessionMeta.textContent = 'Role: admin_auditor (Debug Token Memory Session) | Redacted Read-Only Audit Mode';
        state.cache.backend = res;
        renderBackendTab(res);
      } catch (err) {
        state.debugToken = '';
        if (diagStatusEl) {
          diagStatusEl.textContent = 'RBAC Check Failed: ' + err.message;
          diagStatusEl.classList.remove('hidden');
        }
      }
    });
  }

  if (clearDebugBtn) {
    clearDebugBtn.addEventListener('click', function () {
      state.debugToken = '';
      if (debugTokenInput) debugTokenInput.value = '';
      if (diagStatusEl) {
        diagStatusEl.textContent = 'Debug token cleared from memory.';
        diagStatusEl.classList.remove('hidden');
      }
    });
  }

  if (copyDiagBtn) {
    copyDiagBtn.addEventListener('click', async function () {
      const payload = state.lastDiagnostic || {
        status: 0,
        code: 'NO_REQUEST_YET',
        timestamp: new Date().toISOString(),
        serviceId: 'srv-dc6fr497lnhs73f1e7hg',
        route: '/api/admin/login',
      };
      const text = JSON.stringify(payload, null, 2);
      try {
        await navigator.clipboard.writeText(text);
        if (diagStatusEl) {
          diagStatusEl.textContent = 'Copied safe diagnostic JSON (zero secrets).';
          diagStatusEl.classList.remove('hidden');
        }
      } catch (_) {
        if (diagStatusEl) {
          diagStatusEl.textContent = text;
          diagStatusEl.classList.remove('hidden');
        }
      }
    });
  }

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
    syncTelegramAndEvents();
    refreshDeployStrip();
  } else {
    setAuthenticatedView(false);
  }
  setInterval(syncTelegramAndEvents, 8000);
})();
