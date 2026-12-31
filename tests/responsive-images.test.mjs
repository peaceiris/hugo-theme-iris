import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const baseURL = 'https://example.org/';
const localImage = 'images/logo.jpg';
const externalImage = 'https://example.com/photo.jpg';
const sourcePattern = /<source type="([^"]+)"(?: media="([^"]+)")? srcset="([^"]+) (\d+)w">/g;
const expectedSources = [
  ['image/webp', '(max-width: 480px)', '480'],
  ['image/webp', '(max-width: 768px)', '768'],
  ['image/webp', undefined, '1024'],
  ['image/jpeg', '(max-width: 480px)', '480'],
  ['image/jpeg', '(max-width: 768px)', '768'],
  ['image/jpeg', '(max-width: 1024px)', '1024'],
];

test('Markdown, eyecatch and circle render responsive WebP with JPEG fallbacks', async (t) => {
  const site = mkdtempSync(join(tmpdir(), 'iris-responsive-images-test-'));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  for (const dir of ['assets/images', 'content', 'layouts/_default/_markup', 'layouts/partials', 'layouts/shortcodes']) {
    mkdirSync(join(site, dir), { recursive: true });
  }
  for (const file of ['layouts/_default/_markup/render-image.html', 'layouts/partials/eyecatch.html', 'layouts/shortcodes/circle.html']) {
    copyFileSync(new URL(file, root), join(site, file));
  }
  copyFileSync(new URL(`exampleSite/assets/${localImage}`, root), join(site, 'assets', localImage));
  writeFileSync(join(site, 'hugo.toml'),
    `baseURL = "${baseURL}"\ndisableKinds = ["home", "taxonomy", "term", "RSS", "sitemap"]\n`);
  writeFileSync(join(site, 'layouts/_default/single.html'), '{{ partial "eyecatch" . }}{{ .Content }}');
  for (const [name, src, suffix] of [['local', localImage, '?version=1#photo'], ['external', externalImage, '']]) {
    writeFileSync(join(site, `content/${name}.md`), `---
title: Image test
description: Eyecatch alt
eyecatch: ${src}
---

![Markdown alt](${src}${suffix})

{{< circle src="${src}" alt="Circle alt" >}}
`);
  }
  execFileSync('hugo', ['--source', site], { encoding: 'utf8' });

  const local = readFileSync(join(site, 'public/local/index.html'), 'utf8');
  const pictures = [...local.matchAll(/<picture>([\s\S]*?)<\/picture>/g)].map(([, picture]) => picture);
  const images = [
    ['Eyecatch alt', ''],
    ['Markdown alt', '?version=1#photo'],
    ['Circle alt', ''],
  ];
  assert.equal(pictures.length, images.length);
  for (const [index, [alt, suffix]] of images.entries()) {
    await t.test(alt, () => {
      const picture = pictures[index];
      const sources = [...picture.matchAll(sourcePattern)];
      assert.deepEqual(sources.map(([, type, media, , width]) => [type, media, width]), expectedSources);
      for (const [, type, , src] of sources) {
        const url = new URL(src, baseURL);
        assert.equal(url.search + url.hash, suffix);
        const file = readFileSync(join(site, 'public', url.pathname));
        if (type === 'image/webp') {
          assert.equal(file.toString('ascii', 0, 4), 'RIFF');
          assert.equal(file.toString('ascii', 8, 12), 'WEBP');
        } else {
          assert.equal(file.readUInt16BE(0), 0xffd8);
        }
      }
      const fallback = picture.match(/<img\b[^>]*>/)[0];
      assert.ok(fallback.includes(`src="${sources.at(-1)[3]}"`));
      assert.ok(fallback.includes(`alt="${alt}"`));
      assert.ok(fallback.includes('decoding="async"'));
      assert.ok(fallback.includes('loading="lazy"'));
    });
  }
  assert.match(local, /<figcaption[^>]*>Markdown alt<\/figcaption>/);
  assert.match(pictures[2], /<img\s+class="is-rounded"/);

  const external = readFileSync(join(site, 'public/external/index.html'), 'utf8');
  assert.doesNotMatch(external, /<picture>/);
  const externalImages = [...external.matchAll(/<img\b[^>]*>/g)];
  assert.equal(externalImages.length, images.length);
  for (const [index, [alt]] of images.entries()) {
    const [img] = externalImages[index];
    assert.ok(img.includes(`src="${externalImage}"`));
    assert.ok(img.includes(`alt="${alt}"`));
  }
});

test('sponsor avatars render density candidates and fall back for legacy data', (t) => {
  const site = mkdtempSync(join(tmpdir(), 'iris-sponsor-avatars-test-'));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  for (const dir of ['content', 'data/github', 'layouts/_default', 'layouts/shortcodes']) {
    mkdirSync(join(site, dir), { recursive: true });
  }
  const shortcode = 'layouts/shortcodes/github-sponsors-list.html';
  copyFileSync(new URL(shortcode, root), join(site, shortcode));
  writeFileSync(join(site, 'hugo.toml'),
    `baseURL = "${baseURL}"\ndisableKinds = ["home", "taxonomy", "term", "RSS", "sitemap"]\n`);
  writeFileSync(join(site, 'layouts/_default/single.html'), '{{ .Content }}');
  writeFileSync(join(site, 'content/sponsors.md'),
    '---\ntitle: Sponsors\n---\n{{< github-sponsors-list id="fixture" >}}\n');
  const avatar = 'https://avatars.githubusercontent.com/u/123';
  const nodes = [
    { sponsor: { login: 'resized', avatar1x: `${avatar}?s=64&v=4`, avatar2x: `${avatar}?s=128&v=4` } },
    { sponsor: { login: 'legacy' } },
    { sponsor: null },
  ];
  writeFileSync(join(site, 'data/github/fixture.json'), JSON.stringify({
    data: { user: { sponsorshipsAsMaintainer: { nodes } } },
  }));
  execFileSync('hugo', ['--source', site], { encoding: 'utf8' });

  const html = readFileSync(join(site, 'public/sponsors/index.html'), 'utf8');
  const images = html.match(/<img\b[^>]*>/g) ?? [];
  assert.equal(images.length, 2);
  assert.ok(images[0].includes(`src="${avatar}?s=64&amp;v=4"`));
  assert.ok(images[0].includes(`srcset="${avatar}?s=64&amp;v=4 1x, ${avatar}?s=128&amp;v=4 2x"`));
  assert.ok(images[1].includes('src="https://github.com/legacy.png"'));
  assert.doesNotMatch(images[1], /\bsrcset=/);
  for (const [index, login] of ['resized', 'legacy'].entries()) {
    assert.ok(html.includes(`href="https://github.com/${login}"`));
    assert.ok(images[index].includes(`alt="${login} | GitHub"`));
    assert.ok(images[index].includes('width="64"'));
    assert.ok(images[index].includes('height="64"'));
    assert.ok(images[index].includes('decoding="async"'));
    assert.ok(images[index].includes('loading="lazy"'));
  }
});
