import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { landingOf } from '../packages/extension/src/composition/editorLink.js';
import { MODULE_COMMANDS } from '../packages/extension/src/composition/moduleCommands.js';
import { PREBUILT_SEED_TEMPLATES } from '../packages/shared/src/constants/seed-templates.js';

/**
 * Documentation gate for the links that open SandForge: every one a page
 * writes opens a page this version has, on a template it ships, and
 * `links.md` lists them all.
 *
 * A link to a renamed page or template fails nowhere a maintainer sees: it is
 * the reader who lands on the launcher with a sentence. So each is read here
 * by the code that reads it in the editor.
 *
 * Run from the repo root: npx vitest run docs/links.docs.test.ts
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string =>
  readFileSync(resolve(REPO_ROOT, path), 'utf8').replace(/\r\n/g, '\n');

/** Every Markdown page under `dir`, the archive of withdrawn pages left out. */
function pagesUnder(dir: string): string[] {
  return readdirSync(resolve(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'archive' ? [] : pagesUnder(path);
    return entry.name.endsWith('.md') ? [path] : [];
  });
}

const PAGES = [
  'README.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'packages/extension/README.md',
  'packages/cli/README.md',
  'ci-examples/README.md',
  ...pagesUnder('docs'),
  ...pagesUnder('packages/extension/walkthrough'),
];

const MANIFEST = JSON.parse(read('packages/extension/package.json')) as {
  publisher: string;
  name: string;
};
const EXTENSION_ID = `${MANIFEST.publisher}.${MANIFEST.name}`;

/** The address that sends a browser on to the editor, with the link in its `url`. */
const REDIRECT = /https:\/\/(?:insiders\.)?vscode\.dev\/redirect[^\s)"'`<>|]*/g;

/** A link of the editor to an extension, in any scheme but the web's; its `<placeholder>` when it shows the format. */
const EDITOR_LINK =
  /\b(?!https?:)([a-z][a-z0-9+.-]*):\/\/([\w-]+\.[\w-]+)([^\s)"'`<>|]*)(<\w+>)?/gi;

/** A link to SandForge a page writes, and what keeps it from opening what it names. */
interface WrittenLink {
  link: string;
  fault?: 'id' | 'redirect' | 'page' | 'template';
}

/**
 * Whether a text means SandForge: its publisher or its name is enough, so that
 * a mistake in the other half is caught, not taken for another extension.
 */
const meansSandForge = (text: string): boolean =>
  new RegExp(`\\b${MANIFEST.publisher}\\.|\\.${MANIFEST.name}\\b`, 'i').test(text);

/** A link of the editor, read by the code that reads it there; an id counts whatever its case, as for the editor. */
function asTheEditorReads(link: string, id: string): WrittenLink {
  if (id.toLowerCase() !== EXTENSION_ID.toLowerCase()) return { link, fault: 'id' };
  const url = new URL(link);
  const { unknown } = landingOf({
    path: decodeURIComponent(url.pathname),
    query: decodeURIComponent(url.search.slice(1)),
  });
  return unknown ? { link, fault: unknown } : { link };
}

/** The links to SandForge in a text, written for the editor or through the redirect page. */
function linksOf(text: string): WrittenLink[] {
  const direct = [...text.replace(REDIRECT, '').matchAll(EDITOR_LINK)]
    .filter(([, , id, , placeholder]) => placeholder === undefined && meansSandForge(id))
    .map(([link, , id]) => asTheEditorReads(link, id));
  const sentOn = [...text.matchAll(REDIRECT)]
    .filter(([address]) => meansSandForge(address))
    .map(([address]) => {
      // That page takes the link from `url` alone, encoded once.
      const link = new URL(address).searchParams.get('url') ?? '';
      const [whole, , id] = [...link.matchAll(EDITOR_LINK)][0] ?? [];
      return whole !== undefined && whole === link
        ? asTheEditorReads(link, id)
        : { link: address, fault: 'redirect' as const };
    });
  return [...direct, ...sentOn];
}

describe('the links that open SandForge, in the pages', () => {
  const id = EXTENSION_ID;
  const encoded = encodeURIComponent;
  const seed = `vscode://${id}/seed?template=prebuilt-crm-starter`;

  it.each([
    ['the direct form', seed],
    ['the id in lower case, which the editor takes', `vscode-insiders://${id.toLowerCase()}/seed`],
    ['the redirect page', `[there](https://vscode.dev/redirect?url=${encoded(seed)})`],
    ['the redirect page of Insiders', `https://insiders.vscode.dev/redirect?url=${encoded(seed)}`],
    ['the format shown, its page left to fill in', `\`vscode://${id}/<page>\``],
    ["another extension's", 'vscode://other.extension/page https://vscode.dev/redirect?url=x'],
  ])('are taken in %s', (_form, text) => {
    expect(linksOf(text).filter(({ fault }) => fault !== undefined)).toEqual([]);
  });

  it.each([
    ['a page there is not', `vscode://${id}/teleport`, 'page'],
    ['a template there is not', `vscode://${id}/seed?template=gone`, 'template'],
    [
      'a template there is not, behind the redirect page',
      `https://vscode.dev/redirect?url=${encoded(`vscode://${id}/seed?template=gone`)}`,
      'template',
    ],
    ['a mistyped publisher', 'vscode://StephanBerthoz.sandforge/seed', 'id'],
    ['a mistyped extension', `vscode://${MANIFEST.publisher}.sandforg/seed`, 'id'],
    [
      'a mistyped publisher behind the redirect page',
      `https://vscode.dev/redirect?url=${encoded('vscode://StephanBerthoz.sandforge/seed')}`,
      'id',
    ],
    [
      'a link encoded twice',
      `https://vscode.dev/redirect?url=${encoded(encoded(seed))}`,
      'redirect',
    ],
    ['another parameter than url', `https://vscode.dev/redirect?uri=${encoded(seed)}`, 'redirect'],
    ['a link of no editor', `https://vscode.dev/redirect?url=${id}/seed`, 'redirect'],
  ])('are caught with %s', (_mistake, text, fault) => {
    expect(linksOf(text).map((found) => found.fault)).toEqual([fault]);
  });

  it('each open a page and a template this version has', () => {
    for (const page of PAGES) expect(existsSync(resolve(REPO_ROOT, page)), page).toBe(true);
    const found = PAGES.flatMap((page) => linksOf(read(page)).map((link) => ({ page, ...link })));
    // Positive control: the walk reaches the page about links and the guide.
    const holding = new Set(found.map(({ page }) => page));
    expect(holding).toContain(join('docs', 'links.md'));
    expect(holding).toContain(join('docs', 'getting-started.md'));

    expect(found.filter(({ fault }) => fault !== undefined)).toEqual([]);
  });

  it('are looked for on the page about security too, which shows their format', () => {
    expect(PAGES).toContain('SECURITY.md');
    expect(read('SECURITY.md')).toContain(`vscode://${id}/<page>`);
  });
});

describe('docs/links.md', () => {
  const PAGE = read('docs/links.md');
  const EN = JSON.parse(read('packages/webview/src/i18n/locales/en.json')) as {
    nav: Record<string, string>;
    seed: { gallery: Record<string, unknown>; quickSeed: Record<string, string> };
  };
  /** The rows of a table of the page whose first cell is a path. */
  const rows = [...PAGE.matchAll(/^\| `(\/[^`]+)`\s*\| (.+?)\s*\|$/gm)].map(([, path, opens]) => ({
    path,
    opens,
  }));

  it('lists every page a link opens, named as the launcher names it', () => {
    expect(rows.filter(({ path }) => !path.includes('?'))).toEqual(
      MODULE_COMMANDS.map(({ moduleId }) => ({ path: `/${moduleId}`, opens: EN.nav[moduleId] })),
    );
  });

  it('lists every template a link opens, named as its card names it', () => {
    /** An English text by its key: `seed.templates.crmStarter.name`. */
    const text = (key: string): unknown =>
      key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], EN);
    const listed = rows.filter(({ path }) => path.includes('?'));
    const shipped = PREBUILT_SEED_TEMPLATES.map(({ id, name }) => ({
      path: `/seed?template=${id}`,
      opens: text(name),
    }));
    expect(listed).toHaveLength(shipped.length);
    expect(listed).toEqual(expect.arrayContaining(shipped));
  });

  it('names the buttons as Seed shows them', () => {
    expect(PAGE).toContain(`**${String(EN.seed.gallery.copyLink)}**`);
    expect(PAGE).toContain(`**${String(EN.seed.gallery.export)}**`);
    expect(PAGE).toContain(`**${EN.seed.quickSeed.startSeeding}**`);
  });
});
