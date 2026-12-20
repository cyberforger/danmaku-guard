# 架构与安全边界说明

## 整体数据流

```text
Chrome B站插件 ──(/api/browser/*)──┐
                                   ├──▶ GuardService (时间轴排序 + 归一化去重 + 本地快筛 + 并发调度)
Kazumi 代理 ──(127.0.0.1:17860)────┘          │
                                              ▼
                                       SQLite WAL 缓存
                                              │ (仅未命中且非快筛弹幕)
                                              ▼
                                       HttpClassifier
                              (OpenAI 兼容 API / Gemini 原生 API)
                                 • 稀疏 JSON 输出（仅返回风险 ID）
                                 • 随机金丝雀防漏检自检
                                 • HTTP 429 指数退避重试
```

## 关键设计原则

1. **零剧透泄漏（Fail-Closed）**
   - Web 控制台与接口永不回显原始弹幕文本或过滤理由。
   - 当网络异常、API 返回非法 JSON 或金丝雀自检失败时，未通过验证的弹幕一律保持隐藏，绝不降级放行原始弹幕。
2. **本地隔离与密钥安全**
   - 控制台与代理均仅绑定 `127.0.0.1`，所有写操作需携带页面会话注入的 `X-Guard-Token`（防 CSRF）。
   - API Key 独立保存在 `data/secrets.json`，且从不向浏览器返回明文。
   - 仅允许远程 API 使用 `https://`，`http://` 仅限本机 `127.0.0.1` / `localhost`（Ollama / LM Studio）。
3. **Kazumi 代理最小拦截面**
   - `mitmproxy` 通过 `allow_hosts` 仅对 `api.dandanplay.net` 启用拦截，其余流量直接透传。
   - 仅处理 `/api/v2/comment/<episodeID>` 弹幕接口，不读取或保存客户端鉴权头到磁盘。
