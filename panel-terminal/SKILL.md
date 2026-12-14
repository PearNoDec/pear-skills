---
name: panel-terminal
description: 面板终端(宝塔 BT Panel / 1Panel)的无截图读写通道——直接读 xterm 文本、走面板自己的 WebSocket 发命令。覆盖宝塔 /xterm 独立页、业务页弹出的模态框终端（/pyenv_webssh、/webssh）、1Panel 终端页。用户说「宝塔终端」「bt 面板终端」「1Panel 终端」「面板终端」「读一下终端」「在服务器上跑」「终端里执行」或任何需要在面板 xterm 取输出/执行命令的场景，路由到这里。
license: MIT
metadata:
  author: pearno
  version: "1.2.1"
---

# panel-terminal · 面板终端直读直写（宝塔 + 1Panel）

**定位**：把"截图 → 肉眼识别"换成"读文本 → 发命令"。两个面板暴露同一套 API：`window.__term`。

```js
__term.tabs()        // 有哪些终端 socket/tab
__term.read()        // 读当前可见屏（纯文本）
__term.stream()      // 注入以来收到的完整输出流（已去 ANSI）
__term.send(cmd)     // 发命令，不等结果
__term.run(cmd)      // 发命令 + 等提示符 → { delta, tail, ms }
```

## 面板判别

| 特征 | 面板 | 细节 | 注入脚本 |
|---|---|---|---|
| url 含 `/xterm`、标题「宝塔Linux面板」、DOM `#root.__vue_app__` | 宝塔 | `references/bt-panel.md` | `scripts/inject-bt.js` |
| url 是任意业务页、`.xterm` 在 `.el-overlay` 模态框内、`TERM-STORE` 为空（标题「终端」/「宝塔终端」） | 宝塔模态终端 | `references/bt-modal-term.md` | `scripts/inject-bt-dialog.js` |
| url 含 `/hosts/terminal`、标题「1Panel」、`#app.__vue_app__` | 1Panel | `references/1panel.md` | `scripts/inject-1panel.js` |

三个脚本都写入 `window.__term`（宝塔页另留 `__btTerm`，宝塔模态另留 `__btDialogTerm`，1Panel 另留 `__t1p`）。

## 标准流程（chrome-devtools MCP）

1. `list_pages` → 选 url 带 `/xterm`（宝塔）、`/hosts/terminal`（1Panel）的页；宝塔模态终端在任意业务页（如 `/files`），选 DOM 里有 `.xterm` 的那页 → `select_page`
2. 先读对应面板的细节文件——协议、发现方式和坑都在里面：
   - 1Panel → `references/1panel.md`
   - 宝塔 `/xterm` 页 → `references/bt-panel.md`
   - 宝塔模态框 → `references/bt-modal-term.md`（Vue 实例拿不到，走 WebSocket 打桩）
3. 读取对应的注入脚本全文，作为 `evaluate_script` 的 `function` 参数传入（**页面刷新 / 切路由后要重注**；幂等，重注只是覆盖 `__term`）
4. 用 `__term.run()` / `__term.read()`

```js
// 冷启动也行：run() 内部会 poke 自动发现 socket
async () => await window.__term.run('hostname; whoami; df -h / | tail -1')

// 只读当前屏
() => window.__term.read()
```

## 结构

```text
panel-terminal/
├── SKILL.md                  # 入口：API、面板判别、工作流、兜底阶梯
├── references/
│   ├── 1panel.md             # 1Panel 协议、发现方式、用法、坑
│   ├── bt-panel.md           # 宝塔 Pinia 结构、用法、坑
│   └── bt-modal-term.md      # 宝塔新 UI 模态框终端：webssh 通道与坑
└── scripts/
    ├── inject-1panel.js      # 1Panel 完整注入器
    ├── inject-bt.js          # 宝塔 /xterm 页完整注入器
    └── inject-bt-dialog.js   # 宝塔模态框终端注入器（WebSocket 打桩）
```

## 兜底阶梯（按顺序）

1. compact 注入 → 能用就用
2. 结构变形：先探测 store/全局，打印所有可疑对象的 key，找带 `buffer.active.getLine`（xterm）或 `readyState`（ws）的
3. 1Panel：`WebSocket.prototype.send` 打桩 + poke 抓 socket；宝塔 `/xterm`：`scripts/inject-bt.js` 的递归扫描；宝塔模态框：`scripts/inject-bt-dialog.js`（send 打桩 + 合成 Backspace 逼帧）
4. 还不行：包 `ws.onmessage` 抓原始帧；或 `navigate_page` 的 `initScript` 在页面加载前 patch `WebSocket` 构造器（代价：整页刷新，会话重连）
5. 最后才截图 —— 只在需要看颜色/TUI 排版时用

## 输出约定

- 给用户看**终端原文**，不贴截图
- 长输出先 `tail` / `grep` 再返回，别整段倒
- 破坏性命令（rm/kill/重启服务）属于"在目标机器上动手"，执行前用一句话报出爆炸半径（影响范围）；本技能只负责通道
