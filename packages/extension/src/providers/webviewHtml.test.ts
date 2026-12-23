import { describe, it, expect } from 'vitest';
import {
  buildWebviewHtml,
  generateNonce,
  installSchemeOf,
  readConfiguredLanguage,
} from './webviewHtml';

function build(overrides?: Partial<Parameters<typeof buildWebviewHtml>[0]>): string {
  return buildWebviewHtml({
    cspSource: 'https://test.csp.source',
    scriptUri: { toString: () => 'vscode-webview://test/index.js' },
    styleUri: { toString: () => 'vscode-webview://test/style.css' },
    title: 'SandForge: monitor',
    moduleId: 'monitor',
    ...overrides,
  });
}

describe('generateNonce', () => {
  it('returns 32 base64url characters (24 random bytes)', () => {
    expect(generateNonce()).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it('produces distinct nonces on successive calls', () => {
    expect(generateNonce()).not.toBe(generateNonce());
  });
});

describe('readConfiguredLanguage', () => {
  it('reads both the flat and the nested settings-blob shapes', () => {
    expect(readConfiguredLanguage({ language: 'de' })).toBe('de');
    expect(readConfiguredLanguage({ settings: { language: 'pt-BR' } })).toBe('pt-BR');
  });

  it('returns undefined for unsupported, missing or malformed values', () => {
    expect(readConfiguredLanguage({ language: 'klingon' })).toBeUndefined();
    expect(readConfiguredLanguage({})).toBeUndefined();
    expect(readConfiguredLanguage(undefined)).toBeUndefined();
    expect(readConfiguredLanguage({ language: 42 })).toBeUndefined();
  });
});

describe('buildWebviewHtml', () => {
  it('enforces a strict CSP with a nonce-only script-src', () => {
    const html = build();
    expect(html).toContain("default-src 'none'");
    expect(html).toMatch(/script-src 'nonce-[A-Za-z0-9_-]{32}'/);
    expect(html).toContain("style-src https://test.csp.source 'unsafe-inline'");
    expect(html).toContain('font-src https://test.csp.source');
    expect(html).toContain('img-src https://test.csp.source data:;');
  });

  it('uses the same nonce in the CSP and both script tags', () => {
    const html = build();
    const cspNonce = /script-src 'nonce-([A-Za-z0-9_-]{32})'/.exec(html)?.[1];
    expect(cspNonce).toBeDefined();
    const tagNonces = [...html.matchAll(/<script nonce="([A-Za-z0-9_-]{32})"/g)].map((m) => m[1]);
    expect(tagNonces).toHaveLength(2);
    expect(tagNonces[0]).toBe(cspNonce);
    expect(tagNonces[1]).toBe(cspNonce);
  });

  it('loads the bundle as a module script when asked, and as a classic one otherwise', () => {
    // The panel bundle imports each page's chunk when it is shown, which only
    // a module script can do; the sidebar's is one classic file.
    expect(build({ moduleScript: true })).toMatch(
      /<script nonce="[A-Za-z0-9_-]{32}" type="module" src="vscode-webview:\/\/test\/index\.js"><\/script>/,
    );
    expect(build()).toMatch(
      /<script nonce="[A-Za-z0-9_-]{32}" src="vscode-webview:\/\/test\/index\.js"><\/script>/,
    );
    // The chunks run on the nonce of the module that imports them: no other
    // script source is opened for them.
    expect(build({ moduleScript: true })).toMatch(/script-src 'nonce-[A-Za-z0-9_-]{32}';/);
  });

  it('injects the module id before the bundle script', () => {
    const html = build({ moduleId: 'forge' });
    expect(html).toContain('window.__SANDFORGE_MODULE__="forge"');
    const injectIdx = html.indexOf('__SANDFORGE_MODULE__');
    const bundleIdx = html.indexOf('src="vscode-webview://test/index.js"');
    expect(injectIdx).toBeGreaterThan(-1);
    expect(bundleIdx).toBeGreaterThan(injectIdx);
  });

  it('stamps the configured language on <html lang>', () => {
    expect(build({ lang: 'ja' })).toContain('<html lang="ja">');
    expect(build({ lang: 'pt-BR' })).toContain('<html lang="pt-BR">');
  });

  it('falls back to en when the language is absent or unsupported', () => {
    expect(build()).toContain('<html lang="en">');
    expect(build({ lang: 'xx' })).toContain('<html lang="en">');
    // Config store values are hand-editable — an attribute breakout must not
    // survive the whitelist.
    expect(build({ lang: 'en"><script>alert(1)</script>' })).toContain('<html lang="en">');
    expect(build({ lang: 'en"><script>alert(1)</script>' })).not.toContain('alert(1)');
  });

  it('announces the VS Code display language before the bundle script', () => {
    const html = build({ editorLanguage: 'fr' });
    expect(html).toContain('window.__SANDFORGE_EDITOR_LANGUAGE__="fr"');
    const injectIdx = html.indexOf('__SANDFORGE_EDITOR_LANGUAGE__');
    const bundleIdx = html.indexOf('src="vscode-webview://test/index.js"');
    expect(bundleIdx).toBeGreaterThan(injectIdx);
    // Region tags are passed as VS Code reports them; the webview matches them.
    expect(build({ editorLanguage: 'pt-br' })).toContain(
      'window.__SANDFORGE_EDITOR_LANGUAGE__="pt-br"',
    );
  });

  it('announces no display language when the value is missing or not a language tag', () => {
    expect(build()).not.toContain('__SANDFORGE_EDITOR_LANGUAGE__');
    const hostile = build({ editorLanguage: 'fr";alert(1);"' });
    expect(hostile).not.toContain('__SANDFORGE_EDITOR_LANGUAGE__');
    expect(hostile).not.toContain('alert(1)');
    expect(build({ editorLanguage: 'x'.repeat(40) })).not.toContain(
      '__SANDFORGE_EDITOR_LANGUAGE__',
    );
  });

  it('announces the editor’s URI scheme before the bundle script, for its own install link', () => {
    const html = build({ uriScheme: 'vscode-insiders' });
    expect(html).toContain('window.__SANDFORGE_URI_SCHEME__="vscode-insiders"');
    expect(html.indexOf('__SANDFORGE_URI_SCHEME__')).toBeLessThan(
      html.indexOf('src="vscode-webview://test/index.js"'),
    );
  });

  it('announces no URI scheme when the value is missing or not a scheme', () => {
    expect(build()).not.toContain('__SANDFORGE_URI_SCHEME__');
    expect(build({ uriScheme: 'vscode";alert(1);"' })).not.toContain('__SANDFORGE_URI_SCHEME__');
    expect(build({ uriScheme: 'Vscode' })).not.toContain('__SANDFORGE_URI_SCHEME__');
    expect(build({ uriScheme: 'x'.repeat(40) })).not.toContain('__SANDFORGE_URI_SCHEME__');
  });

  it('announces what the links that open SandForge start with, and nothing of another shape', () => {
    const base = 'vscode-insiders://Publisher.sandforge';
    expect(build({ linkBase: base })).toContain(`window.__SANDFORGE_LINK_BASE__="${base}";`);
    expect(build()).not.toContain('__SANDFORGE_LINK_BASE__');
    for (const linkBase of [
      'vscode://Publisher.sandforge";alert(1);"',
      'vscode://Publisher.sandforge</script>',
      'vscode://Publisher',
      'vscode:Publisher.sandforge',
      `vscode://${'x'.repeat(400)}.sandforge`,
    ]) {
      expect(build({ linkBase }), linkBase.slice(0, 40)).not.toContain('__SANDFORGE_LINK_BASE__');
    }
  });

  it('announces no scheme in a window open on another machine, whose link would add the server to this one', () => {
    // The server runs `npx` and `sf` where it is added: on WSL, SSH or in a
    // container, both are the window's machine's, not the editor's own.
    expect(installSchemeOf({ uriScheme: 'vscode' })).toBe('vscode');
    for (const remoteName of ['wsl', 'ssh-remote', 'dev-container', 'codespaces']) {
      expect(installSchemeOf({ uriScheme: 'vscode', remoteName }), remoteName).toBeUndefined();
    }
  });

  it("links the page's chunks for the webview to fetch at once, on the scripts' nonce", () => {
    // Found one round of imports after another once index.js ran: Forge's
    // first paint waited on four rounds of fetches, a network round trip
    // each on a remote workspace.
    const html = build({
      preloadUris: [
        { toString: () => 'vscode-webview://test/assets/chunks/ForgePage-a1.js' },
        { toString: () => 'vscode-webview://test/assets/chunks/Button-b2.js?x=1&y="2"' },
      ],
    });
    const nonce = /script-src 'nonce-([^']+)'/.exec(html)?.[1];

    expect(html).toContain(
      `<link rel="modulepreload" nonce="${nonce}" href="vscode-webview://test/assets/chunks/ForgePage-a1.js">`,
    );
    expect(html).toContain(
      'href="vscode-webview://test/assets/chunks/Button-b2.js?x=1&amp;y=&quot;2&quot;"',
    );
    // In the head, ahead of the scripts that import them.
    expect(html.indexOf('modulepreload')).toBeLessThan(html.indexOf('</head>'));
  });

  it('links no chunk when none is given', () => {
    expect(build()).not.toContain('modulepreload');
  });

  it('renders title, stylesheet link and root container', () => {
    const html = build({ title: 'SandForge Sidebar', moduleId: 'sidepanel' });
    expect(html).toContain('<title>SandForge Sidebar</title>');
    expect(html).toContain('<link href="vscode-webview://test/style.css" rel="stylesheet">');
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('window.__SANDFORGE_MODULE__="sidepanel"');
  });
});
