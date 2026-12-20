(() => {
  "use strict";
  const ROOT = ".bpx-player-render-dm-wrap,.bpx-player-dm-wrap,.bpx-player-row-dm-wrap,.bilibili-player-video-danmaku,.bili-danmaku";
  const COMMENT = ".bili-danmaku-x-dm,.b-danmaku";
  const MARKED = "[data-bili-ai-approved]";
  let enabled = false, generation = "", epoch = 0, video = null, metadata = null;
  let busy = false, policy = "", lastPoll = 0, lastSignature = "", observer = null;
  let host = null, notice = null;
  let state = {message: "已关闭", total: 0, done: 0, kept: 0, hidden: 0, error: false};
  const segments = new Map();
  let approvedTexts = new Set();
  const signature = () => location.pathname.replace(/\/$/, "") + ":" + (new URLSearchParams(location.search).get("p") || "1");
  async function rpc(type, extra = {}) {
    const answer = await chrome.runtime.sendMessage({type, generation, ...extra});
    if (!answer?.ok) throw new Error(answer?.error || "插件连接已断开，请刷新页面");
    return answer.data;
  }
  function cleanMarkers() {
    for (const node of document.querySelectorAll("[data-bili-ai-approved],[data-bili-ai-structure]")) {
      node.removeAttribute("data-bili-ai-approved"); node.removeAttribute("data-bili-ai-structure");
    }
  }
  function filterNode(node) {
    if (!(node instanceof Element)) return;
    // A player may recycle a wrapper into a comment. Its old structural
    // exemption must never authorize the new text.
    node.removeAttribute("data-bili-ai-structure");
    if (!node.matches(COMMENT) || !node.closest(ROOT) || !approvedTexts.has(node.textContent)) {
      node.removeAttribute("data-bili-ai-approved");
      return;
    }
    node.setAttribute("data-bili-ai-approved", "yes");
    for (let parent = node.parentElement; parent?.closest(ROOT); parent = parent.parentElement) {
      parent.setAttribute("data-bili-ai-structure", "yes");
    }
  }
  function scanNative() {
    if (!enabled) return;
    for (const node of document.querySelectorAll(`${COMMENT},${MARKED}`)) filterNode(node);
  }
  function observeNative() {
    observer?.disconnect();
    observer = new MutationObserver(mutations => {
      if (!enabled) return;
      const candidates = new Set();
      for (const mutation of mutations) {
        const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
        const owner = target?.closest(`${COMMENT},${MARKED}`);
        if (owner) candidates.add(owner);
        if (mutation.type === "attributes" && target?.matches(`${COMMENT},${MARKED}`)) candidates.add(target);
        for (const added of mutation.addedNodes || []) {
          if (!(added instanceof Element)) continue;
          if (added.matches(`${COMMENT},${MARKED}`)) candidates.add(added);
          for (const node of added.querySelectorAll(`${COMMENT},${MARKED}`)) candidates.add(node);
        }
      }
      for (const node of candidates) filterNode(node);
    });
    observer.observe(document.documentElement, {subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ["class"]});
    scanNative();
  }
  function setEnabled(value, id = "") {
    epoch++; enabled = value; generation = id; busy = false; policy = "";
    metadata = null; segments.clear(); approvedTexts = new Set();
    observer?.disconnect(); observer = null; cleanMarkers();
    host?.remove(); host = notice = null; video = null;
    lastPoll = 0; lastSignature = signature();
    state = {message: value ? "连接中…" : "已关闭", total: 0, done: 0, kept: 0, hidden: 0, error: false};
    if (value) {
      document.documentElement?.setAttribute("data-bili-ai-guard", "on");
      if (document.documentElement) observeNative();
    } else document.documentElement?.removeAttribute("data-bili-ai-guard");
  }
  function attachNotice() {
    const candidates = [...document.querySelectorAll("video,bwp-video")].filter(v => typeof v.currentTime === "number" && v.getBoundingClientRect().width > 100);
    const found = candidates.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
    if (!found || (video === found && host?.isConnected)) return;
    host?.remove(); video = found;
    host = document.createElement("div"); host.id = "bili-ai-guard-notice";
    host.style.cssText = "position:absolute;left:12px;top:10px;z-index:9;pointer-events:none;max-width:80%";
    const shadow = host.attachShadow({mode: "open"}), style = document.createElement("style");
    style.textContent = ".notice{padding:6px 10px;border-radius:6px;background:#14252cbd;color:#dceff0;font:12px/1.5 'Microsoft YaHei',sans-serif}.notice:empty{display:none}";
    notice = document.createElement("div"); notice.className = "notice";
    shadow.append(style, notice); video.parentElement.append(host); refreshState();
  }
  function refreshState() {
    let total = 0, done = 0, kept = 0, hidden = 0, error = false;
    for (const segment of segments.values()) {
      total += segment.total || 0; done += segment.done || 0;
      kept += segment.kept || 0; hidden += segment.hidden || 0;
      error ||= segment.state === "failed";
    }
    const index = Math.floor((video?.currentTime || 0) / 360) + 1, current = segments.get(index);
    const message = error ? "处理失败" :
      current?.state === "ready" ? "保护中" :
      done ? `处理中 · ${done}/${total}` : "处理中…";
    state = {message, total, done, kept, hidden, error};
    if (notice) notice.textContent = current?.state === "ready" ? "" : message;
  }
  function updateApprovals() {
    approvedTexts = new Set([...segments.values()].flatMap(segment => (segment.comments || []).map(c => c.text)));
    scanNative();
  }
  async function poll() {
    if (!enabled || busy) return;
    const mine = epoch; busy = true;
    try {
      if (!metadata) {
        const result = await rpc("META");
        if (!enabled || epoch !== mine) return;
        metadata = result;
      }
      const current = Math.min(metadata.segments, Math.floor((video?.currentTime || 0) / 360) + 1);
      for (const index of [current, current + 1].filter(n => n <= metadata.segments)) {
        const old = segments.get(index);
        if (old?.state === "failed") continue;
        const result = old?.id ? await rpc("JOB", {id: old.id}) : await rpc("SEGMENT", {index});
        if (!enabled || epoch !== mine) return;
        if (policy && policy !== result.profile) {
          for (const entry of segments.values()) entry.comments = [];
          approvedTexts.clear(); cleanMarkers();
        }
        policy = result.profile; segments.set(index, result); updateApprovals();
      }
      refreshState();
    } catch (error) {
      if (enabled && epoch === mine) {
        state = {...state, message: error.message, error: true};
        if (notice) notice.textContent = state.message;
      }
    } finally { if (epoch === mine) busy = false; }
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.type === "GUARD_SET") { setEnabled(message.enabled === true, message.generation); respond(true); }
    if (message.type === "GUARD_VIEW") respond({enabled, ...state, renderer: "native",
      nativeApproved: document.querySelectorAll('[data-bili-ai-approved="yes"]').length});
    if (message.type === "GUARD_RETRY") {
      const mine = epoch;
      (async () => {
        for (const segment of segments.values()) if (segment.state === "failed") {
          const result = await rpc("JOB_RETRY", {id: segment.id});
          if (epoch !== mine) return;
          Object.assign(segment, result);
        }
        updateApprovals(); lastPoll = 0;
      })().catch(error => { if (epoch === mine) state = {...state, message: error.message, error: true}; });
      respond(true);
    }
  });
  const bootEpoch = epoch;
  rpc("BOOT").then(saved => { if (saved.enabled && epoch === bootEpoch) setEnabled(true, saved.generation); }).catch(() => {});
  setInterval(() => {
    if (enabled && signature() !== lastSignature) { setEnabled(false); return; }
    if (!enabled) return;
    if (!document.documentElement?.hasAttribute("data-bili-ai-guard")) document.documentElement?.setAttribute("data-bili-ai-guard", "on");
    if (!observer && document.documentElement) observeNative();
    attachNotice();
    if (Date.now() - lastPoll >= 2500) { lastPoll = Date.now(); poll(); }
  }, 300);
})();
