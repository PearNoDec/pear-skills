#!/usr/bin/env node
// Fast source hints, not a style guide. Confirm component output in the browser.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const markup = new Set(['.html', '.htm', '.jsx', '.tsx', '.vue', '.svelte', '.astro', '.mdx']);
const styles = new Set(['.css', '.scss', '.sass', '.less']);
const scripts = new Set(['.ts', '.js', '.mjs']);
const skip = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'storybook-static']);
const supported = (path) => {
  const ext = extname(path).toLowerCase();
  return markup.has(ext) || styles.has(ext) || scripts.has(ext);
};

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || skip.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile() && supported(path)) yield path;
  }
}

function scan(path, cjk) {
  const ext = extname(path).toLowerCase();
  const findings = [];
  // Preserve offsets and line numbers. Avoid treating URL slashes as comments.
  const text = readFileSync(path, 'utf8')
    .replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^[ \t]*\/\/[^\n]*/gm,
      match => match.replace(/[^\n]/g, ' '));
  const starts = [0];
  for (const match of text.matchAll(/\n/g)) starts.push(match.index + 1);

  function check(rule, pattern, msg, { level = 'warn', ignore, ref = 'implementation' } = {}) {
    let line = 1;
    for (const match of text.matchAll(pattern)) {
      if (ignore?.(match[0])) continue;
      while (starts[line] <= match.index) line++;
      findings.push({ rule, level, ref: 'references/' + ref + '.md', path, line, msg });
    }
  }

  if (markup.has(ext)) {
    check('viewport-no-zoom', /<meta\b[^>]*\bviewport\b[^>]*(?:user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:\.0+)?)(?=[\s,"';>])/gi,
      'Viewport restricts zoom. Remove the restriction.', { level: 'error' });
    check('img-no-alt', /<img(?=\s|>)(?:"[^"]*"|'[^']*'|\{[^{}]*\}|[^"'{}<>])*>/gi,
      'Check the image description. Use alt="" for decorative images.', {
        level: 'error',
        ignore: tag => /\s(?:[:@]|v-bind:)?alt\s*=|\{\s*(?:\.\.\.|alt\s*\})|\sv-bind\s*=|\s\[alt\]\s*=/i.test(tag),
      });
    check('div-button', /<(?:div|span)\b[^>]*?\s(?:onClick|@click|on:click|v-on:click)\s*=/gi,
      'Check keyboard activation and semantics. Prefer a native control for actions.', { ref: 'interaction' });
    check('placeholder-copy', /\blorem ipsum\b|\[company name\]|\bTODO copy\b/gi,
      'Check whether unfinished content is visible.', { ref: 'art-direction' });
  }
  if (styles.has(ext) || markup.has(ext)) {
    check('outline-none', /\boutline\s*:\s*(?:none|0(?:px)?)\b|\boutline-none\b/gi,
      'Check the replacement focus indicator against each background.');
    check('transition-all', /\btransition\s*:\s*all\b|\btransition-all\b/gi,
      'Check for unintended layout animation or delayed focus feedback.');
    check('word-break-all', /\bword-break\s*:\s*break-all\b|\bbreak-all(?=["'\s])/gi,
      'Inspect long words, mixed scripts and identifiers for broken runs.');
    if (cjk) {
      check('negative-tracking-cjk', /(?<![\w-])letter-spacing\s*:\s*-(?:\d|\.\d)|\btracking-tight(?:er)?\b/gi,
        'Inspect glyph spacing in the actual CJK font.');
    }
  }
  if (!styles.has(ext) && !/\b(?:isComposing|compositionstart|compositionend|229)\b/i.test(text)) {
    check('enter-without-ime-guard', /\.(?:key|code)\s*={2,3}\s*['"]Enter['"]|(?:@|v-on:)key(?:up|down)\.enter\b/g,
      'If this handles text input, verify that accepting an IME candidate does not submit.');
  }
  return findings;
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { cjk: { type: 'boolean' }, json: { type: 'boolean' }, strict: { type: 'boolean' },
      help: { type: 'boolean' }, 'token-files': { type: 'string' } }, // accepted for older invocations
  });
  if (values.help) {
    console.log('node lint-design.mjs [paths...] [--cjk] [--json] [--strict]');
    process.exit(0);
  }
  const paths = new Map();
  for (const input of positionals.length ? positionals : ['.']) {
    const stat = statSync(input);
    if (!stat.isDirectory() && !(stat.isFile() && supported(input))) throw Error('Unsupported path ' + input);
    for (const file of stat.isDirectory() ? walk(input) : [input]) paths.set(resolve(file), file);
  }
  if (!paths.size) throw Error('No supported source files found.');
  const findings = [...paths.values()].flatMap(path => scan(path, values.cjk));
  const counts = { error: 0, warn: 0, info: 0 };
  for (const item of findings) counts[item.level]++;
  if (values.json) console.log(JSON.stringify({ files: paths.size, counts, findings }, null, 2));
  else {
    for (const item of findings) {
      console.log(`${item.path}:${item.line} [${item.level}] ${item.rule}  ${item.msg} (${item.ref})`);
    }
    console.log(`${paths.size} files, ${counts.error} errors, ${counts.warn} warnings. Check the rendered UI separately.`);
  }
  process.exitCode = counts.error || (values.strict && counts.warn) ? 1 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
