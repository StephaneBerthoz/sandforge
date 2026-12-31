import { afterEach, describe, expect, it } from 'vitest';

import { formatNumber } from '../utils/formatters';

import i18n, { SUPPORTED_LANGUAGES } from './index';
import { countFormatter } from './countFormat';
import en from './locales/en.json';
import fr from './locales/fr.json';
import de from './locales/de.json';
import es from './locales/es.json';
import ja from './locales/ja.json';
import ptBR from './locales/pt-BR.json';

/**
 * The number a sentence counts is written as every other number on screen.
 *
 * About 600 strings interpolate `{{count}}` and i18next wrote it bare: the
 * Seed gallery card read "7,600 records" in its description and "7600
 * records" on the badge under it, "3.800 Datensätze" above "3800 Datensätze"
 * in German. Every number is now grouped in the language of the interface; the
 * plural is still chosen on the number, and what counts nothing — a line, a
 * process, the seed of a draw — stays as written.
 */

const BUNDLES: Record<string, Record<string, unknown>> = {
  en,
  fr,
  de,
  es,
  ja,
  'pt-BR': ptBR,
};

async function speak(lng: string): Promise<void> {
  if (lng !== 'en' && !i18n.hasResourceBundle(lng, 'translation')) {
    i18n.addResourceBundle(lng, 'translation', BUNDLES[lng], true, true);
  }
  await i18n.changeLanguage(lng);
}

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('the count a sentence interpolates', () => {
  it('is grouped as its language groups a number: 7,600, 7 600, 7.600', async () => {
    expect(i18n.t('seed.gallery.records', { count: 7600 })).toBe('7,600 records');

    await speak('fr');
    // French groups with a narrow no-break space, as Intl writes it.
    expect(i18n.t('seed.gallery.records', { count: 7600 })).toBe('7 600 enregistrements');

    await speak('de');
    expect(i18n.t('seed.gallery.records', { count: 7600 })).toBe('7.600 Datensätze');
  });

  it('reads as the number the same card writes through formatNumber, in all six languages', async () => {
    for (const lng of SUPPORTED_LANGUAGES) {
      await speak(lng);
      for (const count of [7600, 17600, 1234567]) {
        expect(i18n.t('seed.gallery.records', { count }), `${lng} ${count}`).toContain(
          formatNumber(count),
        );
      }
    }
  });

  it('still takes its singular or plural from the number, not from the text it is written as', async () => {
    expect(i18n.t('seed.gallery.records', { count: 1 })).toBe('1 record');
    expect(i18n.t('seed.gallery.records', { count: 1000 })).toBe('1,000 records');

    await speak('fr');
    expect(i18n.t('seed.gallery.records', { count: 1 })).toBe('1 enregistrement');
    expect(i18n.t('seed.gallery.records', { count: 1000 })).toBe('1 000 enregistrements');
  });

  it('writes a count under a thousand as it did', () => {
    expect(i18n.t('seed.gallery.records', { count: 999 })).toBe('999 records');
    expect(i18n.t('common.relativeTime.minutesAgo', { count: 5 })).toBe('5m ago');
  });

  it('leaves what counts nothing as written: a line, a row, a process', async () => {
    expect(i18n.t('compare.deployment.report.atLine', { line: 1717 })).toBe('line 1717');
    expect(i18n.t('seed.csv.validation.row', { row: 12000 })).toBe('Row 12000');

    await speak('de');
    expect(i18n.t('compare.deployment.report.atLine', { line: 1717 })).toBe('Zeile 1717');
  });

  it('says why an org would not answer without the statement it quotes', () => {
    const reason =
      "INVALID_FIELD: \nSELECT Id, Ssn__c FROM Lead\n           ^\nERROR at Row:1:Column:12\nNo such column 'Ssn__c'";
    expect(i18n.t('seed.fit.roomUnread', { org: 'UAT', reason })).toBe(
      en.seed.fit.roomUnread
        .replace('{{org}}', 'UAT')
        .replace('{{reason}}', "INVALID_FIELD: No such column 'Ssn__c'"),
    );
  });

  it('groups every number of a sentence, whatever name the text gives it', async () => {
    const drafted = { count: 1200, path: 'rules.json', version: 3017, objects: 4, ruled: 31718 };
    expect(i18n.t('frozen.rulesReview.drafted', drafted)).toBe(
      '1,200 rules drafted into rules.json (rules 3017), objects read: 4; fields already ruled, left as declared: 31,718.',
    );

    await speak('fr');
    expect(i18n.t('forgeRun.discoveryProgress', { discovered: 31718, queued: 3482 })).toMatch(
      /31\u202f718.*3\u202f482/u,
    );
  });

  it('writes the decimals of a size as its language does', async () => {
    await speak('fr');
    expect(i18n.t('forge.files.maxSizeHint', { max: 0.05 })).toContain('0,05');
  });
});

describe('the formatter that writes the count', () => {
  /** Every string of a catalogue, as `a.b.c` → value. */
  function strings(obj: Record<string, unknown>, prefix = ''): Array<[string, string]> {
    return Object.entries(obj).flatMap(([key, value]): Array<[string, string]> => {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value !== null && typeof value === 'object') {
        return strings(value as Record<string, unknown>, path);
      }
      return typeof value === 'string' ? [[path, value]] : [];
    });
  }

  it('is the only one: no catalogue string names an i18next format such as {{n, number}}', () => {
    // SandForge's formatter takes the place of i18next's own, whose named
    // formats it does not carry: `{{n, number}}` would be written bare. A
    // count is grouped as it is; another number is passed already formatted.
    const named = Object.entries(BUNDLES).flatMap(([lng, bundle]) =>
      strings(bundle)
        .filter(([, value]) => /\{\{[^}]*,[^}]*\}\}/.test(value))
        .map(([key, value]) => `${lng} ${key}: ${value}`),
    );
    expect(named).toEqual([]);
  });

  it('finds no nested $t(…) in a catalogue, whose options a grouped count would break', () => {
    // A count is grouped before i18next parses the options of a nested
    // `$t(key, {"count": {{count}} })`: "7,600" breaks the JSON, and the German
    // "7.600" reads as 7.6. No string nests one; this keeps it so.
    const nested = Object.entries(BUNDLES).flatMap(([lng, bundle]) =>
      strings(bundle)
        .filter(([, value]) => value.includes('$t('))
        .map(([key, value]) => `${lng} ${key}: ${value}`),
    );
    expect(nested).toEqual([]);
  });

  it('leaves a count that is not a finite number as it came, rather than write 0', () => {
    expect(
      countFormatter.format?.(Number.NaN, undefined, 'en', { interpolationkey: 'count' }),
    ).toBe(Number.NaN);
    expect(
      countFormatter.format?.(Number.POSITIVE_INFINITY, undefined, 'en', {
        interpolationkey: 'count',
      }),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it('refuses a named format rather than ignore it', () => {
    expect(() => i18n.services.formatter?.add('number', (value: unknown) => String(value))).toThrow(
      /\{\{count\}\}/,
    );
  });
});
