import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const baseURL = 'https://example.org/blog/';
const screenshot = 'images/screenshot.jpg';
const logo = 'images/logo.jpg';
const externalImage = 'https://example.com/images/logo.jpg';
const cachedPNG = 'https://example.com/alpha.png?version=1&mode=demo#photo';
const suffix = '?version=1&amp;mode=demo#photo';
const transparentPNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAVQAAAACCAYAAAAHMiTrAAAALElEQVR4nGMUT9nCMApGwSgYBaOAcsA00A4YBajgBQNDxUC7YRSMglFAHgAA2kACkyygrAYAAAAASUVORK5CYII=', 'base64',
);
const gif = Buffer.from('R0lGODlhBAACAIEAABdktP9ktAAAAAAAACH5BAEAAAAALAAAAAAEAAIAAAgIAAEIFBhAYEAAOw==', 'base64');
const inlineImage = `data:image/gif;base64,${gif.toString('base64')}`;

function attr(tag, name) {
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
}

function candidates(tag) {
  return attr(tag, 'srcset').split(', ').map((candidate) => {
    const [src, width] = candidate.split(' ');
    return [src, Number(width.slice(0, -1))];
  });
}

test('Hugo renders responsive WebP, native-format fallbacks and intrinsic dimensions', (t) => {
  const site = mkdtempSync(join(tmpdir(), 'iris-responsive-images-test-'));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  for (const dir of ['assets/images', 'content/bundle', 'content/posts', 'layouts/_default/_markup', 'layouts/partials', 'layouts/shortcodes']) {
    mkdirSync(join(site, dir), { recursive: true });
  }
  for (const file of [
    'layouts/_default/_markup/render-image.html',
    'layouts/_default/_markup/render-link.html',
    'layouts/partials/eyecatch.html',
    'layouts/partials/responsive-image.html',
    'layouts/shortcodes/circle.html',
  ]) {
    copyFileSync(new URL(file, root), join(site, file));
  }
  for (const file of [screenshot, logo]) {
    copyFileSync(new URL(`exampleSite/assets/${file}`, root), join(site, 'assets', file));
  }
  copyFileSync(new URL(`exampleSite/assets/${logo}`, root), join(site, 'content/bundle/photo.jpg'));
  const cacheKey = createHash('sha256').update(cachedPNG).digest('hex');
  writeFileSync(join(site, `assets/images/${cacheKey}.png`), transparentPNG);
  writeFileSync(join(site, 'assets/images/animation.gif'), gif);
  writeFileSync(join(site, 'assets/images/vector.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0H1V1Z"/></svg>');
  writeFileSync(join(site, 'hugo.toml'),
    `baseURL = "${baseURL}"\ndisableKinds = ["taxonomy", "term", "RSS", "sitemap"]\n`);
  writeFileSync(join(site, 'layouts/index.html'), '{{ .Content }}');
  writeFileSync(join(site, 'layouts/_default/single.html'),
    '{{ partial "eyecatch" (dict "page" . "layout" "article" "priority" true) }}{{ .Content }}');
  writeFileSync(join(site, 'layouts/_default/list.html'),
    '{{ range .Pages }}<a href="{{ .RelPermalink }}">{{ partial "eyecatch" (dict "page" . "layout" "card") }}</a>'
    + '{{ partial "eyecatch" (dict "page" . "layout" "recommendation") }}{{ end }}');
  writeFileSync(join(site, 'content/_index.md'),
    `---\ntitle: Home\n---\n{{< circle src="${screenshot}" alt="Homepage logo" priority="high" >}}\n`);
  writeFileSync(join(site, 'content/posts/local.md'), `---
title: Image test
description: Eyecatch alt
eyecatch: "${screenshot}"
---

[![Markdown alt](./${screenshot}?version=1&mode=demo#photo "Image title")](/more/)

{{< circle src="${logo}" alt="Circle alt" >}}

{{< circle src="${screenshot}" alt="Article circle" priority="high" >}}

![Transparent fallback](${cachedPNG})

![Animated fallback](images/animation.gif)

![Vector fallback](images/vector.svg)
`);
  writeFileSync(join(site, 'content/external.md'), `---
title: External test
description: External eyecatch
eyecatch: "${externalImage}"
---

![External Markdown](//example.com/images/logo.jpg)
![Unsafe scheme](javascript:alert%281%29)
![Inline image](${inlineImage})

{{< circle src="${externalImage}" alt="External circle" priority="high" >}}
`);
  writeFileSync(join(site, 'content/bundle/index.md'), '---\ntitle: Bundle\n---\n\n![Bundle image](photo.jpg)\n');
  execFileSync('hugo', ['--source', site], { encoding: 'utf8' });

  function output(path) {
    return readFileSync(join(site, 'public', path, 'index.html'), 'utf8');
  }

  function resource(src) {
    const url = new URL(src, baseURL);
    assert.ok(url.pathname.startsWith('/blog/'), src);
    return readFileSync(join(site, 'public', url.pathname.slice('/blog/'.length)));
  }

  function checkPicture(picture, dimensions, widths, expectedSizes, options = {}) {
    const source = picture.match(/<source\b[^>]*>/)[0];
    const img = picture.match(/<img\b[^>]*>/)[0];
    assert.equal(attr(source, 'type'), 'image/webp');
    assert.equal(attr(source, 'media'), undefined);
    assert.deepEqual(candidates(source).map(([, width]) => width), widths);
    assert.deepEqual(candidates(img).map(([, width]) => width), widths);
    assert.deepEqual([Number(attr(img, 'width')), Number(attr(img, 'height'))], dimensions);
    assert.equal(attr(source, 'sizes'), expectedSizes);
    assert.equal(attr(img, 'sizes'), expectedSizes);
    assert.equal(attr(img, 'decoding'), 'async');
    assert.equal(attr(img, 'loading'), options.priority ? 'eager' : 'lazy');
    assert.equal(attr(img, 'fetchpriority'), options.priority ? 'high' : undefined);
    assert.ok(candidates(img).some(([src]) => attr(img, 'src') === src));
    for (const [src] of candidates(source)) {
      assert.ok(src.endsWith(options.suffix ?? ''));
      const file = resource(src);
      assert.equal(file.toString('ascii', 0, 4), 'RIFF');
      assert.equal(file.toString('ascii', 8, 12), 'WEBP');
    }
    for (const [src, width] of candidates(img)) {
      assert.ok(src.endsWith(options.suffix ?? ''));
      const file = resource(src);
      if (options.png) {
        assert.equal(file.toString('ascii', 1, 4), 'PNG');
        assert.equal(file.readUInt32BE(16), width);
        assert.ok([4, 6].includes(file[25]) || file.includes('tRNS'));
        if (width === dimensions[0]) {
          assert.deepEqual(file, transparentPNG);
        }
      } else {
        assert.equal(file.readUInt16BE(0), 0xffd8);
      }
    }
    return img;
  }

  const local = output('posts/local');
  const pictures = [...local.matchAll(/<picture>([\s\S]*?)<\/picture>/g)].map(([, picture]) => picture);
  assert.equal(pictures.length, 5);
  const articleSizes = '(min-width: 769px) min(1344px, calc(66.6667vw - 3.5rem)), calc(100vw - 3rem)';
  const articleWidths = [320, 360, 480, 640, 768, 960, 1200, 1440, 1500];
  assert.equal(attr(checkPicture(pictures[0], [1500, 1000], articleWidths, articleSizes, { priority: true }), 'alt'), 'Eyecatch alt');
  assert.equal(attr(checkPicture(pictures[1], [1500, 1000], articleWidths, `auto, ${articleSizes}`, { suffix }), 'alt'), 'Markdown alt');
  assert.equal(attr(checkPicture(pictures[2], [360, 360], [180, 360], '180px'), 'class'), 'is-rounded');
  assert.equal(attr(checkPicture(pictures[3], [1500, 1000], [180, 360, 540], '180px'), 'alt'), 'Article circle');
  checkPicture(pictures[4], [340, 2], [320, 340], `auto, ${articleSizes}`, { png: true, suffix });
  assert.match(local, /<a\s+href="\/more\/"[^>]*>\s*<figure/);
  assert.match(local, /<figcaption[^>]*>Markdown alt<\/figcaption>/);

  const animation = local.match(/<img\b[^>]*alt="Animated fallback"[^>]*>/)[0];
  assert.equal(attr(animation, 'srcset'), undefined);
  assert.deepEqual([attr(animation, 'width'), attr(animation, 'height')], ['4', '2']);
  assert.deepEqual(resource(attr(animation, 'src')), gif);
  const vector = local.match(/<img\b[^>]*alt="Vector fallback"[^>]*>/)[0];
  assert.equal(attr(vector, 'src'), '/blog/images/vector.svg');
  assert.equal(attr(vector, 'width'), undefined);

  const homePicture = output('').match(/<picture>([\s\S]*?)<\/picture>/)[1];
  checkPicture(homePicture, [1500, 1000], [180, 360, 540], '180px', { priority: true });

  const list = output('posts');
  const [card, recommendation] = [...list.matchAll(/<picture>([\s\S]*?)<\/picture>/g)].map(([, picture]) => picture);
  const cardWidths = [240, 320, 360, 480, 640, 800, 960, 1200, 1440, 1500];
  assert.match(list, /<a href="\/blog\/posts\/local\/">\s*<figure/);
  checkPicture(card, [1500, 1000], cardWidths,
    'auto, (min-width: 769px) min(1344px, calc(33.3333vw - 1rem)), 100vw');
  checkPicture(recommendation, [1500, 1000], cardWidths,
    'auto, (min-width: 769px) min(1344px, calc(33.3333vw - 2.5rem)), calc(100vw - 3rem)');

  const bundle = output('bundle');
  const bundlePicture = bundle.match(/<picture>([\s\S]*?)<\/picture>/)[1];
  assert.equal(attr(checkPicture(bundlePicture, [360, 360], [320, 360], `auto, ${articleSizes}`), 'src'),
    '/blog/bundle/photo.jpg');

  const external = output('external');
  assert.doesNotMatch(external, /<picture>|\bfetchpriority=|\bwidth=/);
  const externalImages = external.match(/<img\b[^>]*>/g);
  assert.deepEqual(externalImages.map((img) => attr(img, 'src')), [
    externalImage, '//example.com/images/logo.jpg', '#ZgotmplZ', inlineImage, externalImage,
  ]);
  assert.deepEqual(externalImages.map((img) => attr(img, 'alt')), [
    'External eyecatch', 'External Markdown', 'Unsafe scheme', 'Inline image', 'External circle',
  ]);
  assert.ok(externalImages.every((img) => attr(img, 'loading') === 'lazy'));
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
    `baseURL = "https://example.org/"\ndisableKinds = ["home", "taxonomy", "term", "RSS", "sitemap"]\n`);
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
