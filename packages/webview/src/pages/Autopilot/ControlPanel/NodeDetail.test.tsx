import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import type { AutopilotGraph, RecordTypeGiven } from '@sandforge/shared';
import i18n from '../../../i18n';
import en from '../../../i18n/locales/en.json';
import fr from '../../../i18n/locales/fr.json';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { NodeDetail } from './NodeDetail';
import { loadHintWords } from '../../../hooks/useHintWords';

const GIVEN: RecordTypeGiven = {
  objectApiName: 'Opportunity',
  rows: 3,
  why: { masterInSource: 3 },
  predicted: { developerName: 'Retail', label: 'Retail', basis: 'userDefault' },
  readBack: { read: 3, types: [{ developerName: 'Retail', label: 'Retail', rows: 3 }] },
};

function graphOf(): AutopilotGraph {
  return {
    nodes: [
      {
        objectApiName: 'Opportunity',
        label: 'Opportunity',
        recordCount: 3,
        status: 'completed',
        progress: 100,
      },
    ],
    edges: [],
  } as unknown as AutopilotGraph;
}

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('NodeDetail', () => {
  afterEach(() => useAutopilotStore.getState().reset());

  it('says the record type the target gave the node’s records, once the outcome says it', () => {
    const store = useAutopilotStore.getState();
    store.setGraph(graphOf());
    store.selectNode('Opportunity');
    render(<NodeDetail />);
    expect(screen.queryByTestId('node-record-type')).toBeNull();

    act(() => store.updateNodeOutcome('Opportunity', { recordTypeGiven: GIVEN }));

    expect(screen.getByTestId('node-record-type').textContent).toContain('Retail');
  });

  it('says the records sent again for a lock and what they came to, once the outcome says it', () => {
    const store = useAutopilotStore.getState();
    store.setGraph(graphOf());
    store.selectNode('Opportunity');
    render(<NodeDetail />);
    expect(screen.queryByTestId('node-sent-again-for-a-lock')).toBeNull();

    act(() =>
      store.updateNodeOutcome('Opportunity', {
        sentAgainForALock: { rows: 3, written: 2, stillLocked: 1 },
      }),
    );

    const line = screen.getByTestId('node-sent-again-for-a-lock');
    expect(line.textContent).toContain('3 records the target org refused');
    expect(line.textContent).toContain('2 written.');
    expect(line.textContent).toContain('1 still refused for the lock');
  });

  it('says the records written without an address the target org takes for none', async () => {
    const store = useAutopilotStore.getState();
    store.setGraph(graphOf());
    store.selectNode('Opportunity');
    render(<NodeDetail />);
    expect(screen.queryByTestId('node-written-without-fields')).toBeNull();

    act(() =>
      store.updateNodeOutcome('Opportunity', {
        writtenWithoutFields: {
          rows: 1,
          fields: [
            {
              field: 'Email__c',
              rows: 1,
              refusedBy: 'invalid-email',
              reason: 'INVALID_EMAIL_ADDRESS',
            },
          ],
        },
      }),
    );

    expect(
      (await screen.findByTestId('node-written-without-fields-Email__c')).textContent,
    ).toContain('INVALID_EMAIL_ADDRESS');
  });

  it('says the order products and the prices that take an amount of the target', async () => {
    const store = useAutopilotStore.getState();
    store.setGraph(graphOf());
    store.selectNode('Opportunity');
    render(<NodeDetail />);
    expect(screen.queryByTestId('node-list-prices-left-out')).toBeNull();

    act(() =>
      store.updateNodeOutcome('Opportunity', { listPricesLeftOut: 3, pricesAtStandard: 2 }),
    );

    expect((await screen.findByTestId('node-list-prices-left-out')).textContent).toContain(
      '3 order products go in without the list price that was read',
    );
    expect(screen.getByTestId('node-list-prices-left-out-standard').textContent).toContain(
      '2 prices that use the standard price go in at the amount the target org holds that one at',
    );
  });

  it('says how many records stayed without which lookup and why, and that they are written', async () => {
    const store = useAutopilotStore.getState();
    store.setGraph(graphOf());
    store.selectNode('Opportunity');
    render(<NodeDetail />);
    expect(screen.queryByTestId('node-lookup-refusals')).toBeNull();

    act(() =>
      store.updateNodeOutcome('Opportunity', {
        lookupsFilled: 4,
        lookupRefusals: [
          {
            statusCode: 'PARENT_REFUSED',
            fields: ['Parent__c'],
            count: 2,
            message:
              'the Opportunity record its Parent__c names was refused in this run, and this ' +
              'record, written before it, keeps its Parent__c empty.',
          },
        ],
      }),
    );

    expect(screen.getByTestId('node-lookups-filled').textContent).toContain('4');
    const list = await screen.findByTestId('node-lookup-refusals');
    expect(list.textContent).toContain(en.autopilot.control.lookupRefusals);
    const line = within(list).getByRole('listitem');
    expect(line.textContent).toContain('PARENT_REFUSED');
    expect(line.textContent).toContain('Parent__c');
    expect(line.textContent).toContain('2 records');
    // Not the hint of a record held back: this one went in.
    const hint = within(line).getByTestId('error-hint');
    expect(hint.textContent).toContain(en.errors.parentRefused.keptEmpty.explanation);
    expect(hint.textContent).not.toContain(en.errors.parentRefused.explanation);
  });

  it('says in the interface language that the records went again for a lock, under the refusal', async () => {
    const refusal = 'unable to obtain exclusive access to this record';
    const store = useAutopilotStore.getState();
    store.setGraph(graphOf());
    store.selectNode('Opportunity');
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    try {
      render(<NodeDetail />);
      act(() =>
        store.updateNodeOutcome('Opportunity', {
          failureCount: 2,
          refusals: [
            {
              statusCode: 'UNABLE_TO_LOCK_ROW',
              fields: [],
              count: 2,
              message:
                `${refusal} — sent again 3 times, waiting longer each time: the target still ` +
                'could not lock a record the write needed',
            },
          ],
        }),
      );

      expect((await screen.findByTestId('node-refusals')).textContent).toContain(
        `${refusal} — ${fr.common.rowNote.stillLocked_other.replace('{{count}}', '3')}`,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('names under the records a validation rule refused the rule the plan listed, and what lifts it', async () => {
    // Run for real, three accounts were refused by a rule no plan had named.
    const store = useAutopilotStore.getState();
    store.setGraph(graphOf());
    store.selectNode('Opportunity');
    store.setValidationRules({
      rules: [
        {
          objectApiName: 'Opportunity',
          name: 'Stage_Locked',
          message: 'The stage cannot be set here.',
          liftedBy: ['Opportunity_Bypass'],
        },
      ],
    });
    render(<NodeDetail />);

    act(() =>
      store.updateNodeOutcome('Opportunity', {
        failureCount: 3,
        refusals: [
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            fields: [],
            count: 3,
            message: 'The stage cannot be set here.',
          },
        ],
      }),
    );

    const line = within(await screen.findByTestId('node-refusals')).getByRole('listitem');
    expect(within(line).getByTestId('node-refused-by-rule').textContent).toBe(
      'Refused by Stage_Locked, which the plan listed. Lifted for a user who holds ' +
        '$Permission.Opportunity_Bypass, which the user SandForge writes as does not.',
    );
  });
});
