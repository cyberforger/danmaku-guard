// Small bounded protobuf decoder: only public danmaku fields, no user identifiers.
export function videoKey(raw) {
  try {
    const url = new URL(raw);
    if (url.origin !== "https://www.bilibili.com") return null;
    const video = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10}|av[1-9]\d*)(?:\/|$)/);
    if (video) {
      const page = Number(url.searchParams.get("p") || 1);
      return Number.isInteger(page) && page >= 1 && page <= 10000 ? `${video[1]}:p${page}` : null;
    }
    const episode = url.pathname.match(/^\/bangumi\/play\/(ep[1-9]\d*|ss[1-9]\d*)(?:\/|$)/);
    return episode?.[1] || null;
  } catch { return null; }
}

class Reader {
  constructor(bytes) { this.bytes = bytes; this.offset = 0; }
  uint() {
    let result = 0n;
    for (let i = 0; i < 10; i++) {
      if (this.offset >= this.bytes.length) throw new Error("弹幕数据不完整");
      const byte = this.bytes[this.offset++];
      result |= BigInt(byte & 127) << BigInt(i * 7);
      if (!(byte & 128)) return result;
    }
    throw new Error("弹幕数值无效");
  }
  chunk() {
    const length = Number(this.uint());
    if (!Number.isSafeInteger(length) || length > this.bytes.length - this.offset) throw new Error("弹幕长度无效");
    const value = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
  skip(wire) {
    if (wire === 0) this.uint();
    else if (wire === 2) this.chunk();
    else if (wire === 1 || wire === 5) {
      this.offset += wire === 1 ? 8 : 4;
      if (this.offset > this.bytes.length) throw new Error("弹幕数据不完整");
    } else throw new Error("不支持的弹幕格式");
  }
}
const decoder = new TextDecoder("utf-8", {fatal: true});
export function decodeSegment(buffer, segment) {
  if (!Number.isInteger(segment) || segment < 1 || segment > 1000) throw new Error("弹幕片段无效");
  const bytes = new Uint8Array(buffer);
  if (bytes.length > 8 * 1024 * 1024) throw new Error("弹幕片段过大");
  const root = new Reader(bytes), comments = [], ids = new Set();
  while (root.offset < bytes.length) {
    const tag = Number(root.uint()), field = tag >>> 3, wire = tag & 7;
    if (!field) throw new Error("弹幕字段无效");
    if (field !== 1 || wire !== 2) { root.skip(wire); continue; }
    const elem = new Reader(root.chunk());
    const item = {id: "", at: 0, mode: 1, size: 25, color: 0xffffff, text: ""};
    while (elem.offset < elem.bytes.length) {
      const key = Number(elem.uint()), f = key >>> 3, w = key & 7;
      if (!f) throw new Error("弹幕字段无效");
      if ([1, 2, 3, 4, 5].includes(f) && w === 0) {
        const value = elem.uint();
        if (f === 1) item.id = value.toString();
        else item[({2: "at", 3: "mode", 4: "size", 5: "color"})[f]] = Number(value);
      } else if ((f === 7 || f === 12) && w === 2) {
        const value = decoder.decode(elem.chunk());
        if (f === 7) item.text = value;
        else if (value) item.id = value;
      } else elem.skip(w);
    }
    const start = (segment - 1) * 360000;
    // Advanced/scripted danmaku and malformed entries never enter the renderer.
    if (![1, 2, 3, 4, 5, 6].includes(item.mode) || !item.text.trim() || item.text.length > 2000) continue;
    if (!Number.isSafeInteger(item.at) || item.at < start || item.at >= start + 360000) continue;
    if (!Number.isInteger(item.color) || item.color < 0 || item.color > 0xffffff) continue;
    item.size = Math.max(12, Math.min(100, item.size));
    if (!/^[0-9]{1,64}$/.test(item.id)) throw new Error("弹幕编号无效");
    if (ids.has(item.id)) continue;
    ids.add(item.id); comments.push(item);
    if (comments.length > 12000) throw new Error("弹幕数量过多");
  }
  return comments.sort((a, b) => a.at - b.at);
}

export function resolveVideo(data, raw) {
  const key = videoKey(raw);
  if (!key) throw new Error("请在 B站视频或番剧播放页使用");
  let cid, duration;
  if (key.startsWith("ep") || key.startsWith("ss")) {
    const episodes = [...(data.episodes || []), ...(data.section || []).flatMap(s => s.episodes || [])];
    // Season-only URLs don't identify the currently playing episode reliably.
    if (key.startsWith("ss")) throw new Error("请点进具体一集（ep 播放页）后开启");
    const episode = episodes.find(e => String(e.id) === key.slice(2));
    if (!episode) throw new Error("无法识别当前番剧集数");
    cid = episode.cid; duration = Number(episode.duration) / 1000;
  } else {
    const page = Number(key.split(":p")[1]);
    const part = data.pages?.find(p => Number(p.page) === page);
    if (!part) throw new Error("无法识别当前分 P");
    cid = part.cid; duration = Number(part.duration);
  }
  if (!/^[1-9][0-9]{0,19}$/.test(String(cid)) || !Number.isFinite(duration) || duration <= 0 || duration > 360000) throw new Error("视频信息不完整");
  return {key, cid: String(cid), duration, segments: Math.ceil(duration / 360)};
}
