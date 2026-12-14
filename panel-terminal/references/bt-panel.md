# 宝塔（BT Panel）终端细节

注入宝塔终端页之前先读这份。

## 原理

- 宝塔 xterm 用 **canvas** 渲染，DOM 里没有文字
- 但终端实例和 WebSocket 都在 **Vue Pinia** 里：

```
#root.__vue_app__
  → provides[Symbol]  (Pinia, _s 是 Map)
    → store "TERM-STORE".$state
        terminalList   : [{id, hostInfo:{ps,host}}]
        terminalRefs   : { "terminal-xxxx": refObj }
            refObj.useTerminal()        → xterm.js Terminal（buffer 可读）
            refObj.socketInfo().socket  → { send(), status(OPEN), ws }
```

- 读：`term.buffer.active.getLine(i).translateToString(true)`
- 写：`socket.send('cmd\r')` —— 文本帧，等价打字 + 回车
- 13.2 旧 UI 实测：`terminalRefs` 键形如 `terminal-WhCGatPT`，socket 接 `wss://<host>/webssh`，`socketInfo().socket.send()` 返回 `true` 即已发出；`socket.status` 是 ref，解包后为 `OPEN`

## 注入

读取 `scripts/inject-bt.js` 全文，作为 `evaluate_script` 的 `function` 参数传入。脚本写入 `window.__btTerm` 和统一入口 `window.__term`。

v3 起 socket 状态每次实时重取（`sockOf()` + 递归 `unref`）并按 `ws.readyState` 判定，重连过的页面也能直接 `run()`。

脚本先走常见结构（`store.$state.<dict> = { 'terminal-xxx': refObj }`）；没命中时浅扫所有 store state（深度 4）找带 `write` + `buffer` 的对象——递归扫描就是它的兜底价值。

脚本暴露：

| 方法 | 返回 |
|---|---|
| `tabs()` | 每个终端的 `{ id, cols, rows, scrollback, status, hasSocket }` |
| `read(id?)` | 可见屏 + 回滚历史，纯文本 |
| `send(cmd, id?, opts?)` | 等 OPEN（必要时重连）后发文本帧 |
| `run(cmd, opts?)` | 发命令并轮询到稳定且回到提示符 → `{ ok, id, via, delta, tail }` |
| `raw(on)` | 开关原始 `ws.onmessage` 抓帧（含 ANSI） |
| `rawText()` | 累积的原始帧 |

## 用法

```js
() => window.__term.ids()
() => window.__term.read()
async () => await window.__term.run('systemctl status php-fpm-84 --no-pager')
```

## 坑

1. **只能发文本帧**：发 `Uint8Array`/`ArrayBuffer` 服务端直接断连。
2. **发送前确认 `ws.readyState === 1`**：宝塔的 `socket.send` 在非 OPEN 时静默入队返回 false。
3. **`term.paste()` 不要用于执行命令**：本地回显，但 `\r` 不触发执行。
4. **重连会重刷 MOTD**：`run()` 的 delta 按长度截可能失准 → 以 `tail` 为准。
5. **刷新页面/切路由 store 会重建**：注入失效，重注即可。
6. **多标签**：key 形如 `terminal-FAsAxbfF`，默认取第一个。
7. **交互式程序**（vim/htop/top）：内容永不稳定 → 用 `read()` 看屏，别用 `run()`。
8. **socket wrapper 会随重连被替换**：`socketInfo().socket` 每次调用可能返回新 wrapper，注入时缓存的 `t.sock` 会失联，`status` 停在旧值（表现为实际 ws 已 OPEN 却报 `UNKNOWN`）。v3 起 `sockOf()` 每次实时重取、按 `ws.readyState` 判状态；v2 在重连过的页面上 `run()` 会误报 `socket not OPEN: UNKNOWN`，此时改走 `t.sock.send()` 或升级注入器。
