import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const baseURL = new URL('https://example.org/iris/');
const exampleSite = new URL('../exampleSite/', import.meta.url);

test('example site shares fingerprinted stylesheets and publishes Reveal font dependencies under the base path', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'iris-stylesheets-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const output = join(directory, 'public');
  execFileSync('hugo', ['--environment', 'staging', '--baseURL', baseURL.href, '--destination', output], {
    cwd: exampleSite,
    encoding: 'utf8',
    env: { ...process.env, HUGO_RESOURCEDIR: join(directory, 'resources') },
  });

  function readPublished(url) {
    assert.equal(url.origin, baseURL.origin);
    assert.ok(url.pathname.startsWith(baseURL.pathname), url.href);
    return readFileSync(join(output, url.pathname.slice(baseURL.pathname.length)));
  }

  function stylesheetsOn(page) {
    const html = readFileSync(join(output, page, 'index.html'), 'utf8');
    const head = html.match(/<head>([\s\S]*?)<\/head>/)[1];
    assert.doesNotMatch(head, /<style\b/);
    return [...head.matchAll(/<link rel="?stylesheet"? href="?([^" >]+)"? integrity="?(sha384-[^" >]+)"? crossorigin="?anonymous"?>/g)]
      .map(([, href, integrity]) => {
        const url = new URL(href, new URL(page, baseURL));
        const content = readPublished(url);
        const hash = createHash('sha384').update(content).digest();
        assert.ok(url.pathname.endsWith(`.${hash.toString('hex')}.css`), url.href);
        assert.equal(integrity, `sha384-${hash.toString('base64')}`, url.href);
        return { href: url.href, css: content.toString() };
      });
  }

  const home = stylesheetsOn('');
  assert.equal(home.length, 1);
  assert.match(home[0].href, /\/theme\/css\/iris\./);
  assert.match(home[0].css, /\.navbar-burger\b[\s\S]*\.chroma\b/);
  assert.doesNotMatch(home[0].css, /\.reveal\b/);
  for (const page of ['posts/', 'posts/markdown-syntax/', 'posts/mermaid/', 'posts/math/', 'ja/']) {
    assert.deepEqual(stylesheetsOn(page).map(({ href }) => href), [home[0].href], page);
  }

  const slides = stylesheetsOn('posts/revealjs/');
  assert.equal(slides.length, 2);
  assert.match(slides[0].href, /\/reveal\.js\/dist\/reveal\.min\./);
  assert.match(slides[1].href, /\/reveal\.js\/dist\/theme\/white\.min\./);
  assert.ok(slides.every(({ css }) => !/\.navbar-burger\b|\.chroma\b/.test(css)));
  const [, importPath] = slides[1].css.match(/^@import "\.\/(fonts\/[^"]+)";/);
  const fontURL = new URL(importPath, slides[1].href);
  const fontCSS = readPublished(fontURL).toString();
  const fontFiles = [...fontCSS.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)];
  assert.ok(fontFiles.length > 0);
  for (const [, path] of fontFiles) {
    assert.ok(readPublished(new URL(path, fontURL)).length > 0, path);
  }
});
