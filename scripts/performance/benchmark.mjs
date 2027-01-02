import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, platform, release } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';
import lighthousePackage from 'lighthouse/package.json' with { type: 'json' };
import puppeteer from 'puppeteer-core';
import { browserExecutable, chromeVersion } from './browser.mjs';
import { markdown, readReport, repetitions, summarize, visits } from './report.mjs';
import { command, pages, repo, serveSite } from './site.mjs';

const { values } = parseArgs({ options: {
  device: { type: 'string' },
  output: { type: 'string' },
  chrome: { type: 'string' },
  'no-sandbox': { type: 'boolean' },
} });

const devices = ['mobile', 'desktop'];
if (values.device && !devices.includes(values.device)) throw new Error('Device must be mobile or desktop');

const resultsDir = join(repo, 'scripts/performance/results');
await mkdir(resultsDir, { recursive: true });
const output = values.output ? resolve(values.output) : await mkdtemp(join(resultsDir, 'run-'));
const raw = join(output, 'raw');
await mkdir(output, { recursive: true });
await mkdir(raw);
console.log(`Writing performance results to ${output}`);

const json = (file, data) => writeFile(join(output, file), JSON.stringify(data, null, 2) + '\n');
const executablePath = values.chrome ? resolve(values.chrome) : browserExecutable();
const trials = [];
const profiles = {};
const conditions = {
  commit: command('git', ['rev-parse', 'HEAD']),
  dirty: Boolean(command('git', ['status', '--porcelain'])),
  lighthouse: lighthousePackage.version,
  chrome: chromeVersion,
  node: process.version,
  platform: `${platform()} ${release()} ${process.arch}`,
  cpus: availableParallelism(),
  cpuModel: cpus()[0]?.model,
  repetitions,
  visits,
  pages,
  startedAt: new Date().toISOString(),
  throttlingMethod: 'devtools',
  profiles,
  network: 'Loopback HTTP/1.1 only. Gzip text assets, no-store HTML, other assets max-age=3600.',
  content: 'Example site and sponsor data in the checkout. Random recommendations and build-time HTTP are disabled. Browser subresources outside loopback are blocked.',
};

const audits = [
  'first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift',
  'lcp-breakdown-insight', 'network-requests', 'mainthread-work-breakdown', 'unused-css-rules',
];

async function measure(page, origin, sample) {
  const config = sample.device === 'desktop' ? desktopConfig : undefined;
  const url = origin + sample.path;
  const report = await lighthouse(url, {
    onlyAudits: audits,
    throttlingMethod: conditions.throttlingMethod,
    disableStorageReset: true,
    disableFullPageScreenshot: true,
    logLevel: 'error',
  }, config, page);
  if (!report) throw new Error('Lighthouse returned no report');
  sample.rawReport = `raw/${sample.device}-${sample.page}-${sample.repetition}-${sample.visit}.json`;
  await json(sample.rawReport, report.lhr);
  if (report.lhr.runtimeError) throw new Error(report.lhr.runtimeError.message);
  if (report.lhr.finalDisplayedUrl !== url) throw new Error(`Unexpected final URL: ${report.lhr.finalDisplayedUrl}`);
  sample.warnings = report.lhr.runWarnings;
  const { screenEmulation, throttling } = report.lhr.configSettings;
  profiles[sample.device] = { screenEmulation, throttling };
  Object.assign(sample, readReport(report, origin));
  if (sample.externalRequests?.some(request => request.transferSize > 0 || request.statusCode >= 200)) {
    throw new Error('A request escaped the loopback-only benchmark');
  }
  sample.status = 'measured';
}

async function measurePair(origin, device, pageName, path, repetition) {
  const pair = visits.map(visit => ({ device, page: pageName, path, repetition, visit, status: 'pending' }));
  trials.push(...pair);
  let browser;
  try {
    const host = new URL(origin).host;
    browser = await puppeteer.launch({
      executablePath,
      pipe: true,
      defaultViewport: null,
      args: [
        `--proxy-server=${origin}`,
        `--proxy-bypass-list=<-loopback>;${host}`,
        '--disable-quic',
        ...(values['no-sandbox'] ? ['--no-sandbox'] : []),
      ],
    });
    const [page] = await browser.pages();
    for (const sample of pair) {
      await measure(page, origin, sample);
      console.log(`${device} ${pageName} ${repetition}/${repetitions} ${sample.visit}: ${sample.metrics.cacheHits ?? 'unknown'} cache hits`);
      for (const { metric, reason } of sample.issues) console.warn(`  ${metric}: ${reason}`);
    }
  } catch (error) {
    for (const sample of pair.filter(sample => sample.status === 'pending')) {
      sample.status = 'error';
      sample.error = error.message;
      console.error(`${device} ${pageName} ${repetition}/${repetitions} ${sample.visit}: ${sample.error}`);
    }
    process.exitCode = 1;
  } finally {
    await browser?.close();
  }
}

let buildDirectory;
let site;
try {
  const actualChrome = command(executablePath, ['--version']).match(/\d+\.\d+\.\d+\.\d+/)?.[0];
  if (actualChrome !== chromeVersion) throw new Error(`Expected Chrome ${chromeVersion}, found ${actualChrome}`);
  conditions.hugo = command('hugo', ['version']);
  conditions.sass = command('sass', ['--version']);
  buildDirectory = await mkdtemp(join(resultsDir, 'site-'));
  site = await serveSite(buildDirectory);
  for (const device of values.device ? [values.device] : devices) {
    for (let repetition = 1; repetition <= repetitions; repetition++) {
      for (const [page, path] of Object.entries(pages)) {
        await measurePair(site.origin, device, page, path, repetition);
      }
    }
  }
} catch (error) {
  await json('failure.json', { message: error.message });
  console.error(error);
  process.exitCode = 1;
} finally {
  site?.server.close();
  if (buildDirectory) await rm(buildDirectory, { recursive: true, force: true });
  const groups = summarize(trials);
  await json('summary.json', { schemaVersion: 1, conditions, groups, samples: trials });
  await writeFile(join(output, 'summary.md'), markdown(conditions, groups));
}
