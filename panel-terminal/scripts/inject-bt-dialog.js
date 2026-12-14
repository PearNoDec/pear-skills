() => {
  // 宝塔新 UI（PearWebCode/9.x）「模态框终端」控制器：注入后挂到 window.__btDialogTerm / window.__term
  // 与 inject-bt.js 的区别：模态框终端不走 /xterm 路由、TERM-STORE 为空、Vue 生产构建拿不到实例，
  // 唯一可靠通道是 xterm 背后的 WebSocket（Python 项目 /pyenv_webssh，文件页等 /webssh）。
  // v2：构造器钩子拿到的 socket，组件会在构造之后才赋 onmessage，直接把句柄包一层会被覆盖；
  //     改为在实例上装 onmessage 访问器（get/set 代理原生 handler），捕获后续赋值，同时兼容 addEventListener。
  // 用法：chrome-devtools mcp → evaluate_script({ pageId, function: <本文件内容> })
  if (window.__btDialogTerm && window.__btDialogTerm.version >= 2) {
    return { already: true, tabs: window.__btDialogTerm.tabs() };
  }
  delete window.__btDialogTerm;
  delete window.__term;

  const VERSION = 2;

  // 去 ANSI：OSC / CSI / 单字符 ESC / CRLF→LF / 去掉其他控制字符（保留 \n \t）
  const OSC = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
  const CSI = /\u001b\[[0-?]*[ -\/]*[@-~]/g;
  const ESC = /\u001b[@-_]/g;
  const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
  const clean = s => String(s)
    .replace(OSC, '')
    .replace(CSI, '')
    .replace(ESC, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
    .replace(CTRL, '');

  const entries = [];
  const entryOf = ws => entries.find(e => e.ws === ws);
  const push = (e, t) => {
    if (!t) return;
    e.buf.push(String(t));
    if (e.buf.length > 8000) e.buf.splice(0, e.buf.length - 8000);
  };

  const ONDESC = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage');

  // 给一个 socket 挂 tee：保留面板自己的 handler，同时记录原始帧
  const attach = ws => {
    let e = entryOf(ws);
    if (e) return e;
    e = { ws, buf: [], at: Date.now() };
    entries.push(e);

    const tee = ev => {
      const d = ev.data;
      try {
        if (typeof d === 'string') push(e, d);
        else if (d instanceof Blob) { e.chain = (e.chain || Promise.resolve()).then(() => d.text()).then(t => push(e, t)); }
        else if (d instanceof ArrayBuffer) push(e, new TextDecoder().decode(new Uint8Array(d)));
      } catch (x) {}
    };

    // 1) onmessage 属性路线（面板实测用法）：实例访问器代理原生 setter，构造后再赋值也能捕获
    try {
      if (ONDESC && typeof ONDESC.get === 'function' && typeof ONDESC.set === 'function') {
        const wrap = fn => function (ev) { tee(ev); return fn.call(this, ev); };
        const cur = ONDESC.get.call(ws);
        if (typeof cur === 'function') ONDESC.set.call(ws, wrap(cur));
        Object.defineProperty(ws, 'onmessage', {
          configurable: true,
          get() { return this.__pyzOrig || ONDESC.get.call(this); },
          set(fn) {
            this.__pyzOrig = fn;
            ONDESC.set.call(this, typeof fn === 'function' ? wrap(fn) : fn);
          }
        });
      }
    } catch (x) {}

    // 2) addEventListener 路线：包装实例方法，按原函数登记反注册映射
    try {
      const add = ws.addEventListener.bind(ws);
      const rem = ws.removeEventListener.bind(ws);
      const map = new Map();
      ws.addEventListener = function (type, fn, opts) {
        if (type === 'message' && typeof fn === 'function' && !map.has(fn)) {
          const w = function (ev) { tee(ev); return fn.call(this, ev); };
          map.set(fn, w);
          return add(type, w, opts);
        }
        return add(type, fn, opts);
      };
      ws.removeEventListener = function (type, fn, opts) {
        if (type === 'message' && map.has(fn)) {
          const w = map.get(fn);
          map.delete(fn);
          return rem(type, w, opts);
        }
        return rem(type, fn, opts);
      };
    } catch (x) {}

    return e;
  };

  const WS_URL_RE = /webssh|xterm|shell|terminal/i;

  // 1) 已存在的 socket：patch send，下一次发送时记录 this
  if (!window.__btDialogSendPatchedV2) {
    const origSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try { if (WS_URL_RE.test(this.url || '')) attach(this); } catch (x) {}
      return origSend.apply(this, arguments);
    };
    window.__btDialogSendPatchedV2 = true;
  }

  // 2) 之后新建的 socket：包构造器，URL 命中就立刻挂 tee（关掉对话框重开也自动捕获）
  if (!window.__btDialogWSHookedV2) {
    const Orig = window.WebSocket;
    const W = function (url, protocols) {
      const ws = protocols === undefined ? new Orig(url) : new Orig(url, protocols);
      try { if (WS_URL_RE.test(String(url))) attach(ws); } catch (x) {}
      return ws;
    };
    W.prototype = Orig.prototype;
    Object.setPrototypeOf(W, Orig);
    window.WebSocket = W;
    window.__btDialogWSHookedV2 = true;
  }

  // 3) 终端已经开着但还没发过帧：对隐藏 textarea 派发一次 Backspace，逼出 send → 捕获 socket
  //    （提示符处等于一个 DEL，无副作用；TUI 里等于按一次退格）
  if (!entries.length) {
    const ta = document.querySelector('.xterm-helper-textarea');
    if (ta) {
      try {
        ta.focus();
        ta.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Backspace', code: 'Backspace', keyCode: 8, which: 8, bubbles: true, cancelable: true
        }));
      } catch (x) {}
    }
  }

  const active = () => {
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i].ws.readyState === 1) return entries[i];
    return entries[entries.length - 1] || null;
  };
  const streamOf = e => clean(e.buf.join(''));
  const waitOpen = async (e, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (e.ws.readyState === 1) return true; await new Promise(r => setTimeout(r, 200)); }
    return e.ws.readyState === 1;
  };

  const api = {
    version: VERSION,
    mode: 'bt-modal-ws',

    tabs: () => entries.map((e, i) => ({ id: i, url: e.ws.url, status: e.ws.readyState, frames: e.buf.length })),
    alive: () => { const e = active(); return !!e && e.ws.readyState === 1; },

    // 读：注入以来收到的完整输出流（已去 ANSI）
    stream: () => { const e = active(); return e ? streamOf(e) : ''; },
    read: (n) => {
      const e = active();
      if (!e) return null;
      const a = streamOf(e).split('\n');
      return a.slice(-(n || 80)).join('\n');
    },

    // 发：文本帧 + \r
    send: async (cmd) => {
      const e = active();
      if (!e) return { ok: false, reason: 'no terminal socket' };
      await waitOpen(e, 8000);
      if (e.ws.readyState !== 1) return { ok: false, reason: 'ws not OPEN: ' + e.ws.readyState };
      e.ws.send(String(cmd).replace(/\r?\n/g, '\r').replace(/\r+$/, '') + '\r');
      return { ok: true, via: 'ws' };
    },

    // 跑：发送 → 轮询到内容稳定且回到提示符
    run: async (cmd, opts) => {
      const o = Object.assign({ timeout: 25000, settle: 600 }, opts || {});
      const e = active();
      if (!e) return { ok: false, reason: 'no terminal socket' };
      const before = streamOf(e);
      const r = await api.send(cmd);
      if (!r.ok) return r;
      const t0 = Date.now();
      let cur = before, last = '', stableAt = Date.now(), settled = false;
      while (Date.now() - t0 < o.timeout) {
        await new Promise(z => setTimeout(z, 200));
        cur = streamOf(e);
        if (cur !== last) { last = cur; stableAt = Date.now(); }
        else if (Date.now() - stableAt >= o.settle && /[#$%>] ?$/.test(cur)) { settled = true; break; }
      }
      const out = cur.length > before.length ? cur.slice(before.length) : cur;
      return { ok: true, settled, ms: Date.now() - t0, delta: out, tail: out.split('\n').slice(-40).join('\n') };
    },

    // 原始帧（含 ANSI）
    raw: () => { const e = active(); return e ? e.buf.join('') : ''; }
  };

  window.__btDialogTerm = api;
  window.__term = api;
  return { installed: true, version: VERSION, tabs: api.tabs() };
}
