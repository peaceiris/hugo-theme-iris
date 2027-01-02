<!-- START doctoc generated TOC please keep comment here to allow auto update -->
<!-- DON'T EDIT THIS SECTION, INSTEAD RE-RUN doctoc TO UPDATE -->
**Table of Contents**  *generated with [DocToc](https://github.com/thlorenz/doctoc)*

- [Performance benchmark](#performance-benchmark)
  - [Run locally](#run-locally)
  - [Measurement conditions](#measurement-conditions)
  - [Read the reports](#read-the-reports)

<!-- END doctoc generated TOC please keep comment here to allow auto update -->

# Performance benchmark

The benchmark measures the minified Hugo production build of the example site at the checked-out revision. It covers home, the posts list, the Markdown syntax article with local images, Mermaid, MathJax and Reveal.js slides. The PR workflow checks out the PR head and runs mobile and desktop on separate runners. Each runner measures six routes in sequence for three rounds, with a cold and repeat visit per route per round. The workflow is also available through manual dispatch.

## Run locally

Install Node.js from `.nvmrc`, Go for Hugo Modules, Hugo from `make get-hugo-version`, and Dart Sass 1.108.2. The Chrome for Testing installer requires `curl` and `unzip`.

```sh
make npm-ci
npm ci --prefix scripts/performance --ignore-scripts
npm test --prefix scripts/performance
npm run --prefix scripts/performance install-browser
npm run --prefix scripts/performance benchmark
```

Use `-- --device mobile` or `-- --device desktop` with the last command to run one device. Add `--output /path/to/new-directory` to choose where to write reports. On Linux runners without a usable Chrome sandbox, pass `--no-sandbox` for a trusted local checkout or an isolated disposable runner. The benchmark checks Chrome's exact version even when given a different executable via `--chrome`. It uses Lighthouse 13.9.1 and Chrome for Testing 160.0.8195.19.

## Measurement conditions

- Lighthouse uses its mobile and desktop navigation profiles with DevTools throttling. The reports include the viewport, DPR, CPU multiplier and network parameters. Run comparisons on the same type of machine with the same tool versions and settings.
- A cold visit starts Chrome with a new temporary profile. The paired repeat is another navigation to the same URL in the same tab and profile. Lighthouse visits `about:blank` before navigating and runs both visits with `disableStorageReset: true`. The profile retains HTTP cache, cookies and origin storage across the pair. Each pair starts a new Chrome process. HTML responses use `no-store` and other assets use a one-hour freshness lifetime in the local server. Per-request disk and memory cache hits are recorded.
- The site uses the checkout's example content, images and GitHub sponsor data. The build disables remote HTTP fetches and random recommended posts to keep the workload stable. Chrome routes off-origin requests to a rejecting loopback proxy. The raw reports list attempted external URLs such as sponsor avatars, eyecatches and Disqus. Those responses contribute no bytes to the loopback totals. There are no substitute responses for external services.
- Transfer is the sum of Chrome's encoded transfer sizes for same-origin HTTP requests, including response headers. Text assets are served with gzip. This measures network activity for the local fixture with local HTTP/1.1 headers and cache policy. Public CDN cache headers, HTTP/TLS protocols, edge compression, third-party responses and production network latency are outside this measurement.

## Read the reports

- `raw/*.json` contains the Lighthouse report for each navigation. The LCP node comes from `lcp-breakdown-insight` in the same trace.
- `summary.json` stores the commit, profile settings, versions, per-navigation results and group medians. It uses `null` for unavailable metrics and includes the reason for each missing metric. A median is available once the group has three valid values for that metric. `summary.md` shows the medians and sample counts. The workflow uploads separate mobile and desktop artifacts.
- JavaScript time uses the main-thread trace's script evaluation and parse/compile groups. CSS coverage uses Chrome CSS rule offsets for stylesheets present after navigation, including inline sheets. The percentage measures covered UTF-16 code units, counting overlapping ranges once. It describes the page after load and does not exercise theme interactions.
- FCP, LCP, TBT and CLS are lab measurements. The workflow does not collect field INP or set a performance budget. It fails on execution errors and writes the reports collected before an error.
