/**
 * Every page of the panel, and the sidebar, renders from the build the
 * extension ships, in Chromium, under the shell's own Content Security Policy.
 *
 * No other check runs what goes into the VSIX. The E2E suite serves a bundle
 * of its own (`vite.config.e2e.ts`, development branches left in, no shell),
 * `check-webview-assets.mjs` asks the file system whether the files exist
 * without running them, and the VS Code smoke test opens a panel without
 * looking at what it painted. 1.23.0 shipped every webview without its
 * stylesheet through that gap: the unit tests read the shell's text, the E2E
 * suite loaded the sources, and nothing loaded the shell with the build.
 *
 * So this puts them together, as VS Code does:
 *
 *  - the shell of each panel and of the sidebar is the HTML the providers
 *    build (`WebviewPanelManager.openPanel`, `SidebarViewProvider.
 *    resolveWebviewView`, through `buildWebviewHtml`), with its nonce, its
 *    CSP, the stylesheet and bundle it links and the chunks it preloads;
 *  - the files are served from the extension's `webview-dist`, and only from
 *    the `localResourceRoots` the provider gave its webview, on an origin of
 *    their own that is the shell's `cspSource`, as VS Code serves them apart
 *    from the document;
 *  - each page is opened in Chromium on two connected sandboxes, with the CSP
 *    enforced, and judged: its page testid visible, no error thrown in the
 *    page, logged to its console or caught by its error boundary, no CSP
 *    violation, no request failed or answered with an error status, and the
 *    stylesheet loaded and applied (a design-system token defined on `:root`).
 *
 * The routes are read from the built panel bundle, as the router mounts them,
 * and each has the testid its page paints in `PAGE_TESTIDS`: a route the
 * build holds and the table does not is a failure, not a page skipped.
 *
 * With `--vsix`, the files are those of `sandforge.vsix`, extracted to a
 * temporary folder: the archive is what a user installs. As in
 * `check-webview-assets.mjs`, it is a flag and not "if there is one", since
 * only a caller that just packaged knows the VSIX is current. The shells are
 * still built by the providers' source, the one `package` bundled.
 *
 * What it does not prove: a page past its first screen. The host here answers
 * the org list and Monitor's read and nothing else, so a part that loads on a
 * click, or a state an answer would bring, is not run. The E2E suite covers
 * those, from the sources' bundle.
 *
 * Runs after a build: `pnpm check:webview-renders`, in `validate` after
 * `pnpm build`, and with `--vsix` at the end of `package`. It needs Playwright's
 * Chromium, which `npx playwright install chromium` in packages/webview puts
 * where the E2E suite finds it too.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { panelRoutes } from './check-webview-assets.mjs';

/* global window, document, HTMLLinkElement, MessageEvent, getComputedStyle --
   the functions handed to Playwright run in the page, not in Node. */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION_DIR = join('packages', 'extension');
const VSIX = 'sandforge.vsix';

/**
 * For each route of the panel, the testid its page paints on its first
 * screen once an org is connected: the proof the page's chunk ran, not only
 * the panel's shell. `scripts/check-webview-renders.test.mjs` holds the table
 * to the routes of src/PanelRouter.tsx and each testid to its page's source.
 */
export const PAGE_TESTIDS = Object.freeze({
  home: 'home-page',
  orgs: 'org-manager-page',
  forge: 'forge-page',
  frozen: 'frozen-page',
  checkpoint: 'checkpoint-page',
  recovery: 'recovery-page',
  monitor: 'monitor-page',
  compare: 'compare-page',
  dataops: 'dataops-page',
  automation: 'automation-page',
  migration: 'migration-page',
  reports: 'reports-page',
  settings: 'settings-page',
  help: 'help-page',
  seed: 'seed-page',
  sync: 'sync-page',
  autopilot: 'autopilot-page',
  ai: 'ai-not-configured',
});

/** The sidebar's module id, as its provider injects it, and the testid it paints. */
export const SIDEBAR = Object.freeze({ moduleId: 'sidepanel', testid: 'sidepanel-root' });

/**
 * A token of the design system, defined on `:root` by design-system.css,
 * which both stylesheets import first: set on the document only when the
 * stylesheet the shell links was loaded and applied.
 */
export const STYLESHEET_TOKEN = '--sf-text-secondary';

/**
 * The orgs the pages are opened on, two connected sandboxes. Every page that
 * works on an org shows an empty state, with no page testid, until the host
 * names one, and Compare and Sync until it names two.
 */
export const RENDER_ORGS = Object.freeze(
  ['source', 'target'].map((side) =>
    Object.freeze({
      id: `org-render-check-${side}`,
      alias: `RenderCheck${side[0].toUpperCase()}${side.slice(1)}`,
      username: `render-check-${side}@example.invalid`,
      instanceUrl: `https://render-check-${side}.example.invalid`,
      orgType: 'Sandbox',
      status: 'connected',
      tags: [],
    }),
  ),
);

/**
 * What the host answers a panel, by the type of the request: the orgs, and
 * Monitor's read of the org, without which its dashboard is a skeleton or
 * not depending on whether the org was selected before the page mounted.
 * The payload is the one the E2E suite primes Monitor with
 * (e2e/rendered-text.spec.ts).
 */
export const HOST_ANSWERS = Object.freeze({
  'org:list': { type: 'org:list:response', payload: { orgs: RENDER_ORGS } },
  'monitor:refresh': {
    type: 'monitor:data',
    payload: { healthScore: 85, healthReport: null, jobs: [], limits: [], alerts: [] },
  },
});

/** How long a page is given to paint its testid. */
const PAINT_TIMEOUT_MS = 15_000;

const CONTENT_TYPES = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.ttf', 'font/ttf'],
]);

/**
 * The content type a file is served with, by its extension. A module script
 * served as anything but JavaScript is refused by the browser, as VS Code's
 * resource loader would refuse it too.
 *
 * @param file - A file path.
 */
export function contentTypeOf(file) {
  return CONTENT_TYPES.get(extname(file).toLowerCase()) ?? 'application/octet-stream';
}

/**
 * The file a request for `pathname` reads under the extension's root, or
 * undefined when it lies outside every resource root the webview was given:
 * VS Code answers such a request with nothing, and so does this.
 *
 * @param extensionRoot - Absolute path of the extension's folder.
 * @param roots - Absolute paths of the webview's `localResourceRoots`.
 * @param pathname - The request's path, URL-encoded, from `/`.
 */
export function servedFile(extensionRoot, roots, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) return undefined;
  const file = resolve(extensionRoot, `.${decoded.startsWith('/') ? '' : '/'}${decoded}`);
  const inside = (root) => {
    const rel = relative(root, file);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  };
  return roots.some(inside) ? file : undefined;
}

/**
 * What a page's render got wrong, one sentence each; empty for a page that
 * rendered.
 *
 * @param name - The route, or the sidebar's module id.
 * @param seen - What the browser reported while the page loaded.
 */
export function renderFailures(name, seen) {
  const failures = [];
  const list = (items) => items.slice(0, 3).join('; ') + (items.length > 3 ? '; …' : '');
  if (!seen.testidVisible) {
    failures.push(
      `${name}: its page never painted "${seen.testid}"` +
        // Its error boundary ends the wait, said on its own line below.
        (seen.errorBoundary ? '' : ` within ${seen.timeoutMs / 1000} s`) +
        (seen.shown.length > 0 ? ` (shown instead: ${seen.shown.join(', ')})` : ''),
    );
  }
  if (seen.errorBoundary) {
    failures.push(`${name}: the page fell into its error boundary`);
  }
  if (seen.pageErrors.length > 0) {
    failures.push(
      `${name}: ${seen.pageErrors.length} error(s) thrown in the page: ${list(seen.pageErrors)}`,
    );
  }
  if (seen.consoleErrors.length > 0) {
    failures.push(
      `${name}: ${seen.consoleErrors.length} error(s) logged to the console: ${list(seen.consoleErrors)}`,
    );
  }
  if (seen.cspViolations.length > 0) {
    failures.push(
      `${name}: ${seen.cspViolations.length} Content Security Policy violation(s): ${list(seen.cspViolations)}`,
    );
  }
  if (seen.failedRequests.length > 0) {
    failures.push(
      `${name}: ${seen.failedRequests.length} request(s) failed: ${list(seen.failedRequests)}`,
    );
  }
  if (seen.stylesheets.length === 0) {
    failures.push(`${name}: the shell links no stylesheet`);
  }
  const unloaded = seen.stylesheets.filter((sheet) => !sheet.loaded).map((sheet) => sheet.href);
  if (unloaded.length > 0) {
    failures.push(`${name}: the stylesheet the shell links did not load: ${list(unloaded)}`);
  } else if (seen.stylesheets.length > 0 && !seen.tokenApplied) {
    failures.push(
      `${name}: the stylesheet loaded and ${STYLESHEET_TOKEN} is not set on :root, so it was not applied`,
    );
  }
  return failures;
}

/**
 * The extension's routes as the built panel bundle mounts them, against the
 * table of testids: a route with no testid, or a testid for a route the
 * build lost.
 *
 * @param built - Routes read from the panel bundle ({@link panelRoutes}).
 * @param table - Route to testid.
 */
export function routeTableGaps(built, table) {
  const gaps = [];
  const known = new Set(Object.keys(table));
  const names = new Set(built);
  if (names.size === 0) gaps.push('the panel bundle mounts no route: nothing would be opened');
  for (const route of names) {
    if (!known.has(route)) {
      gaps.push(
        `the panel bundle mounts "${route}" and PAGE_TESTIDS names no testid for it: ` +
          'its page would never be opened here',
      );
    }
  }
  for (const route of known) {
    if (!names.has(route))
      gaps.push(`PAGE_TESTIDS names "${route}", which the panel bundle does not mount`);
  }
  return gaps;
}

/**
 * The script run in the page before anything of the shell: VS Code's
 * `acquireVsCodeApi`, answering what a panel asks for in `answers` and the
 * org list the sidebar asks for, and a record of the CSP violations and the
 * stylesheet loads the document reports. It is injected by the browser, as
 * VS Code injects its own, and the policy does not apply to it.
 *
 * @param host - `answers`, by request type ({@link HOST_ANSWERS}), and the
 *   `orgs` the sidebar is told of.
 */
export function hostScript({ answers, orgs }) {
  const record = { violations: [], sheets: {} };
  window.__SANDFORGE_RENDER_CHECK__ = record;
  document.addEventListener('securitypolicyviolation', (event) => {
    record.violations.push(
      `${event.effectiveDirective} blocked ${event.blockedURI || 'inline'}` +
        (event.sourceFile ? ` (${event.sourceFile}:${event.lineNumber})` : ''),
    );
  });
  // A stylesheet that answered 404 still gets a `sheet`, an empty one: its
  // link's load or error event is what says whether it came. Neither event
  // bubbles, so both are caught on the way down.
  for (const outcome of ['load', 'error']) {
    document.addEventListener(
      outcome,
      (event) => {
        const link = event.target;
        if (link instanceof HTMLLinkElement && link.rel === 'stylesheet') {
          record.sheets[link.href] = outcome;
        }
      },
      true,
    );
  }
  const deliver = (data) =>
    setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data, origin: '' })), 0);
  let state;
  let answered = 0;
  const api = {
    postMessage(message) {
      // Panels post an envelope with the request under `payload`; the
      // sidebar posts its own messages bare.
      const request =
        message && typeof message.payload === 'object' && message.payload && !message.type
          ? message.payload
          : message;
      const answer = request && Object.hasOwn(answers, request.type) ? answers[request.type] : null;
      if (answer) {
        answered += 1;
        deliver({ ...answer, id: `render-check-${answered}`, correlationId: request.id });
      } else if (request?.type === 'sidebar:requestOrgs') {
        deliver({ type: 'org:list:response', payload: { orgs, selectedOrgId: orgs[0].id } });
      }
    },
    getState: () => state,
    setState: (next) => {
      state = next;
    },
  };
  // VS Code hands the API out once per webview and throws on a second call,
  // with this message: a bundle that acquires it twice breaks there, so here.
  let acquired = false;
  window.acquireVsCodeApi = () => {
    if (acquired) throw new Error('An instance of the VS Code API has already been acquired');
    acquired = true;
    return api;
  };
}

/** Fake VS Code URIs over a folder: what the providers join and resolve. */
function uriFactory(extensionRoot, assetOrigin) {
  const uri = (fsPath) => ({ fsPath, path: fsPath, toString: () => pathToFileURL(fsPath).href });
  const asWebviewUri = (target) => ({
    toString: () =>
      `${assetOrigin}/${relative(extensionRoot, target.fsPath).split(sep).map(encodeURIComponent).join('/')}`,
  });
  return {
    extensionUri: uri(extensionRoot),
    joinPath: (base, ...segments) => uri(join(base.fsPath, ...segments)),
    asWebviewUri,
  };
}

/** A listener registration VS Code would hand back. */
const disposable = () => ({ dispose() {} });

/**
 * The shells the providers build, each with the resource roots its webview
 * was given, from the providers' own source, loaded through tsx.
 */
export async function providerShells(extensionRoot, assetOrigin, routes) {
  const { tsImport } = await import('tsx/esm/api');
  const providers = join(repoRoot, EXTENSION_DIR, 'src', 'providers');
  const load = (file) => tsImport(pathToFileURL(join(providers, file)).href, import.meta.url);
  const { WebviewPanelManager } = await load('WebviewPanelManager.ts');
  const { SidebarViewProvider } = await load('SidebarViewProvider.ts');
  const { extensionUri, joinPath, asWebviewUri } = uriFactory(extensionRoot, assetOrigin);
  const webview = () => ({
    html: '',
    options: {},
    cspSource: assetOrigin,
    asWebviewUri,
    postMessage: async () => true,
    onDidReceiveMessage: disposable,
  });
  const broker = { registerPanel: disposable };

  const shells = new Map();
  let opened;
  const manager = new WebviewPanelManager(
    broker,
    (_viewType, title, _column, options) => {
      opened = { options, panel: { title, webview: webview(), reveal() {} } };
      opened.panel.onDidChangeViewState = disposable;
      opened.panel.onDidDispose = disposable;
      return opened.panel;
    },
    extensionUri,
    joinPath,
    () => 'en',
    () => 'en',
  );
  manager.setFileReader((target) => readFileSync(target.fsPath, 'utf8'));
  for (const route of routes) {
    manager.openPanel({
      viewType: `sandforge.renderCheck.${route}`,
      title: route,
      moduleId: route,
    });
    shells.set(route, {
      html: opened.panel.webview.html,
      roots: (opened.options.localResourceRoots ?? []).map((root) => root.fsPath),
    });
  }

  const sidebar = new SidebarViewProvider(extensionUri, joinPath, async () => undefined);
  const view = {
    webview: webview(),
    visible: true,
    onDidDispose: disposable,
    onDidChangeVisibility: disposable,
  };
  sidebar.resolveWebviewView(view, {}, {});
  shells.set(SIDEBAR.moduleId, {
    html: view.webview.html,
    roots: (view.webview.options.localResourceRoots ?? []).map((root) => root.fsPath),
  });
  return shells;
}

/** Listen on a free port of the loopback, and say on which. */
function listen(handler) {
  return new Promise((done, fail) => {
    const server = createServer(handler);
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done({ server, port: server.address().port }));
  });
}

/** The extension folder of `sandforge.vsix`, extracted to a temporary folder. */
function extractVsix() {
  const archive = join(repoRoot, VSIX);
  if (!existsSync(archive)) {
    throw new Error(
      `--vsix was asked for and ${VSIX} is not there — nothing was rendered from the artifact`,
    );
  }
  const into = mkdtempSync(join(tmpdir(), 'sandforge-renders-'));
  try {
    execFileSync('unzip', ['-q', '-o', archive, 'extension/webview-dist/*', '-d', into], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  } catch (error) {
    rmSync(into, { recursive: true, force: true });
    throw new Error(
      `${VSIX} could not be read with unzip, which check-webview-assets.mjs --vsix needs too ` +
        `(${String(error?.message ?? error).split('\n')[0]})`,
    );
  }
  return {
    root: join(into, 'extension'),
    cleanup: () => rmSync(into, { recursive: true, force: true }),
  };
}

/** Chromium, from the webview package's Playwright, as the E2E suite runs it. */
async function launchChromium() {
  const require = createRequire(join(repoRoot, 'packages', 'webview', 'package.json'));
  const { chromium } = require('@playwright/test');
  try {
    return await chromium.launch();
  } catch (error) {
    const first = String(error?.message ?? error).split('\n')[0];
    throw new Error(
      `Chromium could not be started (${first}). Install it with \`npx playwright install chromium\` ` +
        'in packages/webview, as the E2E suite needs it too.',
    );
  }
}

/**
 * Record in `seen` what the browser reports of a page as it loads: an error
 * thrown in it or logged to its console, a CSP refusal the console logs, a
 * request that failed or was answered with an error status. Each is a
 * sentence of {@link renderFailures}. Attached before the page loads, so its
 * first report is not missed.
 *
 * @param page - Playwright's page, of which only `on` is used.
 * @param seen - What the page's verdict is read from.
 */
export function watchPage(page, seen) {
  page.on('pageerror', (error) =>
    seen.pageErrors.push(String(error?.message ?? error).split('\n')[0]),
  );
  // A page that paints its first screen logs no error: one it logs is an
  // error caught on the way, by a boundary, a bridge call or React itself.
  // The browser logs a CSP refusal there too, counted with the violations.
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text().split('\n')[0];
    // A file that failed to load is said with its address by the request
    // listeners below; the console's line for it names no file.
    if (/^Failed to load resource\b/.test(text)) return;
    (/Content Security Policy/i.test(text) ? seen.cspViolations : seen.consoleErrors).push(text);
  });
  // By address: a file answered 404 is then also aborted, and is one failure.
  const failed = new Map();
  const fail = (url, reason) => {
    failed.set(url, reason);
    seen.failedRequests = [...failed].map(([address, why]) => `${address} (${why})`);
  };
  page.on('response', (response) => {
    if (response.status() >= 400) fail(response.url(), String(response.status()));
  });
  page.on('requestfailed', (request) => {
    if (!failed.has(request.url())) fail(request.url(), request.failure()?.errorText ?? 'failed');
  });
}

/** Open one shell in a fresh context and record what it did. */
async function renderOne(browser, url, testid) {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  const seen = {
    testid,
    timeoutMs: PAINT_TIMEOUT_MS,
    testidVisible: false,
    errorBoundary: false,
    shown: [],
    pageErrors: [],
    consoleErrors: [],
    cspViolations: [],
    failedRequests: [],
    stylesheets: [],
    tokenApplied: false,
  };
  watchPage(page, seen);
  await page.addInitScript(hostScript, { answers: HOST_ANSWERS, orgs: RENDER_ORGS });
  try {
    await page.goto(url, { waitUntil: 'load' });
    // The page's testid, or its error boundary, whichever comes first: a page
    // that fell is not waited for until the time runs out.
    const painted = page.getByTestId(testid).first();
    await painted
      .or(page.getByTestId('error-boundary'))
      .first()
      .waitFor({ state: 'visible', timeout: PAINT_TIMEOUT_MS })
      .catch(() => undefined);
    seen.testidVisible = await painted.isVisible();
    if (seen.testidVisible) {
      // What the page fetches once painted (a part loaded on demand, its
      // English) fails after the testid shows: wait for the network to settle.
      await page
        .waitForLoadState('networkidle', { timeout: PAINT_TIMEOUT_MS })
        .catch(() => undefined);
    } else {
      seen.shown = await page
        .locator('[data-testid]')
        .evaluateAll((nodes) => [...new Set(nodes.slice(0, 8).map((node) => node.dataset.testid))])
        .catch(() => []);
    }
    const inPage = await page.evaluate((token) => {
      const outcomes = window.__SANDFORGE_RENDER_CHECK__?.sheets ?? {};
      const sheets = [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => ({
        href: link.href,
        loaded: outcomes[link.href] === 'load',
      }));
      return {
        stylesheets: sheets,
        tokenApplied:
          getComputedStyle(document.documentElement).getPropertyValue(token).trim() !== '',
        errorBoundary: document.querySelector('[data-testid="error-boundary"]') !== null,
        violations: window.__SANDFORGE_RENDER_CHECK__?.violations ?? [],
      };
    }, STYLESHEET_TOKEN);
    seen.stylesheets = inPage.stylesheets;
    seen.tokenApplied = inPage.tokenApplied;
    seen.errorBoundary = inPage.errorBoundary;
    // The document reports each violation as an event and the browser logs
    // it again on the console: the events, which name the directive and the
    // file, unless the document reported none.
    if (inPage.violations.length > 0) seen.cspViolations = inPage.violations;
  } finally {
    await context.close();
  }
  return seen;
}

/** Renders every page and the sidebar; exits 1 on a failure. */
async function main() {
  const fromVsix = process.argv.includes('--vsix');
  const failures = [];
  let extracted;
  let browser;
  const servers = [];
  try {
    extracted = fromVsix ? extractVsix() : undefined;
    const extensionRoot = extracted ? extracted.root : join(repoRoot, EXTENSION_DIR);
    const panelBundle = join(extensionRoot, 'webview-dist', 'assets', 'index.js');
    if (!existsSync(panelBundle) || statSync(panelBundle).size === 0) {
      throw new Error(
        `${relative(repoRoot, panelBundle) || panelBundle} is not there: ` +
          (fromVsix ? `${VSIX} holds no panel bundle` : 'run `pnpm build` first'),
      );
    }
    const routes = panelRoutes(readFileSync(panelBundle, 'utf8')).map((route) => route.route);
    failures.push(...routeTableGaps(routes, PAGE_TESTIDS));
    const opened = routes.filter((route) => Object.hasOwn(PAGE_TESTIDS, route));

    // Files and shells on two origins, as VS Code serves a webview's
    // resources apart from its document: the policy then names the files'
    // origin only, and the document's own is not allowed by it.
    let shells = new Map();
    const assets = await listen((request, response) => {
      const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
      const roots = [...shells.values()].flatMap((shell) => shell.roots);
      const file = servedFile(extensionRoot, roots, pathname);
      if (!file || !existsSync(file) || !statSync(file).isFile()) {
        response.writeHead(404, { 'Access-Control-Allow-Origin': '*' }).end();
        return;
      }
      response
        .writeHead(200, {
          'Content-Type': contentTypeOf(file),
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        })
        .end(readFileSync(file));
    });
    servers.push(assets.server);
    const assetOrigin = `http://127.0.0.1:${assets.port}`;
    shells = await providerShells(extensionRoot, assetOrigin, opened);
    const documents = await listen((request, response) => {
      const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
      const shell = shells.get(pathname.slice(1));
      if (!shell) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(shell.html);
    });
    servers.push(documents.server);

    browser = await launchChromium();
    const pages = [
      ...opened.map((route) => ({ name: route, testid: PAGE_TESTIDS[route] })),
      { name: SIDEBAR.moduleId, testid: SIDEBAR.testid },
    ];
    for (const { name, testid } of pages) {
      const started = Date.now();
      const seen = await renderOne(
        browser,
        `http://127.0.0.1:${documents.port}/${encodeURIComponent(name)}`,
        testid,
      );
      const found = renderFailures(name, seen);
      failures.push(...found);
      console.log(
        `${found.length === 0 ? 'ok  ' : 'FAIL'} ${name} (${testid}) in ${Date.now() - started} ms`,
      );
    }

    if (failures.length > 0) {
      console.error(
        `\nFAIL: webview renders${fromVsix ? ' (VSIX)' : ''} — ${failures.length} problem(s):`,
      );
      for (const failure of failures) console.error(`  - ${failure}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      `\nPASS: webview renders${fromVsix ? ' from the VSIX' : ''} — ${opened.length} page(s) and the sidebar ` +
        'painted their testid under the shell CSP, with no page error, CSP violation or failed request, ' +
        'and their stylesheet applied',
    );
  } catch (error) {
    console.error(`FAIL: webview renders — ${error?.message ?? error}`);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    for (const server of servers) server.close();
    extracted?.cleanup();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
