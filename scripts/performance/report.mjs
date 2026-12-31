const paintAudits = {
  fcpMs: 'first-contentful-paint',
  lcpMs: 'largest-contentful-paint',
  tbtMs: 'total-blocking-time',
  cls: 'cumulative-layout-shift',
};

export const metricLabels = {
  fcpMs: 'FCP (ms)',
  lcpMs: 'LCP (ms)',
  tbtMs: 'TBT (ms)',
  cls: 'CLS',
  transferBytes: 'Transfer (B)',
  cacheHits: 'HTTP cache hits',
  jsExecutionMs: 'JS evaluation (ms)',
  jsParseCompileMs: 'JS parse/compile (ms)',
  cssUsedPercent: 'CSS used (%)',
};

export const repetitions = 3;
export const visits = ['cold', 'repeat'];

function isAvailable(audit) {
  return audit && !audit.errorMessage &&
    !['error', 'notApplicable', 'manual'].includes(audit.scoreDisplayMode);
}

function coveredUnits(rules) {
  let length = 0;
  let coveredEnd = 0;
  for (const { startOffset, endOffset } of rules.sort((a, b) => a.startOffset - b.startOffset)) {
    if (endOffset > coveredEnd) {
      length += endOffset - Math.max(startOffset, coveredEnd);
      coveredEnd = endOffset;
    }
  }
  return length;
}

function cssCoverage({ Stylesheets, CSSUsage }) {
  if (!Stylesheets?.length || !Array.isArray(CSSUsage) || !CSSUsage.length) return null;

  const rangesBySheet = Map.groupBy(CSSUsage.filter(rule => rule.used), rule => rule.styleSheetId);
  const sheets = Stylesheets.map(({ header, content }) => ({
    url: header.sourceURL,
    inline: header.isInline,
    totalUnits: content.length,
    usedUnits: coveredUnits(rangesBySheet.get(header.styleSheetId) ?? []),
  }));
  const totalUnits = sheets.reduce((total, sheet) => total + sheet.totalUnits, 0);
  const usedUnits = sheets.reduce((total, sheet) => total + sheet.usedUnits, 0);
  if (!totalUnits || sheets.some(sheet => sheet.usedUnits > sheet.totalUnits)) return null;
  return { totalUnits, usedUnits, sheets };
}

export function readReport({ lhr, artifacts }, origin) {
  const issues = [];
  const metrics = {};
  const { audits } = lhr;

  function record(key, value, reason) {
    metrics[key] = Number.isFinite(value) ? value : null;
    if (metrics[key] === null) issues.push({ metric: key, reason });
  }

  for (const [metric, id] of Object.entries(paintAudits)) {
    const audit = audits[id];
    record(metric, isAvailable(audit) ? audit.numericValue : null,
      audit?.errorMessage ?? `${id}: ${audit?.scoreDisplayMode ?? 'missing'} or no numeric value`);
  }

  const lcpAudit = audits['lcp-breakdown-insight'];
  const lcpElement = isAvailable(lcpAudit)
    ? lcpAudit.details?.items?.find(item => item.type === 'node') ?? null
    : null;
  if (!lcpElement) {
    issues.push({ metric: 'lcpElement', reason: lcpAudit?.errorMessage ?? 'Lighthouse returned no LCP node' });
  }

  const breakdown = audits['mainthread-work-breakdown'];
  const tasks = isAvailable(breakdown) ? breakdown.details?.items : null;
  for (const [metric, group] of [['jsExecutionMs', 'scriptEvaluation'], ['jsParseCompileMs', 'scriptParseCompile']]) {
    const task = tasks?.find(item => item.group === group);
    record(metric, tasks?.length ? (task ? task.duration : 0) : null,
      breakdown?.errorMessage ?? 'Lighthouse returned no main-thread task breakdown');
  }

  const coverage = cssCoverage(artifacts);
  record('cssUsedPercent', coverage ? 100 * coverage.usedUnits / coverage.totalUnits : null,
    'Lighthouse returned incomplete stylesheet or CSS rule usage data');

  const networkAudit = audits['network-requests'];
  const requests = isAvailable(networkAudit) ? networkAudit.details?.items : null;
  const localRequests = requests?.filter(request => request.url.startsWith(origin + '/'));
  const external = requests?.filter(request => /^https?:\/\//.test(request.url) &&
    !request.url.startsWith(origin + '/')) ?? null;
  const localFailures = localRequests?.filter(request => !request.finished || !Number.isInteger(request.statusCode) ||
    request.statusCode < 200 || request.statusCode >= 400);
  const complete = localRequests?.length && !localFailures.length &&
    localRequests.every(request => Number.isFinite(request.transferSize) && typeof request.cache === 'string');
  const cacheHits = localRequests?.filter(request => ['memory', 'disk'].includes(request.cache));
  const networkIssue = networkAudit?.errorMessage ?? (localFailures?.length
    ? `Loopback request failed: ${localFailures.map(request => request.url).join(', ')}`
    : 'Lighthouse returned incomplete loopback network data');
  record('transferBytes', complete ? localRequests.reduce((sum, request) => sum + request.transferSize, 0) : null,
    networkIssue);
  record('cacheHits', complete ? cacheHits.length : null, networkIssue);
  return {
    metrics,
    issues,
    lcpElement,
    cssCoverage: coverage,
    cacheHits: cacheHits?.map(request => ({ url: request.url, cache: request.cache })) ?? null,
    externalRequests: external?.map(({ url, statusCode, transferSize }) => ({ url, statusCode, transferSize })) ?? null,
  };
}

export function summarize(samples) {
  const groups = Map.groupBy(samples, sample => `${sample.device}/${sample.page}/${sample.visit}`);
  return Array.from(groups, ([, group]) => {
    const [{ device, page, path, visit }] = group;
    const metrics = Object.fromEntries(Object.keys(metricLabels).map(key => {
      const values = group.map(sample => sample.metrics?.[key]).filter(Number.isFinite).sort((a, b) => a - b);
      const middle = Math.floor(values.length / 2);
      const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
      return [key, { median: values.length >= repetitions ? median : null, samples: values.length }];
    }));

    return {
      device, page, path, visit,
      expected: repetitions,
      measured: group.filter(sample => sample.status === 'measured').length,
      incomplete: group.filter(sample => sample.status === 'measured' && sample.issues.length > 0).length,
      lcpElementSamples: group.filter(sample => sample.lcpElement).length,
      metrics,
    };
  });
}

export function markdown(conditions, groups) {
  const columns = ['Device', 'Page', 'Visit', 'Runs', ...Object.values(metricLabels), 'LCP node'];
  const lines = [
    '# Iris performance benchmark',
    '',
    `Commit \`${conditions.commit}\` · Lighthouse ${conditions.lighthouse} · Chrome ${conditions.chrome}`,
    '',
    '| ' + columns.join(' | ') + ' |',
    '| ' + columns.map(() => '---').join(' | ') + ' |',
  ];
  for (const group of groups) {
    const values = Object.values(group.metrics).map(({ median, samples }) =>
      median === null ? `missing (${samples}/${group.expected})` : Number(median.toFixed(3)));
    const row = [
      group.device, group.page, group.visit, `${group.measured}/${group.expected}`, ...values,
      `${group.lcpElementSamples}/${group.expected}`,
    ];
    lines.push('| ' + row.join(' | ') + ' |');
  }
  lines.push('', 'Lab navigations on the local build. See `summary.json` for sample errors and `raw/` for Lighthouse reports.');
  return lines.join('\n') + '\n';
}
