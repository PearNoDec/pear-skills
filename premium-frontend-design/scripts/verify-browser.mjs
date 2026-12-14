#!/usr/bin/env node
// Run from the target project. Only inspect URLs safe to load in a fresh browser.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const local = createRequire(resolve('package.json'));
const bundled = createRequire(import.meta.url);
function dependency(id) {
  try { return local.resolve(id); }
  catch { return bundled.resolve(id); }
}

const usage = `node verify-browser.mjs <url> [--out=dir] [--channel=chrome] [--widths=390,1280]
  [--themes=light,dark] [--theme-attr=class|data-theme] [--reduced-motion]
  [--tabs=20] [--wait=400] [--no-full-page] [--axe] [--compare=before/report.json]`;

function options() {
  const string = { type: 'string' };
  const bool = { type: 'boolean' };
  const { values: args, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      widths: string, themes: string, 'theme-attr': string, channel: string,
      tabs: string, wait: string, out: string, compare: string,
      'no-full-page': bool, 'reduced-motion': bool, axe: bool, help: bool,
    },
  });
  if (args.help) { console.log(usage); process.exit(0); }
  if (positionals.length !== 1) throw Error(usage);
  const url = new URL(positionals[0]);
  if (!['http:', 'https:', 'file:'].includes(url.protocol)) throw Error('Expected HTTP(S) or file URL.');
  const widths = [...new Set((args.widths ?? '375,768,1440,1920').split(',').map(Number))];
  const themes = [...new Set((args.themes ?? 'default').split(',').map(s => s.trim()))];
  const attr = args['theme-attr'];
  const tabs = Number(args.tabs ?? 20);
  const wait = Number(args.wait ?? 400);
  if (!widths.every(w => Number.isInteger(w) && w > 0 && w <= 10000)) throw Error('Invalid widths.');
  if (!themes.every(t => /^(default|light|dark)$/.test(t))) throw Error('Expected default, light or dark.');
  if (attr && !/^(?:class|data-[\w-]+)$/.test(attr)) throw Error('Expected class or data-* attribute.');
  if (![tabs, wait].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error('Invalid tabs or wait.');
  const out = resolve(args.out ?? 'verify-out');
  let before;
  if (args.compare) {
    if (resolve(args.compare) === join(out, 'report.json')) throw Error('Use a separate --out for the new report.');
    before = JSON.parse(readFileSync(args.compare, 'utf8')).views;
    for (const width of widths) for (const theme of themes) {
      if (!before?.find(v => v.width === width && v.theme === theme)?.inventory) {
        throw Error(`Baseline has no inventory for ${theme} at ${width}px. Capture matching views first.`);
      }
    }
  }
  return { args, url: url.href, out, before, widths, themes, attr, tabs, wait };
}

// Runs in the page. Store destinations and field names, never field values.
function inspect() {
  const all = selector => [...document.querySelectorAll(selector)];
  const root = document.documentElement;
  const vw = root.clientWidth;
  const overflow = { vw, scrollWidth: root.scrollWidth, bad: [] };
  // Children of deliberate scroll regions may extend past the viewport.
  if (root.scrollWidth > vw + 1) {
    for (const el of all('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width && (r.right > vw + 1 || r.left < -1)) {
        overflow.bad.push({ tag: el.localName, id: el.id, left: Math.round(r.left), right: Math.round(r.right) });
        if (overflow.bad.length === 10) break;
      }
    }
  }
  const headings = all('h1,h2,h3,h4,h5,h6').map(h => Number(h.tagName[1]));
  const viewport = document.querySelector('meta[name=viewport]')?.content || '';
  const controls = all('input:not([type=hidden]), select, textarea, button').filter(el => el.getClientRects().length);
  const unlabeledControls = controls.filter(el => {
    if (el.getAttribute('aria-label')?.trim() || el.title || el.labels?.length) return false;
    if (el.getAttribute('aria-labelledby')?.split(/\s+/).some(id => document.getElementById(id)?.textContent.trim())) return false;
    if (el.localName === 'button') return !el.innerText.trim() && !el.querySelector('img[alt]:not([alt=""]),svg title');
    if (el.localName === 'input' && ['button', 'reset', 'submit'].includes(el.type)) return false;
    return !(el.type === 'image' && el.alt);
  }).map(el => el.localName + (el.id ? '#' + el.id : el.name ? '[name=' + el.name + ']' : ''));
  const formKey = f => f ? f.method + ' ' + (f.getAttribute('action') || '(current page)') : '(outside form)';
  const unique = values => [...new Set(values)].sort();
  const inventory = {
    links: unique(all('a[href],area[href]').map(el => el.getAttribute('href'))),
    forms: unique(all('form').map(formKey)),
    fields: unique(all('input[name],button[name],textarea[name],select[name]').map(el => formKey(el.form) + ' / ' + el.name)),
  };
  return {
    overflow, inventory,
    document: {
      title: document.title, lang: root.lang, h1Count: all('h1').length, main: all('main,[role=main]').length,
      headingSkips: headings.filter((level, i) => i && level > headings[i - 1] + 1),
      imgsNoAlt: all('img:not([alt])').map(el => el.id || el.getAttribute('src')?.slice(0, 100) || 'img'),
      unlabeledControls,
      viewportBlocksZoom: /(?:user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0+)?)(?=$|[\s,;])/i.test(viewport),
    },
  };
}

function observeLoad() {
  const stats = { lcp: null, cls: null };
  window.__pfdLoad = stats;
  if (typeof PerformanceObserver === 'undefined') return;
  if (PerformanceObserver.supportedEntryTypes.includes('largest-contentful-paint')) {
    new PerformanceObserver(list => {
      for (const item of list.getEntries()) stats.lcp = Math.round(item.startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  }
  if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
    stats.cls = 0;
    let start, last, score;
    new PerformanceObserver(list => {
      for (const item of list.getEntries()) {
        if (item.hadRecentInput) continue;
        if (last == null || item.startTime - last >= 1000 || item.startTime - start >= 5000) {
          score = 0;
          start = item.startTime;
        }
        last = item.startTime;
        score += item.value;
        stats.cls = Math.max(stats.cls, Number(score.toFixed(4)));
      }
    }).observe({ type: 'layout-shift', buffered: true });
  }
}

async function focusWalk(page, limit) {
  const stops = [];
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const r = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      return {
        label: el.id || el.getAttribute('aria-label') || el.innerText?.trim().slice(0, 45) || el.localName,
        offscreen: !r.width || !r.height || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight,
        ring: (css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) > 0) || css.boxShadow !== 'none',
      };
    });
    if (!stop) break;
    stops.push(stop);
  }
  return stops;
}

function removed(before, current) {
  const missing = {};
  for (const key of Object.keys(current)) {
    const now = new Set(current[key]);
    missing[key] = before[key].filter(value => !now.has(value));
  }
  return missing;
}

async function capture(browser, config, width, theme) {
  const { args, url, out, before, attr, tabs, wait } = config;
  const height = width < 768 ? 812 : 900;
  const context = await browser.newContext({
    viewport: { width, height },
    ...(theme === 'default' ? {} : { colorScheme: theme }),
    reducedMotion: args['reduced-motion'] ? 'reduce' : 'no-preference',
  });
  const page = await context.newPage();
  const view = { width, height, theme, screenshot: `${theme}-${width}.png`, errors: [], notes: [] };
  const { errors, notes } = view;
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text().slice(0, 250));
    if (message.type() === 'warning') notes.push(message.text().slice(0, 250));
  });
  page.on('pageerror', err => errors.push(err.message));
  page.on('response', r => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url().slice(0, 200)}`); });
  page.on('requestfailed', r => notes.push(`${r.failure()?.errorText} ${r.url().slice(0, 200)}`));
  try {
    await page.addInitScript(observeLoad);
    await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    if (attr && theme !== 'default') {
      await page.evaluate(([key, value]) => {
        const root = document.documentElement;
        if (key !== 'class') root.setAttribute(key, value);
        else {
          root.classList.remove('light', 'dark');
          root.classList.add(value);
        }
      }, [attr, theme]);
    }
    await page.waitForTimeout(wait);
    await page.screenshot({ path: join(out, view.screenshot), fullPage: !args['no-full-page'] });
    view.finalUrl = page.url();
    Object.assign(view, await page.evaluate(inspect));
    view.vitals = await page.evaluate(() => window.__pfdLoad);
    if (before) {
      const prior = before.find(v => v.width === width && v.theme === theme);
      view.missing = removed(prior.inventory, view.inventory);
      for (const [kind, values] of Object.entries(view.missing)) {
        for (const value of values) notes.push(`Missing ${kind} entry (${value})`);
      }
    }
    if (args.axe) {
      try {
        await page.addScriptTag({ path: dependency('axe-core/axe.min.js') });
        view.axe = await page.evaluate(async () => {
          const result = await window.axe.run(document, { resultTypes: ['violations'] });
          return result.violations.map(v => ({
            id: v.id, help: v.help, impact: v.impact, count: v.nodes.length,
            targets: v.nodes.slice(0, 3).map(n => n.target),
          }));
        });
        for (const item of view.axe) errors.push(`axe ${item.id} (${item.count}) ${item.help}`);
      } catch (error) {
        view.axe = { skipped: error.message.split('\n')[0] };
        errors.push('axe not run. ' + view.axe.skipped);
      }
    }
    view.focusWalk = await focusWalk(page, tabs);
    const d = view.document;
    if (view.overflow.scrollWidth > view.overflow.vw + 1) errors.push(`Document overflow ${view.overflow.scrollWidth}px > ${view.overflow.vw}px`);
    if (d.viewportBlocksZoom) errors.push('Viewport restricts zoom.');
    if (d.imgsNoAlt.length) errors.push(`Images missing alt (${d.imgsNoAlt.length})`);
    if (d.unlabeledControls.length) notes.push('Check accessible names for ' + d.unlabeledControls.join(', '));
    if (!d.lang) notes.push('Check document language.');
    if (d.h1Count !== 1 || d.headingSkips.length || d.main !== 1) notes.push('Review heading levels and landmarks.');
    for (const stop of view.focusWalk) {
      if (stop.offscreen) notes.push('Check offscreen focus on ' + stop.label);
      else if (!stop.ring) notes.push('Check focus contrast on ' + stop.label + ' (no outline or shadow detected)');
    }
    if (view.vitals?.lcp > 2500 || view.vitals?.cls > 0.1) notes.push('Investigate loading performance under repeatable conditions.');
    return view;
  } finally {
    await context.close();
  }
}

async function run() {
  const config = options();
  const { args, url, out, widths, themes } = config;
  const { chromium } = bundled(dependency('playwright'));
  mkdirSync(out, { recursive: true });
  const report = { url, startedAt: new Date().toISOString(), options: args, views: [] };
  const browser = await chromium.launch({ channel: args.channel });
  try {
    for (const theme of themes) for (const width of widths) {
      report.views.push(await capture(browser, config, width, theme));
    }
  } finally {
    await browser.close();
  }
  const lines = ['# Browser samples', '', url, '', 'Inspect the screenshots and try the actual workflow. Notes require review.'];
  for (const v of report.views) {
    lines.push('', `## [${v.width} × ${v.height} (${v.theme})](${v.screenshot})`, '',
      `Page loaded at ${v.finalUrl}`, '',
      `Sampled ${v.focusWalk.length} tab stops. LCP ${v.vitals?.lcp ?? 'n/a'} ms. CLS ${v.vitals?.cls ?? 'n/a'}.`, '');
    for (const error of new Set(v.errors)) lines.push('- **Error** ' + error);
    for (const note of new Set(v.notes)) lines.push('- Review ' + note);
    if (Array.isArray(v.axe)) lines.push(`- axe found ${v.axe.length} violation types.`);
    if (v.missing) lines.push(`- ${Object.values(v.missing).flat().length} baseline entries missing.`);
    if (!v.errors.length && !v.notes.length) lines.push('No automated findings in this sample.');
  }
  lines.push('', 'These samples do not test event handlers, form submissions, alternate data states, assistive technology or visual quality.', '');
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(out, 'report.md'), lines.join('\n'));
  const errors = report.views.flatMap(v => v.errors).length;
  const notes = report.views.flatMap(v => v.notes).length;
  console.log(`${report.views.length} views, ${errors} errors, ${notes} notes. See ${join(out, 'report.md')}`);
  process.exitCode = errors ? 1 : 0;
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
