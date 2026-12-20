import assert from "node:assert/strict";
import test from "node:test";
import {decodeSegment, resolveVideo, videoKey} from "../protocol.js";

function uint(value) {
  let n = BigInt(value), result = [];
  do { let b = Number(n & 127n); n >>= 7n; result.push(n ? b | 128 : b); } while (n);
  return result;
}
const number = (field, value) => [...uint(field * 8), ...uint(value)];
const bytes = (field, data) => [...uint(field * 8 + 2), ...uint(data.length), ...data];
const string = (field, text) => bytes(field, new TextEncoder().encode(text));
function entry(id, text, at=1000, mode=1) {
  return bytes(1, [...number(1, id), ...number(2, at), ...number(3, mode),
    ...number(4, 25), ...number(5, 0xffffff), ...string(7, text),
    ...string(6, "unused-user-hash"), ...number(8, 1234567890)]);
}
test("activation identity is scoped to exact video and part, ignores tracking params", () => {
  assert.equal(videoKey("https://www.bilibili.com/video/BV1GJ411x7h7/?p=2&spm_id_from=xx"), "BV1GJ411x7h7:p2");
  assert.equal(videoKey("https://www.bilibili.com/video/BV1GJ411x7h7"), "BV1GJ411x7h7:p1");
  assert.equal(videoKey("https://www.bilibili.com/bangumi/play/ep123"), "ep123");
  assert.equal(videoKey("https://www.bilibili.com.attacker.test/video/BV1GJ411x7h7"), null);
  assert.equal(videoKey("https://www.bilibili.com/video/BV1GJ411x7h7?p=-1"), null);
});
test("protobuf keeps exact 64-bit IDs and safe display fields, discards author metadata", () => {
  const data = Uint8Array.from([...entry(9007199254740995n, "music"), ...entry(2n, "future", 2000)]);
  const result = decodeSegment(data, 1);
  assert.equal(result[0].id, "9007199254740995");
  assert.equal(result[0].text, "music");
  assert.deepEqual(Object.keys(result[0]).sort(), ["at", "color", "id", "mode", "size", "text"]);
  assert.equal(result.length, 2);
});
test("malformed messages fail closed; advanced and wrong-segment danmaku never render", () => {
  assert.throws(() => decodeSegment(Uint8Array.from([10, 255]), 1));
  assert.throws(() => decodeSegment(Uint8Array.from([0]), 1));
  assert.deepEqual(decodeSegment(Uint8Array.from(entry(1, "script", 1000, 8)), 1), []);
  assert.deepEqual(decodeSegment(Uint8Array.from(entry(1, "old segment", 1000)), 2), []);
});
test("metadata maps actual part and episode; season-only URL cannot guess an episode", () => {
  assert.equal(resolveVideo({pages: [{page: 1, cid: 111, duration: 360}, {page: 2, cid: 222, duration: 361}]},
    "https://www.bilibili.com/video/BV1GJ411x7h7?p=2").cid, "222");
  const result = resolveVideo({episodes: [{id: 123, cid: 333, duration: 720000}]},
    "https://www.bilibili.com/bangumi/play/ep123");
  assert.equal(result.segments, 2);
  assert.throws(() => resolveVideo({episodes: []}, "https://www.bilibili.com/bangumi/play/ss123"));
});
