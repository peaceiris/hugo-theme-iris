import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const baseURL = new URL('https://example.org/iris/');
const exampleSite = new URL('../exampleSite/', import.meta.url);

function stylesheetLinks(head) {
  const links = [...head.matchAll(/<link\s+((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi)];
  return links.map(([, source]) => {
    const attributes = [...source.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)];
    return Object.fromEntries(attributes.map(([, name, doubleQuoted, singleQuoted, unquoted]) =>
      [name.toLowerCase(), doubleQuoted ?? singleQuoted ?? unquoted ?? '']));
  }).filter(({ rel }) => rel?.toLowerCase().split(/\s+/).includes('stylesheet'));
}

test('stylesheet link extraction includes links missing integrity and crossorigin', () => {
  const head = `
    <link rel=stylesheet href=/iris.css integrity=sha384-example crossorigin=anonymous>
    <link rel="stylesheet" href="/theme.css">
    <link rel=icon href=/favicon.ico>
  `;
  assert.deepEqual(stylesheetLinks(head).map(({ href }) => href), ['/iris.css', '/theme.css']);
});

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

  function stylesheetsOn(page, expectedCount) {
    const html = readFileSync(join(output, page, 'index.html'), 'utf8');
    const head = html.match(/<head>([\s\S]*?)<\/head>/)[1];
    assert.doesNotMatch(head, /<style\b/);
    const links = stylesheetLinks(head);
    assert.equal(links.length, expectedCount, page || '/');
    return links.map(({ href, integrity, crossorigin }) => {
      assert.ok(href, page || '/');
      const url = new URL(href, new URL(page, baseURL));
      assert.equal(crossorigin, 'anonymous', url.href);
      const content = readPublished(url);
      const hash = createHash('sha384').update(content).digest();
      assert.ok(url.pathname.endsWith(`.${hash.toString('hex')}.css`), url.href);
      assert.equal(integrity, `sha384-${hash.toString('base64')}`, url.href);
      return { href: url.href, css: content.toString() };
    });
  }

  const home = stylesheetsOn('', 1);
  assert.match(home[0].href, /\/theme\/css\/iris\./);
  assert.match(home[0].css, /\.navbar-burger\b[\s\S]*\.chroma\b/);
  assert.doesNotMatch(home[0].css, /\.reveal\b/);
  for (const page of ['posts/', 'posts/markdown-syntax/', 'posts/mermaid/', 'posts/math/', 'ja/']) {
    assert.deepEqual(stylesheetsOn(page, 1).map(({ href }) => href), [home[0].href], page);
  }

  const slides = stylesheetsOn('posts/revealjs/', 2);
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
