import type { GeneratedReport } from '@sandforge/shared';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { outcomeFieldWords, reportWords, secondsWords } from './reportWords';

const report = (over: Partial<GeneratedReport>): GeneratedReport => ({
  id: 'r',
  definitionId: 'r',
  type: 'forge_execution',
  title: 'as it came',
  summary: 'its summary',
  sections: [],
  metadata: { module: 'forge' },
  generatedAt: '2026-02-20T10:00:00Z',
  ...over,
});
const outcome = (content: Record<string, unknown>): GeneratedReport['sections'] => [
  { title: 'Outcome', type: 'summary', order: 0, content },
];
const plain = (text: string): string => text.replace(/\s/g, ' ');

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('reportWords', () => {
  it('says a clone of Forge from its figures, in the interface language', async () => {
    await i18n.changeLanguage('fr');
    const said = reportWords(
      i18n.t,
      report({
        sections: outcome({ status: 'partial', objects: 5, records: 1200, idRemapCount: 1 }),
      }),
    );
    expect(plain(said.title)).toBe('Clonage Forge de 5 objets');
    expect(plain(said.summary)).toBe(
      'Partiel · 1 200 enregistrements · 1 Id mis en correspondance',
    );
  });

  it('says a run of Sync, the configuration it ran and what started it', async () => {
    await i18n.changeLanguage('fr');
    const run = report({
      type: 'sync_execution',
      sections: outcome({
        status: 'failure',
        processed: 10,
        succeeded: 7,
        failed: 3,
        triggeredBy: 'schedule',
      }),
      metadata: { module: 'sync', configuration: 'Nightly' },
    });
    expect(plain(reportWords(i18n.t, run).title)).toBe('Sync : Nightly');
    expect(reportWords(i18n.t, run).summary).toBe(
      'Échoué · traités : 10, écrits : 7, en échec : 3 · lancée par une planification',
    );
    expect(reportWords(i18n.t, { ...run, metadata: { module: 'sync' } }).title).toBe(
      "Sync d'une configuration sans nom",
    );
  });

  it('says any other report as it came', () => {
    const asItCame = { title: 'as it came', summary: 'its summary' };
    expect(reportWords(i18n.t, report({}))).toEqual(asItCame);
    expect(
      reportWords(i18n.t, report({ type: 'custom', sections: outcome({ status: 'success' }) })),
    ).toEqual(asItCame);
  });
});

describe('outcomeFieldWords', () => {
  it('names each figure of an outcome, and what it holds', async () => {
    await i18n.changeLanguage('fr');
    const said = (field: string, value: unknown): string =>
      plain(outcomeFieldWords(i18n.t, field, value));
    expect(said('status', 'success')).toBe('Statut : Réussi');
    expect(said('durationMs', 12_340)).toBe('Durée : 12,3 s');
    expect(said('triggeredBy', 'manual')).toBe('Lancé par : lancée à la main');
    expect(said('status', 'unknown')).toBe('Statut : inconnu');
  });
});

describe('secondsWords', () => {
  it('writes a duration as the interface language does', () => {
    expect(plain(secondsWords(12_000))).toBe('12.0s');
  });
});
