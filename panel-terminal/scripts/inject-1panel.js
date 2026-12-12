() => {
  // 1Panel 终端控制器：注入后挂到 window.__term（同时保留 window.__t1p 别名）
  // 用法：chrome-devtools MCP → evaluate_script({ pageId, function: <本文件内容> })
  //
  // 原理：
  //   - 1Panel v2 用 xterm.js 的 DOM renderer → .xterm-rows 里就是纯文本
  //   - 终端 WebSocket: ws://host/api/v1/terminals?cols=80&rows=24&id=1
  //   - 协议是 JSON：发送/接收都是 {"type":"cmd","data":"<base64>"}，另有 heartbeat
  //   - 实例藏在打包模块闭包里，Vue/Pinia 里都没有 → 给 WebSocket.prototype.send 打桩，
  //     送一次左右方向键 poke，让 xterm 触发 onData → 捕获 socket 实例

  const VERSION = 1;

  const b64e = s => {
    const u8 = new TextEncoder().encode(s);
    let bin = '';
    for (const b of u8) bin += String.fromCharCode(b);
    return btoa(bin);
  };
  const b64d = s => {
    const bin = atob(s);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(u8);
  };
  const strip = t => t
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')   // OSC
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')          // CSI
    .replace(/\x1b[@-Z\\-_]/g, '')                      // 其他 ESC
    .replace(/\r(?!\n)/g, '')                           // 单独 CR
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');  // 控制字符
  const sleep = ms => new Promise(z => setTimeout(z, ms));

  // ---- socket 捕获 ----
  const H = window.__termHook = window.__termHook || { seen: [], frames: [], patched: false };
  if (!H.patched) {
    H.patched = true;
    H.origSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (d) {
      try {
        H.seen.push(this);
        H.frames.push(typeof d === 'string' ? d.slice(0, 240) : '[bin]');
        if (H.frames.length > 400) H.frames.shift();
        if (H.seen.length > 24) H.seen = H.seen.slice(-24);
      } catch (e) {}
      return H.origSend.apply(this, arguments);
    };
  }

  const attach = ws => {
    if (!ws || ws.__pt) return;
    ws.__pt = { out: [], types: [] };
    ws.addEventListener('message', ev => {
      try {
        const d = typeof ev.data === 'string' ? ev.data : '';
        if (!d) return;
        const m = JSON.parse(d);
        if (m.type === 'cmd' && m.data) {
          ws.__pt.out.push(b64d(m.data));
          if (ws.__pt.out.length > 5000) ws.__pt.out.shift();
        } else if (m.type) {
          ws.__pt.types.push(m.type);
          if (ws.__pt.types.length > 100) ws.__pt.types.shift();
        }
      } catch (e) {}
    });
  };
  const live = () => Array.from(new Set(H.seen)).filter(w => w.readyState === 1);
  live().forEach(attach);
  const idOf = ws => { try { return new URL(ws.url).searchParams.get('id') || '1'; } catch (e) { return '?'; } };
  const pick = id => {
    const list = live();
    list.forEach(attach);            // 新发现的 socket 也要挂上监听
    if (!list.length) return null;
    if (id === undefined || id === null) return list[0];
    return list.find(w => idOf(w) === String(id)) || list[0];
  };

  // 送一对左右方向键：在 shell 提示符下净效果为零，只为触发一次 ws.send
  const poke = () => {
    const ta = document.querySelector('.xterm-helper-textarea');
    if (!ta) return false;
    try { ta.focus(); } catch (e) {}
    const fire = (key, keyCode) => ta.dispatchEvent(new KeyboardEvent('keydown', {
      key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true
    }));
    fire('ArrowLeft', 37);
    fire('ArrowRight', 39);
    return true;
  };

  const visibleRows = () => {
    const panes = [...document.querySelectorAll('.el-tab-pane')].filter(p => p.offsetParent !== null);
    for (const p of panes) {
      const r = p.querySelector('.xterm-rows');
      if (r) return r;
    }
    return document.querySelector('.xterm-rows');
  };
  const streamOf = ws => (ws && ws.__pt) ? strip(ws.__pt.out.join('')) : '';
  const isTermPage = () => location.pathname.indexOf('terminal') >= 0 || !!document.querySelector('.xterm');

  const api = {
    version: VERSION,
    panel: '1panel',

    tabs: () => live().map(w => ({
      id: idOf(w),
      url: w.url,
      readyState: w.readyState,
      chars: w.__pt ? w.__pt.out.join('').length : 0,
      types: w.__pt ? w.__pt.types.slice(-3) : []
    })),

    // 确认是不是终端页 / socket 是否就绪
    status: () => ({ page: isTermPage(), sockets: live().length, url: location.href }),

    // 读：当前聚焦 tab 的可见屏（DOM renderer 的纯文本）
    read: id => {
      const r = visibleRows();
      if (r && r.innerText.trim()) return r.innerText;
      const ws = pick(id);
      return ws ? streamOf(ws).split('\n').slice(-60).join('\n') : '';
    },

    // 读：注入以来收到的完整输出流（已去 ANSI）
    stream: id => streamOf(pick(id)),

    // 发：文本命令，自动补 \r；无 socket 时先 poke 再等
    send: async (cmd, opts) => {
      const o = Object.assign({ id: null, poke: true, wait: 2500 }, opts || {});
      let ws = pick(o.id);
      if (!ws && o.poke) { poke(); ws = pick(o.id); }
      const t0 = Date.now();
      while (!ws && Date.now() - t0 < o.wait) { await sleep(120); ws = pick(o.id); }
      if (!ws) return { ok: false, reason: 'no live websocket（页面未连终端，或需刷新后重注）' };
      const line = String(cmd).replace(/\r/g, '').replace(/\n/g, '\r') + '\r';
      try {
        ws.send(JSON.stringify({ type: 'cmd', data: b64e(line) }));
        return { ok: true, id: idOf(ws) };
      } catch (e) {
        return { ok: false, reason: 'ws send failed: ' + String(e) };
      }
    },

    // 跑：发命令 → 轮询输出流到稳定且回到提示符 → 返回增量
    run: async (cmd, opts) => {
      const o = Object.assign({ id: null, timeout: 15000, settle: 500 }, opts || {});
      let ws = pick(o.id);
      if (!ws) {
        const r = await api.send(cmd, { id: o.id, poke: true, wait: 2500 });
        if (!r.ok) return r;
        ws = pick(o.id);
      } else {
        ws.send(JSON.stringify({ type: 'cmd', data: b64e(String(cmd).replace(/\r/g, '').replace(/\n/g, '\r') + '\r') }));
      }
      const rawBefore = ws.__pt ? ws.__pt.out.join('').length : 0;
      const t0 = Date.now();
      let last = '', stableAt = Date.now();
      while (Date.now() - t0 < o.timeout) {
        await sleep(150);
        const cur = streamOf(ws);
        if (cur !== last) { last = cur; stableAt = Date.now(); }
        else if (Date.now() - stableAt >= o.settle && /[#$%>]\s*$/.test(cur)) break;
      }
      const ws2 = pick(o.id) || ws;
      const rawFull = ws2.__pt ? ws2.__pt.out.join('') : '';
      const delta = rawFull.length > rawBefore ? strip(rawFull.slice(rawBefore)) : streamOf(ws2).slice(-2000);
      const dom = (visibleRows() || {}).innerText || '';
      return {
        ok: true,
        id: idOf(ws2),
        delta,
        tail: dom ? dom.split('\n').slice(-60).join('\n') : streamOf(ws2).split('\n').slice(-60).join('\n'),
        ms: Date.now() - t0
      };
    },

    // 原始帧：排查协议用（send 载荷 + 收到的 type）
    frames: () => H.frames.slice(-20),
    poke: () => poke()
  };

  window.__term = api;
  window.__t1p = api;
  return { installed: true, version: VERSION, panel: '1panel', page: isTermPage(), tabs: api.tabs() };
}
