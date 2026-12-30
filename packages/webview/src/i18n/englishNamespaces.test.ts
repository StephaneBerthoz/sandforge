import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { englishNamespaceLoaders } from 'virtual:english-catalogue';

import i18n from './index';
import en from './locales/en.json';
import panelCatalogue from './panelCatalogue';
import { ENGLISH_PIECES } from './englishPieces';
import { loadEnglishNamespaces, withEnglish } from './englishNamespaces';

/**
 * The tests start with the whole English catalogue; a panel starts with its
 * shell's namespaces. Each test here starts as a panel does, and the
 * catalogue is put back after it.
 */
beforeEach(() => {
  i18n.removeResourceBundle('en', 'translation');
  i18n.addResourceBundle('en', 'translation', panelCatalogue, true, true);
});

afterEach(() => {
  vi.restoreAllMocks();
  i18n.removeResourceBundle('en', 'translation');
  i18n.addResourceBundle('en', 'translation', en, true, true);
});

describe('the English of a part of the panel, loaded with it', () => {
  it('has a loader for every namespace a panel does not start with and every piece of one, and none for those it does', () => {
    // A panel holds its shell's namespaces from the start and never asks for
    // them: a loader of one built a chunk nothing fetched.
    const shell = Object.keys(panelCatalogue);
    expect(shell).toContain('common');
    expect(Object.keys(englishNamespaceLoaders).sort()).toEqual(
      [
        ...Object.keys(en).filter((namespace) => !shell.includes(namespace)),
        ...Object.keys(ENGLISH_PIECES),
      ].sort(),
    );
  });

  it('asks nothing for a namespace of the shell, which a panel starts with', async () => {
    await expect(loadEnglishNamespaces(['common', 'nav'])).resolves.toBeUndefined();
    expect(i18n.t('common.cancel')).toBe(en.common.cancel);
  });

  it('adds a namespace the panel does not hold yet, as the catalogue has it', async () => {
    expect(i18n.t('grappe.partitions')).toBe('grappe.partitions');
    await loadEnglishNamespaces(['grappe']);
    expect(i18n.t('grappe.partitions')).toBe(en.grappe.partitions);
    expect(i18n.getResourceBundle('en', 'translation')).toMatchObject({ grappe: en.grappe });
    // What the panel held stays.
    expect(i18n.t('common.cancel')).toBe(en.common.cancel);
  });

  it('asks nothing for a namespace held, and each namespace once', async () => {
    const grappe = vi.spyOn(englishNamespaceLoaders, 'grappe');
    const ai = vi.spyOn(englishNamespaceLoaders, 'ai');
    await loadEnglishNamespaces(['grappe']);
    await loadEnglishNamespaces(['grappe', 'ai']);
    await loadEnglishNamespaces(['ai']);
    expect(grappe).toHaveBeenCalledTimes(1);
    expect(ai).toHaveBeenCalledTimes(1);
  });

  it('refuses a namespace the catalogue does not have, rather than rendering its keys', async () => {
    await expect(
      loadEnglishNamespaces(['noSuchNamespace' as unknown as keyof typeof en]),
    ).rejects.toThrow('The English catalogue has no namespace "noSuchNamespace"');
  });

  it('gives those who ask for the same English at once the one fetch, and asks again after one that failed', async () => {
    const grappe = vi
      .spyOn(englishNamespaceLoaders, 'grappe')
      .mockRejectedValueOnce(new Error('the chunk did not come'));
    const both = await Promise.allSettled([
      loadEnglishNamespaces(['grappe']),
      loadEnglishNamespaces(['grappe']),
    ]);
    expect(both.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(grappe).toHaveBeenCalledTimes(1);
    await loadEnglishNamespaces(['grappe']);
    expect(grappe).toHaveBeenCalledTimes(2);
    expect(i18n.t('grappe.partitions')).toBe(en.grappe.partitions);
  });

  it('hands over what a part loaded once its English is in, and not before', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<{ default: Record<string, unknown> }>((resolve) => {
      release = () => resolve({ default: en.reports });
    });
    vi.spyOn(englishNamespaceLoaders, 'reports').mockReturnValue(held);
    let loaded: string | undefined;
    const load = withEnglish(() => Promise.resolve('the reports page'), ['reports']);
    const done = load().then((value) => {
      loaded = value;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(loaded).toBeUndefined();
    release?.();
    await done;
    expect(loaded).toBe('the reports page');
    expect(i18n.t('reports.title')).toBe(en.reports.title);
  });
});

/** What i18next holds of `runResults`, whose results' lines load apart from it. */
const runResults = (): unknown =>
  (i18n.getResourceBundle('en', 'translation') as { runResults?: unknown }).runResults;

describe('a piece of a namespace, loaded apart from it', () => {
  it('leaves its sections out of the namespace, and holds them alone', async () => {
    const { default: rest } = await englishNamespaceLoaders.runResults();
    const { default: written } = await englishNamespaceLoaders['runResults-written']();
    expect(rest).toHaveProperty('checkpoint');
    expect(rest).not.toHaveProperty('owners');
    expect(Object.keys(written).sort()).toEqual([...ENGLISH_PIECES['runResults-written']].sort());
    expect({ ...rest, ...written }).toEqual(en.runResults);
  });

  it.each([
    ['after it', ['runResults', 'runResults-written']],
    ['before it', ['runResults-written', 'runResults']],
  ] as const)(
    'is added under its namespace when it comes %s, each asked for once',
    async (_, order) => {
      const [first, second] = order;
      const asked = order.map((name) => vi.spyOn(englishNamespaceLoaders, name));
      await loadEnglishNamespaces([first]);
      expect(runResults()).not.toEqual(en.runResults);
      await loadEnglishNamespaces([second]);
      expect(runResults()).toEqual(en.runResults);
      expect(i18n.t('runResults.owners.title')).toBe(en.runResults.owners.title);
      expect(i18n.t('runResults.checkpoint.option.wayBack')).toBe(
        en.runResults.checkpoint.option.wayBack,
      );
      await loadEnglishNamespaces([...order]);
      for (const loader of asked) expect(loader).toHaveBeenCalledTimes(1);
    },
  );

  it('comes with its namespace asked for at the same time', async () => {
    await loadEnglishNamespaces(['runResults-written', 'runResults']);
    expect(runResults()).toEqual(en.runResults);
  });

  it('is asked for by the names the catalogue has, checked as the panel is built', () => {
    // @ts-expect-error No piece of that name.
    void withEnglish(() => Promise.resolve(), ['runResults-noSuchPiece']);
    // @ts-expect-error A section that comes with its namespace is not asked for apart.
    void withEnglish(() => Promise.resolve(), ['runResults-checkpoint']);
    void withEnglish(() => Promise.resolve(), ['runResults', 'runResults-written']);
  });
});
