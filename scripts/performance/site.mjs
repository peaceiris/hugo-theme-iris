import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const repo = fileURLToPath(new URL('../../', import.meta.url));

export const pages = {
  home: '/',
  list: '/posts/',
  markdown: '/posts/markdown-syntax/',
  mermaid: '/posts/mermaid/',
  math: '/posts/math/',
  slides: '/posts/revealjs/',
};

const mediaTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export function command(program, args, options) {
  const result = spawnSync(program, args, { cwd: repo, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${program} exited with ${result.status}: ${result.stderr || result.signal}`);
  }
  return result.stdout?.trim();
}

export async function serveSite(buildDirectory) {
  const destination = join(buildDirectory, 'public');
  // Bind before building so Hugo emits the exact loopback origin in absolute URLs.
  const assets = new Map();
  const server = createServer((request, response) => {
    // This listener also acts as a rejecting proxy for any other origin.
    if (!request.url.startsWith('/')) {
      request.socket.destroy();
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }
    const asset = assets.get(pathname);
    if (!asset) {
      response.writeHead(404).end();
      return;
    }

    const useGzip = asset.gzip && request.headers['accept-encoding']?.includes('gzip');
    const body = useGzip ? asset.gzip : asset.bytes;
    response.setHeader('Content-Type', asset.type);
    response.setHeader('Content-Length', body.length);
    response.setHeader('Cache-Control', asset.html ? 'no-store' : 'public, max-age=3600');
    if (asset.gzip) response.setHeader('Vary', 'Accept-Encoding');
    if (useGzip) response.setHeader('Content-Encoding', 'gzip');
    response.end(request.method === 'HEAD' ? undefined : body);
  });
  server.on('connect', (_request, socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  try {
    command('hugo', [
      '--environment', 'production', '--baseURL', origin + '/',
      '--destination', destination, '--cacheDir', join(buildDirectory, 'cache'), '--printPathWarnings',
    ], {
      cwd: join(repo, 'exampleSite'),
      stdio: 'inherit',
      env: {
        ...process.env,
        HUGO_SECURITY_HTTP_URLS: '^$',
        HUGO_PARAMS_ENABLERANDOMRECOMMENDEDPOSTS: 'false',
        HUGO_RESOURCEDIR: join(buildDirectory, 'resources'),
      },
    });

    // Read and compress files before timing any navigation.
    for (const file of await readdir(destination, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const path = join(file.parentPath, file.name);
      const pathname = path.slice(destination.length);
      const type = mediaTypes[extname(path)] ?? 'application/octet-stream';
      const bytes = await readFile(path);
      const html = type.startsWith('text/html');
      const gzip = /^(text\/|application\/(json|xml)|image\/svg\+xml)/.test(type) && bytes.length > 0
        ? gzipSync(bytes) : undefined;
      const asset = { bytes, type, html, gzip };
      assets.set(pathname, asset);
      if (file.name === 'index.html') assets.set(pathname.slice(0, -'index.html'.length), asset);
    }

    for (const path of Object.values(pages)) {
      if (!assets.has(path)) throw new Error(`Hugo did not generate ${path}`);
    }
    return { origin, server };
  } catch (error) {
    server.close();
    throw error;
  }
}
