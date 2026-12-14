# 文件上传接管 · 详细配方

> 配套 `SKILL.md`。这里放各框架的完整代码、FSA 细节、OS 兜底和实测坑。
> 目标：上传按钮弹系统选择框时，agent 用本地文件路径直接完成上传。

## 0. 通用决策顺序

1. 页面已有 `<input type=file>`（隐藏也算）→ 直接设置文件。
2. 点击后动态创建 input → 拦截 file chooser，拿 `backendNodeId` 后设置。
3. 点击调用 `showOpenFilePicker()`（File System Access API）→ 注入 fsa-shim。
4. 只有拖拽区 → CDP drag 事件或页面内 `DataTransfer`。
5. 没有 CDP → OS 文件对话框自动化。

每次操作前确认：

```js
document.querySelectorAll('input[type=file]').length
typeof window.showOpenFilePicker
```

## 1. 原始 CDP（任何暴露 CDP 的客户端通用）

### 1.1 已有 input：三种定位

```js
// 1) objectId
const { result } = await send('Runtime.evaluate', { expression: "document.querySelector('input[type=file]')" });
await send('DOM.setFileInputFiles', { files: ['/abs/a.png'], objectId: result.objectId });

// 2) nodeId
const { root } = await send('DOM.getDocument', { depth: 0 });
const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
await send('DOM.setFileInputFiles', { files: ['/abs/a.png'], nodeId });

// 3) backendNodeId（来自 file chooser 事件，见 1.2）
await send('DOM.setFileInputFiles', { files: ['/abs/a.png'], backendNodeId });
```

- 设置后会派发真实 `input` / `change` 事件。
- 多文件传数组；`accept` 是前端过滤，CDP 直接绕过，服务端校验仍在。
- 路径必须是浏览器所在机器上的绝对路径。

### 1.2 动态 input：拦截 file chooser

```js
await send('Page.enable');
await send('Page.setInterceptFileChooserDialog', { enabled: true });

// 先注册监听，再用真实鼠标事件点击触发按钮
const chooser = waitFor('Page.fileChooserOpened');
await clickSelector('button.upload');
const event = await chooser;   // { backendNodeId, frameId, mode }

await send('DOM.setFileInputFiles', { files: ['/abs/a.png'], backendNodeId: event.backendNodeId });
await send('Page.setInterceptFileChooserDialog', { enabled: false });
```

真实鼠标点击（坐标来自 `scrollIntoView` + `getBoundingClientRect` 中心）：

```js
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
```

事件形状：

| 触发来源 | 事件字段 |
|---|---|
| `<input type=file>` | `{ backendNodeId, frameId, mode }` |
| `showOpenFilePicker()` | `{ frameId, mode }`（**没有** backendNodeId） |

- input 在 `click()` 后立刻被 `remove()` 也没关系，`backendNodeId` 仍然可用。
- 拦截期间浏览器不会弹系统框；页面拿到的 picker promise 会 reject
  `AbortError: ... Intercepted by Page.setInterceptFileChooserDialog()`。
- 用完必须关拦截，否则页面之后的原生 picker 全部失败。

### 1.3 拖拽区

```js
await send('Input.setInterceptDrags', { enabled: true });
const data = { items: [], files: ['/abs/a.mp4'], dragOperationsMask: 1 };  // 1 = copy
for (const type of ['dragEnter', 'dragOver', 'drop']) {
  await send('Input.dispatchDragEvent', { type, x, y, data });
}
await send('Input.setInterceptDrags', { enabled: false });
```

- 不开 `setInterceptDrags` 时 `dispatchDragEvent` 不会产生 DOM 拖拽事件。
- `dragOperationsMask` 必须给，否则部分 Chromium 版本反序列化报 `mandatory field missing`。
- `x` / `y` 是视口 CSS 像素；先滚动到目标再取 rect 中心。

### 1.4 直接跑脚本

`scripts/cdp-upload.mjs` 把上面的流程封装成 CLI（Node 22+，零依赖）：

```bash
chrome --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-profile
node cdp-upload.mjs --list
node cdp-upload.mjs --input 'input[type=file]' /abs/a.png
node cdp-upload.mjs --click 'button.upload' /abs/a.mp4 --timeout 8000
node cdp-upload.mjs --drop  '[data-dropzone]' /abs/a.mp4
```

它自动选择 page target、激活标签（`/json/activate`）、拦截 chooser、FSA 时注入
`fsa-shim.js` 并在完成后还原。

## 2. Playwright

```js
// 标准 input
await page.setInputFiles('input[type=file]', '/abs/a.png');
await page.setInputFiles('input[type=file]', ['/abs/a.png', '/abs/b.jpg']);

// 点击后才有 input / 动态 chooser
const [chooser] = await Promise.all([
  page.waitForEvent('filechooser'),
  page.click('button.upload'),
]);
await chooser.setFiles('/abs/a.png');
```

FSA picker 无官方支持，注入 shim：

```js
const fs = require('node:fs');
const shim = fs.readFileSync('/path/to/file-upload-takeover/scripts/fsa-shim.js', 'utf8');

await page.addInitScript(shim);          // 新页面生效；已打开的页面可 page.evaluate(shim)
await page.click('button.upload');       // 触发 showOpenFilePicker → shim 创建隐藏 input
const input = page.locator('[data-file-upload-shim="input"]');
await input.setInputFiles('/abs/a.png'); // change → handle → 页面 getFile()
await page.evaluate(() => window.__fileUploadShim.restore());
```

- 页面若在加载时缓存了原生 `showOpenFilePicker`，只能 `addInitScript` + `reload`。
- 远端浏览器没有本地路径时，用 §5 的 base64 注入，或用 `page.evaluate` +
  `new File([bytes], ...)` 直接喂给页面逻辑。

拖拽：

```js
const bytes = require('node:fs').readFileSync('/abs/a.mp4').toString('base64');
await page.evaluate(({ bytes, name }) => {
  const binary = atob(bytes);
  const data = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) data[i] = binary.charCodeAt(i);
  const file = new File([data], name, { type: 'video/mp4' });
  const dt = new DataTransfer();
  dt.items.add(file);
  const zone = document.querySelector('[data-dropzone]');
  for (const type of ['dragenter', 'dragover', 'drop']) {
    zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  }
}, { bytes, name: 'a.mp4' });
```

## 3. Puppeteer

```js
// 标准 input
const input = await page.$('input[type=file]');
await input.uploadFile('/abs/a.png');

// 点击后动态 chooser
const [chooser] = await Promise.all([
  page.waitForFileChooser(),
  page.click('button.upload'),
]);
await chooser.accept(['/abs/a.png']);
```

FSA shim：

```js
await page.evaluateOnNewDocument(shimSource);
await page.reload();
await page.click('button.upload');
const input = await page.waitForSelector('[data-file-upload-shim="input"]');
await input.uploadFile('/abs/a.png');
await page.evaluate(() => window.__fileUploadShim.restore());
```

## 4. Selenium

```python
from selenium import webdriver
from selenium.webdriver.common.by import By

driver.find_element(By.CSS_SELECTOR, "input[type=file]").send_keys("/abs/a.png")
```

- 不需要点上传按钮，`send_keys` 直接对 file input 生效；隐藏 input 也可以。
- 多文件：同一 input 连续 `send_keys` 或按驱动支持用 `\n` 连接。
- FSA 场景通过 Selenium 的 CDP 执行注入：`driver.execute_cdp_cmd("Page.addScriptToEvaluateOnNewDocument", {"source": shim})`
  后刷新，再走标准 input 方案。

## 5. 只有页面 JS：base64 字节注入

`scripts/page-upload.js` 注入后：

```js
// 小文件
window.__fileUploadPage.apply('input[type=file]', 'a.png', 'image/png', base64);

// 大文件分块（每段 1–4 MB base64）
window.__fileUploadPage.reset('a.mp4', 'video/mp4');
for (const chunk of chunks) window.__fileUploadPage.append(chunk);
window.__fileUploadPage.setInput('input[type=file]');

// 拖拽区
window.__fileUploadPage.applyDrop('[data-dropzone]', 'a.mp4', 'video/mp4', base64);
```

- 合成事件 `isTrusted:false`；只对直接读 `input.files` / `e.dataTransfer.files` 的页面有效。
- 依赖真实用户激活的 picker（原生 `showOpenFilePicker`）不能靠合成事件触发；
  但 fsa-shim 可以绕过这一限制，返回一个由 base64 构造的 `File`。
- base64 传输体积约为原文件 4/3；大文件优先走路径法。

## 6. FSA（`showOpenFilePicker`）细节

### 6.1 为什么普通方案不行

- FSA picker 没有 DOM 节点，`Page.fileChooserOpened` 只给 `{frameId, mode}`，没有
  `backendNodeId`，`DOM.setFileInputFiles` 没有目标。
- Puppeteer `waitForFileChooser` / Playwright `filechooser` 只覆盖 `<input type=file>`。
- 旧 Chromium 的 `Page.setInterceptFileChooserDialog` 只能取消 FSA 请求（页面收到 AbortError）。
- 新 Chromium（2025-12 起）增加 `Page.handleFileChooser` 和 `mode:"handle"`，能直接给 FSA
  picker 提供路径；**先探测方法是否存在**：

```js
try {
  await send('Page.handleFileChooser', { /* requestId / action / paths */ });
} catch (error) {
  // -32601 = 该方法不存在，退回 shim
}
```

旧版本不要开 `mode:"handle"`：方法不存在时 chooser 会卡住，后续点击也失效。

### 6.2 shim 原理

1. 保存原生 `showOpenFilePicker`，替换成 async 函数。
2. 调用时创建隐藏 `<input type=file data-file-upload-shim="input">`，镜像
   `multiple` 和 `types[].accept`，不调用 `input.click()`。
3. 外部工具 `DOM.setFileInputFiles` 填真实路径 → input `change` 触发。
4. shim 把 promise resolve 成 `FileSystemFileHandle` 形状的**普通对象**：
   `kind:'file'`、`name`、`getFile()`、`queryPermission()`、`requestPermission()`、`isSameEntry()`。
5. 页面 `await handle.getFile()` 拿到真实 `File`，上传逻辑不变。
6. 完成后 `window.__fileUploadShim.restore()`。

关键坑：handle 不要用 `Object.create(FileSystemFileHandle.prototype)` + `Object.assign`。
原型上的 `kind` / `name` 是只读 getter，赋值会抛错，promise 永远不 resolve，页面不会调 `getFile()`。

### 6.3 页面缓存了原生函数

某些框架在模块初始化时把 `window.showOpenFilePicker` 解构/缓存。此时运行时替换无效，需要：

```js
// CDP
await send('Page.addScriptToEvaluateOnNewDocument', { source: shimSource });
await send('Page.reload');
// Playwright: page.addInitScript(shim); page.reload()
// Puppeteer: page.evaluateOnNewDocument(shim); page.reload()
```

刷新后点击触发，再 `DOM.setFileInputFiles` 往隐藏 input 填文件。

### 6.4 `showDirectoryPicker()`

目录 handle 需要 `kind:'directory'` 以及 `values/entries/keys` 异步迭代器和
`getFileHandle(name)`，还要处理页面遍历目录的方式，未做通用实测。
优先找页面里的 `<input webkitdirectory>` 或目录选择入口，退回 `<input type=file>` 方案。

## 7. 无 CDP：OS 文件对话框

只在没有 DOM/文件 API 的 computer-use 场景使用。会抢焦点、依赖窗口状态，慢且脆。

### 7.1 macOS（需要辅助功能权限）

```bash
osascript <<'OSA'
tell application "Google Chrome" to activate
delay 0.6
tell application "System Events"
  tell process "Google Chrome"
    keystroke "g" using {command down, shift down}
    delay 0.5
    set the clipboard to "/Users/me/file.png"
    keystroke "v" using {command down}
    delay 0.4
    key code 36
    delay 0.6
    key code 36
  end tell
end tell
OSA
```

- 权限：System Settings → Privacy & Security → Accessibility，给执行进程（Terminal / IDE / agent）勾选。
- 路径含特殊字符时用剪贴板粘贴，不要 `keystroke` 逐字敲。

### 7.2 Windows

```powershell
# 对话框聚焦后：切换到文件名框 → 填路径 → 回车
Add-Type -AssemblyName System.Windows.Forms
Start-Sleep -Milliseconds 500
[System.Windows.Forms.SendKeys]::SendWait("%n")          # Alt+N 聚焦文件名
[System.Windows.Forms.SendKeys]::SendWait("C:\path\a.png")
[System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
```

更稳的是 `pywinauto` / UIAutomation，直接给对话框的 `Edit` 控件设值再点「打开」。

### 7.3 Linux

```bash
xdotool key ctrl+l
xdotool type --delay 20 "/home/me/a.png"
xdotool key Return
```

## 8. iframe / shadow DOM

- iframe：`document.querySelector` 只搜当前文档。CDP 在对应 frame 的 execution context 里
  `Runtime.evaluate`，或 Playwright `frame.locator(...)` / Puppeteer `frame.$`。
- shadow DOM：`el.shadowRoot.querySelector('input[type=file]')`；CDP 用
  `DOM.getDocument { depth: -1, pierce: true }` 后按 `shadowRoots` 找。
- 跨域 iframe 的 file input 通常仍可用 CDP 按 frame 操作；拿不到 frame 时退到 OS 对话框。

## 9. 验证与收尾

设置文件成功 ≠ 上传成功。验证：

1. 页面信号：预览缩略图、文件名、placeholder 变化、按钮状态。
2. 网络：抓上传请求（`Network.requestWillBeSent` / Playwright `page.on('request')`）。
3. 控制台：`Runtime.exceptionThrown` / `Log.entryAdded`。
4. FSA：shim log 应包含 `showOpenFilePicker`、`change:N`、`getFile:<name>`；
   只有 `change` 没有 `getFile` 说明 handle 形状不对或页面异常。

收尾：

- `restore()` 还原 `showOpenFilePicker`；删除 `[data-file-upload-shim="input"]`。
- 关闭 `Page.setInterceptFileChooserDialog` 和 `Input.setInterceptDrags`。
- 测试上传不想要就刷新页面；调试器 detach。

## 10. 坑清单

1. **后台标签可能收不到 CDP 鼠标事件**：`visibilityState:"hidden"` 时点击返回成功但页面
   监听器为空。先激活标签（CDP `/json/activate/<id>`、Playwright `bringToFront()`）。
   evaluate / DOM 赋值不受影响。
2. **选择器只取第一个匹配**：隐藏副本常排在前面，先选可见元素并打标。
3. **FSA 事件没有 `backendNodeId`**：不要拿它去 `DOM.resolveNode`，会报
   `Either nodeId or backendNodeId must be specified`。
4. **别用 `FileSystemFileHandle.prototype` 做 shim handle**：只读 getter 会导致
   `Object.assign` 抛错、promise 不 resolve。
5. **旧 Chromium 的 `mode:"handle"`**：`Page.handleFileChooser` 不存在时会卡住 chooser。
6. **`Page.fileChooserOpened` 先注册再点击**：事件是点击时同步/异步发出的，点击完再监听
   可能错过。监听器要提前挂好。
7. **TCC 目录**（macOS）：`~/Desktop`、`~/Documents`、`~/Downloads` 可能读不到，
   先 `cp` 到 `/tmp` 再传。
8. **路径要求**：绝对路径、浏览器同机、普通文件；中文/空格没问题（JSON 数组传递）。
9. **`accept` 不拦 CDP**：前端 accept 只是过滤器，服务端仍会校验格式/大小。
10. **同名文件可能被页面去重**：测试用唯一文件名。
11. **纯 JS 点击 ≠ 用户点击**：原生 `showOpenFilePicker` 会报
    `SecurityError: Must be handling a user gesture`；需要真实 CDP 鼠标事件或 shim。
12. **页面缓存原生 picker**：用 `addScriptToEvaluateOnNewDocument` + reload，见 §6.3。

## 11. 实测记录（2026-12，Chrome 158，macOS）

- **FSA picker（某 AI 创作平台）**：点击上传按钮调用 `window.showOpenFilePicker`；
  拦截后事件 `{frameId, mode:"selectMultiple"}` 无 `backendNodeId`。注入 fsa-shim →
  隐藏 input → `DOM.setFileInputFiles` 填真实路径 → shim log
  `["showOpenFilePicker","change:1","getFile:xxx.png"]` → 页面参考区出现缩略图。
- **标准 input（某动作捕捉站点）**：`Local Upload` 按钮背后是
  `<input type=file accept="video/*">`；拦截事件 `{backendNodeId, mode:"selectSingle"}`，
  `DOM.setFileInputFiles {backendNodeId}` 后站点直接进入视频编辑页，时间轴读到 2 秒测试视频。
- **本地测试页**：
  - 已有 input：`DOM.setFileInputFiles` 触发 change，监听器读到 `name|size`。
  - 动态 input：点击时创建 input、`i.click()` 后同步 `i.remove()`，事件仍带
    `backendNodeId`，设置文件成功且 change 监听器触发。
  - 拖拽：`Input.setInterceptDrags` + `dragEnter/dragOver/drop`，页面拿到的
    `File.size` 与实际文件一致（非空内容）。
- **后台标签**：`visibilityState:"hidden"` 时 `Input.dispatchMouseEvent` 后页面捕获监听器
  为空；激活标签后同一坐标点击正常。
