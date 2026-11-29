// Browser audit of the built site in out/. Run `npm run build` first, then `npm run audit`.
// Checks the AGENTS.md rules a linter cannot see: WCAG 2.2 AA in both themes, usable at
// 320px, no third-party requests, and a working skip link with visible focus.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';

const root = path.resolve('out');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
};

async function read(file) {
  try {
    return await readFile(file);
  } catch {
    return null;
  }
}

// Serves out/ the way Netlify does: /page maps to page.html, and anything missing gets 404.html.
const server = createServer(async (req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  const file = path.join(root, urlPath.endsWith('/') ? `${urlPath}index.html` : urlPath);
  if (!file.startsWith(root)) {
    res.writeHead(403).end();
    return;
  }
  for (const candidate of [file, `${file}.html`]) {
    const body = await read(candidate);
    if (body) {
      res.writeHead(200, {
        'Content-Type': types[path.extname(candidate)] ?? 'application/octet-stream',
      });
      res.end(body);
      return;
    }
  }
  res.writeHead(404, { 'Content-Type': types['.html'] });
  res.end(await read(path.join(root, '404.html')));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

const browser = await chromium.launch();
const failures = [];

const pages = [
  { name: 'home', path: '/' },
  { name: '404', path: '/no-such-page' },
];

for (const { name, path: pagePath } of pages) {
  for (const colorScheme of ['light', 'dark']) {
    for (const width of [1280, 320]) {
      const label = `${name} ${colorScheme} ${width}px`;
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      const external = [];
      page.on('request', (request) => {
        const url = request.url();
        if (!url.startsWith(origin) && !url.startsWith('data:')) external.push(url);
      });

      await page.goto(origin + pagePath, { waitUntil: 'networkidle' });

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        // Experimental in axe, but WCAG 2.5.3 (Label in Name) is level A.
        .options({ rules: { 'label-content-name-mismatch': { enabled: true } } })
        .analyze();
      for (const violation of results.violations) {
        const targets = violation.nodes.map((node) => node.target.join(' ')).join(', ');
        failures.push(`${label}: ${violation.id} - ${violation.help} (${targets})`);
      }

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      if (overflow > 0) failures.push(`${label}: scrolls sideways by ${overflow}px`);

      for (const url of external) failures.push(`${label}: third-party request to ${url}`);

      await page.keyboard.press('Tab');
      const focused = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return null;
        return {
          className: el.className,
          outline: getComputedStyle(el).outlineStyle,
          visible: el.getBoundingClientRect().top >= 0,
        };
      });
      if (focused?.className !== 'skip-link') {
        failures.push(`${label}: first Tab does not reach the skip link`);
      } else {
        if (focused.outline === 'none') failures.push(`${label}: skip link has no visible focus`);
        if (!focused.visible) failures.push(`${label}: skip link is off screen when focused`);
        await page.keyboard.press('Enter');
        if (!page.url().endsWith('#main'))
          failures.push(`${label}: skip link does not go to #main`);
      }

      console.log(`checked ${label}`);
      await context.close();
    }
  }
}

await browser.close();
server.close();

if (failures.length) {
  console.error(`\n${failures.length} problem(s):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log('\nNo problems found.');
