# 1Panel 终端细节

注入 1Panel 终端页之前先读这份。

## 原理

- 1Panel v2 的 xterm 用 **DOM renderer**：`.xterm-rows` 里就是纯文本（不是 canvas）
- 终端 WebSocket：`ws://HOST/api/v1/terminals?cols=80&rows=24&id=1`
- 协议是 **JSON + base64**，收发同格式：

```json
// 发送（每个按键/整行都这样发）
{"type":"cmd","data":"<base64(文本)>"}
// 接收（服务端回显，含 ANSI）
{"type":"cmd","data":"<base64(输出流)>"}
// 另有 {"type":"heartbeat","timestamp":"..."} 每 10s 一次
```

- **Terminal 实例和 socket 都在打包模块闭包里**，Vue 组件树、Pinia（GlobalState/MenuState/TabsStore）里都找不到 → 给 `WebSocket.prototype.send` 打桩，再送一对**左右方向键**（`poke`）让 xterm 触发一次 `onData`，就能捕获 socket 实例
- 读：DOM `.xterm-rows`（可见屏）+ 自己维护的 ws 输出流（含历史）

## 注入

读取 `scripts/inject-1panel.js` 全文，作为 `evaluate_script` 的 `function` 参数传入。脚本写入 `window.__term`（同时保留 `window.__t1p` 别名）。

脚本暴露：

| 方法 | 返回 |
|---|---|
| `tabs()` | 存活的 socket：`{ id, url, readyState, chars, types }` |
| `status()` | `{ page, sockets, url }` |
| `read(id?)` | 当前聚焦 tab 的可见屏，纯文本 |
| `stream(id?)` | 注入以来的完整输出流，已去 ANSI |
| `send(cmd, opts?)` | 发命令，不等结果 |
| `run(cmd, opts?)` | 发命令并等提示符 → `{ ok, id, delta, tail, ms }` |
| `frames()` | 最近 20 条 send 载荷与收到的帧类型（排查协议） |
| `poke()` | 手动触发一次左右方向键 |

## 用法

```js
// 冷启动也行：run() 内部会 poke 自动发现 socket
async () => await window.__term.run('hostname; whoami; df -h / | tail -1')

// 只读当前屏
() => window.__term.read()

// 多 tab：先看 id，再指定（id 来自 ws url 的 ?id=）
() => window.__term.tabs()
async () => await window.__term.run('uptime', { id: '2' })

// socket 是否就绪
() => window.__term.status()
```

## 坑（实测）

1. **必须先打桩再 poke**：`WebSocket.prototype.send` 打桩只能捕获"之后"的 send，所以冷启动第一次 `run()` 会先 poke 左右方向键。在 zsh/bash 提示符下净效果为零；如果正在跑 vim/htop，poke 会送方向键（一般无害，但别在 TUI 里用）。
2. **btoa 不支持非 Latin1**：中文/emoji 必须 `TextEncoder → 二进制串 → btoa`，直接 `btoa('中文')` 会抛异常。
3. **服务端回包也是 `{"type":"cmd","data":base64}`**，解出来是带 ANSI 的原始流（`\x1b[?2004l`、`\r\n` 都有），要给用户看必须先 strip。
4. **resource timing 只有 250 条**：页面跑的久一点，xterm 的 chunk 就被挤出 `performance.getEntriesByType('resource')`，别指望从 bundle 里找 xterm 源码。
5. **`.xterm-rows` 只渲染可见屏**：历史滚出屏幕就读不到，要历史用 `__term.stream()`（注入之后的输出）或 `run()` 的 `delta`。
6. **多标签**：每个 tab 一条 ws（`?id=1/2/...`），`poke` 只作用于当前聚焦的 tab；要操作指定 tab 先点它，再注入/调用。
7. **心跳 10s**：即使不 poke，最多 10s 也能靠 heartbeat 等到 socket，但 poke 是毫秒级。
