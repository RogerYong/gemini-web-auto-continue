# Gemini Web 自动继续 (Gemini Web Auto Continue)

一个轻量的浏览器用户脚本（Userscript），用于解决在 Gemini 网页版（`gemini.google.com`）执行多轮工具调用或长任务时，频繁出现「本轮工具调用次数已用完，回复确认后我将……」导致中断的问题。

当脚本检测到**最新一条模型回复末尾**命中确认提示且已停止生成时，会自动在输入框填入「继续」并发送。

## 功能特点

* **防误触发匹配**：仅检查最新一条模型回复的末尾 180 字（可调），并自动剔除代码块（`<pre>` / `<code>`）与引用块（`<blockquote>`），讨论脚本本身或引用文案时不会误发。

* **中英文支持 + 页面内配置**：内置常见中英文工具调用确认提示词，点击右下角 `⚙` 图标即可自定义触发词、自动回复文本与连续上限，配置保存在本地 `localStorage`。

* **安全护栏**：

  * **连续次数熔断**：默认最多连续自动发送 8 次（右下角显示 `0/8`），手动发消息、切换对话或点击按钮均可清零。

  * **尊重用户输入**：如果输入框里已经有你正在打的字，脚本会自动跳过，不会覆盖内容。

  * **零网络请求**：`@grant none`，纯本地 DOM 监听，不收集或上传任何对话数据。

## 安装方式

1. 安装浏览器扩展 **Tampermonkey（篡改猴）** 或 **Violentmonkey（暴力猴）**。

2. **重要（Chrome / Edge / Brave 138+）**：打开浏览器的扩展管理页，进入篡改猴详情页，确认开启 **「允许用户脚本（Allow User Scripts）」**。

3. 点击一键安装：[安装 gemini-auto-continue.user.js](https://raw.githubusercontent.com/RogerYong/gemini-web-auto-continue/main/gemini-auto-continue.user.js)（或通过 GreasyFork 安装）。

4. 打开或刷新 `https://gemini.google.com`，右下角出现 **「自动继续: 开 (0/8)」** 即已生效。

## 后台运行说明

* **窗口被其他软件遮挡（未最小化，且 Gemini 是该窗口当前激活标签页）**：**基本正常生效**。即使窗口失焦，脚本也会自动走降级写入并点击发送按钮。
* **切到其他标签页或最小化浏览器**：可能出现**明显延迟或暂时不触发**，原因包括浏览器的后台标签页定时器限流、Edge 睡眠标签页冻结，以及后台页面渲染暂停。
* **推荐设置（让后台运行更稳定）**：
  1. 将 Gemini 单独拖成一个**独立浏览器窗口**，切换到其他软件时**不要最小化**该窗口。
  2. 在 Edge 的 **设置 → 系统和性能 → 优化性能** 中，将 `gemini.google.com` 加入 **「永不让这些站点进入睡眠状态」**。

## 免责声明

* 本脚本为非官方社区自用工具，与 Google 无关，按 **MIT License** 开源。

* 脚本依赖 Gemini 网页版前端 DOM 结构，如官方后续页面改版可能导致匹配或自动发送失效，按随缘原则维护，欢迎提交 PR 或 Issue。

* 请合理设置连续自动发送上限，避免在异常循环场景下额外消耗使用额度。

## English Summary

**Gemini Web Auto Continue** is a lightweight, zero-permission (`@grant none`) userscript for `gemini.google.com`. When Gemini pauses a multi-step tool-calling turn with a confirmation prompt (Chinese or English), the script waits until streaming finishes and automatically sends `"继续"` (customizable).

* **Safe by default**: Checks only the last 180 characters of the latest model response (excluding `<pre>`, `<code>`, and `<blockquote>`), skips if the input box is non-empty, and caps consecutive auto-replies at 8 (`0/8` circuit breaker).

* **Local-only**: Runs 100% locally in your browser with no external requests.

* **Note for Chromium 138+**: Enable **Allow User Scripts** on the Tampermonkey extension details page before use.

* **Background tabs**: Works reliably when Gemini is the active tab in an unfocused (non-minimized) window; switching tabs or minimizing the browser may cause delays due to browser timer throttling or sleeping tabs. Keep Gemini in its own non-minimized window and exclude `gemini.google.com` from Edge Sleeping Tabs for best reliability.

* **Disclaimer**: Unofficial open-source tool (MIT). UI updates on Gemini Web may require selector adjustments.
