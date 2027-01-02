import assert from 'node:assert/strict';
import test from 'node:test';
import { markdown, readReport, summarize } from './report.mjs';

const origin = 'http://127.0.0.1:3000';

function fixture() {
  return {
    lhr: {
      audits: {
        'first-contentful-paint': { numericValue: 750 },
        'largest-contentful-paint': { numericValue: 1000 },
        'total-blocking-time': { numericValue: 0 },
        'cumulative-layout-shift': { numericValue: 0 },
        'lcp-breakdown-insight': { details: { items: [
          { type: 'table' },
          { type: 'node', selector: 'main > img' },
        ] } },
        'mainthread-work-breakdown': { details: { items: [
          { group: 'scriptEvaluation', duration: 10 },
          { group: 'styleLayout', duration: 44 },
        ] } },
        'network-requests': { details: { items: [
          { url: origin + '/', statusCode: 200, finished: true, transferSize: 1024, cache: 'none' },
          { url: origin + '/script.js', statusCode: 200, finished: true, transferSize: 0, cache: 'disk' },
          { url: 'https://example.com/avatar.png', statusCode: -1, finished: true, transferSize: 0 },
        ] } },
      },
    },
    artifacts: {
      Stylesheets: [
        { header: { styleSheetId: '1', sourceURL: origin + '/', isInline: true }, content: 'a{} b{} c{}' },
        { header: { styleSheetId: '2', sourceURL: origin + '/style.css' }, content: 'd{}' },
      ],
      CSSUsage: [
        { styleSheetId: '1', used: true, startOffset: 4, endOffset: 7 },
        { styleSheetId: '1', used: true, startOffset: 0, endOffset: 7 },
        { styleSheetId: '1', used: false, startOffset: 8, endOffset: 11 },
        { styleSheetId: '2', used: true, startOffset: 0, endOffset: 3 },
      ],
    },
  };
}

test('reports the Lighthouse node, actual loopback transfer, cache hits and merged CSS coverage', () => {
  const result = readReport(fixture(), origin);
  assert.deepEqual(result.metrics, {
    fcpMs: 750, lcpMs: 1000, tbtMs: 0, cls: 0, jsExecutionMs: 10, jsParseCompileMs: 0,
    cssUsedPercent: 100 * 10 / 14, transferBytes: 1024, cacheHits: 1,
  });
  assert.deepEqual(result.issues, []);
  assert.equal(result.lcpElement.selector, 'main > img');
  assert.equal(result.cssCoverage.usedUnits, 10);
  assert.deepEqual(result.cacheHits, [{ url: origin + '/script.js', cache: 'disk' }]);
  assert.equal(result.externalRequests[0].url, 'https://example.com/avatar.png');
});

test('preserves missing audits, CSS data and failed requests without replacing them with zeros', () => {
  const data = fixture();
  delete data.lhr.audits['first-contentful-paint'];
  data.lhr.audits['lcp-breakdown-insight'] = { scoreDisplayMode: 'error', errorMessage: 'Trace unavailable' };
  data.lhr.audits['mainthread-work-breakdown'] = { scoreDisplayMode: 'notApplicable' };
  data.lhr.audits['network-requests'].details.items[0].statusCode = 500;
  data.artifacts.CSSUsage = new Error('Missing Chrome rule usage');
  const result = readReport(data, origin);
  for (const key of ['fcpMs', 'jsExecutionMs', 'cssUsedPercent', 'cacheHits', 'transferBytes']) {
    assert.equal(result.metrics[key], null, key);
    assert.ok(result.issues.find(issue => issue.metric === key)?.reason, key);
  }
  assert.equal(result.lcpElement, null);
  assert.ok(result.issues.some(issue => issue.reason === 'Trace unavailable'));
  assert.equal(result.metrics.tbtMs, 0);
});

test('groups visits separately and reports a median only with three valid samples', () => {
  const base = { device: 'desktop', page: 'home', path: '/', status: 'measured', issues: [] };
  const [cold, repeat] = summarize([
    ...[80, 0, 20].map((fcpMs, index) => ({
      ...base, repetition: index + 1, visit: 'cold', metrics: { fcpMs, lcpMs: index ? 50 : null },
    })),
    { ...base, visit: 'repeat', metrics: { fcpMs: 3 } },
    { ...base, visit: 'repeat', status: 'error' },
  ]);

  assert.deepEqual(cold.metrics.fcpMs, { median: 20, samples: 3 });
  assert.deepEqual(cold.metrics.lcpMs, { median: null, samples: 2 });
  assert.equal(cold.expected, 3);
  assert.equal(repeat.measured, 1);
  assert.deepEqual(repeat.metrics.fcpMs, { median: null, samples: 1 });
  assert.match(markdown({ commit: 'sha', lighthouse: 'lh', chrome: 'ch' }, [cold, repeat]), /missing \(2\/3\)/);
});
