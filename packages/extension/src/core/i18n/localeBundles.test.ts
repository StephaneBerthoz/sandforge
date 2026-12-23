import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePackagedLocales } from '../../test/packagedLocales';
import { isSupportedLocaleCode, readLocaleBundle, SUPPORTED_LOCALE_CODES } from './localeBundles';
import { packCatalogue } from './packedCatalogue';

const SOURCES = join(__dirname, '..', '..', '..', '..', 'webview', 'src', 'i18n', 'locales');

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'locale-bundles-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const english = { nav: { seed: 'Seed' }, sidePanel: { noOrg: 'No org' } };

/** Writes a language's catalogue as the package carries it, beside the English one. */
async function writeTranslation(lng: string, catalogue: Record<string, unknown>): Promise<void> {
  await writeFile(join(dir, 'en.json'), JSON.stringify(english));
  await writeFile(join(dir, `${lng}.json`), JSON.stringify(packCatalogue(english, catalogue)));
}

describe('readLocaleBundle', () => {
  it('gives the six languages of a build as they were written, key for key', async () => {
    writePackagedLocales(dir);

    for (const lng of SUPPORTED_LOCALE_CODES) {
      const source: unknown = JSON.parse(await readFile(join(SOURCES, `${lng}.json`), 'utf8'));
      expect(await readLocaleBundle(dir, lng), lng).toStrictEqual(source);
    }
  });

  it('refuses a translation packed for other English texts than those beside it', async () => {
    await writeTranslation('fr', { nav: { seed: 'Seed' }, sidePanel: { noOrg: 'Aucune org' } });
    const reordered = { sidePanel: english.sidePanel, nav: english.nav };
    await writeFile(join(dir, 'en.json'), JSON.stringify(reordered));

    await expect(readLocaleBundle(dir, 'fr')).rejects.toThrow(/does not follow the keys/);
    await expect(readLocaleBundle(dir, 'en')).resolves.toEqual(reordered);
  });

  it('parses the catalogue of a language once, and hands the same one to every request', async () => {
    await writeTranslation('fr', { sidePanel: { noOrg: 'Aucune org' } });

    const first = await readLocaleBundle(dir, 'fr');
    // The file changes on disk: a second read would see it. The packaged
    // catalogues never change while the extension runs, so none is made.
    await writeTranslation('fr', { sidePanel: { noOrg: 'changed' } });
    const second = await readLocaleBundle(dir, 'fr');

    expect(first).toEqual({ sidePanel: { noOrg: 'Aucune org' } });
    expect(second).toBe(first);
  });

  it('keeps no failed read, so the next request reads the file again', async () => {
    await expect(readLocaleBundle(dir, 'de')).rejects.toThrow();

    await writeTranslation('de', { nav: { seed: 'Seed' } });
    await expect(readLocaleBundle(dir, 'de')).resolves.toEqual({ nav: { seed: 'Seed' } });
  });

  it('rejects a catalogue that is not JSON', async () => {
    await writeFile(join(dir, 'en.json'), JSON.stringify(english));
    await writeFile(join(dir, 'ja.json'), '{ not json');
    await expect(readLocaleBundle(dir, 'ja')).rejects.toThrow(SyntaxError);
  });
});

describe('isSupportedLocaleCode', () => {
  it('accepts the six shipped languages and nothing a path could hide in', () => {
    for (const lng of ['en', 'fr', 'de', 'es', 'ja', 'pt-BR']) {
      expect(isSupportedLocaleCode(lng)).toBe(true);
    }
    for (const lng of ['../fr', 'fr/../../x', 'pt-br', 'xx', 7, undefined]) {
      expect(isSupportedLocaleCode(lng)).toBe(false);
    }
  });
});
