import { randomBytes } from 'node:crypto';
import { isSupportedLocaleCode, type SupportedLocaleCode } from '../core/i18n/localeBundles';

/**
 * Assets needed to render a SandForge webview HTML shell. URIs are expected
 * to be already resolved through `webview.asWebviewUri(...)` by the caller
 * (the panel manager and the sidebar provider resolve them differently,
 * which is why this helper takes the resolved values).
 */
export interface WebviewHtmlAssets {
  /** `webview.cspSource` of the target webview. */
  cspSource: string;
  /** Resolved URI of the React bundle (panels: `webview-dist/assets/index.js`, sidebar: `webview-dist/assets/sidepanel.js`). */
  scriptUri: { toString(): string };
  /** Resolved URI of the stylesheet (panels: `webview-dist/assets/style.css`, sidebar: `webview-dist/assets/sidepanel.css`). */
  styleUri: { toString(): string };
  /**
   * Load the bundle as a module script. The panel bundle is an ES module that
   * imports each page's chunk when the page is first shown; the sidebar's is a
   * single classic script.
   */
  moduleScript?: boolean;
  /** Content of the HTML `<title>` tag. */
  title: string;
  /** Module id injected as `window.__SANDFORGE_MODULE__` for routing. */
  moduleId: string;
  /**
   * BCP-47 code for `<html lang>`, i.e. the configured UI language. Assistive
   * tech reads the attribute of the *first paint*, before the bundle has
   * restored its language — so a hardcoded "en" makes a screen reader announce
   * six locales in an English voice. Unknown values fall back to `en`.
   */
  lang?: string;
  /**
   * `vscode.env.language`: the editor's display language, including a
   * "Configure Display Language" override. VS Code does not pass that override
   * on to webviews, whose `navigator.languages` is the OS locale, so the shell
   * announces it as `window.__SANDFORGE_EDITOR_LANGUAGE__` for the `auto`
   * language setting. Omitted unless it is a well-formed language tag.
   */
  editorLanguage?: string;
  /**
   * `vscode.env.uriScheme`: the scheme of the editor's own links, `vscode` or
   * `vscode-insiders` in VS Code. Announced as `window.__SANDFORGE_URI_SCHEME__`
   * for the page that offers the editor's own install link of the MCP server,
   * which only that scheme opens. Omitted unless it is a well-formed scheme.
   */
  uriScheme?: string;
  /**
   * What the links that open SandForge start with (`editorLinkBase`):
   * `vscode://<publisher>.<name>` in VS Code. Announced as
   * `window.__SANDFORGE_LINK_BASE__` for the page that copies such a link.
   * Omitted unless it is a scheme and an extension's id.
   */
  linkBase?: string;
  /**
   * Resolved URIs of the chunks the page needs before it paints, linked as
   * `<link rel="modulepreload">` on the scripts' nonce: the webview fetches
   * them all as the shell is read, where it found each chunk's imports only
   * once that chunk had been fetched and parsed, one round after another.
   * Fetched, not run: each runs when the bundle imports it, in its order.
   */
  preloadUris?: readonly { toString(): string }[];
}

/** `value` safe inside a double-quoted HTML attribute. */
function attribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * A BCP-47-shaped tag as VS Code reports it (`fr`, `pt-br`, `zh-tw`). The
 * shape check is what keeps the value safe inside the inline script: letters,
 * digits and hyphens only, and short.
 */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,3}$/;

/** A URI scheme, short: what keeps the editor's scheme safe inside the inline script. */
const URI_SCHEME = /^[a-z][a-z0-9+.-]{0,31}$/;

/** A scheme and an extension's id, short, for the same reason. */
const LINK_BASE = /^[a-z][a-z0-9+.-]{0,31}:\/\/[A-Za-z0-9-]{1,64}\.[A-Za-z0-9-]{1,64}$/;

/**
 * The scheme the page builds the editor's install link of the MCP server on,
 * or none in a window open on another machine (WSL, SSH, a container): the
 * server runs `npx` and `sf` on the machine it is added to, and nothing says
 * the link adds it to the window's rather than to the one the editor runs on.
 * Such a window keeps the line and the `.mcp.json` entry, read where the
 * project is.
 *
 * @param env - `vscode.env`, or the part of it this reads.
 */
export function installSchemeOf(env: {
  readonly uriScheme: string;
  readonly remoteName?: string | undefined;
}): string | undefined {
  return env.remoteName === undefined ? env.uriScheme : undefined;
}

/**
 * Extract the configured UI language from the `settings` config category.
 *
 * Layout is historical baggage, same as the webview's `readLanguageCandidate`:
 * current builds save the whole settings object under a `settings` key
 * (`{settings: {language}}`), older builds wrote `language` as a flat category
 * key. Both shapes are read; anything else yields `undefined` so the caller
 * keeps the default.
 */
export function readConfiguredLanguage(settings: unknown): SupportedLocaleCode | undefined {
  const blob = settings as Record<string, unknown> | null | undefined;
  const nested = blob?.['settings'] as Record<string, unknown> | null | undefined;
  const candidate = blob?.['language'] ?? nested?.['language'];
  return isSupportedLocaleCode(candidate) ? candidate : undefined;
}

/**
 * Generate a cryptographically-random ~32-character nonce for CSP script tags.
 * Uses node:crypto so the nonce is unguessable — Math.random is a PRNG and
 * predictable enough that an adversary who derives the seed could bypass CSP.
 */
export function generateNonce(): string {
  return randomBytes(24).toString('base64url');
}

/**
 * Build the HTML shell shared by full-editor panels and the sidebar view.
 * Strict CSP: default-src 'none', scripts only via nonce, styles via the
 * webview origin + 'unsafe-inline' (the dialog scroll lock inserts a <style>
 * element at runtime and a few components render <style> blocks; SECURITY.md
 * lists them). Both script tags share one nonce; the module id and the editor
 * display language are injected before the bundle loads. A module bundle runs
 * after the document is parsed, so after that inline script too, and the
 * chunks it imports run on the nonce of the script that imports them: the
 * policy names no other script source.
 */
export function buildWebviewHtml(assets: WebviewHtmlAssets): string {
  const {
    cspSource,
    scriptUri,
    styleUri,
    moduleScript,
    title,
    moduleId,
    lang,
    editorLanguage,
    uriScheme,
    linkBase,
    preloadUris = [],
  } = assets;
  const nonce = generateNonce();
  const preloads = preloadUris
    .map(
      (uri) => `\n  <link rel="modulepreload" nonce="${nonce}" href="${attribute(String(uri))}">`,
    )
    .join('');
  // Whitelisted, never interpolated raw: the value originates in a
  // hand-editable config store and lands inside an HTML attribute.
  const htmlLang = isSupportedLocaleCode(lang) ? lang : 'en';
  const editorLanguageScript =
    typeof editorLanguage === 'string' && LANGUAGE_TAG.test(editorLanguage)
      ? `window.__SANDFORGE_EDITOR_LANGUAGE__="${editorLanguage}";`
      : '';
  const uriSchemeScript =
    typeof uriScheme === 'string' && URI_SCHEME.test(uriScheme)
      ? `window.__SANDFORGE_URI_SCHEME__="${uriScheme}";`
      : '';
  const linkBaseScript =
    typeof linkBase === 'string' && LINK_BASE.test(linkBase)
      ? `window.__SANDFORGE_LINK_BASE__="${linkBase}";`
      : '';

  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${cspSource}; img-src ${cspSource} data:;">
  <link href="${String(styleUri)}" rel="stylesheet">${preloads}
  <title>${title}</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}">window.__SANDFORGE_MODULE__="${moduleId}";${editorLanguageScript}${uriSchemeScript}${linkBaseScript}</script>
  <script nonce="${nonce}"${moduleScript ? ' type="module"' : ''} src="${String(scriptUri)}"></script>
</body>
</html>`;
}
