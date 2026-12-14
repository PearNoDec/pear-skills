(() => {
  // 页面内字节注入 helper：适用于只能执行 page.evaluate、拿不到本地文件路径的浏览器工具
  // （远程浏览器、纯 DevTools 控制台、只暴露 evaluate 的 MCP 等）。
  //
  // 注入后使用：
  //   小文件：window.__fileUploadPage.apply('input[type=file]', 'a.png', 'image/png', base64)
  //   大文件：window.__fileUploadPage.reset('a.mp4', 'video/mp4')
  //           window.__fileUploadPage.append(chunk1)   // 每段 1–4 MB base64
  //           window.__fileUploadPage.append(chunk2)
  //           window.__fileUploadPage.setInput('input[type=file]')
  //   拖拽区：window.__fileUploadPage.applyDrop('[data-dropzone]', 'a.mp4', 'video/mp4', base64)
  //
  // 限制：构造的 input/drop 事件是合成事件（isTrusted:false），只对直接读取
  // input.files / e.dataTransfer.files 的页面有效；依赖真实用户激活的 picker 不行。
  const NAMESPACE = '__fileUploadPage';
  if (window[NAMESPACE] && window[NAMESPACE].version >= 1) {
    return { installed: true, already: true };
  }

  const state = { name: '', type: 'application/octet-stream', chunks: [] };

  const buildFile = () => {
    if (!state.name) throw new Error('call reset(name, type) or apply(...) first');
    const binary = atob(state.chunks.join(''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], state.name, { type: state.type });
  };

  const setOnInput = (selector, file) => {
    const input = document.querySelector(selector);
    if (!input) throw new Error('input selector not found: ' + selector);
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    input.files = dataTransfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { name: file.name, size: file.size, type: file.type, files: input.files.length };
  };

  const dispatchDrop = (selector, file) => {
    const target = document.querySelector(selector);
    if (!target) throw new Error('drop selector not found: ' + selector);
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }),
      );
    }
    return { name: file.name, size: file.size, type: file.type, dropped: true };
  };

  window[NAMESPACE] = {
    version: 1,
    reset(name, type) {
      state.name = name;
      state.type = type || state.type;
      state.chunks = [];
      return { name: state.name, type: state.type };
    },
    append(base64) {
      state.chunks.push(base64);
      return { chunks: state.chunks.length };
    },
    setInput(selector) {
      return setOnInput(selector, buildFile());
    },
    drop(selector) {
      return dispatchDrop(selector, buildFile());
    },
    apply(selector, name, type, base64) {
      this.reset(name, type);
      this.append(base64);
      return this.setInput(selector);
    },
    applyDrop(selector, name, type, base64) {
      this.reset(name, type);
      this.append(base64);
      return this.drop(selector);
    },
  };

  return { installed: true };
})()
