#!/usr/bin/env node
// Node 22+ | ESM | zero dependencies (built-in fetch + WebSocket)
//
// Generic Chrome DevTools Protocol file-upload tool. Works with any Chrome / Edge / Chromium
// started with --remote-debugging-port; no browser-control plugin is required.
//
// Usage:
//   chrome --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-profile
//   node cdp-upload.mjs --list [--endpoint http://127.0.0.1:9222]
//   node cdp-upload.mjs --input <selector> <file>...
//   node cdp-upload.mjs --click <selector> <file>...
//   node cdp-upload.mjs --drop  <selector> <file>...
//
// Options:
//   --endpoint <url>             DevTools HTTP endpoint (default http://127.0.0.1:9222)
//   --target <id|url-substring>  pick a page target (default: first page)
//   --timeout <ms>               wait for chooser / shim input (default 8000)
//   --keep                       keep the File System Access shim installed
//
// Modes:
//   --input : DOM.setFileInputFiles on an existing <input type=file>
//   --click : click the trigger. A chooser with backendNodeId is filled directly; a
//             showOpenFilePicker() chooser (no backendNodeId) gets fsa-shim.js injected,
//             a hidden input created, and real file paths filled via DOM.setFileInputFiles.
//   --drop  : Input.setInterceptDrags + Input.dispatchDragEvent with real file paths.

import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const DEFAULT_ENDPOINT = 'http://127.0.0.1:9222';
const FSA_SHIM = readFileSync(new URL('./fsa-shim.js', import.meta.url), 'utf8');
const BOOLEAN_FLAGS = new Set(['list', 'keep', 'help']);

if (typeof WebSocket === 'undefined') {
  process.stderr.write(
    `${JSON.stringify({ ok: false, error: { code: 'node_version', message: 'Node 22+ required (global WebSocket)' } })}\n`,
  );
  process.exit(1);
}

class CliError extends Error {
  constructor(message, code = 'cli_error') {
    super(message);
    this.code = code;
  }
}

function fail(message, code = 'cli_error') {
  process.stderr.write(`${JSON.stringify({ ok: false, error: { message, code } })}\n`);
  process.exit(1);
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item.startsWith('--')) {
      const name = item.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = true;
        continue;
      }
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new CliError(`missing value for --${name}`, 'bad_args');
      }
      flags[name] = value;
      i += 1;
    } else {
      positional.push(item);
    }
  }
  return { positional, flags };
}

// ---------------------------------------------------------------- CDP session

class CdpSession {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = new Map();
    socket.addEventListener('message', (event) => this.handleMessage(event));
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolveOpen, rejectOpen) => {
      const onOpen = () => {
        socket.removeEventListener('error', onError);
        resolveOpen();
      };
      const onError = () => {
        socket.removeEventListener('open', onOpen);
        rejectOpen(new CliError(`cannot connect to ${url}`, 'ws_error'));
      };
      socket.addEventListener('open', onOpen, { once: true });
      socket.addEventListener('error', onError, { once: true });
    });
    return new CdpSession(socket);
  }

  handleMessage(event) {
    const message = JSON.parse(event.data);
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new CliError(`${message.error.message} (${message.error.code})`, 'cdp_error'));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method) {
      const waiters = this.waiters.get(message.method);
      if (!waiters || waiters.length === 0) return;
      this.waiters.delete(message.method);
      for (const waiter of waiters) waiter(message.params);
    }
  }

  send(method, params = {}, timeoutMs = 20000) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectSend(new CliError(`CDP timeout: ${method}`, 'cdp_timeout'));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  waitFor(method, timeoutMs) {
    return new Promise((resolveWait, rejectWait) => {
      const handler = (params) => {
        clearTimeout(timer);
        resolveWait(params);
      };
      const timer = setTimeout(() => {
        const waiters = this.waiters.get(method) || [];
        this.waiters.set(method, waiters.filter((waiter) => waiter !== handler));
        rejectWait(new CliError(`event timeout: ${method}`, 'event_timeout'));
      }, timeoutMs);
      const waiters = this.waiters.get(method) || [];
      waiters.push(handler);
      this.waiters.set(method, waiters);
    });
  }

  close() {
    this.socket.close();
  }
}

// ---------------------------------------------------------------- page helpers

async function evaluateValue(session, expression) {
  const result = await session.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    const detail =
      result.exceptionDetails.exception?.description ??
      result.exceptionDetails.text ??
      'page script threw';
    throw new CliError(`page evaluate failed: ${detail}`, 'page_error');
  }
  return result.result?.value;
}

async function evaluateObjectId(session, expression) {
  const result = await session.send('Runtime.evaluate', { expression });
  if (result.exceptionDetails) {
    const detail =
      result.exceptionDetails.exception?.description ??
      result.exceptionDetails.text ??
      'page script threw';
    throw new CliError(`page evaluate failed: ${detail}`, 'page_error');
  }
  if (!result.result?.objectId) {
    throw new CliError('expression did not return a DOM element', 'not_found');
  }
  return result.result.objectId;
}

function centerRectExpression(selector) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return 'null';
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
  })()`;
}

async function clickSelector(session, selector) {
  const raw = await evaluateValue(session, centerRectExpression(selector));
  const point = JSON.parse(raw ?? 'null');
  if (!point) throw new CliError(`selector not found: ${selector}`, 'selector_not_found');
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await session.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: point.x,
    y: point.y,
    button: 'left',
    clickCount: 1,
  });
  await session.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: point.x,
    y: point.y,
    button: 'left',
    clickCount: 1,
  });
  return point;
}

// ---------------------------------------------------------------- modes

async function uploadInput(session, selector, files) {
  const objectId = await evaluateObjectId(
    session,
    `(() => document.querySelector(${JSON.stringify(selector)}))()`,
  );
  await session.send('DOM.setFileInputFiles', { files, objectId });
  return { mode: 'input', selector, files };
}

async function uploadClick(session, selector, files, options) {
  await session.send('Page.enable');
  await session.send('Page.setInterceptFileChooserDialog', { enabled: true });
  let chooser;
  try {
    const chooserPromise = session.waitFor('Page.fileChooserOpened', options.timeout);
    chooserPromise.catch(() => {});
    await clickSelector(session, selector);
    chooser = await chooserPromise;
  } finally {
    await session.send('Page.setInterceptFileChooserDialog', { enabled: false });
  }
  if (chooser.backendNodeId !== undefined && chooser.backendNodeId !== null) {
    await session.send('DOM.setFileInputFiles', {
      files,
      backendNodeId: chooser.backendNodeId,
    });
    return { mode: 'chooser-input', selector, files, chooser };
  }
  return await uploadViaFsaShim(session, selector, files, options);
}

async function uploadViaFsaShim(session, selector, files, options) {
  await evaluateValue(session, FSA_SHIM);
  await clickSelector(session, selector);

  const deadline = Date.now() + options.timeout;
  let exists = false;
  while (Date.now() < deadline) {
    const found = await evaluateValue(
      session,
      `!!document.querySelector('[data-file-upload-shim="input"]')`,
    );
    if (found === true) {
      exists = true;
      break;
    }
    await sleep(100);
  }
  if (!exists) {
    const diag = await evaluateValue(
      session,
      `JSON.stringify({ log: (window.__fileUploadShim && window.__fileUploadShim.log) || [], ` +
        `native: String(window.showOpenFilePicker).includes('[native code]') })`,
    );
    throw new CliError(
      `showOpenFilePicker shim was not invoked after clicking ${selector}; diag=${diag}. ` +
        `If the page captured the native function, inject fsa-shim.js via ` +
        `Page.addScriptToEvaluateOnNewDocument and reload, then retry.`,
      'fsa_shim_not_triggered',
    );
  }

  const objectId = await evaluateObjectId(
    session,
    `document.querySelector('[data-file-upload-shim="input"]')`,
  );
  await session.send('DOM.setFileInputFiles', { files, objectId });

  const getDeadline = Date.now() + 2000;
  let log = [];
  while (Date.now() < getDeadline) {
    log = JSON.parse(
      await evaluateValue(
        session,
        `JSON.stringify((window.__fileUploadShim && window.__fileUploadShim.log) || [])`,
      ),
    );
    if (log.some((entry) => String(entry).startsWith('getFile:'))) break;
    await sleep(100);
  }
  if (!options.keep) {
    await evaluateValue(
      session,
      `window.__fileUploadShim && window.__fileUploadShim.restore ? window.__fileUploadShim.restore() : false`,
    );
  }
  return { mode: 'fsa-shim', selector, files, pageLog: log };
}

async function uploadDrop(session, selector, files) {
  const raw = await evaluateValue(session, centerRectExpression(selector));
  const point = JSON.parse(raw ?? 'null');
  if (!point) throw new CliError(`selector not found: ${selector}`, 'selector_not_found');
  await session.send('Input.setInterceptDrags', { enabled: true });
  const data = { items: [], files, dragOperationsMask: 1 };
  try {
    await session.send('Input.dispatchDragEvent', {
      type: 'dragEnter', x: point.x, y: point.y, data,
    });
    await session.send('Input.dispatchDragEvent', {
      type: 'dragOver', x: point.x, y: point.y, data,
    });
    await session.send('Input.dispatchDragEvent', {
      type: 'drop', x: point.x, y: point.y, data,
    });
  } finally {
    await session.send('Input.setInterceptDrags', { enabled: false });
  }
  return { mode: 'drop', selector, point, files };
}

// ---------------------------------------------------------------- targets

function endpointBase(endpoint) {
  return endpoint.replace(/\/+$/, '');
}

async function fetchTargets(endpoint) {
  const response = await fetch(`${endpointBase(endpoint)}/json/list`);
  if (!response.ok) {
    throw new CliError(`GET /json/list failed: HTTP ${response.status}`, 'targets_failed');
  }
  return await response.json();
}

function pickTarget(targets, needle) {
  const pages = targets.filter((target) => target.type === 'page' && target.webSocketDebuggerUrl);
  if (pages.length === 0) throw new CliError('no debuggable page target found', 'no_target');
  if (!needle) return pages[0];
  const target = pages.find(
    (item) => item.id === needle || item.url.includes(needle) || (item.title || '').includes(needle),
  );
  if (!target) throw new CliError(`no page target matches ${needle}`, 'target_not_found');
  return target;
}

async function activateTarget(endpoint, target) {
  const response = await fetch(
    `${endpointBase(endpoint)}/json/activate/${encodeURIComponent(target.id)}`,
  );
  if (!response.ok) {
    throw new CliError(`/json/activate failed: HTTP ${response.status}`, 'activate_failed');
  }
  return true;
}

// ---------------------------------------------------------------- main

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.help) {
    throw new CliError(
      'usage: cdp-upload.mjs (--list | --input <selector> | --click <selector> | --drop <selector>) ' +
        '<file>... [--endpoint url] [--target id|url] [--timeout ms] [--keep]',
      'bad_args',
    );
  }
  const endpoint = flags.endpoint ?? DEFAULT_ENDPOINT;
  const targets = await fetchTargets(endpoint);

  if (flags.list) {
    return {
      endpoint,
      targets: targets
        .filter((target) => target.type === 'page')
        .map((target) => ({ id: target.id, title: target.title, url: target.url })),
    };
  }

  const modes = ['input', 'click', 'drop'].filter((name) => typeof flags[name] === 'string');
  if (modes.length !== 1) {
    throw new CliError('pick exactly one of --input / --click / --drop with a selector', 'bad_args');
  }
  const mode = modes[0];
  const selector = flags[mode];

  if (positional.length === 0) {
    throw new CliError('at least one file path is required', 'bad_args');
  }
  const files = positional.map((item) => {
    const absolute = resolve(item);
    const info = statSync(absolute);
    if (!info.isFile()) throw new CliError(`not a regular file: ${absolute}`, 'bad_file');
    return absolute;
  });

  const target = pickTarget(targets, flags.target);
  const session = await CdpSession.connect(target.webSocketDebuggerUrl);
  const timeout = flags.timeout ? Number(flags.timeout) : 8000;
  if (!Number.isInteger(timeout) || timeout <= 0) {
    throw new CliError('timeout must be a positive integer (ms)', 'bad_args');
  }
  const options = { timeout, keep: flags.keep === true };

  try {
    if (mode !== 'input') await activateTarget(endpoint, target);
    let result;
    if (mode === 'input') result = await uploadInput(session, selector, files);
    else if (mode === 'click') result = await uploadClick(session, selector, files, options);
    else result = await uploadDrop(session, selector, files);
    return {
      ...result,
      target: { id: target.id, title: target.title, url: target.url },
    };
  } finally {
    session.close();
  }
}

try {
  const result = await main();
  process.stdout.write(`${JSON.stringify({ ok: true, result }, null, 2)}\n`);
} catch (error) {
  fail(error.message ?? String(error), error.code ?? 'cli_error');
}
