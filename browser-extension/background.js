import {decodeSegment, resolveVideo, videoKey} from "./protocol.js";

const LOCAL = "http://127.0.0.1:17861";
const pending = new Map(), writes = new Map();
let token = "";
const stateKey = id => `tab:${id}`;
const readState = async id => (await chrome.storage.session.get(stateKey(id)))[stateKey(id)] || {enabled: false};
async function mutate(id, update) {
  const previous = writes.get(id) || Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    const next = await update(await readState(id));
    if (next) await chrome.storage.session.set({[stateKey(id)]: next});
    return next;
  });
  writes.set(id, task);
  try { return await task; } finally { if (writes.get(id) === task) writes.delete(id); }
}
async function active(id, key, generation) {
  const state = await readState(id);
  const tab = await chrome.tabs.get(id);
  if (!state.enabled || state.key !== key || videoKey(tab.url) !== key || (generation && state.generation !== generation)) throw new Error("当前视频的防剧透已关闭");
  return state;
}
async function fetchBounded(url, options = {}, binary = false) {
  const response = await fetch(url, {...options, signal: AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(`请求失败（${response.status}）`);
  const length = Number(response.headers.get("content-length"));
  if (length > 8 * 1024 * 1024) throw new Error("返回数据过大");
  if (binary) return response.arrayBuffer();
  return response.json();
}
async function local(path, body, retry = true) {
  try {
    const headers = {"X-Guard-Client": "bilibili-extension"};
    if (!token) {
      const connection = await fetchBounded(`${LOCAL}/api/browser/connect`, {headers, cache: "no-store"});
      if (connection.version !== 1 || typeof connection.token !== "string") throw new Error("本地服务需要更新");
      token = connection.token;
    }
    headers["X-Guard-Token"] = token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${LOCAL}${path}`, {method: body === undefined ? "GET" : "POST",
      headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(15000)});
    if (response.status === 403 && retry) { token = ""; return local(path, body, false); }
    if (!response.ok) {
      const error = new Error(response.status === 404 ? "缓存已过期" : "本地助手请求失败");
      if (response.status === 404 && path.startsWith("/api/browser/jobs/")) error.code = "CACHE_EXPIRED";
      throw error;
    }
    return response.json();
  } catch (error) {
    if (error instanceof TypeError || error.name === "TimeoutError") throw new Error("连接不到本地助手，请先运行 Start.cmd，再点重试");
    throw error;
  }
}
async function metadata(tabId, key, generation) {
  const state = await active(tabId, key, generation);
  if (state.video) return state.video;
  const tab = await chrome.tabs.get(tabId);
  const url = new URL(tab.url), params = new URLSearchParams();
  let path;
  if (key.startsWith("ep")) {
    path = "/pgc/view/web/season"; params.set("ep_id", key.slice(2));
  } else if (key.startsWith("ss")) {
    throw new Error("请点进具体一集（ep 播放页）后开启");
  } else {
    path = "/x/web-interface/view";
    const id = key.split(":")[0];
    params.set(id.startsWith("BV") ? "bvid" : "aid", id.startsWith("BV") ? id : id.slice(2));
  }
  const payload = await fetchBounded(`https://api.bilibili.com${path}?${params}`, {credentials: "include"});
  if (payload.code !== 0) throw new Error("B站未返回视频信息，请确认当前视频可以正常播放");
  const video = resolveVideo(payload.data || payload.result, url.href);
  await active(tabId, key, generation);
  await mutate(tabId, current => current.generation === generation && current.enabled ? {...current, video} : null);
  return video;
}
async function segment(tabId, key, generation, index) {
  const video = await metadata(tabId, key, generation);
  if (!Number.isInteger(index) || index < 1 || index > video.segments) throw new Error("弹幕片段无效");
  const slot = `${tabId}:${generation}:${index}`;
  if (pending.has(slot)) return pending.get(slot);
  const task = (async () => {
    const data = await fetchBounded(`https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=${video.cid}&segment_index=${index}`, {credentials: "include"}, true);
    const comments = decodeSegment(data, index);
    await active(tabId, key, generation);
    const result = await local("/api/browser/segments", {cid: video.cid, segment: index, comments});
    await active(tabId, key, generation);
    await mutate(tabId, current => current.generation === generation && current.enabled ?
      {...current, jobs: {...current.jobs, [index]: result.id}} : null);
    return result;
  })();
  pending.set(slot, task);
  try { return await task; } finally { pending.delete(slot); }
}
function popupSender(sender) { return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL("popup.html"); }
async function handle(message, sender) {
  if (!message || typeof message.type !== "string") throw new Error("请求无效");
  if (popupSender(sender)) {
    const tab = await chrome.tabs.get(message.tabId), key = videoKey(tab.url);
    if (message.type === "STATUS") {
      const state = await readState(tab.id);
      let view;
      try { view = await chrome.tabs.sendMessage(tab.id, {type: "GUARD_VIEW"}); } catch {}
      return {supported: !!key, enabled: !!key && state.key === key && state.enabled, view};
    }
    if (!key) throw new Error("请在 B站视频或番剧播放页使用");
    if (message.type === "SET_ENABLED") {
      const enabled = message.enabled === true;
      const state = await mutate(tab.id, () => ({key, enabled, generation: crypto.randomUUID(), jobs: {}}));
      try { await chrome.tabs.sendMessage(tab.id, {type: "GUARD_SET", enabled, key, generation: state.generation}); }
      catch {
        await mutate(tab.id, () => ({enabled: false}));
        throw new Error("请刷新这个视频页后再开启插件");
      }
      await chrome.action.setBadgeText({tabId: tab.id, text: enabled ? "ON" : ""});
      await chrome.action.setBadgeBackgroundColor({tabId: tab.id, color: "#16866e"});
      return {enabled};
    }
    if (message.type === "RETRY") return chrome.tabs.sendMessage(tab.id, {type: "GUARD_RETRY"});
    throw new Error("请求无效");
  }
  const tabId = sender.tab?.id, key = videoKey(sender.url);
  if (!Number.isInteger(tabId) || sender.frameId !== 0 || !key) throw new Error("请求来源无效");
  if (message.type === "BOOT") {
    const state = await readState(tabId);
    return state.enabled && state.key === key ? state : {enabled: false};
  }
  const state = await active(tabId, key, message.generation);
  if (message.type === "META") return metadata(tabId, key, state.generation);
  if (message.type === "SEGMENT") return segment(tabId, key, state.generation, message.index);
  if (message.type === "JOB" || message.type === "JOB_RETRY") {
    if (!/^[a-f0-9]{64}$/.test(message.id || "") || !Object.values(state.jobs || {}).includes(message.id)) throw new Error("弹幕任务无效");
    try {
      return await local(`/api/browser/jobs/${message.id}${message.type === "JOB_RETRY" ? "/retry" : ""}`,
        message.type === "JOB_RETRY" ? {} : undefined);
    } catch (error) {
      if (error.code !== "CACHE_EXPIRED") throw error;
      const index = Number(Object.entries(state.jobs).find(([, id]) => id === message.id)[0]);
      return segment(tabId, key, state.generation, index);
    }
  }
  throw new Error("请求无效");
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handle(message, sender).then(data => sendResponse({ok: true, data}), error => sendResponse({ok: false, error: error.message || "请求失败"}));
  return true;
});
chrome.tabs.onRemoved.addListener(id => { chrome.storage.session.remove(stateKey(id)); });
chrome.tabs.onUpdated.addListener(async (id, change) => {
  if (!change.url) return;
  const state = await readState(id);
  if (state.enabled && state.key !== videoKey(change.url)) {
    await mutate(id, () => ({enabled: false}));
    await chrome.action.setBadgeText({tabId: id, text: ""});
    try { await chrome.tabs.sendMessage(id, {type: "GUARD_SET", enabled: false}); } catch {}
  }
});
