import { describe, expect, it } from 'vitest';
import type { AutopilotGraph, ExecutionPlan } from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import {
  CATEGORY_LABEL_KEYS,
  FRAMEWORK_LABEL_KEYS,
  METHOD_LABEL_KEYS,
  anonymizationCounts,
} from './compliance';

/** A graph whose objects have as many fields to anonymize, and records written, as given. */
function graphOf(
  objects: Record<string, { fields: number; written: number; mayHaveWritten?: true }>,
): AutopilotGraph {
  return {
    nodes: Object.entries(objects).map(([objectApiName, { fields, written, mayHaveWritten }]) => ({
      objectApiName,
      anonymizationRules: Array.from({ length: fields }, (_, i) => ({ fieldApiName: `F${i}__c` })),
      successCount: written,
      ...(mayHaveWritten ? { mayHaveWritten } : {}),
    })),
  } as unknown as AutopilotGraph;
}

const PLAN = {
  anonymizationSummary: {
    totalPiiFields: 7,
    totalFieldsToAnonymize: 7,
    objectsWithPii: ['Account', 'Contact'],
  },
} as unknown as ExecutionPlan;

describe('the compliance figures of an Autopilot run', () => {
  const graph = graphOf({
    Account: { fields: 2, written: 40 },
    Contact: { fields: 5, written: 0 },
    Product2: { fields: 0, written: 12 },
  });

  it('are the plan’s while the run goes on, whatever it wrote so far', () => {
    expect(anonymizationCounts(PLAN, graph, false)).toEqual({
      detected: 7,
      anonymized: 7,
      objects: 2,
      ofObjects: 3,
      mayHold: [],
    });
  });

  it('are those of the objects it wrote a record of once it ended', () => {
    expect(anonymizationCounts(PLAN, graph, true)).toEqual({
      detected: 7,
      anonymized: 2,
      objects: 1,
      ofObjects: 3,
      mayHold: [],
    });
  });

  it('name the objects of a call that lost its answer, those with a field to anonymize alone', () => {
    const broken = graphOf({
      Account: { fields: 2, written: 40 },
      Contact: { fields: 5, written: 0, mayHaveWritten: true },
      Product2: { fields: 0, written: 0, mayHaveWritten: true },
    });

    expect(anonymizationCounts(PLAN, broken, true)).toMatchObject({
      anonymized: 2,
      mayHold: ['Contact'],
    });
  });

  it('are none, and no zero, without a plan or its graph', () => {
    expect(anonymizationCounts(null, graph, false)).toBeUndefined();
    expect(anonymizationCounts(PLAN, null, true)).toBeUndefined();
  });

  it('come under a name of the framework in words, for each of them', () => {
    for (const [framework, key] of Object.entries(FRAMEWORK_LABEL_KEYS)) {
      expect(i18n.exists(key), framework).toBe(true);
    }
  });

  it('name each method and each category in words, a method as Forge’s review names it', () => {
    for (const [code, key] of Object.entries({ ...METHOD_LABEL_KEYS, ...CATEGORY_LABEL_KEYS })) {
      expect(i18n.exists(key), code).toBe(true);
    }
    for (const locale of [en, fr, de, es, ptBR, ja]) {
      expect(locale.autopilot.anonMethod).toMatchObject(locale.forgeRun.anonMethod);
    }
  });
});
