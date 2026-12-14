# 宝塔新 UI 模态框终端（webssh）

宝塔 9.x / PearWebCode 新 UI 里，业务页（如 `/files`）点「终端」弹的是 el-dialog 模态框，不是 `/xterm` 独立页。这份记录怎么找到通道、怎么读、坑在哪。

## 现象（先判型）

- 页面 URL 是任意业务路由（如 `/files`），DOM 里 `.xterm` 挂在 `.el-overlay > .el-dialog` 内，标题「终端」（13.2 旧 UI 下为「宝塔终端」）。
- `TERM-STORE.$state.terminalList / terminalRefs` 为空——那个 store 只服务 `/xterm` 独立页，别拿旧注入器硬套。
- Vue 是生产构建：DOM 节点上没有 `__vnode` / `__vueParentComponent`，`app._instance` 为 `null`。组件树能从 `#root._vnode.component` 走，但终端实例在闭包里，`setupState` / `ctx` / Pinia / `provides` 全扫过都没有 `write+buffer` 对象。Vue 路线拿不到。
- 页面加载 `xterm-core-lib.js` / `xterm-addon-canvas-lib.js` 等（`performance.getEntriesByType('resource')` 可见）。
- 连接：`wss://<panel-host>/pyenv_webssh`（Python 项目 venv 终端）、`wss://<panel-host>/webssh`（文件页 `/files` 等通用终端）。**不要写死端点**，按 URL 正则抓。

## 发现与接管（三步）

1. **打桩 `WebSocket.prototype.send`**，记录 `this` + 发送内容。
2. **对 `.xterm-helper-textarea` 派发一次合成 Backspace keydown**（`keyCode: 8`，`bubbles/cancelable: true`）。xterm 的 onData 会调用 socket.send → 打桩捕获到已存在的 socket。提示符处等于一个 DEL，无副作用；TUI 里等于按一次退格。
3. **包 `window.WebSocket` 构造器**：URL 命中 `/webssh|xterm|shell|terminal/i` 就给新 socket 挂 tee。对话框 `destroyOnClose`，关掉重开会产生新 socket，靠这层自动捕获，不用重注。

读：面板用的是 **`ws.onmessage` 属性**（不是 addEventListener），但赋值顺序决定包法：

- send 打桩抓到的**既有** socket，handler 已就位，直接包一层即可。
- 构造器钩子抓到的**新建** socket，组件在构造之后才赋 `onmessage`；构造时直接赋值的 tee 会被覆盖，表现为 socket OPEN 但 `frames: 0`、读不到任何输出（v1 实测踩中）。v2 改为在实例上装 `onmessage` 访问器，代理原生 get/set，把之后赋进来的 handler 包住；再补一层 `addEventListener('message')` 包装兜底。
- `binaryType` 是 `blob`，服务端发的是文本帧；Blob/ArrayBuffer 分支仍保留。

写：`ws.send('cmd\r')`，文本帧，没有额外协议头。

## API（`window.__term`，mode = `bt-modal-ws`）

```js
__term.tabs()        // [{id, url, status, frames}]
__term.alive()
__term.read(n=80)    // 最近 n 行（注入以来的输出流，已去 ANSI）
__term.stream()      // 完整输出流（去 ANSI）
__term.send(cmd)     // 只发，不等
__term.run(cmd)      // 发 + 等到稳定且回提示符 → { ok, settled, ms, delta, tail }
__term.raw()         // 原始帧（含 ANSI）
```

## 旧 UI（13.2）实测

- `/xterm` 全页终端仍是 TERM-STORE 路线：`terminalRefs['terminal-WhCGatPT']` 带 `useTerminal()` / `socketInfo()`，`inject-bt.js` 原样可用。端点同样 `wss://<host>/webssh`，文本帧，`socket.status` 是 ref，值为 `OPEN`。
- `/files` 弹框标题变成「宝塔终端」，`TERM-STORE` 依旧为空，仍走本注入器（v2 WebSocket tee）；端点 `/webssh`。
- 刚连上时 xterm buffer 可能还是空的，`run()` 内部等到提示符再算收口；手动 `send()` 前先 `read()` 确认提示符。

## 坑

1. **`destroyOnClose`**：关对话框 = xterm 和 socket 一起销毁。重开由构造器钩子自动接管；整页刷新要重注。
2. **`read()` 只有注入之后的内容**：注入前的屏幕历史在 canvas 里，没有 Terminal 实例就取不回来。
3. **提示符正则 `[#$%>] ?$`**：venv 提示符 `(aicode) root@bm:/path# ` 也匹配；zsh 的 `%`、MySQL 的 `>` 顺带覆盖。
4. **命令回显在 delta 里**：PTY 回显，属正常，别当重复输出。
5. **只对 URL 命中的 socket 挂 tee**：面板其他 WS（Docker 日志、刷新流）不受影响。
6. **多 socket**：同一页面关掉重开会有多条 entry，`active()` 取最后一个 OPEN 的。
7. **注入时机**：终端没开也能注入（构造器钩子先装好），之后打开终端自动捕获；注入返回 `tabs: []` 属正常。
8. **onmessage 覆盖**：构造器钩子里直接 `ws.onmessage = tee` 会被组件随后的赋值覆盖；必须用实例访问器（v2）。判断特征就是 `frames: 0` 而 `status: 1`。
9. **SPA 路由切换**：`window.__term` 和钩子活在同一个 document 里，切路由不丢；但旧终端 socket 会随对话框销毁而 CLOSED，新页面的终端 socket 由构造器钩子自动接管，`tabs()` 里会同时看到新旧两条。
