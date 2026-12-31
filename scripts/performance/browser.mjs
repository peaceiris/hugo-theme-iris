import { Browser, computeExecutablePath, detectBrowserPlatform, getDownloadUrl } from '@puppeteer/browsers';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { command } from './site.mjs';

export const chromeVersion = '160.0.8195.19';
const cacheDir = fileURLToPath(new URL('./.chrome/', import.meta.url));

const browser = Browser.CHROME;
const platform = detectBrowserPlatform();
const buildId = chromeVersion;

export function browserExecutable() {
  if (!platform) throw new Error('Chrome for Testing is unavailable on this platform');
  return computeExecutablePath({ browser, platform, buildId, cacheDir });
}

async function installBrowser() {
  const executable = browserExecutable();
  await mkdir(cacheDir, { recursive: true });
  const temporary = await mkdtemp(join(cacheDir, 'download-'));
  try {
    const zip = join(temporary, 'chrome.zip');
    const url = getDownloadUrl(browser, platform, buildId);
    command('curl', ['-fsSL', '--retry', '3', '--output', zip, url.href], { stdio: 'inherit' });
    const destination = join(cacheDir, browser, `${platform}-${buildId}`);
    command('unzip', ['-q', zip, '-d', temporary]);
    await mkdir(destination, { recursive: true });
    const [directory] = await readdir(temporary, { withFileTypes: true }).then(files =>
      files.filter(file => file.isDirectory()));
    await rename(join(temporary, directory.name), join(destination, directory.name));
    return executable;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let executable = browserExecutable();
  try {
    command(executable, ['--version']);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    executable = await installBrowser();
  }
  console.log(command(executable, ['--version']));
}
