(() => {
  // 接管 File System Access API 的文件选择。
  // 用法：在点击上传按钮前，把本文件作为一个表达式注入页面（evaluate / addInitScript /
  // Page.addScriptToEvaluateOnNewDocument）。showOpenFilePicker 会被替换成：
  //   创建隐藏 <input type=file data-file-upload-shim="input">（不弹系统框）
  // 外部工具用 CDP DOM.setFileInputFiles 或任何等价能力往这个 input 填文件路径：
  //   change 事件把原始 promise resolve 成 FileSystemFileHandle 形状的对象，
  //   页面调用 getFile() 就能拿到真实 File，后续上传逻辑完全不用改。
  //
  // 完成后调用 window.__fileUploadShim.restore() 还原原生 showOpenFilePicker 并删除隐藏 input。
  // 页面若在加载时缓存了原生 showOpenFilePicker 的引用，需要把本脚本放到
  // Page.addScriptToEvaluateOnNewDocument / addInitScript 然后 reload，再触发按钮。
  const NAMESPACE = '__fileUploadShim';
  const INPUT_SELECTOR = '[data-file-upload-shim="input"]';
  const current = window[NAMESPACE];
  if (current && current.version >= 1 && !current.restored) {
    return { installed: true, already: true, inputSelector: INPUT_SELECTOR, log: current.log.slice() };
  }

  const state = {
    log: [],
    original: (current && current.original) ? current.original : window.showOpenFilePicker,
  };
  const log = (entry) => state.log.push(entry);

  const acceptFromOptions = (options) => {
    const types = options && options.types;
    if (!Array.isArray(types)) return '';
    const accept = [];
    for (const type of types) {
      if (!type || !type.accept) continue;
      for (const [mime, extensions] of Object.entries(type.accept)) {
        if (Array.isArray(extensions)) accept.push(...extensions);
        accept.push(mime);
      }
    }
    return accept.join(',');
  };

  const handleFor = (file) => {
    // 普通对象，不要用 Object.create(FileSystemFileHandle.prototype)：
    // 原型上的 kind/name 是只读 getter，Object.assign 会抛错，导致 promise 不 resolve。
    const handle = {
      kind: 'file',
      name: file.name,
      getFile: async () => {
        log('getFile:' + file.name);
        return file;
      },
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      isSameEntry: async (other) => other === handle,
    };
    return handle;
  };

  window.showOpenFilePicker = async (options = {}) => {
    log('showOpenFilePicker');
    document.querySelectorAll(INPUT_SELECTOR).forEach((element) => element.remove());
    return await new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.setAttribute('data-file-upload-shim', 'input');
      input.multiple = !!(options && options.multiple);
      const accept = acceptFromOptions(options);
      if (accept) input.accept = accept;
      input.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;';
      input.addEventListener('change', () => {
        const files = Array.from(input.files || []);
        log('change:' + files.length);
        if (files.length === 0) {
          reject(new DOMException('The user aborted a request.', 'AbortError'));
          return;
        }
        resolve(files.map(handleFor));
      });
      document.body.appendChild(input);
    });
  };

  window[NAMESPACE] = {
    version: 1,
    log: state.log,
    inputSelector: INPUT_SELECTOR,
    original: state.original,
    restore() {
      if (state.original) window.showOpenFilePicker = state.original;
      document.querySelectorAll(INPUT_SELECTOR).forEach((element) => element.remove());
      window[NAMESPACE].restored = true;
      return { restored: true, log: state.log.slice() };
    },
  };

  return { installed: true, inputSelector: INPUT_SELECTOR, log: state.log.slice() };
})()
