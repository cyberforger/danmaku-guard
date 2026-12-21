# Danmaku Guard · AI 弹幕防剧透

面向 Windows 追番党的**本地优先、极速 AI 弹幕防剧透工具**。
支持 **Chrome B 站插件** 与 **Kazumi / 弹弹play 本地代理** 双入口，接入标准 OpenAI 兼容 API 与 Google Gemini 官方 API，不绑定任何特定客户端 CLI。

---

## 核心特性

- **极速并发引擎（单集通常 3–6 秒）**
  - **稀疏输出 + 金丝雀自检**：只让 AI 输出有剧透风险的弹幕 ID，输出 Token 减少 85%–90%；每批自动混入已知假剧透进行防漏检自检，未通过自动拆批重试。
  - **本地保守快筛（0 毫秒免 AI）**：对纯笑声、颜文字、打卡等零剧透风险弹幕做归一化去重与本地直通，直接省掉 30%–50% 的 AI 请求。
  - **时间轴首包优先 + 多路并发**：B 站插件按播放时间优先切出小首包（默认 64 条），1–2 秒即可看到首批安全弹幕；其余弹幕多路并发完成并流式放行。
  - **Kazumi 代理短同步等待**：默认最多等待 8 秒，绝大多数单集**首次点开即可直接带过滤弹幕播放**，无需等待数分钟后退出重进；超大弹幕集自动降级为后台异步缓存。
  - **HTTP 429 自动退避重试**：对免费 API 的速率限制友好。
- **零剧透安全边界（Fail-Closed）**
  - 控制台仅展示状态、耗时与数量统计，**绝不显示任何原始弹幕文本或剧情解释**。
  - 出错、超时或格式异常时绝不放行未过滤弹幕。
  - API Key 独立保存在本机 `data/secrets.json`（已被 `.gitignore` 排除），前端仅显示脱敏状态，不暴露给浏览器插件。
- **清新日系控制台**：支持日间清新浅色（默认）与夜间暗色一键切换，并同步统一 Chrome 插件弹窗视觉。

---

## 精选免费 / 推荐 AI 渠道

本项目内置 [guard/presets.json](guard/presets.json)，只收录**官方正规渠道**且经过中文动画弹幕语境筛选的模型。个人日常追番（哪怕每天连刷 20 集）经本地快筛和稀疏输出后消耗极低，官方免费额度完全够用。

| 分组 | 渠道 | 推荐模型 | 网络 | 特点 | 官网入口 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **官方免费** | **智谱 BigModel** | `glm-4-flash` | 国内直连 | 官方免费模型，中文动画语境与 JSON 稳定性良好 | [获取 Key](https://open.bigmodel.cn/) |
| **官方免费** | **硅基流动 SiliconFlow** | `Qwen/Qwen2.5-7B-Instruct` | 国内直连 | 免费 Qwen 小模型，中文二次元梗理解优秀 | [获取 Key](https://cloud.siliconflow.cn/) |
| **官方免费** | **Google AI Studio** | `gemini-3.5-flash-lite` | 需海外网络 | 二次元语境极强，原生 JSON Schema 最稳，速度极快 | [获取 Key](https://aistudio.google.com/apikey) |
| **本地离线** | **Ollama** | `qwen2.5:7b` | 完全离线 | 零费用、无 RPM 限制，推荐 7B–14B 模型 | [官网](https://ollama.com/) |
| **本地离线** | **LM Studio** | `qwen2.5-7b-instruct` | 完全离线 | 开箱即用的本地 OpenAI 兼容服务 | [官网](https://lmstudio.ai/) |
| **低价主力** | **DeepSeek** | `deepseek-chat` | 国内直连 | 中文隐晦剧透准确率天花板，刷 50 集约几毛钱 | [获取 Key](https://platform.deepseek.com/) |

> 也支持在控制台自定义任意 OpenAI 兼容 API（如 OpenAI、通义千问等）。欢迎提交 PR 更新或补充靠谱的官方免费渠道！

---

## 快速开始（Windows）

### 1. 启动本地服务
需要本机已安装 [uv](https://docs.astral.sh/uv/)（首次启动会自动创建 `.venv` 并安装依赖）：

```text
双击根目录下的 Start.cmd
```

启动后会自动打开控制台：`http://127.0.0.1:17861`

### 2. 配置 AI 接口
1. 进入控制台「**AI 与加速**」标签页。
2. 点击左侧任意一个免费或本地预设（例如智谱、硅基流动或 Google AI Studio）。
3. 粘贴你的 API Key，点击「**测试连接 & 测速**」，看到绿色通过与耗时即可。

### 3. 接入视频端（二选一或同时使用）

#### 方式 A：Chrome B 站插件（推荐）
1. 打开 Chrome 访问 `chrome://extensions`。
2. 开启右上角「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择本项目的 `browser-extension` 目录。
3. 打开 B 站番剧或视频页，点击插件图标并开启「保护当前视频」。详细说明见 [browser-extension/README.md](browser-extension/README.md)。

#### 方式 B：Kazumi / 弹弹play 代理
1. 在 Kazumi 中进入「我的 / 设置 → 网络设置 → 代理配置」。
2. 代理地址填入 `http://127.0.0.1:17860`，保存并启用（保持系统代理不变，**无需安装 Windows 根证书**）。
3. 停用本工具前，请先在 Kazumi 中关闭代理，再点击控制台「停止服务」或双击 `Stop.cmd`。

#### 方式 C：MPV Lazy (`uosc_danmaku`)
1. 打开 `mpv-lazy\portable_config\script-opts\uosc_danmaku.conf`。
2. 添加一行配置并保存：
   ```ini
   api_server=http://127.0.0.1:17861/mpv
   ```
3. 无需修改任何 Lua 脚本、无需代理或证书，直接打开视频即可自动享受防剧透弹幕。

---

## 目录结构

```text
danmaku-guard/
├── Start.cmd / Stop.cmd / Restart.cmd   # Windows 一键启停脚本
├── scripts/                             # PowerShell 启停与进程守护脚本
├── guard/                               # Python 后端、极速分类引擎、SQLite 缓存与 Web 控制台
│   ├── presets.json                     # 精选免费 / 本地 / 低价 AI 渠道清单
│   ├── fastpath.py                      # 文本归一化与保守本地 0ms 快筛
│   ├── classifier.py                    # 异步 HTTP 多 AI 后端 + 稀疏输出 + 金丝雀自检 + 429 退避
│   ├── service.py                       # 时间轴首包优先 + 并发调度 + 代理同步等待
│   └── static/                          # 零构建依赖的清新前端控制台
├── browser-extension/                   # Chrome B 站弹幕防剧透插件
├── docs/architecture.md                 # 架构与安全边界说明
└── tests/                               # 后端自动化测试
```

## 开发与测试

```powershell
uv sync --python 3.12
uv run pytest
uv run ruff check guard tests
```

## 开源协议

基于 [MIT License](LICENSE) 开源。
