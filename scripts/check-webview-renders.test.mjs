/**
 * Tests for check-webview-renders.mjs: its table of pages against the router
 * and the pages' own sources, the shells it takes from the providers, what it
 * serves, what it answers in the page, and how it words a page that did not
 * render. The render itself needs a build and Chromium, and runs as its own
 * step: `pnpm check:webview-renders`; what keeps its verdict honest (the
 * policy enforced, each report of the browser judged) is held here.
 *
 * Run: node --test scripts/check-webview-renders.test.mjs
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  HOST_ANSWERS,
  PAGE_TESTIDS,
  RENDER_ORGS,
  SIDEBAR,
  STYLESHEET_TOKEN,
  contentTypeOf,
  hostScript,
  providerShells,
  renderFailures,
  routeTableGaps,
  servedFile,
  watchPage,
} from './check-webview-renders.mjs';

/* global EventTarget, Event -- Node's own, which stand for the page's window here. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEBVIEW_SRC = join(root, 'packages', 'webview', 'src');
const ROUTER = readFileSync(join(WEBVIEW_SRC, 'PanelRouter.tsx'), 'utf8');
const SCRIPT = readFileSync(join(root, 'scripts', 'check-webview-renders.mjs'), 'utf8');

/** Each route of src/PanelRouter.tsx with the folder of the page it loads. */
const routerPages = () => {
  const table = /const panelComponents[^{]*\{([\s\S]*?)\n\};/.exec(ROUTER);
  assert.ok(table, 'panelComponents is not where this expects it in src/PanelRouter.tsx');
  return [
    ...table[1].matchAll(/^\s{2}(\w+):\s*page\(\s*\(\)\s*=>\s*import\('\.\/pages\/([^/']+)\//gm),
  ].map((match) => ({ route: match[1], folder: join(WEBVIEW_SRC, 'pages', match[2]) }));
};

/** The text of every source file under a folder, its tests left out. */
const sourcesUnder = (folder) =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [readFileSync(path, 'utf8')] : [];
  });

/** What the browser reports of a page that rendered. */
const clean = (overrides = {}) => ({
  testid: 'home-page',
  timeoutMs: 15_000,
  testidVisible: true,
  errorBoundary: false,
  shown: [],
  pageErrors: [],
  consoleErrors: [],
  cspViolations: [],
  failedRequests: [],
  stylesheets: [{ href: 'http://127.0.0.1:1/webview-dist/assets/style.css', loaded: true }],
  tokenApplied: true,
  ...overrides,
});

test('PAGE_TESTIDS names a testid for every route the router mounts, and for no other', () => {
  // A route left out of the table is a page this check never opens, and the
  // check would pass over it; the build-side comparison only runs after a build.
  const routes = routerPages().map(({ route }) => route);
  assert.ok(routes.length >= 17, `only ${routes.length} route(s) read from src/PanelRouter.tsx`);
  assert.deepEqual(Object.keys(PAGE_TESTIDS).sort(), [...routes].sort());
});

test("each page's testid is one its own folder spells", () => {
  // A testid no page renders times out on every run: the table would be wrong,
  // not the build. The sidebar's is spelled by src/SidePanel.tsx.
  const missing = routerPages()
    .filter(
      ({ route, folder }) =>
        !sourcesUnder(folder).some((source) =>
          source.includes(`data-testid="${PAGE_TESTIDS[route]}"`),
        ),
    )
    .map(({ route, folder }) => `${route}: "${PAGE_TESTIDS[route]}" in ${folder}`);
  assert.deepEqual(missing, []);
  assert.ok(
    readFileSync(join(WEBVIEW_SRC, 'SidePanel.tsx'), 'utf8').includes(
      `data-testid="${SIDEBAR.testid}"`,
    ),
    `src/SidePanel.tsx does not paint "${SIDEBAR.testid}"`,
  );
});

test('the stylesheet token is set on :root by the design system both stylesheets import', () => {
  const system = readFileSync(join(WEBVIEW_SRC, 'styles', 'design-system.css'), 'utf8');
  const rootBlock = /(?:^|\n):root\s*\{([^}]*)\}/.exec(system)?.[1] ?? '';
  assert.match(rootBlock, new RegExp(`${STYLESHEET_TOKEN}\\s*:`));
  for (const sheet of ['index.css', 'sidepanel.css']) {
    assert.match(
      readFileSync(join(WEBVIEW_SRC, sheet), 'utf8'),
      /@import '\.\/styles\/design-system\.css'/,
      `${sheet} no longer imports the design system, whose token says it was applied`,
    );
  }
});

test('a file is served only from inside a resource root of the webview', () => {
  const extension = resolve('/ext');
  const roots = [join(extension, 'webview-dist')];
  assert.equal(
    servedFile(extension, roots, '/webview-dist/assets/index.js'),
    join(extension, 'webview-dist', 'assets', 'index.js'),
  );
  assert.equal(
    servedFile(extension, roots, '/webview-dist/assets/chunks/Page%20One.js'),
    join(extension, 'webview-dist', 'assets', 'chunks', 'Page One.js'),
  );
  for (const outside of [
    '/dist/extension.js',
    '/package.json',
    '/webview-dist',
    '/webview-dist/../dist/extension.js',
    '/webview-dist/%2e%2e/dist/extension.js',
    '/webview-dist/..%2f..%2fsecret',
    '/webview-dist/%00.js',
    '/webview-dist/%E0%A4%A.js',
  ]) {
    assert.equal(servedFile(extension, roots, outside), undefined, outside);
  }
  assert.equal(servedFile(extension, [], '/webview-dist/assets/index.js'), undefined);
});

test('scripts are served as JavaScript and stylesheets as CSS', () => {
  assert.match(contentTypeOf('assets/index.js'), /^text\/javascript/);
  assert.match(contentTypeOf('assets/chunks/a-B.JS'), /^text\/javascript/);
  assert.match(contentTypeOf('assets/style.css'), /^text\/css/);
  assert.match(contentTypeOf('assets/preload.json'), /^application\/json/);
  assert.equal(contentTypeOf('assets/unknown.bin'), 'application/octet-stream');
});

test('a page that rendered has nothing said against it', () => {
  assert.deepEqual(renderFailures('home', clean()), []);
});

test('each way a page fails to render is said, with what was seen', () => {
  const cases = [
    [
      { testidVisible: false, shown: ['panel-app', 'empty-state'] },
      /home: its page never painted "home-page" within 15 s \(shown instead: panel-app, empty-state\)/,
    ],
    [{ errorBoundary: true }, /home: the page fell into its error boundary/],
    [{ pageErrors: ['TypeError: x is undefined'] }, /1 error\(s\) thrown in the page: TypeError/],
    [
      { consoleErrors: ['Failed to fetch dynamically imported module'] },
      /1 error\(s\) logged to the console: Failed to fetch/,
    ],
    [
      { cspViolations: ['script-src-elem blocked http://x/index.js'] },
      /1 Content Security Policy violation\(s\): script-src-elem/,
    ],
    [
      { failedRequests: ['http://x/assets/chunks/Page.js (404)'] },
      /1 request\(s\) failed: http:\/\/x\/assets\/chunks\/Page\.js \(404\)/,
    ],
    [{ stylesheets: [] }, /the shell links no stylesheet/],
    [
      { stylesheets: [{ href: 'http://x/style.css', loaded: false }], tokenApplied: false },
      /the stylesheet the shell links did not load: http:\/\/x\/style\.css/,
    ],
    [
      { tokenApplied: false },
      new RegExp(`${STYLESHEET_TOKEN} is not set on :root, so it was not applied`),
    ],
  ];
  for (const [seen, said] of cases) {
    const failures = renderFailures('home', clean(seen));
    assert.equal(failures.length, 1, `${JSON.stringify(seen)} → ${failures.join(' | ')}`);
    assert.match(failures[0], said);
  }
  // A page in its error boundary is not said to have run out of time.
  assert.deepEqual(
    renderFailures(
      'home',
      clean({ testidVisible: false, errorBoundary: true, shown: ['error-boundary'] }),
    ),
    [
      'home: its page never painted "home-page" (shown instead: error-boundary)',
      'home: the page fell into its error boundary',
    ],
  );
  // Many of one kind: the first three, and a sign there were more.
  const many = renderFailures('home', clean({ pageErrors: ['a', 'b', 'c', 'd'] }));
  assert.match(many[0], /4 error\(s\) thrown in the page: a; b; c; …$/);
});

test('a route of the build with no testid, or a testid with no route, is a gap', () => {
  assert.deepEqual(routeTableGaps(['home', 'orgs'], { home: 'h', orgs: 'o' }), []);
  assert.match(routeTableGaps(['home', 'new'], { home: 'h' }).join('\n'), /mounts "new"/);
  assert.match(routeTableGaps(['home'], { home: 'h', gone: 'g' }).join('\n'), /names "gone"/);
  assert.match(routeTableGaps([], { home: 'h' }).join('\n'), /mounts no route/);
});

test('the host in the page answers the org list a panel and the sidebar ask for', async () => {
  // Run here on a bare window: what a panel posts is enveloped, what the
  // sidebar posts is not, and only the org list is answered.
  const saved = { window: globalThis.window, document: globalThis.document };
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  try {
    hostScript({ answers: HOST_ANSWERS, orgs: RENDER_ORGS });
    const delivered = [];
    globalThis.window.addEventListener('message', (event) => delivered.push(event.data));
    const api = globalThis.window.acquireVsCodeApi();
    api.postMessage({
      protocolVersion: 1,
      correlationId: undefined,
      payload: { type: 'org:list', id: 'request-1' },
    });
    api.postMessage({ type: 'sidebar:requestOrgs' });
    api.postMessage({ protocolVersion: 1, payload: { type: 'settings:get', id: 'request-2' } });
    api.postMessage({ protocolVersion: 1, payload: { type: 'monitor:refresh', id: 'request-3' } });
    api.postMessage({ protocolVersion: 1, payload: { type: 'toString', id: 'request-4' } });
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(delivered.length, 3);
    assert.deepEqual(delivered[0], {
      type: 'org:list:response',
      id: 'render-check-1',
      correlationId: 'request-1',
      payload: { orgs: RENDER_ORGS },
    });
    assert.deepEqual(delivered[1], {
      type: 'org:list:response',
      payload: { orgs: RENDER_ORGS, selectedOrgId: RENDER_ORGS[0].id },
    });
    assert.equal(delivered[2].type, 'monitor:data');
    assert.equal(delivered[2].correlationId, 'request-3');
    api.setState({ kept: true });
    assert.deepEqual(api.getState(), { kept: true });

    const violation = new Event('securitypolicyviolation');
    Object.assign(violation, {
      effectiveDirective: 'script-src-elem',
      blockedURI: 'http://127.0.0.1:1/webview-dist/assets/index.js',
      sourceFile: '',
    });
    globalThis.document.dispatchEvent(violation);
    assert.deepEqual(globalThis.window.__SANDFORGE_RENDER_CHECK__.violations, [
      'script-src-elem blocked http://127.0.0.1:1/webview-dist/assets/index.js',
    ]);
  } finally {
    Object.assign(globalThis, saved);
    if (saved.window === undefined) delete globalThis.window;
    if (saved.document === undefined) delete globalThis.document;
  }
});

test('the host in the page hands its API out once, and throws on a second acquire as VS Code does', () => {
  // VS Code's own acquireVsCodeApi throws when called again in the same
  // webview: a bundle that acquires twice must fail here as it would there.
  const saved = { window: globalThis.window, document: globalThis.document };
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  try {
    hostScript({ answers: HOST_ANSWERS, orgs: RENDER_ORGS });
    const api = globalThis.window.acquireVsCodeApi();
    assert.throws(
      () => globalThis.window.acquireVsCodeApi(),
      /^Error: An instance of the VS Code API has already been acquired$/,
    );
    api.setState({ kept: true });
    assert.deepEqual(api.getState(), { kept: true });
  } finally {
    Object.assign(globalThis, saved);
    if (saved.window === undefined) delete globalThis.window;
    if (saved.document === undefined) delete globalThis.document;
  }
});

test('the shells come from the providers, rooted at webview-dist, on the files’ origin', async () => {
  // The providers run against plain objects standing for VS Code's: a
  // provider that starts calling something these do not have breaks here,
  // before a build, rather than in the render step.
  const extension = mkdtempSync(join(tmpdir(), 'sandforge-renders-test-'));
  const origin = 'http://127.0.0.1:4321';
  // The build's list of the chunks each page needs before it paints: a panel
  // shell links each one as a module preload, on the scripts' nonce. The
  // render does not notice their loss (the page then imports its chunks one
  // round after another), so this is where a provider that drops them fails.
  const preload = {
    home: ['assets/chunks/HomePage-a1B2c3.js'],
    forge: ['assets/chunks/ForgePage-d4E5f6.js', 'assets/chunks/Button-g7H8i9.js'],
  };
  try {
    mkdirSync(join(extension, 'webview-dist', 'assets'), { recursive: true });
    writeFileSync(
      join(extension, 'webview-dist', 'assets', 'preload.json'),
      JSON.stringify(preload),
    );
    const shells = await providerShells(extension, origin, ['home', 'forge']);
    assert.deepEqual([...shells.keys()], ['home', 'forge', SIDEBAR.moduleId]);
    for (const [name, shell] of shells) {
      assert.deepEqual(shell.roots, [join(extension, 'webview-dist')], name);
      const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(shell.html)?.[1];
      assert.ok(policy, `${name}: the shell carries no CSP`);
      assert.match(policy, new RegExp(`style-src ${origin} 'unsafe-inline'`), name);
      const nonce = /script-src 'nonce-([^']+)'/.exec(policy)?.[1];
      assert.ok(nonce, `${name}: the CSP allows scripts by no nonce`);
      const scripts = [...shell.html.matchAll(/<script([^>]*)>/gi)].map((match) => match[1]);
      assert.equal(scripts.length, 2, name);
      for (const attributes of scripts) assert.match(attributes, new RegExp(`nonce="${nonce}"`));
      // The sidebar has no entry in the list, and preloads nothing.
      const preloads = [...shell.html.matchAll(/<link\b[^>]*\brel="modulepreload"[^>]*>/g)].map(
        ([link]) => ({
          href: /\bhref="([^"]*)"/.exec(link)?.[1],
          nonce: /\bnonce="([^"]*)"/.exec(link)?.[1],
        }),
      );
      assert.deepEqual(
        preloads,
        (preload[name] ?? []).map((file) => ({ href: `${origin}/webview-dist/${file}`, nonce })),
        `${name}: the shell does not preload, on its nonce, each chunk preload.json lists for it`,
      );
    }
    const panel = shells.get('forge').html;
    assert.match(panel, /window\.__SANDFORGE_MODULE__="forge"/);
    assert.match(panel, new RegExp(`type="module" src="${origin}/webview-dist/assets/index\\.js"`));
    assert.match(panel, new RegExp(`href="${origin}/webview-dist/assets/style\\.css"`));
    const sidebar = shells.get(SIDEBAR.moduleId).html;
    assert.match(sidebar, /window\.__SANDFORGE_MODULE__="sidepanel"/);
    assert.match(sidebar, new RegExp(`src="${origin}/webview-dist/assets/sidepanel\\.js"`));
    assert.doesNotMatch(sidebar, /type="module"/);
    assert.match(sidebar, new RegExp(`href="${origin}/webview-dist/assets/sidepanel\\.css"`));
  } finally {
    rmSync(extension, { recursive: true, force: true });
  }
});

test('the render loads each page under the shell CSP, watched from before it loads', () => {
  // The render runs only in its own step, after a build: a page let past the
  // policy, or a listener attached once the page has loaded, would leave it
  // green there whatever the build does. Nothing else reads this.
  assert.doesNotMatch(SCRIPT, /bypassCSP|disable-web-security/i);
  const renderOne = /\nasync function renderOne\([\s\S]*?\n\}\n/.exec(SCRIPT)?.[0];
  assert.ok(renderOne, 'renderOne is not where this expects it in check-webview-renders.mjs');
  const at = (call) => {
    const index = renderOne.indexOf(call);
    assert.ok(index > -1, `renderOne no longer calls ${call}`);
    return index;
  };
  const loads = at('page.goto(');
  assert.ok(at('watchPage(page, seen)') < loads, 'the page is watched only once it has loaded');
  assert.ok(
    at('page.addInitScript(hostScript') < loads,
    'the host is injected only once the page has loaded',
  );
});

test('each report the browser makes of a page is one a render failure is said from', () => {
  // A stand-in for Playwright's page: the events it emits, with the parts of
  // each that are read. A listener dropped, or one that records where the
  // verdict does not look, leaves its sentence out.
  const page = new EventEmitter();
  const seen = clean({ failedRequests: [] });
  watchPage(page, seen);
  const message = (type, text) => ({ type: () => type, text: () => text });
  page.emit('pageerror', new Error('x is undefined\n    at index.js:1:1'));
  page.emit('console', message('error', 'The above error occurred in the <Page> component'));
  page.emit(
    'console',
    message(
      'error',
      "Refused to load the script 'http://x/a.js' because it violates the Content Security Policy",
    ),
  );
  // Said by the request listeners, with the file's address.
  page.emit(
    'console',
    message('error', 'Failed to load resource: the server responded with a status of 404'),
  );
  page.emit('console', message('warning', 'a warning is not an error'));
  page.emit('response', { url: () => 'http://x/ok.js', status: () => 200 });
  page.emit('response', { url: () => 'http://x/gone.js', status: () => 404 });
  // The file answered 404 is aborted too: one failure, by its status.
  page.emit('requestfailed', {
    url: () => 'http://x/gone.js',
    failure: () => ({ errorText: 'net::ERR_ABORTED' }),
  });
  page.emit('requestfailed', {
    url: () => 'http://x/cut.js',
    failure: () => ({ errorText: 'net::ERR_FAILED' }),
  });
  assert.deepEqual(renderFailures('home', seen), [
    'home: 1 error(s) thrown in the page: x is undefined',
    'home: 1 error(s) logged to the console: The above error occurred in the <Page> component',
    "home: 1 Content Security Policy violation(s): Refused to load the script 'http://x/a.js' because it violates the Content Security Policy",
    'home: 2 request(s) failed: http://x/gone.js (404); http://x/cut.js (net::ERR_FAILED)',
  ]);
});
