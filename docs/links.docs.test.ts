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
const REDIRECT = /https:\/\/(?:insiders\.)?vscode\.dev\/redirect\?[^\s)"'`<>|]+/g;

/** A link of the editor to an extension, in any scheme but the web's; its `<placeholder>` when it shows the format. */
const EDITOR_LINK =
  /\b(?!https?:)([a-z][a-z0-9+.-]*):\/\/([\w-]+\.[\w-]+)([^\s)"'`<>|]*)(<\w+>)?/gi;

/** The links that open SandForge in a text, as they reach the editor. */
function linksOf(text: string): string[] {
  const direct = text.replace(REDIRECT, '');
  const sentOn = [...text.matchAll(REDIRECT)].map(
    ([address]) => new URL(address).searchParams.get('url') ?? '',
  );
  return [direct, ...sentOn].flatMap((part) =>
    [...part.matchAll(EDITOR_LINK)]
      .filter(([, , id, , placeholder]) => placeholder === undefined && sameId(id))
      .map(([link]) => link),
  );
}

/** Whether an id is SandForge's, as the editor compares them: whatever the case. */
const sameId = (id: string): boolean => id.toLowerCase() === EXTENSION_ID.toLowerCase();

/** What a link opens, read by the code that reads it in the editor. */
function landingOfLink(link: string): ReturnType<typeof landingOf> {
  const url = new URL(link);
  return landingOf({
    path: decodeURIComponent(url.pathname),
    query: decodeURIComponent(url.search.slice(1)),
  });
}

describe('the links that open SandForge, in the pages', () => {
  it('are found whichever way they are written, and one to nowhere is caught', () => {
    const id = EXTENSION_ID;
    const text = `
      vscode://${id}/<page> and \`vscode://${id}/teleport\`
      [there](https://vscode.dev/redirect?url=vscode%3A%2F%2F${id}%2Fseed%3Ftemplate%3Dgone)
      vscode-insiders://${id.toLowerCase()}/seed vscode://other.extension/page https://example.com/x`;
    const links = linksOf(text);
    expect(links).toEqual([
      `vscode://${id}/teleport`,
      `vscode-insiders://${id.toLowerCase()}/seed`,
      `vscode://${id}/seed?template=gone`,
    ]);
    expect(links.map((link) => landingOfLink(link).unknown)).toEqual([
      'page',
      undefined,
      'template',
    ]);
  });

  it('each open a page and a template this version has', () => {
    for (const page of PAGES) expect(existsSync(resolve(REPO_ROOT, page)), page).toBe(true);
    const found = PAGES.flatMap((page) => linksOf(read(page)).map((link) => ({ page, link })));
    // Positive control: the walk reaches the page about links and the guide.
    const holding = new Set(found.map(({ page }) => page));
    expect(holding).toContain(join('docs', 'links.md'));
    expect(holding).toContain(join('docs', 'getting-started.md'));

    const broken = found.filter(({ link }) => landingOfLink(link).unknown !== undefined);
    expect(broken).toEqual([]);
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
