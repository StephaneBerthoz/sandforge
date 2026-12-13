import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import {
  CHANGELOG_URL,
  MAX_HIGHLIGHTS,
  WhatsNewPage,
  WHATS_NEW,
  featureReleasesBefore,
  releaseToShow,
} from './WhatsNewPage';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';

/** The extension manifest, which names the publisher and the extension the Marketplace lists. */
const manifest = JSON.parse(
  readFileSync(resolve(__dirname, '..', '..', '..', '..', 'extension', 'package.json'), 'utf8'),
) as { publisher: string; name: string };

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // The values passed to a sentence show beside its key, in their order.
    t: (key: string, fallback?: unknown) =>
      typeof fallback === 'string'
        ? fallback
        : typeof fallback === 'object' && fallback !== null
          ? `${key}(${Object.values(fallback).map(String).join(',')})`
          : key,
    i18n: { changeLanguage: vi.fn() },
  }),
}));

const mockNavigate = vi.fn();
/* The version last opened, as the extension sent it with whats-new:show. */
const mockSince = vi.hoisted(() => ({ value: '' }));
/* Whether the page was asked from Help, where a release that lists nothing shows the one before. */
const mockStandIn = vi.hoisted(() => ({ value: false }));
vi.mock('../../stores/useAppStore', () => ({
  useAppStore: (
    selector: (s: {
      navigate: typeof mockNavigate;
      whatsNewSince: string;
      whatsNewStandIn: boolean;
    }) => unknown,
  ) =>
    selector({
      navigate: mockNavigate,
      whatsNewSince: mockSince.value,
      whatsNewStandIn: mockStandIn.value,
    }),
}));

/** The releases the table lists, newest first, read from it: a release added to it changes none of these tests. */
const RELEASES = Object.keys(WHATS_NEW).sort((a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const delta = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
});

/** The newest release listed: a version that has highlights to show. */
const LISTED = RELEASES[0] ?? '';

/** The `n`th release listed, counted from the newest (0). */
const listed = (n: number): string => {
  const version = RELEASES[n];
  if (version === undefined) throw new Error(`the table lists fewer than ${n + 1} releases`);
  return version;
};

/** A version's major and minor numbers. */
const minorOf = (version: string): [number, number] => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return [major, minor];
};

/** A patch release of `version`, which lists nothing of its own. */
const patchOf = (version: string): string => {
  const [major, minor] = minorOf(version);
  return `${major}.${minor}.4`;
};

/** A feature release `back` minors before `version`, which the table may no longer list. */
const minorsBefore = (version: string, back: number): string => {
  const [major, minor] = minorOf(version);
  return `${major}.${minor - back}.0`;
};

/** The cards the page shows. */
const cards = (): string[] =>
  [...document.querySelectorAll('[data-testid^="feature-"]')].map(
    (node) => node.getAttribute('data-testid') ?? '',
  );

describe('WhatsNewPage', () => {
  beforeEach(() => {
    mockStandIn.value = false;
    mockNavigate.mockClear();
    mockSince.value = '';
  });

  it('should render the page', () => {
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);
    expect(screen.getByTestId('whats-new-page')).toBeDefined();
  });

  it('should display the version number', () => {
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);
    expect(screen.getByText(`SandForge v${LISTED}`)).toBeDefined();
  });

  it('should display the title', () => {
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);
    expect(screen.getByText('onboarding.whatsNewTitle')).toBeDefined();
  });

  it('keys every highlight list by a feature release', () => {
    // A patch release adds no highlights: the extension opens What's New on
    // every version change, and an entry per patch showed the panel twice in
    // a day. The release check refuses a feature release without its entry.
    for (const version of Object.keys(WHATS_NEW)) {
      expect(version).toMatch(/^\d+\.\d+\.0$/);
    }
  });

  it('names a catalogue entry for every highlight of every release', () => {
    // A key with no entry renders as itself, so a typo ships as
    // "onboarding.whatsNew.speed" on the panel every upgrader sees.
    const lookup = (key: string) =>
      key
        .split('.')
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown> | undefined)?.[part],
          en as unknown,
        );
    for (const [version, features] of Object.entries(WHATS_NEW)) {
      for (const feature of features) {
        expect(lookup(feature.titleKey), `${version} › ${feature.titleKey}`).toBeTypeOf('string');
        expect(lookup(feature.descKey), `${version} › ${feature.descKey}`).toBeTypeOf('string');
      }
    }
  });

  it('keeps in each catalogue the highlights of the releases the table lists, and no other', () => {
    // The catalogues held 426 highlight texts in six languages for 95
    // releases; the table keeps six, and a text it no longer names is read
    // by no one.
    const named = new Set(
      Object.values(WHATS_NEW).flatMap((features) =>
        features.flatMap((feature) => [feature.titleKey, feature.descKey]),
      ),
    );
    for (const [locale, catalogue] of Object.entries({ en, fr, de, es, 'pt-BR': ptBR, ja })) {
      const held = Object.keys(catalogue.onboarding.whatsNew).map(
        (key) => `onboarding.whatsNew.${key}`,
      );
      expect(
        held.filter((key) => !named.has(key)),
        locale,
      ).toEqual([]);
      expect(held.length, locale).toBe(named.size);
    }
  });

  it('renders the highlights listed for its own version', () => {
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);
    for (const feature of WHATS_NEW[LISTED] ?? []) {
      expect(screen.getByText(feature.titleKey)).toBeDefined();
      expect(screen.getByText(feature.descKey)).toBeDefined();
    }
  });

  it('shows nothing and closes itself when its version has no highlights', () => {
    const onDismiss = vi.fn();
    const { container } = render(<WhatsNewPage version="1.22.0" onDismiss={onDismiss} />);
    // An upgrade to a release with no entry used to show another release's
    // list, stamped with the current version number.
    expect(screen.queryByTestId('whats-new-page')).toBeNull();
    expect(container.textContent).toBe('');
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('does not close itself when its version has highlights', () => {
    const onDismiss = vi.fn();
    render(<WhatsNewPage version={LISTED} onDismiss={onDismiss} />);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('should render the dismiss button', () => {
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);
    expect(screen.getByTestId('whats-new-dismiss')).toBeDefined();
  });

  it('should call onDismiss when the dismiss button is clicked', () => {
    const onDismiss = vi.fn();
    render(<WhatsNewPage version={LISTED} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByTestId('whats-new-dismiss'));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('draws each highlight with the icon of its category', () => {
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);
    const features = WHATS_NEW[LISTED] ?? [];
    for (const category of ['feature', 'fix', 'improvement'] as const) {
      expect(screen.queryAllByTestId(`icon-${category}`)).toHaveLength(
        features.filter((feature) => feature.category === category).length,
      );
    }
  });

  it('offers Try it now on a highlight that names a page, and goes there', () => {
    const features = WHATS_NEW[LISTED] ?? [];
    const leading = features.find((feature) => feature.navigateTo !== undefined);
    if (!leading) throw new Error(`${LISTED} names no page`);
    const onDismiss = vi.fn();
    render(<WhatsNewPage version={LISTED} onDismiss={onDismiss} />);
    for (const feature of features) {
      expect(screen.queryByTestId(`try-it-${feature.titleKey}`) !== null, feature.titleKey).toBe(
        feature.navigateTo !== undefined,
      );
    }
    fireEvent.click(screen.getByTestId(`try-it-${leading.titleKey}`));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(mockNavigate).toHaveBeenCalledWith(leading.navigateTo);
  });

  it('links the full changelog to the Changelog tab of the Marketplace page', () => {
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);
    // A button with no handler: clicking "View full changelog" did nothing.
    const link = screen.getByTestId('changelog-link');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe(CHANGELOG_URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.textContent).toContain('onboarding.viewChangelog');
  });

  it('names the extension the manifest publishes in the changelog address', () => {
    expect(CHANGELOG_URL).toBe(
      `https://marketplace.visualstudio.com/items/${manifest.publisher}.${manifest.name}/changelog`,
    );
  });

  it('shows the newest release since the version last opened, and counts the ones before it in a line to the changelog', () => {
    // An upgrade over three releases showed the three, one under the other;
    // from 1.70.0 to 1.89.0 that was 97 cards.
    mockSince.value = listed(3);
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);

    expect(screen.getByTestId(`release-${LISTED}`)).toBeDefined();
    for (const older of [listed(1), listed(2), listed(3)]) {
      expect(screen.queryByTestId(`release-${older}`)).toBeNull();
    }
    expect(cards()).toEqual((WHATS_NEW[LISTED] ?? []).map((f) => `feature-${f.titleKey}`));
    const before = screen.getByTestId('whats-new-before');
    expect(before.tagName).toBe('A');
    expect(before.getAttribute('href')).toBe(CHANGELOG_URL);
    expect(before.getAttribute('target')).toBe('_blank');
    const counted = minorOf(LISTED)[1] - minorOf(listed(3))[1] - 1;
    expect(counted).toBe(2);
    expect(before.textContent).toBe(`onboarding.whatsNewBefore(${counted},${listed(3)})`);
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
  });

  it('from a version long before the table, shows five cards at most and the line of the versions before', () => {
    // The table no longer lists the releases a year-old version brought, and
    // the line counts them from the version numbers.
    const since = minorsBefore(LISTED, 19);
    mockSince.value = since;
    render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);

    expect(cards().length).toBeGreaterThan(0);
    expect(cards().length).toBeLessThanOrEqual(MAX_HIGHLIGHTS);
    expect(MAX_HIGHLIGHTS).toBe(5);
    expect(screen.getByTestId('whats-new-before').textContent).toBe(
      `onboarding.whatsNewBefore(18,${since})`,
    );
  });

  it('caps a release with more than five highlights at five', () => {
    const many = [...(WHATS_NEW[LISTED] ?? []), ...(WHATS_NEW[listed(1)] ?? [])];
    expect(many.length).toBeGreaterThan(MAX_HIGHLIGHTS);
    const table = WHATS_NEW as Record<string, (typeof many)[number][]>;
    const kept = table[LISTED];
    table[LISTED] = many;
    try {
      render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);
      expect(cards()).toEqual(many.slice(0, MAX_HIGHLIGHTS).map((f) => `feature-${f.titleKey}`));
    } finally {
      if (kept) table[LISTED] = kept;
    }
  });

  it('shows the release an upgrade skipped even when the current one lists nothing', () => {
    const onDismiss = vi.fn();
    mockSince.value = listed(2);
    render(<WhatsNewPage version={patchOf(LISTED)} onDismiss={onDismiss} />);

    expect(screen.getByTestId(`release-${LISTED}`)).toBeDefined();
    expect(screen.getByText(`SandForge v${patchOf(LISTED)}`)).toBeDefined();
    expect(screen.getByTestId('whats-new-before').textContent).toBe(
      `onboarding.whatsNewBefore(1,${listed(2)})`,
    );
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('shows the current release alone, with no line, after a one-release upgrade', () => {
    for (const since of [listed(1), patchOf(listed(1))]) {
      cleanup();
      mockSince.value = since;
      render(<WhatsNewPage version={LISTED} onDismiss={vi.fn()} />);

      expect(screen.getByTestId(`release-${LISTED}`)).toBeDefined();
      expect(screen.queryByTestId('whats-new-before')).toBeNull();
    }
  });

  it('shows the current release alone when the version last opened is unknown, later or not a version', () => {
    for (const since of [undefined, '', patchOf(LISTED), 'next']) {
      expect(releaseToShow(LISTED, since)?.version).toBe(LISTED);
      expect(featureReleasesBefore(LISTED, since)).toBe(0);
    }
  });

  it('counts the feature releases between two versions of a major, and none across majors', () => {
    expect(featureReleasesBefore('1.89.0', '1.70.0')).toBe(18);
    expect(featureReleasesBefore('1.89.0', '1.88.3')).toBe(0);
    expect(featureReleasesBefore('1.89.0', '1.87.5')).toBe(1);
    // The releases 1.x had after 1.95.0 are not known from 2.1.0: the
    // changelog link below lists them.
    expect(featureReleasesBefore('2.1.0', '1.95.0')).toBe(0);
    expect(featureReleasesBefore('1.89.0', '1.90.0')).toBe(0);
  });

  it('leaves out of the count the feature release that was never published', () => {
    // 1.48.0 was followed by 1.50.0: no tag, no changelog entry, no highlight
    // for 1.49.0. From 1.48.0 the line said 40 releases where the changelog
    // holds 39.
    expect(featureReleasesBefore('1.89.0', '1.48.0')).toBe(39);
    expect(featureReleasesBefore('1.89.0', '1.49.2')).toBe(39);
    expect(featureReleasesBefore('1.50.0', '1.48.0')).toBe(0);
    expect(featureReleasesBefore('1.51.0', '1.47.0')).toBe(2);
  });

  it('shows the newest release listed before a patch release that lists nothing, as Help asks with no version last opened', () => {
    const patch = patchOf(LISTED);
    expect(WHATS_NEW[patch]).toBeUndefined();
    expect(releaseToShow(patch, undefined, true)?.version).toBe(LISTED);
    expect(releaseToShow(patch, '', true)?.version).toBe(LISTED);
    expect(releaseToShow('0.0.1', undefined, true)).toBeUndefined();
    expect(releaseToShow('next', undefined, true)).toBeUndefined();
    // After an update, a release with nothing of its own still shows nothing.
    expect(releaseToShow(patch)).toBeUndefined();
  });

  it('shows from Help the release a patch release stands for, and closes on an update to it', () => {
    const onDismiss = vi.fn();
    mockStandIn.value = true;
    const { unmount } = render(<WhatsNewPage version={patchOf(LISTED)} onDismiss={onDismiss} />);
    expect(screen.getByTestId(`release-${LISTED}`)).toBeDefined();
    expect(screen.queryByTestId('whats-new-before')).toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();
    unmount();
    mockStandIn.value = false;
    render(<WhatsNewPage version={patchOf(LISTED)} onDismiss={onDismiss} />);
    expect(screen.queryByTestId('whats-new-page')).toBeNull();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('closes itself when no release since the version last opened lists anything', () => {
    const onDismiss = vi.fn();
    mockSince.value = LISTED;
    render(<WhatsNewPage version={patchOf(LISTED)} onDismiss={onDismiss} />);

    expect(screen.queryByTestId('whats-new-page')).toBeNull();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('compares versions by their numbers, not as text', () => {
    // As text, 1.100.0 sorts before 1.89.0 and 1.9.0 after it.
    const [major] = minorOf(LISTED);
    expect(releaseToShow(`${major}.100.0`, `${major}.9.0`)?.version).toBe(LISTED);
    // 1.10.0 to 1.99.0, but 1.49.0, which was never published.
    expect(featureReleasesBefore('1.100.0', '1.9.0')).toBe(89);
  });
});

/**
 * A highlight says in one sentence what a release lets you do
 * and where: in a module, a terminal, a CI job, sf or an AI agent.
 *
 * 1.82.0 first shipped five descriptions of 239 to 646 characters in English,
 * up to 801 in French, each a paragraph of flags, sandforge.yaml keys,
 * conditions and caveats, on the panel every upgrader opens. They were
 * rewritten to one sentence each; flags, keys, conditions and what is not yet
 * proven belong to the changelog and the guides. The table lists no release
 * before 1.82.0 any more: the rule holds for every release it lists.
 *
 * Each cap leaves a little room above the rewritten 1.82.0 lines, and none
 * for a second clause of options:
 *  - English, 170 characters: one sentence of about 160, as asked; the 1.82.0
 *    descriptions run 136 to 160;
 *  - French, German, Spanish and Brazilian Portuguese, 230: the same sentence
 *    runs up to a third longer in them, 151 to 209 for 1.82.0;
 *  - Japanese, 130: it writes the sentence in about 60% of the English
 *    characters, 79 to 119 for 1.82.0, so the Latin-script cap would never
 *    hold it back;
 *  - an English title, 40 characters, and five highlights per release.
 */
describe("What's New stays short", () => {
  const MAX_TITLE_EN = 40;
  const MAX_DESCRIPTION: Readonly<Record<string, number>> = {
    en: 170,
    fr: 230,
    de: 230,
    es: 230,
    'pt-BR': 230,
    ja: 130,
  };
  const CATALOGUES: Readonly<Record<string, unknown>> = { en, fr, de, es, 'pt-BR': ptBR, ja };

  /** The text a catalogue holds under a dotted key. */
  const textOf = (catalogue: unknown, key: string): string =>
    String(
      key
        .split('.')
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown> | undefined)?.[part],
          catalogue,
        ),
    );

  /** Characters as a reader counts them, a Japanese one as one. */
  const lengthOf = (text: string): number => [...text].length;

  const lightReleases = Object.entries(WHATS_NEW);

  it('caps the descriptions of every language the panel ships in', () => {
    const shipped = readdirSync(resolve(__dirname, '..', '..', 'i18n', 'locales'))
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.replace(/\.json$/, ''))
      .sort();
    expect(Object.keys(MAX_DESCRIPTION).sort()).toEqual(shipped);
    expect(Object.keys(CATALOGUES).sort()).toEqual(shipped);
  });

  it('lists five highlights at most per release', () => {
    const over = lightReleases
      .filter(([, features]) => features.length > MAX_HIGHLIGHTS)
      .map(([version, features]) => `${version}: ${features.length} highlights`);
    expect(over, `more than ${MAX_HIGHLIGHTS} highlights`).toEqual([]);
  });

  it('keeps an English highlight title to 40 characters', () => {
    const over = lightReleases.flatMap(([version, features]) =>
      features
        .map((feature) => [feature.titleKey, lengthOf(textOf(en, feature.titleKey))] as const)
        .filter(([, length]) => length > MAX_TITLE_EN)
        .map(([key, length]) => `${version} ${key}: ${length} characters`),
    );
    expect(over, `English titles over ${MAX_TITLE_EN} characters`).toEqual([]);
  });

  it('keeps each highlight description to one short sentence in every language', () => {
    const over: string[] = [];
    for (const [locale, catalogue] of Object.entries(CATALOGUES)) {
      const cap = MAX_DESCRIPTION[locale] ?? 0;
      for (const [version, features] of lightReleases) {
        for (const feature of features) {
          const length = lengthOf(textOf(catalogue, feature.descKey));
          if (length > cap) {
            over.push(`${locale} ${version} ${feature.descKey}: ${length} characters, cap ${cap}`);
          }
        }
      }
    }
    expect(
      over,
      "a What's New description says what one can do and where; flags, config keys and caveats go to the changelog",
    ).toEqual([]);
  });
});
