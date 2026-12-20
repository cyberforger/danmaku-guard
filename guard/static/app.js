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

  let currentPanel = 'tasks';
  let view = 'current';
  let groupPage = 1;
  let revision = 0;
  let groups = null;
  let searchTimer = null;
  const expanded = new Map();

  // Theme initialization
  const savedTheme = localStorage.getItem('dg-theme') || 'light';
  applyTheme(savedTheme);

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    el('icon-sun').hidden = theme === 'dark';
    el('icon-moon').hidden = theme !== 'dark';
    localStorage.setItem('dg-theme', theme);
  }

  el('theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  // Primary tab switching
  function switchPanel(panel) {
    currentPanel = panel;
    for (const key of ['tasks', 'ai', 'connect']) {
      const btn = el(`nav-${key}`);
      const sec = el(`panel-${key}`);
      const active = key === panel;
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      sec.hidden = !active;
    }
  }

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchPanel(btn.dataset.panel));
  });

  el('go-setup').addEventListener('click', () => switchPanel('ai'));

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
    box.className = 'form-message' + (isError ? ' is-error' : '');
  }

  function formatDuration(ms) {
    if (!ms || ms <= 0) return '—';
    if (ms < 1000) return `${ms} ms`;
    return `${(ms / 1000).toFixed(1)} s`;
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
    el('save-config').textContent = formBusy === 'save' ? '保存中…' : dirty ? '保存设置' : '已保存';
    el('test-config').disabled = !initialized || Boolean(formBusy);
    el('test-config').textContent = formBusy === 'test' ? '测试测速中…' : '测试连接 & 测速';
  }

  function updateSignupLink() {
    const link = el('preset-signup-link');
    const preset = presets.find((p) => p.id === activePresetId);
    if (preset && preset.signup_url) {
      link.href = preset.signup_url;
      link.textContent = preset.requires_key ? '前往官网获取 Key ↗' : '查看本地安装说明 ↗';
      link.hidden = false;
    } else {
      link.hidden = true;
    }
  }

  function renderPresets() {
    const root = el('preset-groups');
    root.replaceChildren();

    const sections = [
      { tier: 'free_cloud', title: '官方免费云端（推荐）' },
      { tier: 'free_local', title: '本地零成本离线' },
      { tier: 'low_cost', title: '高准确率低价备选' },
    ];

    for (const sec of sections) {
      const items = presets.filter((p) => p.tier === sec.tier);
      if (!items.length) continue;
      const group = document.createElement('div');
      const heading = document.createElement('div');
      heading.className = 'preset-group-title';
      heading.textContent = sec.title;
      group.append(heading);

      const list = document.createElement('div');
      list.className = 'preset-list';
      for (const preset of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'preset-item' + (preset.id === activePresetId ? ' is-selected' : '');
        btn.onclick = () => applyPreset(preset);

        const top = document.createElement('div');
        top.className = 'preset-top';
        const name = document.createElement('span');
        name.className = 'preset-name';
        name.textContent = preset.name;

        const tags = document.createElement('div');
        tags.className = 'preset-tags';

        const region = document.createElement('span');
        region.className = 'mini-tag' + (preset.tier.startsWith('free') ? ' is-free' : '');
        region.textContent = preset.region;
        tags.append(region);

        if (configuredSlots.includes(preset.id)) {
          const saved = document.createElement('span');
          saved.className = 'mini-tag is-saved';
          saved.textContent = '已填 Key';
          tags.append(saved);
        }

        top.append(name, tags);

        const model = document.createElement('div');
        model.className = 'preset-model';
        model.textContent = preset.model;

        const note = document.createElement('p');
        note.className = 'preset-note';
        note.textContent = preset.note;

        btn.append(top, model, note);
        list.append(btn);
      }
      group.append(list);
      root.append(group);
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
      badge.textContent = '本地免密钥';
      badge.className = 'key-badge is-ok';
      clearBtn.hidden = true;
    } else if (state.has_api_key) {
      badge.textContent = `已配置 ${state.masked_api_key}`;
      badge.className = 'key-badge is-ok';
      clearBtn.hidden = false;
    } else {
      badge.textContent = '待填写 API Key';
      badge.className = 'key-badge';
      clearBtn.hidden = true;
    }
  }

  // Task table rendering
  function createTd(row, text = '') {
    const cell = document.createElement('td');
    cell.textContent = text;
    row.append(cell);
    return cell;
  }

  function createBtn(text, cls, onclick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn ${cls} btn-sm`;
    btn.textContent = text;
    btn.onclick = onclick;
    return btn;
  }

  function renderStatusCell(row, item) {
    const cell = createTd(row);
    const badge = document.createElement('span');
    badge.className = `badge ${item.state}`;
    badge.textContent =
      ({ queued: '排队中', processing: '处理中', ready: '已完成', failed: '失败' })[item.state] ||
      item.state;
    cell.append(badge);
    if (item.error) {
      const err = document.createElement('div');
      err.className = 'job-error';
      err.textContent = item.error;
      cell.append(err);
    }
  }

  function renderProgressCell(row, item) {
    const cell = createTd(row);
    const wrap = document.createElement('div');
    wrap.className = 'progress-wrap';
    const text = document.createElement('div');
    text.className = 'progress-text';
    text.textContent = `${item.done} / ${item.total}`;
    const bar = document.createElement('div');
    bar.className = 'progress-bar';
    const fill = document.createElement('span');
    fill.style.width = `${item.total ? Math.min(100, (100 * item.done) / item.total) : 100}%`;
    bar.append(fill);
    wrap.append(text, bar);
    cell.append(wrap);
  }

  function renderRatioCell(row, item) {
    const cell = createTd(row);
    const wrap = document.createElement('div');
    wrap.className = 'ratio-cell';
    const nums = document.createElement('div');
    nums.className = 'ratio-nums';
    const kept = document.createElement('span');
    kept.className = 'num-kept';
    kept.textContent = `${item.kept} 放行`;
    const hidden = document.createElement('span');
    hidden.className = 'num-hidden';
    hidden.textContent = `${item.hidden} 拦截`;
    nums.append(kept, hidden);

    const bar = document.createElement('div');
    bar.className = 'ratio-bar';
    const sum = item.kept + item.hidden;
    const keptBar = document.createElement('span');
    keptBar.className = 'ratio-kept';
    keptBar.style.width = sum ? `${(100 * item.kept) / sum}%` : '0%';
    const hiddenBar = document.createElement('span');
    hiddenBar.className = 'ratio-hidden';
    hiddenBar.style.width = sum ? `${(100 * item.hidden) / sum}%` : '0%';
    bar.append(keptBar, hiddenBar);
    wrap.append(nums, bar);
    cell.append(wrap);
  }

  async function runJobAction(job, btn) {
    btn.disabled = true;
    try {
      const action = job.state === 'failed' ? 'retry' : 'refresh';
      await api(`/api/jobs/${job.id}/${action}`, {});
      if (action === 'retry') {
        await loadGroups();
      } else {
        btn.textContent = '已安排刷新';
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

  function renderDetailsRow(key, entry) {
    const outer = document.createElement('tr');
    outer.className = 'detail-row';
    const cell = createTd(outer);
    cell.colSpan = 6;
    if (!entry.data) {
      cell.textContent = entry.error ? '分段加载失败 ' : '加载分段记录中…';
      if (entry.error) {
        cell.append(createBtn('重试', 'btn-secondary', () => loadDetails(key, entry.page)));
      }
      return outer;
    }
    const table = document.createElement('table');
    table.className = 'detail-table';
    const tbody = document.createElement('tbody');
    for (const job of entry.data.items) {
      const row = document.createElement('tr');
      createTd(row, job.episode);
      renderStatusCell(row, job);
      renderProgressCell(row, job);
      createTd(row, formatDuration(job.duration_ms));
      const actions = createTd(row);
      if (job.state === 'failed' || job.state === 'ready') {
        const btn = createBtn(job.state === 'failed' ? '重试' : '更新弹幕', 'btn-secondary', () =>
          runJobAction(job, btn)
        );
        actions.append(btn);
      }
      tbody.append(row);
    }
    table.append(tbody);
    cell.append(table);
    return outer;
  }

  function renderGroups() {
    if (!groups) return;
    const body = el('jobs-body');
    body.replaceChildren();

    for (const item of groups.items) {
      const row = document.createElement('tr');

      const titleTd = createTd(row);
      const wrap = document.createElement('div');
      wrap.className = 'origin-cell';
      const tag = document.createElement('span');
      tag.className = `origin-tag is-${item.origin === 'bilibili' ? 'bilibili' : 'kazumi'}`;
      tag.textContent = item.origin === 'bilibili' ? 'B站' : 'Kazumi';
      const textWrap = document.createElement('div');
      textWrap.style.minWidth = '0';
      const name = document.createElement('div');
      name.className = 'episode-name';
      name.textContent = item.episode.replace(/^(B站|Kazumi)\s+/, '');
      name.title = item.episode;
      textWrap.append(name);
      if (item.segments > 1) {
        const meta = document.createElement('span');
        meta.className = 'segment-meta';
        meta.textContent = `${item.segments} 个分段`;
        textWrap.append(meta);
      }
      wrap.append(tag, textWrap);
      titleTd.append(wrap);

      renderStatusCell(row, item);
      renderProgressCell(row, item);
      renderRatioCell(row, item);
      createTd(row, formatDuration(item.duration_ms));

      const actTd = createTd(row);
      const isOpen = expanded.has(item.key);
      const toggle = createBtn(isOpen ? '收起' : '详情', 'btn-quiet', () => {
        if (expanded.has(item.key)) {
          expanded.delete(item.key);
          renderGroups();
        } else {
          loadDetails(item.key);
        }
      });
      actTd.append(toggle);
      body.append(row);
      if (isOpen) {
        body.append(renderDetailsRow(item.key, expanded.get(item.key)));
      }
    }

    el('empty-state').hidden = groups.items.length > 0;
    el('empty-state').textContent = el('job-search').value
      ? '没有匹配的视频或集记录'
      : view === 'history'
        ? '暂无历史记录，打开 B 站或 Kazumi 看一集动画试试吧'
        : '当前没有正在运行的过滤任务';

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
      el('version-tag').textContent = `v${state.version}`;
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
      el('setup-banner').hidden = state.ai_ready;

      // Top status pill
      const pill = el('connection-pill');
      const connText = el('connection-text');
      if (state.ai_ready) {
        pill.className = 'status-pill';
        connText.textContent = `${state.settings.model} · 就绪`;
      } else {
        pill.className = 'status-pill is-warn';
        connText.textContent = '待配置 API Key';
      }

      // Stats strip
      const stats = state.stats || {};
      const totalProcessed = stats.total_processed || 0;
      const totalHidden = stats.total_hidden || 0;
      const totalKept = stats.total_kept || 0;
      const totalFast = stats.total_fastpath || 0;
      el('stat-hidden').textContent = totalHidden.toLocaleString();
      el('stat-hidden-rate').textContent = totalProcessed
        ? `拦截率 ${((100 * totalHidden) / totalProcessed).toFixed(1)}%`
        : '等待首集弹幕';
      el('stat-kept').textContent = totalKept.toLocaleString();
      el('stat-jobs').textContent = `${stats.ready_jobs || 0} 个已完成任务`;
      const fastPct = totalProcessed ? Math.round((100 * totalFast) / totalProcessed) : 0;
      el('stat-fastpath').textContent = `${fastPct}%`;
      el('stat-fastpath-count').textContent = `${totalFast.toLocaleString()} 条零耗时放行`;
      el('stat-latency').textContent = formatDuration(stats.avg_duration_ms);
      el('stat-active-model').textContent = state.ai_ready
        ? `${state.settings.model} · ${state.settings.concurrency} 并发`
        : '未配置模型';

      // Connect tab metrics
      el('proxy-requests').textContent = Number(state.proxy_requests || 0).toLocaleString();
      el('proxy-hits').textContent = Number(state.cache_hits || 0).toLocaleString();
      el('proxy-error').textContent = state.last_proxy_error || '';
      el('proxy-error').hidden = !state.last_proxy_error;

      const extBadge = el('ext-status-badge');
      if (state.last_browser_connect) {
        extBadge.textContent = '已连接';
        extBadge.className = 'pill-badge is-mint';
      } else {
        extBadge.textContent = '等待连接';
        extBadge.className = 'pill-badge';
      }

      await loadGroups();
    } catch {
      el('connection-pill').className = 'status-pill is-offline';
      el('connection-text').textContent = '服务离线';
    } finally {
      polling = false;
    }
  }

  // Form listeners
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
    showMessage('已标记清除当前渠道的 API Key，点击「保存设置」生效。');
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
      showMessage('配置已保存并立即生效。');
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
    showMessage('正在发送测试请求并测速…');
    try {
      if (formDirty()) {
        await saveCurrentForm();
      }
      const res = await api('/api/test', {});
      showMessage(res.message, !res.ok);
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
      setTimeout(() => {
        el('copy-proxy').textContent = '复制地址';
      }, 1800);
    } catch {
      el('proxy-url').focus();
      el('proxy-url').select();
      el('copy-proxy').textContent = '按 Ctrl+C';
    }
  });

  el('stop-service').addEventListener('click', async () => {
    if (!confirm('确认停止 Danmaku Guard 本地服务？')) return;
    el('stop-service').disabled = true;
    try {
      await api('/api/shutdown', {});
      stopped = true;
      el('connection-pill').className = 'status-pill is-offline';
      el('connection-text').textContent = '服务已停止';
      el('stop-service').textContent = '已停止';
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
