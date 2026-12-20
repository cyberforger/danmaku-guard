let tabId, busy = false, localError = "";
const $ = id => document.getElementById(id);
$("version").textContent = `v${chrome.runtime.getManifest().version}`;
async function rpc(type, extra = {}) {
  const result = await chrome.runtime.sendMessage({type, tabId, ...extra});
  if (!result?.ok) throw new Error(result?.error || "插件请求失败");
  return result.data;
}
function error(message) { localError = message; $("status").textContent = message; $("dot").className = "dot error"; $("retry").hidden = false; }
async function refresh() {
  if (!tabId || busy) return;
  try {
    const result = await rpc("STATUS");
    $("enabled").disabled = !result.supported; $("enabled").checked = result.enabled;
    if (localError) return;
    $("counts").hidden = !result.enabled || !result.view?.total;
    $("dot").className = result.enabled ? "dot on" : "dot";
    $("retry").hidden = !result.enabled || !result.view?.error;
    $("status").textContent = !result.supported ? "请打开 B站视频" : !result.enabled ? "已关闭" : result.view?.message || "连接中…";
    if (result.view) {
      for (const key of ["done", "kept", "hidden"]) $(key).textContent = Number(result.view[key] || 0).toLocaleString();
      if (result.view.error) $("dot").className = "dot error";
    }
  } catch (e) { error(e.message); }
}
$("enabled").addEventListener("change", async event => {
  localError = ""; busy = true; event.target.disabled = true;
  try { await rpc("SET_ENABLED", {enabled: event.target.checked}); }
  catch (e) { event.target.checked = false; error(e.message); }
  finally { busy = false; event.target.disabled = false; }
  await refresh();
});
$("retry").addEventListener("click", async () => {
  localError = "";
  $("retry").disabled = true;
  try { await rpc("RETRY"); $("status").textContent = "重试中…"; } catch (e) { error(e.message); }
  finally { $("retry").disabled = false; }
});
chrome.tabs.query({active: true, currentWindow: true}).then(tabs => { tabId = tabs[0]?.id; refresh(); });
setInterval(refresh, 1200);
