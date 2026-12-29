import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SUPPORTED_LOCALE_CODES } from '../core/i18n/localeBundles.js';
import { writePackagedLocales } from '../test/packagedLocales.js';
import { MODULE_COMMANDS } from './moduleCommands';
import { panelTitle, panelTitleOf } from './panelTitles';

/** The webview's own catalogues, which the navigation is read from. */
const SOURCES = join(__dirname, '..', '..', '..', 'webview', 'src', 'i18n', 'locales');

/** The same as the package carries them, which the panel's title is read from. */
let localesDir: string;

beforeAll(() => {
  localesDir = mkdtempSync(join(tmpdir(), 'panel-titles-'));
  writePackagedLocales(localesDir);
});

afterAll(() => {
  rmSync(localesDir, { recursive: true, force: true });
});

/** A locale's navigation labels, by module id. */
function navOf(locale: string): Record<string, string> {
  return (
    JSON.parse(readFileSync(join(SOURCES, `${locale}.json`), 'utf8')) as {
      nav: Record<string, string>;
    }
  ).nav;
}

describe('panelTitleOf', () => {
  it.each([
    ['fr', 'compare', 'SandForge: Comparaison'],
    ['de', 'frozen', 'SandForge: Eingefrorenes Dataset'],
    ['ja', 'compare', 'SandForge: 組織比較'],
  ] as const)('titles a panel in %s with its navigation label', async (locale, module, title) => {
    // "SandForge: Compare" in every language, beside a sidebar entry that
    // said Comparaison, Vergleich or 組織比較.
    expect(await panelTitleOf(localesDir, locale, module)).toBe(title);
  });

  it.each(SUPPORTED_LOCALE_CODES)(
    'titles every module’s panel in %s as its navigation names it',
    async (locale) => {
      const nav = navOf(locale);
      for (const { moduleId } of MODULE_COMMANDS) {
        expect({ moduleId, title: await panelTitleOf(localesDir, locale, moduleId) }).toEqual({
          moduleId,
          title: panelTitle(nav[moduleId]),
        });
      }
    },
  );

  it('names the page a panel went on to after its own, and the module alone for one with no name', async () => {
    expect(await panelTitleOf(localesDir, 'fr', 'recovery', 'checkpoint')).toBe(
      'SandForge: Remise en service › Points de contrôle',
    );
    expect(await panelTitleOf(localesDir, 'fr', 'recovery', 'welcome')).toBe(
      'SandForge: Remise en service',
    );
  });

  it('opens each panel under its English navigation label until its language is read', () => {
    const nav = navOf('en');
    expect(
      MODULE_COMMANDS.filter(({ moduleId, title }) => nav[moduleId] !== title).map(
        ({ moduleId, title }) => `${moduleId}: ${title} (nav: ${nav[moduleId]})`,
      ),
    ).toEqual([]);
  });

  it('gives no title for a module the catalogue does not name, nor where it cannot be read', async () => {
    expect(await panelTitleOf(localesDir, 'fr', 'nowhere')).toBeUndefined();
    expect(await panelTitleOf(join(localesDir, 'missing'), 'fr', 'compare')).toBeUndefined();
  });
});
