# Danmaku Guard · Chrome B 站插件

配合本机 **Danmaku Guard** 服务使用，在 B 站视频页（`/video/*`）与番剧页（`/bangumi/play/*`）手动开启 AI 弹幕防剧透。

## 安装步骤

1. 先双击项目根目录的 `Start.cmd` 启动本地服务，并在控制台配置好 AI 密钥。
2. 打开 Chrome，在地址栏输入 `chrome://extensions`。
3. 打开右上角「开发者模式」。
4. 点击「加载已解压的扩展程序」，选择本 `browser-extension` 目录。
5. 打开任意 B 站番剧或视频页，点击浏览器工具栏中的 **Danmaku Guard** 图标，打开「保护当前视频」即可。

## 工作机制

- 默认不自动介入所有标签页，仅对你手动开启的视频生效。
- 收到弹幕分段后提交给本地 `http://127.0.0.1:17861/api/browser/segments`，本地服务按时间轴小首包优先 + 并发过滤，前端边收边放行安全弹幕。
- 插件与本地服务间通过握手 Token 通信，不会接触到你的 AI API Key。
