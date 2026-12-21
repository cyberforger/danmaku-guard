(() => {
  const token = document.querySelector('meta[name="guard-token"]')?.content || '';
  const el = (id) => document.getElementById(id);

  let initialized = false;
  let polling = false;
  let formBusy = false;
  let stopped = false;
  let savedSnapshot = '';
  let activePresetId = '';
  let presets = [];
  let configuredSlots = [];
  let clearKeyRequested = false;
  let demoPopCount = 0;

  let view = 'current';
  let groupPage = 1;
  let revision = 0;
  let groups = null;
  let searchTimer = null;
  const expanded = new Map();

  // Theme
  const savedTheme = localStorage.getItem('mp-theme') || 'light';
  applyTheme(savedTheme);

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    el('icon-sun').hidden = theme === 'light';
    el('icon-moon').hidden = theme === 'dark';
    localStorage.setItem('mp-theme', theme);
  }

  el('theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  // Navigation
  function switchPanel(panel) {
    for (const key of ['tasks', 'ai', 'connect']) {
      const btn = el(`nav-${key}`);
      const sec = el(`panel-${key}`);
      const active = key === panel;
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      sec.hidden = !active;
    }
  }

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchPanel(btn.dataset.panel));
  });

  el('go-setup').addEventListener('click', () => switchPanel('ai'));
  el('connection-pill').addEventListener('click', () => switchPanel('ai'));

  // Interactive Spoiler Pop Stage!
  const spoilerTexts = [
    '剧透：反派其实是…',
    '前方高能，下一集领便当',
    '原作党：结局全员反转',
    '珍惜现在的他吧',
    '这角色三集后就黑化了',
  ];

  function spawnPopBurst(x, y, latencyText) {
    const layer = el('stage-pop-layer');
    const burst = document.createElement('div');
    burst.className = 'pop-burst';
    burst.style.left = `${x}px`;
    burst.style.top = `${y}px`;

    const ring = document.createElement('span');
    ring.className = 'pop-ring';
    burst.append(ring);

    const tag = document.createElement('span');
    tag.className = 'pop-tag';
    tag.textContent = `POPPED · ${latencyText}`;
    burst.append(tag);

    const angles = [0, 45, 90, 135, 180, 225, 270, 315];
    angles.forEach((deg, idx) => {
      const spark = document.createElement('span');
      spark.className = 'pop-spark' + (idx % 3 === 1 ? ' is-mint' : idx % 3 === 2 ? ' is-ink' : '');
      const rad = (deg * Math.PI) / 180;
      const dist = 30 + (idx % 2) * 14;
      spark.style.setProperty('--dx', `${Math.round(Math.cos(rad) * dist)}px`);
      spark.style.setProperty('--dy', `${Math.round(Math.sin(rad) * dist)}px`);
      burst.append(spark);
    });

    layer.append(burst);
    setTimeout(() => burst.remove(), 820);
  }

  document.querySelectorAll('.pill-dm.is-spoiler').forEach((pill) => {
    pill.addEventListener('click', () => {
      if (pill.classList.contains('is-popping')) return;
      const canvasRect = el('stage-canvas').getBoundingClientRect();
      const pillRect = pill.getBoundingClientRect();
      const cx = pillRect.left - canvasRect.left + pillRect.width / 2;
      const cy = pillRect.top - canvasRect.top + pillRect.height / 2;

      pill.classList.add('is-popping');
      demoPopCount += 1;
      const ms = (0.3 + Math.random() * 0.5).toFixed(1);
      spawnPopBurst(cx, cy, `${ms}s`);
      el('stage-hint').textContent = `已戳破 ${demoPopCount} 条剧透`;

      setTimeout(() => {
        pill.textContent = spoilerTexts[demoPopCount % spoilerTexts.length];
        pill.classList.remove('is-popping');
      }, 1400);
    });
  });

  async function api(path, body) {
    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Guard-Token': token,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(typeof data.detail === 'string' ? data.detail : '请求失败');
    }
    return data;
  }

  function showMessage(text, isError = false) {
    const box = el('config-message');
    box.textContent = text;
    box.className = 'feedback' + (isError ? ' is-error' : '');
  }

  function formatDuration(ms) {
    if (!ms || ms <= 0) return '—';
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  }

  function readFormSettings() {
    return {
      provider: el('provider').value,
      preset_id: activePresetId,
      base_url: el('base_url').value.trim(),
      model: el('model').value.trim(),
      batch_size: Number(el('batch_size').value),
      first_batch_size: Number(el('first_batch_size').value),
      concurrency: Number(el('concurrency').value),
      timeout_seconds: Number(el('timeout_seconds').value),
      proxy_wait_seconds: Number(el('proxy_wait_seconds').value),
      strict: el('strict').checked,
      hide_hype: el('hide_hype').checked,
      fastpath_enabled: el('fastpath_enabled').checked,
      cache_hours: Number(el('cache_hours').value),
      cache_days: Number(el('cache_days').value),
    };
  }

  function formDirty() {
    const keyTyped = el('api_key').value.trim().length > 0;
    return JSON.stringify(readFormSettings()) !== savedSnapshot || keyTyped || clearKeyRequested;
  }

  function syncFormButtons() {
    const dirty = formDirty();
    el('save-config').disabled = !initialized || Boolean(formBusy) || !dirty;
    el('save-config').textContent = formBusy === 'save' ? '保存中…' : dirty ? '保存' : '已保存';
    el('test-config').disabled = !initialized || Boolean(formBusy);
    el('test-config').textContent = formBusy === 'test' ? '测速中…' : '测试测速';
  }

  function updateSignupLink() {
    const link = el('preset-signup-link');
    const preset = presets.find((p) => p.id === activePresetId);
    if (preset && preset.signup_url) {
      link.href = preset.signup_url;
      link.textContent = preset.requires_key ? '获取 Key ↗' : '安装说明 ↗';
      link.hidden = false;
    } else {
      link.hidden = true;
    }
  }

  function renderPresets() {
    const root = el('preset-groups');
    root.replaceChildren();

    for (const preset of presets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-card' + (preset.id === activePresetId ? ' is-selected' : '');
      btn.onclick = () => applyPreset(preset);

      const top = document.createElement('div');
      top.className = 'preset-top';

      const name = document.createElement('span');
      name.className = 'preset-name';
      name.textContent = preset.name;

      const tag = document.createElement('span');
      const isFree = preset.tier.startsWith('free');
      tag.className = 'preset-tag' + (isFree ? ' is-free' : '');
      if (configuredSlots.includes(preset.id)) {
        tag.textContent = '已填 Key';
      } else if (preset.tier === 'free_local') {
        tag.textContent = '本地';
      } else if (preset.tier === 'free_cloud') {
        tag.textContent = '免费';
      } else {
        tag.textContent = '低价';
      }

      top.append(name, tag);

      const model = document.createElement('div');
      model.className = 'preset-model';
      model.textContent = preset.model;

      btn.append(top, model);
      root.append(btn);
    }
    updateSignupLink();
  }

  function applyPreset(preset) {
    activePresetId = preset.id;
    el('provider').value = preset.provider;
    el('base_url').value = preset.base_url;
    el('model').value = preset.model;
    if (preset.recommended_concurrency) {
      el('concurrency').value = String(preset.recommended_concurrency);
    }
    el('api_key').value = '';
    clearKeyRequested = false;
    showMessage('');
    renderPresets();
    syncFormButtons();
  }

  function updateKeyBadge(state) {
    const badge = el('key-status-badge');
    const clearBtn = el('clear-key-btn');
    if (!state.requires_api_key) {
      badge.textContent = '本地免 Key';
      badge.className = 'key-pill is-ok';
      clearBtn.hidden = true;
    } else if (state.has_api_key) {
      badge.textContent = state.masked_api_key;
      badge.className = 'key-pill is-ok';
      clearBtn.hidden = false;
    } else {
      badge.textContent = '未填 Key';
      badge.className = 'key-pill';
      clearBtn.hidden = true;
    }
  }

  async function runJobAction(job, btn) {
    btn.disabled = true;
    try {
      const action = job.state === 'failed' ? 'retry' : 'refresh';
      await api(`/api/jobs/${job.id}/${action}`, {});
      if (action === 'retry') {
        await loadGroups();
      } else {
        btn.textContent = '已安排';
      }
    } catch (error) {
      btn.disabled = false;
      alert(error.message);
    }
  }

  async function loadDetails(key, page = 1) {
    const mine = revision;
    const entry = { page, data: null, error: false };
    expanded.set(key, entry);
    renderGroups();
    try {
      const result = await api('/api/jobs?' + new URLSearchParams({ group: key, page, page_size: 10 }));
      if (mine !== revision || expanded.get(key) !== entry) return;
      entry.page = result.page;
      entry.data = result;
      renderGroups();
    } catch {
      if (mine === revision && expanded.get(key) === entry) {
        entry.error = true;
        renderGroups();
      }
    }
  }

  function renderDetailsNode(key, entry) {
    const wrap = document.createElement('div');
    wrap.className = 'ep-details';
    if (!entry.data) {
      wrap.textContent = entry.error ? '加载失败' : '加载中…';
      return wrap;
    }
    for (const job of entry.data.items) {
      const row = document.createElement('div');
      row.className = 'seg-row';

      const name = document.createElement('span');
      name.textContent = job.episode;

      const meta = document.createElement('div');
      meta.className = 'seg-meta';
      const info = document.createElement('span');
      info.textContent = `${job.done}/${job.total} · ${formatDuration(job.duration_ms)}`;
      meta.append(info);

      if (job.state === 'failed' || job.state === 'ready') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-outline btn-sm';
        btn.textContent = job.state === 'failed' ? '重试' : '刷新';
        btn.onclick = () => runJobAction(job, btn);
        meta.append(btn);
      }
      row.append(name, meta);
      wrap.append(row);
    }
    return wrap;
  }

  function renderGroups() {
    if (!groups) return;
    const root = el('jobs-body');
    root.replaceChildren();

    for (const item of groups.items) {
      const card = document.createElement('div');
      card.className = 'ep-card';

      const main = document.createElement('div');
      main.className = 'ep-main';

      const left = document.createElement('div');
      left.className = 'ep-left';

      const titleRow = document.createElement('div');
      titleRow.className = 'ep-title-row';

      const tag = document.createElement('span');
      tag.className = 'source-tag';
      tag.textContent =
        item.origin === 'bilibili' ? 'B站' : item.origin === 'mpv' ? 'MPV' : 'Kazumi';

      const name = document.createElement('span');
      name.className = 'ep-name';
      name.textContent = item.episode.replace(/^(B站|Kazumi|MPV)\s+/, '');
      name.title = item.episode;

      titleRow.append(tag, name);
      if (item.segments > 1) {
        const seg = document.createElement('span');
        seg.className = 'ep-seg-count';
        seg.textContent = `${item.segments} 段`;
        titleRow.append(seg);
      }

      const bar = document.createElement('div');
      bar.className = `ep-bar is-${item.state}`;
      const fill = document.createElement('span');
      fill.style.width = `${item.total ? Math.min(100, (100 * item.done) / item.total) : 100}%`;
      bar.append(fill);

      left.append(titleRow, bar);

      const right = document.createElement('div');
      right.className = 'ep-right';

      const stats = document.createElement('span');
      stats.className = `ep-stats is-${item.state}`;
      if (item.state === 'processing' || item.state === 'queued') {
        stats.textContent = item.state === 'processing' ? '过滤中…' : '排队中…';
      } else if (item.state === 'failed') {
        stats.textContent = '失败';
      } else {
        stats.textContent = `${item.kept} 放行 / ${item.hidden} 戳破 · ${formatDuration(item.duration_ms)}`;
      }

      const open = expanded.has(item.key);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-outline btn-sm';
      btn.textContent = open ? '收起' : '详情';
      btn.onclick = () => {
        if (expanded.has(item.key)) {
          expanded.delete(item.key);
          renderGroups();
        } else {
          loadDetails(item.key);
        }
      };

      right.append(stats, btn);
      main.append(left, right);
      card.append(main);

      if (item.error) {
        const err = document.createElement('div');
        err.className = 'ep-error';
        err.textContent = item.error;
        card.append(err);
      }

      if (open) {
        card.append(renderDetailsNode(item.key, expanded.get(item.key)));
      }

      root.append(card);
    }

    el('empty-state').hidden = groups.items.length > 0;
    el('empty-state').textContent = el('job-search').value
      ? '没有匹配记录'
      : view === 'history'
        ? '暂无历史记录'
        : '还没开始追番，打开 B 站或 Kazumi 看看吧';

    el('count-current').textContent = groups.counts.current;
    el('count-history').textContent = groups.counts.history;
    el('pagination').hidden = groups.pages <= 1;
    el('page-number').textContent = `${groups.page} / ${groups.pages}`;
    el('previous-page').disabled = groups.page <= 1;
    el('next-page').disabled = groups.page >= groups.pages;
  }

  async function loadGroups() {
    if (stopped) return;
    const mine = revision;
    try {
      const result = await api(
        '/api/job-groups?' +
          new URLSearchParams({
            view,
            search: el('job-search').value,
            page: groupPage,
            page_size: 10,
          })
      );
      if (mine !== revision) return;
      groupPage = result.page;
      groups = result;
      el('list-error').hidden = true;
      renderGroups();
      for (const [key, entry] of expanded) {
        if (!result.items.some((i) => i.key === key)) {
          expanded.delete(key);
          continue;
        }
        const data = await api('/api/jobs?' + new URLSearchParams({ group: key, page: entry.page, page_size: 10 }));
        if (mine !== revision || expanded.get(key) !== entry) return;
        entry.data = data;
        entry.page = data.page;
        renderGroups();
      }
    } catch {
      if (mine === revision) el('list-error').hidden = false;
    }
  }

  function switchSubView(nextView = view, nextPage = 1) {
    revision++;
    view = nextView;
    groupPage = nextPage;
    expanded.clear();
    for (const key of ['current', 'history']) {
      const btn = el(`tab-${key}`);
      btn.setAttribute('aria-selected', String(key === view));
      btn.tabIndex = key === view ? 0 : -1;
    }
    loadGroups();
  }

  async function refresh() {
    if (polling || stopped) return;
    polling = true;
    try {
      const state = await api('/api/status?include_jobs=false');
      configuredSlots = state.configured_slots || [];

      if (!initialized) {
        const pData = await api('/api/presets');
        presets = pData.presets || [];
        configuredSlots = pData.configured_slots || configuredSlots;
        activePresetId = state.settings.preset_id || '';
        for (const [key, value] of Object.entries(state.settings)) {
          const field = el(key);
          if (!field) continue;
          if (typeof value === 'boolean') field.checked = value;
          else field.value = String(value);
        }
        initialized = true;
        savedSnapshot = JSON.stringify(readFormSettings());
        renderPresets();
        syncFormButtons();
      }

      updateKeyBadge(state);

      const pill = el('connection-pill');
      const goBtn = el('go-setup');
      if (state.ai_ready) {
        pill.className = 'model-chip';
        el('connection-text').textContent = state.settings.model;
        goBtn.textContent = '切换 AI →';
      } else {
        pill.className = 'model-chip is-warn';
        el('connection-text').textContent = '未配置 Key';
        goBtn.textContent = '配置免费 AI →';
      }

      const stats = state.stats || {};
      const totalProcessed = stats.total_processed || 0;
      const totalHidden = stats.total_hidden || 0;
      const totalKept = stats.total_kept || 0;
      const totalFast = stats.total_fastpath || 0;
      el('stat-hidden').textContent = totalHidden.toLocaleString();
      el('stat-kept').textContent = totalKept.toLocaleString();
      el('stat-fastpath').textContent = `${totalProcessed ? Math.round((100 * totalFast) / totalProcessed) : 0}%`;
      el('stat-latency').textContent = formatDuration(stats.avg_duration_ms);

      el('proxy-requests').textContent = Number(state.proxy_requests || 0).toLocaleString();
      el('proxy-hits').textContent = Number(state.cache_hits || 0).toLocaleString();
      el('proxy-error').textContent = state.last_proxy_error || '';
      el('proxy-error').hidden = !state.last_proxy_error;

      const extBadge = el('ext-status-badge');
      if (state.last_browser_connect) {
        extBadge.textContent = '已连接';
        extBadge.className = 'status-tag is-mint';
      } else {
        extBadge.textContent = '未连接';
        extBadge.className = 'status-tag';
      }

      const mpvBadge = el('mpv-status-badge');
      if (mpvBadge) {
        if (state.last_mpv_connect) {
          mpvBadge.textContent = '已连接';
          mpvBadge.className = 'status-tag is-mint';
        } else {
          mpvBadge.textContent = '未连接';
          mpvBadge.className = 'status-tag';
        }
      }

      await loadGroups();
    } catch {
      el('connection-pill').className = 'model-chip is-offline';
      el('connection-text').textContent = '已离线';
    } finally {
      polling = false;
    }
  }

  el('config-form').addEventListener('input', (event) => {
    if (event.target.id === 'base_url' || event.target.id === 'provider') {
      const matched = presets.find(
        (p) => p.base_url === el('base_url').value.trim() && p.provider === el('provider').value
      );
      activePresetId = matched ? matched.id : '';
      renderPresets();
    }
    if (event.target.id === 'api_key' && el('api_key').value.trim()) {
      clearKeyRequested = false;
    }
    showMessage('');
    syncFormButtons();
  });

  el('clear-key-btn').addEventListener('click', () => {
    clearKeyRequested = true;
    el('api_key').value = '';
    showMessage('点「保存」后清除密钥');
    syncFormButtons();
  });

  async function saveCurrentForm() {
    const settings = readFormSettings();
    const payload = {
      ...settings,
      api_key: el('api_key').value.trim() || null,
      clear_api_key: clearKeyRequested,
    };
    const res = await api('/api/config', payload);
    savedSnapshot = JSON.stringify(settings);
    el('api_key').value = '';
    clearKeyRequested = false;
    configuredSlots = res.configured_slots || configuredSlots;
    renderPresets();
    return res;
  }

  el('config-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!el('config-form').reportValidity() || formBusy) return;
    formBusy = 'save';
    syncFormButtons();
    try {
      await saveCurrentForm();
      showMessage('已保存');
      await refresh();
    } catch (error) {
      showMessage(error.message, true);
    } finally {
      formBusy = false;
      syncFormButtons();
    }
  });

  el('test-config').addEventListener('click', async () => {
    if (!el('config-form').reportValidity() || formBusy) return;
    formBusy = 'test';
    syncFormButtons();
    showMessage('测速中…');
    try {
      if (formDirty()) {
        await saveCurrentForm();
      }
      const res = await api('/api/test', {});
      showMessage(res.ok ? `已连通 · ${res.latency_ms}ms` : res.message, !res.ok);
      await refresh();
    } catch (error) {
      showMessage(error.message, true);
    } finally {
      formBusy = false;
      syncFormButtons();
    }
  });

  el('copy-proxy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el('proxy-url').value);
      el('copy-proxy').textContent = '已复制';
      setTimeout(() => { el('copy-proxy').textContent = '复制'; }, 1600);
    } catch {
      el('proxy-url').focus();
      el('proxy-url').select();
    }
  });

  el('copy-mpv')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el('mpv-config-line').value);
      el('copy-mpv').textContent = '已复制';
      setTimeout(() => { el('copy-mpv').textContent = '复制'; }, 1600);
    } catch {
      el('mpv-config-line').focus();
      el('mpv-config-line').select();
    }
  });

  el('stop-service').addEventListener('click', async () => {
    if (!confirm('停止 MakuPop 本地服务？')) return;
    el('stop-service').disabled = true;
    try {
      await api('/api/shutdown', {});
      stopped = true;
      el('connection-pill').className = 'model-chip is-offline';
      el('connection-text').textContent = '已停止';
    } catch (error) {
      el('stop-service').disabled = false;
      alert(error.message);
    }
  });

  for (const key of ['current', 'history']) {
    el(`tab-${key}`).addEventListener('click', () => switchSubView(key, 1));
  }

  el('job-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    revision++;
    searchTimer = setTimeout(() => switchSubView(view, 1), 220);
  });

  el('previous-page').addEventListener('click', () => switchSubView(view, groupPage - 1));
  el('next-page').addEventListener('click', () => switchSubView(view, groupPage + 1));
  el('reload-jobs').addEventListener('click', () => loadGroups());

  refresh();
  setInterval(refresh, 2500);
})();
