import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = fileURLToPath(new URL('../premium-frontend-design/scripts/', import.meta.url));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pfd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    write(name, text) {
      const file = join(dir, name);
      writeFileSync(file, text);
      return file;
    },
    run(name, args, expected = 0) {
      const result = spawnSync(process.execPath, [join(scripts, name), ...args], { encoding: 'utf8' });
      assert.equal(result.status, expected, result.stderr + result.stdout);
      return result.stdout;
    },
    view(out) {
      return JSON.parse(readFileSync(join(dir, out, 'report.json'), 'utf8')).views[0];
    },
    dir,
  };
}

test('brand choices and valid dynamic images are not defects', t => {
  const f = fixture(t);
  const css = f.write('page.css', '.brand { color: #431ca3; z-index: 20; text-transform: uppercase; }');
  const ui = f.write('page.tsx', '/* <img> */\n<img src={src} alt={name} />\n<img {...props} />');
  const result = JSON.parse(f.run('lint-design.mjs', [css, ui, '--json', '--strict']));
  assert.equal(result.files, 2);
  assert.deepEqual(result.findings, []);
});

test('missing alternatives, zoom restrictions and IME risks have source positions', t => {
  const f = fixture(t);
  const file = f.write('sample.vue', [
    '<!-- <img> -->', '<img', '  src="a.png">', '<meta name="viewport" content="maximum-scale=1">',
    '<input @keydown.enter="search">', '<style>p {', 'letter-spacing: -.05em;', '}</style>',
  ].join('\n'));
  const { findings } = JSON.parse(f.run('lint-design.mjs', [file, '--json', '--cjk'], 1));
  assert.deepEqual(Object.fromEntries(findings.map(hit => [hit.rule, hit.line])), {
    'img-no-alt': 2, 'viewport-no-zoom': 4, 'enter-without-ime-guard': 5, 'negative-tracking-cjk': 7,
  });
  const input = f.write('search.js', 'if(event.key === "Enter") search()');
  f.run('lint-design.mjs', [input]);
  f.run('lint-design.mjs', [input, '--strict'], 1);
  f.run('lint-design.mjs', [join(f.dir, 'absent')], 2);
});

// Opt in with PFD_BROWSER=chromium (Playwright's bundled browser) or PFD_BROWSER=chrome.
test('sample overflow and compare redesigns without prescribing a theme', { skip: !process.env.PFD_BROWSER }, t => {
  const f = fixture(t);
  const page = body => f.write('view.html', '<!doctype html><html lang="en"><title>test</title><main><h1>Test</h1>' + body + '</main></html>');
  const file = page('<div style="overflow:auto"><div style="width:900px">wide</div></div>' +
    '<a href="/detail">Detail</a><form method="post" action="/save"><input name="note" aria-label="Note"></form>');
  const args = [pathToFileURL(file).href, '--widths=390', '--wait=30'];
  if (process.env.PFD_BROWSER !== 'chromium') args.push('--channel=' + process.env.PFD_BROWSER);
  const before = join(f.dir, 'before');
  const after = join(f.dir, 'after');
  f.run('verify-browser.mjs', [...args, '--out=' + before]);
  assert.equal(f.view('before').theme, 'default');
  assert.equal(f.view('before').overflow.vw, f.view('before').overflow.scrollWidth);
  page('<div style="width:900px">wide</div>');
  const compare = '--compare=' + join(before, 'report.json');
  f.run('verify-browser.mjs', [...args, '--out=' + after, compare], 1);
  const view = f.view('after');
  assert.ok(view.overflow.scrollWidth > view.overflow.vw);
  assert.deepEqual(view.missing, { links: ['/detail'], forms: ['post /save'], fields: ['post /save / note'] });
  f.run('verify-browser.mjs', [...args, '--out=' + before, compare], 2);
});
