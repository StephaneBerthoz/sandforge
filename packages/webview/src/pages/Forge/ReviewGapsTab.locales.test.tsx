import type { ReactElement } from 'react';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { createInstance, type i18n as I18n } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import type {
  ForgeConfig,
  ForgeGap,
  ForgeGraph,
  ForgeGraphNode,
  MutedAutomationAlsoLifted,
} from '@sandforge/shared';
import { FORGE_GAP_DETAIL_KEYS, FORGE_GAP_DETAIL_VALUES, forgeGapId } from '@sandforge/shared';

import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import ja from '../../i18n/locales/ja.json';
import { useForgeStore } from '../../stores/useForgeStore';
import { ReviewGapsTab } from './ReviewGapsTab';

vi.mock('../../bridge/sendBridgeMessage', () => ({ sendBridgeMessage: vi.fn(() => 'req-1') }));

/*
 * The list for the target's admin under the mute, in each of the six locales,
 * under a real i18next instance: what the list says to change is read in the
 * locale's own words, so a step left in for a rule the mute lifts shows
 * whatever the translation calls it.
 */
const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja } as const;

/** The words of what a gap's detail holds, the type of a field among them, which other pages say too. */
function detailValuesOf(
  translation: (typeof LOCALES)[keyof typeof LOCALES],
): Record<string, Record<string, string>> {
  return { ...translation.forgeRun.gaps.detailValue, type: translation.common.fieldType };
}
let instance: I18n;

beforeAll(async () => {
  instance = createInstance();
  await instance.use(initReactI18next).init({
    resources: Object.fromEntries(
      Object.entries(LOCALES).map(([lng, translation]) => [lng, { translation }]),
    ),
    lng: 'en',
    fallbackLng: false,
    interpolation: { escapeValue: false },
  });
});

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-source',
  targetOrgId: 'org-target',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

function node(objectApiName: string): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 10,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 5,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Account'), node('Contact')],
  edges: [],
  totalRecords: 20,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** A field only the target requires: the admin makes it optional, mute or not. */
const REQUIRED: ForgeGap = {
  id: forgeGapId('required_field_missing', 'Account', 'Region__c'),
  kind: 'required_field_missing',
  severity: 'blocking',
  source: 'metadata',
  objectApiName: 'Account',
  field: 'Region__c',
  rows: 0,
  decisions: ['set_default', 'exclude_object'],
};

/** A validation rule of Contact whose bypass the set the mute assigns holds, as on the trap org. */
const RULE: ForgeGap = {
  id: forgeGapId('validation_rule', 'Contact', 'Email', undefined, 'Email_Required'),
  kind: 'validation_rule',
  severity: 'warning',
  source: 'metadata',
  objectApiName: 'Contact',
  field: 'Email',
  value: 'Email_Required',
  rows: 0,
  detail: {
    rule: 'Email_Required',
    bypasses: ['$Permission.Skip_Rules'],
    assign: ['Skip_Rules=Data_Load'],
  },
  decisions: ['leave_empty', 'ignore'],
  defaultDecision: 'leave_empty',
};

/** What the mute's set lifts beside the flow it is assigned for. */
const LIFTS: MutedAutomationAlsoLifted = {
  objectApiName: 'Contact',
  kind: 'validationRule',
  name: 'Email_Required',
  permission: 'Skip_Rules',
  permissionSet: 'Data_Load',
};

/** The tab in the instance's language, the mute ticked when `lifted` is given. */
function tab(lifted?: readonly MutedAutomationAlsoLifted[]): ReactElement {
  return (
    <I18nextProvider i18n={instance}>
      <ReviewGapsTab {...(lifted ? { lifted } : {})} />
    </I18nextProvider>
  );
}

describe("ReviewGapsTab — the list for the target's admin under the mute, in six locales", () => {
  beforeEach(() => {
    cleanup();
    useForgeStore.getState().reset();
    useForgeStore.getState().setConfig(CONFIG);
    useForgeStore.getState().setGraph(GRAPH);
  });

  for (const locale of Object.keys(LOCALES)) {
    describe(locale, () => {
      beforeEach(async () => {
        await act(async () => {
          await instance.changeLanguage(locale);
        });
      });

      // With the mute ticked, the Gaps tab said the rule lifted and refusing
      // nothing; the list for the admin under it still said to turn it off.
      const turnOff = (): string =>
        instance.t('forgeRun.gaps.admin.step.deactivateValidationRule', {
          value: 'Email_Required',
          object: 'Contact',
        });
      const makeOptional = (): string =>
        instance.t('forgeRun.gaps.admin.step.makeFieldOptional', {
          object: 'Account',
          field: 'Region__c',
        });

      it('leaves out a rule the ticked mute lifts, and names only what the admin still has to change', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [REQUIRED, RULE]));
        render(tab([LIFTS]));

        const text = screen.getByTestId('gaps-admin-text').textContent ?? '';
        expect(text).not.toContain(turnOff());
        expect(text).not.toContain('Email_Required');
        expect(text).toContain(`- ${makeOptional()}`);
        expect(
          within(screen.getByTestId('gaps-admin-list')).getByText(
            instance.t('forgeRun.gaps.admin.show', { count: 1 }),
          ),
        ).toBeTruthy();
        // The tab says it lifted, in the same locale, where the list leaves it out.
        expect(
          within(screen.getByTestId(`gap-${RULE.id}`)).getByTestId('gap-lifted').textContent,
        ).toBe(instance.t('forgeRun.gaps.lifted', { permission: 'Skip_Rules', set: 'Data_Load' }));
      });

      it('shows no list when the rule the mute lifts was all it held', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [RULE]));
        render(tab([LIFTS]));

        expect(screen.queryByTestId('gaps-admin')).toBeNull();
      });

      it('keeps the rule in the list with the mute unticked, or lifting another rule', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [REQUIRED, RULE]));
        const { rerender } = render(tab());
        const said = (): void => {
          const text = screen.getByTestId('gaps-admin-text').textContent ?? '';
          expect(text).toContain(`- ${turnOff()}`);
          expect(text).toContain(`- ${makeOptional()}`);
          expect(
            within(screen.getByTestId('gaps-admin-list')).getByText(
              instance.t('forgeRun.gaps.admin.show', { count: 2 }),
            ),
          ).toBeTruthy();
        };
        said();

        rerender(tab([{ ...LIFTS, name: 'Phone_Format' }]));
        said();
      });
    });
  }
});

/** A unique value the target holds, the simulation knowing the run writes it, the rehearsal seeing a record named. */
const COLLISION_ID = forgeGapId('unique_value_collision', 'Contact', 'Badge__c');
const COLLIDES: ForgeGap = {
  id: COLLISION_ID,
  kind: 'unique_value_collision',
  severity: 'blocking',
  source: 'simulation',
  objectApiName: 'Contact',
  field: 'Badge__c',
  rows: 2,
  detail: { colliding: 1, notLinked: true },
  decisions: ['leave_empty', 'exclude_object', 'ignore'],
};
/**
 * The rehearsal's gap of the same rows, as `rehearsalGaps` gives it of a
 * unique index's refusal that names no field, as a real one names none: of
 * the field its message quotes. Its test there holds the same object.
 */
const LINKED: ForgeGap = {
  id: COLLISION_ID,
  kind: 'unique_value_collision',
  severity: 'warning',
  source: 'rehearsal',
  objectApiName: 'Contact',
  field: 'Badge__c',
  rows: 1,
  detail: {
    statusCode: 'DUPLICATE_VALUE',
    fields: [],
    rowsOfTheRun: 2,
    linkedToTheRecordItNames: true,
  },
  decisions: ['leave_empty', 'exclude_object', 'ignore'],
  defaultDecision: 'ignore',
};
/** A rule that blocks, and a field the source does not let the run set, as their reads give them. */
const BLOCKS: ForgeGap = {
  id: forgeGapId('duplicate_rule', 'Contact', undefined, undefined, 'Same_Name'),
  kind: 'duplicate_rule',
  severity: 'warning',
  source: 'metadata',
  objectApiName: 'Contact',
  rows: 0,
  detail: { rule: 'Same name', developerName: 'Same_Name', action: 'block' },
  decisions: ['ignore', 'exclude_object'],
};
const NOT_SET: ForgeGap = { ...REQUIRED, detail: { reason: 'notCreateableInSource' } };

/** More rows of an object a duplicate rule refused than a run sends again on their own. */
const PAST_THE_BOUND: ForgeGap = {
  id: forgeGapId('rehearsal_refusal', 'Contact', undefined, undefined, 'DUPLICATES_DETECTED'),
  kind: 'rehearsal_refusal',
  severity: 'blocking',
  source: 'rehearsal',
  objectApiName: 'Contact',
  value: 'DUPLICATES_DETECTED',
  rows: 1,
  detail: {
    statusCode: 'DUPLICATES_DETECTED',
    fields: [],
    rowsOfTheRun: 1000,
    linkedIfMatchedAsRead: true,
    sentAgainAlone: 200,
    leftRefused: 800,
  },
  decisions: ['exclude_object', 'ignore'],
};

/** A lookup filter a user may save past, on a lookup the target requires. */
const FILTERED: ForgeGap = {
  id: forgeGapId('lookup_filter', 'Contact', 'AccountId'),
  kind: 'lookup_filter',
  severity: 'warning',
  source: 'metadata',
  objectApiName: 'Contact',
  field: 'AccountId',
  rows: 0,
  detail: { referenceTo: ['Account'], optional: false, filterOptional: true },
  decisions: ['ignore', 'exclude_object'],
};

describe('ReviewGapsTab — the detail of a gap, in six locales', () => {
  beforeEach(() => {
    cleanup();
    useForgeStore.getState().reset();
    useForgeStore.getState().setConfig(CONFIG);
    useForgeStore.getState().setGraph(GRAPH);
  });

  for (const [locale, translation] of Object.entries(LOCALES)) {
    it(`says a rule that blocks, and why a field is not written, in words in ${locale}`, async () => {
      await act(async () => {
        await instance.changeLanguage(locale);
      });
      const detailValue = detailValuesOf(translation);
      for (const [key, values] of Object.entries(FORGE_GAP_DETAIL_VALUES)) {
        expect(Object.keys(detailValue[key] ?? {}).sort(), `${locale}: ${key}`).toEqual(
          [...values].sort(),
        );
      }
      act(() => useForgeStore.getState().setGaps('metadata', [BLOCKS, NOT_SET]));
      render(tab());

      const rule = screen.getByTestId(`gap-${BLOCKS.id}`).textContent;
      const field = screen.getByTestId(`gap-${NOT_SET.id}`).textContent;
      expect(rule).toContain(detailValue['action']?.['block']);
      expect(rule).not.toContain('block');
      expect(field).toContain(detailValue['reason']?.['notCreateableInSource']);
      expect(field).not.toContain('notCreateableInSource');
    });

    it(`says the type of a field and what became of a formula in words, a figure as the language groups it, in ${locale}`, async () => {
      await act(async () => {
        await instance.changeLanguage(locale);
      });
      const detail: Record<string, string> = translation.forgeRun.gaps.detail;
      const detailValue = detailValuesOf(translation);
      const typed: ForgeGap = {
        ...NOT_SET,
        detail: { type: 'multipicklist', formula: 'read', max: 15_000 },
      };
      act(() => useForgeStore.getState().setGaps('metadata', [typed]));
      render(tab());

      const said = screen.getByTestId(`gap-${typed.id}`).textContent;
      expect(said).toContain(`${detail['type']}${detailValue['type']?.['multipicklist']}`);
      expect(said).toContain(`${detail['formula']}${detailValue['formula']?.['read']}`);
      // The figures of a page follow the interface's own instance of i18next, English here.
      expect(said).toContain(`${detail['max']}15,000`);
    });

    it(`says how many rows a duplicate rule refused the run leaves refused, in words, in ${locale}`, async () => {
      await act(async () => {
        await instance.changeLanguage(locale);
      });
      const { detail } = translation.forgeRun.gaps as { detail: Record<string, string> };
      act(() => useForgeStore.getState().setGaps('rehearsal', [PAST_THE_BOUND]));
      render(tab());

      const said = within(screen.getByTestId(`gap-${PAST_THE_BOUND.id}`)).getByTestId('gap-detail');
      expect(said.textContent).toContain(`${detail['sentAgainAlone']}200`);
      expect(said.textContent).toContain(`${detail['leftRefused']}800`);
    });

    it(`says every entry a read gives in words, a yes or no as a sentence, in ${locale}`, async () => {
      await act(async () => {
        await instance.changeLanguage(locale);
      });
      const gaps = translation.forgeRun.gaps as {
        detail: Record<string, string>;
        detailSentence: Record<string, { true: string; false: string }>;
      };
      for (const [key, shown] of Object.entries(FORGE_GAP_DETAIL_KEYS)) {
        if (shown === 'label' && !['allowed', 'mapTo'].includes(key)) {
          expect(gaps.detail[key], `${locale}: detail.${key}`).toBeTypeOf('string');
        }
        if (shown === 'sentence') {
          expect(gaps.detailSentence[key]?.true, `${locale}: ${key} true`).toBeTypeOf('string');
          expect(gaps.detailSentence[key]?.false, `${locale}: ${key} false`).toBeTypeOf('string');
        }
      }
      act(() => {
        useForgeStore.getState().setGaps('metadata', [FILTERED]);
        useForgeStore.getState().setGaps('simulation', [COLLIDES]);
        useForgeStore.getState().setGaps('rehearsal', [LINKED]);
      });
      render(tab());

      const collision = screen.getByTestId(`gap-${COLLISION_ID}`);
      const filter = screen.getByTestId(`gap-${FILTERED.id}`);
      const said = [collision, filter].map((gap) => gap.textContent ?? '').join(' ');
      for (const key of ['notLinked', 'linkedToTheRecordItNames', 'statusCode', 'rowsOfTheRun']) {
        expect(said).not.toContain(key);
      }
      for (const key of ['referenceTo', 'filterOptional']) expect(said).not.toContain(key);
      const terms = [collision, filter].flatMap((gap) =>
        [...gap.querySelectorAll('dt')].map((dt) => dt.textContent),
      );
      for (const key of Object.keys(FORGE_GAP_DETAIL_KEYS)) expect(terms).not.toContain(key);
      // The read that knows no row is linked wins over the one that saw a record named.
      expect(
        within(collision)
          .getAllByTestId('gap-detail-sentence')
          .map((p) => p.textContent),
      ).toEqual([gaps.detailSentence.notLinked.true]);
      expect(within(collision).getByTestId('gap-detail').textContent).toContain(
        gaps.detail.colliding,
      );
      // The rehearsal's refusal named no field: no empty list of them.
      expect(within(collision).getByTestId('gap-detail').textContent).not.toContain(
        gaps.detail.fields,
      );
      expect(within(collision).queryByTestId('gap-default')).toBeNull();
      expect(within(collision).getByTestId('gap-leave-empty')).toBeTruthy();
      expect(
        within(filter)
          .getAllByTestId('gap-detail-sentence')
          .map((p) => p.textContent),
      ).toEqual([gaps.detailSentence.optional.false, gaps.detailSentence.filterOptional.true]);
    });
  }
});
