---
name: file-upload-takeover
description: 接管网页文件上传。点击上传按钮弹出系统文件选择框时，用本地文件路径直接把文件送进页面，避免让用户手动选择。适用于任何浏览器控制插件或 Agent（CDP / chrome.debugger / Playwright / Puppeteer / Selenium / MCP / computer-use），覆盖 <input type=file>、File System Access API(showOpenFilePicker)、拖拽区，以及无 CDP 时的系统对话框兜底。触发词：文件上传、上传文件、选文件、local upload、showOpenFilePicker、setFileInputFiles、上传附件/头像/参考素材/视频。
license: MIT
metadata:
  author: pearno
  version: "1.0.0"
---

# file-upload-takeover · 网页文件上传接管

**目标**：页面上的上传按钮弹出系统选择框时，agent 直接把本地文件送进去，不让用户手动点选。
**原则**：先看浏览器控制工具暴露到哪一层，再选方案；能传真实路径就不用 base64；能用页面 input 就不要操作 OS 对话框。

## 1. 先定位能力层

| 工具类型 | 可用能力 | 首选方案 |
|---|---|---|
| 任意 CDP 客户端 / `chrome.debugger` 扩展 | `DOM.setFileInputFiles`、`Input.*`、`Page.*` | §2.1 / §2.2 / §2.4 |
| Playwright | `page.setInputFiles`、`filechooser`、`evaluate` | §3 |
| Puppeteer | `uploadFile`、`waitForFileChooser`、`evaluate` | §3 |
| Selenium | 对 `input[type=file]` `send_keys(path)` | §3 |
| MCP / 封装工具 | 看有没有 `upload_file` / `set_input_files` / `evaluate` | 有就优先用；没有走 §4 注入 |
| 只有截图 + 鼠标键盘（computer-use） | 无 DOM 文件 API | §5 OS 对话框自动化 |

工具能执行页面 JS（evaluate）但拿不到本地路径时，用 `scripts/page-upload.js` 把字节送进页面（§4）。

## 2. 点击上传后，页面走哪条路

```text
点击上传按钮
├─ DOM 已有 <input type=file>（隐藏 / 0×0 也算）→ 直接 setFileInputFiles
├─ 点击时动态创建 <input> 再 click()
│    → 拦截 chooser：Page.fileChooserOpened 带 backendNodeId → setFileInputFiles
├─ 点击调用 window.showOpenFilePicker()（File System Access API）
│    → fileChooserOpened 无 backendNodeId、DOM 无 input → 注入 fsa-shim（§2.3）
├─ 只有拖拽区 → Input 拖拽事件，或页面内 DataTransfer（§2.4）
└─ 以上都做不了（没有 CDP）→ OS 文件对话框自动化（§5）
```

页面快速探测：

```js
document.querySelectorAll('input[type=file]').length
typeof window.showOpenFilePicker
```

### 2.1 标准 `<input type=file>`

CDP 三种定位任选其一：

```js
// A. objectId（Runtime.evaluate 返回 element 对象）
Runtime.evaluate { expression: "document.querySelector('input[type=file]')" }
→ DOM.setFileInputFiles { files: ["/abs/a.png"], objectId }

// B. nodeId（DOM 域）
DOM.getDocument { depth: 0 } → root.nodeId
DOM.querySelector { nodeId: root.nodeId, selector: "input[type=file]" } → nodeId
DOM.setFileInputFiles { files: ["/abs/a.png"], nodeId }

// C. backendNodeId（拦截事件里给的，见 §2.2）
DOM.setFileInputFiles { files: ["/abs/a.png"], backendNodeId }
```

- 设置后会派发真实 `input` / `change` 事件，React / Vue / 原生监听都能收到。
- 多文件：`files` 传数组（input 需有 `multiple`）。
- `accept` 只是前端过滤，`DOM.setFileInputFiles` 直接绕过；服务端校验仍然存在。
- Playwright / Puppeteer / Selenium 的等价 API 见 [references/recipes.md](references/recipes.md)。

### 2.2 动态 input + file chooser 拦截

先开拦截，点击触发，再收事件；事件带 `backendNodeId` 就直接填：

```js
Page.enable
Page.setInterceptFileChooserDialog { enabled: true }
// 点击触发按钮（真实鼠标事件；多数插件都有 click 或 Input.dispatchMouseEvent）
// 监听 Page.fileChooserOpened
DOM.setFileInputFiles { files: ["/abs/a.png"], backendNodeId: event.backendNodeId }
Page.setInterceptFileChooserDialog { enabled: false }   // 务必关掉
```

- 事件形状：`<input>` 触发是 `{backendNodeId, frameId, mode}`；`showOpenFilePicker()` 是 `{frameId, mode}`（**没有** `backendNodeId`）。
- 页面即使 `input.click()` 后立刻 `input.remove()`，`backendNodeId` 依然可用（已实测）。
- 不关拦截时，页面之后调用原生 picker 会收到 `AbortError: ... Intercepted by Page.setInterceptFileChooserDialog()`。

### 2.3 `showOpenFilePicker()`（File System Access API）

普通 `filechooser` 事件不覆盖 FSA picker（Puppeteer / Playwright 均无官方支持），必须二选一：

**方案 A（推荐，浏览器本机有文件路径）**

1. 点击按钮前，注入 [scripts/fsa-shim.js](scripts/fsa-shim.js)。它把 `window.showOpenFilePicker`
   换成：创建一个隐藏 `<input type=file data-file-upload-shim="input">`，不弹系统框。
2. 真实点击触发按钮（需要用户激活；CDP 鼠标事件即可）。
3. 用 `DOM.setFileInputFiles` 往 `[data-file-upload-shim="input"]` 填真实路径。
4. `change` 事件把 promise resolve 成 `FileSystemFileHandle` 形状的对象（`kind` / `name` /
   `getFile()` / `queryPermission()` / `requestPermission()`），页面 `getFile()` 拿到真实 `File`，照常上传。
5. 完成后调用 `window.__fileUploadShim.restore()` 还原原生函数并删除隐藏 input。

**方案 B（浏览器在远端 / 拿不到本地路径）**：不建 input，直接 resolve 由 base64 构造的
`File`（见 §4），shim 的 `getFile()` 返回它即可。

要点：

- handle 用**普通对象**。不要 `Object.create(FileSystemFileHandle.prototype)` + `Object.assign`：
  原型上 `kind` / `name` 是只读 getter，赋值抛错会让 promise 不 resolve，页面永远不调 `getFile`。
- 页面若把原生 `showOpenFilePicker` 提前缓存进闭包：用 `Page.addScriptToEvaluateOnNewDocument`
  或 `page.addInitScript` / `evaluateOnNewDocument` 注入 shim 后 reload。
- Chrome 新版本提供 `Page.handleFileChooser` + `setInterceptFileChooserDialog {mode:"handle"}`；
  先确认方法存在再使用。旧版开了 `mode:"handle"` 但方法不存在时，chooser 会卡住、后续点击失效。
- `showDirectoryPicker()` 类似，但目录 handle 形状更复杂；优先找页面里的 `<input webkitdirectory>`。

### 2.4 拖拽区

CDP 方式（真实路径）：

```js
Input.setInterceptDrags { enabled: true }
Input.dispatchDragEvent { type: "dragEnter", x, y, data: { items: [], files: ["/abs/a.mp4"], dragOperationsMask: 1 } }
Input.dispatchDragEvent { type: "dragOver",  x, y, data: { ... } }
Input.dispatchDragEvent { type: "drop",      x, y, data: { ... } }
Input.setInterceptDrags { enabled: false }
```

没有 CDP、只能执行页面 JS 时，用 `scripts/page-upload.js` 的 `drop(selector)` 或
`applyDrop(...)` 构造 `DataTransfer` 并 dispatch `dragenter/dragover/drop`。
细节与坐标换算见 [references/recipes.md](references/recipes.md)。

## 3. 各自动化框架速查

```js
// Playwright
await page.setInputFiles('input[type=file]', '/abs/a.png');
// 或
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('button.upload')]);
await chooser.setFiles('/abs/a.png');

// Puppeteer
const input = await page.$('input[type=file]');
await input.uploadFile('/abs/a.png');
// 或
const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('button.upload')]);
await chooser.accept(['/abs/a.png']);

// Selenium
driver.find_element(By.CSS_SELECTOR, 'input[type=file]').send_keys('/abs/a.png');
```

FSA picker 三者都没有官方支持，统一用 §2.3 的 shim（Playwright: `addInitScript`；
Puppeteer: `evaluateOnNewDocument`；Selenium: CDP execute + `Page.addScriptToEvaluateOnNewDocument`）。

## 4. 只有页面 JS：base64 字节注入

适用于：浏览器在远端、拿不到本地路径、或工具只暴露 `evaluate`。
注入 [scripts/page-upload.js](scripts/page-upload.js) 后：

```js
// 小文件一次传
window.__fileUploadPage.apply('input[type=file]', 'a.png', 'image/png', base64);
// 大文件分块：1–4 MB / 次
window.__fileUploadPage.reset('a.mp4', 'video/mp4');
window.__fileUploadPage.append(chunk1);
window.__fileUploadPage.append(chunk2);
window.__fileUploadPage.setInput('input[type=file]');   // 或 .drop('[data-dropzone]')
```

- 合成事件 `isTrusted:false`：只对直接读 `input.files` / `e.dataTransfer.files` 的页面有效；
  有 `isTrusted` 校验或依赖真实用户激活的会失败。
- 大文件优先走路径法，base64 只作兜底。

## 5. 无 CDP：OS 文件对话框

`computer-use` 类工具只能发键鼠时，驱动系统对话框本身：

- **macOS**：`Cmd+Shift+G` 跳到路径输入（或 `set the clipboard to <path>` 后 `Cmd+V`），
  回车定位文件，再回车 Open。用 `osascript` + `System Events`，需要「辅助功能」权限。
- **Windows**：PowerShell `System.Windows.Forms.SendKeys` 或 `pywinauto` / UIAutomation，
  切到文件名框、填路径、回车。
- **Linux**：`xdotool key ctrl+l` → `xdotool type <path>` → `xdotool key Return`。

完整代码与权限检查见 [references/recipes.md](references/recipes.md)。

## 6. 验证与收尾

1. **设置文件成功 ≠ 上传成功**：看预览缩略图 / 文件名 / placeholder 变化，或抓上传请求、
   看控制台异常。
2. FSA 路径看 shim log 是否出现 `getFile:<name>`；只有 `change` 没有 `getFile` 说明页面没接住 handle。
3. 收尾：`restore()` 还原 `showOpenFilePicker`、删掉 `[data-file-upload-shim="input"]`、
   关闭 `Page.setInterceptFileChooserDialog`；测试上传不想要就刷新页面。

## 7. 常见坑

- 后台标签可能收不到 CDP 鼠标事件（`visibilityState:"hidden"`）：先激活标签（`/json/activate/<id>`、
  Playwright `bringToFront()`），再点击。页面 evaluate / DOM 赋值不受影响。
- 点击选择器只取第一个匹配：隐藏副本常排在前面，先选可见元素打标。
- 路径必须是**浏览器所在机器**上的绝对路径；macOS 受 TCC 保护的目录（Desktop / Documents /
  Downloads）读不到时先拷到 `/tmp`。
- Windows 路径直接传 `C:\...`（JSON 负责转义）；UNC 路径需要浏览器进程有权限。
- iframe / shadow DOM：在对应 frame 上下文里操作，shadow DOM 用 `shadowRoot.querySelector`
  或 CDP `DOM.getDocument {pierce:true}`。
- 更多坑与完整实测记录见 [references/recipes.md](references/recipes.md)。

## 文件

- `scripts/cdp-upload.mjs` — 独立 CDP 客户端：Chrome 开 `--remote-debugging-port` 即可用，
  支持 `--input` / `--click` / `--drop`（零依赖，Node 22+）。
- `scripts/fsa-shim.js` — `showOpenFilePicker` 接管 shim（路径法）。
- `scripts/page-upload.js` — 页面内 base64 → File/DataTransfer 注入 helper。
- `references/recipes.md` — 各框架完整代码、OS 兜底、FSA 细节、验证与实测记录。
