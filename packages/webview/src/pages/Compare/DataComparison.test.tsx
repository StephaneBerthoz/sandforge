import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { CompareDataComparison } from '@sandforge/shared';
import { COMPARE_DATA_TIMEOUT_MS } from '@sandforge/shared';
import '../../i18n';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { useAppStore } from '../../stores/useAppStore';
import { ALL_COMPONENT_TYPES } from './CategorySelector';
import { DataComparison, readDataComparison } from './DataComparison';
import { keyboardWentOnTo, pressFromTheKeyboard } from '../../test/keyboardFocus';

/** What the query answers. */
let mockAnswer: { data: unknown; loading: boolean; error: string | null } = {
  data: null,
  loading: false,
  error: null,
};

/** Each query asked for, with whether it was held back and how long it waits. */
const mockAsked: Array<{ type: string; payload: unknown; skip: boolean; timeoutMs?: number }> = [];

const refetch = vi.fn();

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (
    type: string,
    payload: unknown,
    options?: { skip?: boolean; timeoutMs?: number },
  ) => {
    mockAsked.push({
      type,
      payload,
      skip: options?.skip ?? false,
      timeoutMs: options?.timeoutMs,
    });
    return { ...mockAnswer, errorCode: null, refetch };
  },
}));

const PAIR = { sourceOrgId: 'org-1', targetOrgId: 'org-2' };

/** Two orgs whose data differ on every count the section reads. */
function differing(): CompareDataComparison {
  return {
    objects: [
      { objectApiName: 'Invoice__c', source: 1204, target: 0, counted: true },
      { objectApiName: 'Contact', source: 3542, target: 120, counted: false },
    ],
    notRecounted: 0,
    traits: {
      personAccounts: { source: 'on', target: 'off' },
      multiCurrency: { source: 'on', target: 'on' },
      stateCountryPicklists: { source: 'off', target: 'on' },
      currenciesInactiveInTarget: ['GBP'],
    },
    recordTypes: [
      { objectApiName: 'Account', recordType: 'Partner', sourceRecords: 12, inTarget: 'absent' },
      { objectApiName: 'Case', recordType: 'Claim', sourceRecords: 4, inTarget: 'inactive' },
    ],
    recordTypesUnread: [],
    customSettings: [{ objectApiName: 'Endpoints__c', source: 3, target: 'absent' }],
    customSettingsUncounted: 0,
    readAt: '2026-12-03T10:00:00.000Z',
  };
}

function renderSection() {
  return render(<DataComparison {...PAIR} sourceLabel="Source Org" targetLabel="Target Org" />);
}

describe('DataComparison', () => {
  beforeEach(() => {
    mockAnswer = { data: null, loading: false, error: null };
    mockAsked.length = 0;
    refetch.mockClear();
    useAppStore.setState({ navigationIntent: null, currentRoute: 'compare' });
  });

  it('reads nothing until asked, and says what it reads and how many requests at most', () => {
    renderSection();
    expect(mockAsked.every((asked) => asked.skip)).toBe(true);
    expect(screen.getByTestId('data-intro').textContent).toMatch(/185 requests at most/);
    fireEvent.click(screen.getByTestId('data-compare-run'));
    const sent = mockAsked.filter((asked) => !asked.skip);
    expect(sent.at(-1)).toEqual({
      type: 'compare:data',
      payload: PAIR,
      skip: false,
      timeoutMs: COMPARE_DATA_TIMEOUT_MS,
    });
  });

  it('lists first an object the target holds none of, with the Forge run that fills it', () => {
    mockAnswer = { data: { data: differing() }, loading: false, error: null };
    renderSection();
    fireEvent.click(screen.getByTestId('data-compare-run'));
    expect(screen.getByTestId('data-empty-in-target').textContent).toBe(
      'The target org holds no record of 1 object the source org holds records of.',
    );
    const rows = within(screen.getByTestId('data-objects-table')).getAllByRole('row');
    expect(rows[1]?.textContent).toContain('Invoice__c');
    expect(screen.getByTestId('data-object-source-Contact').textContent).toBe('≈3,542');
    expect(screen.getByTestId('data-object-target-Invoice__c').textContent).toBe('0');

    fireEvent.click(
      screen.getByRole('button', { name: 'Clone Invoice__c from the source org with Forge' }),
    );
    expect(useAppStore.getState().currentRoute).toBe('forge');
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'forge',
      forgeTable: 'Invoice__c',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
    });
    expect(screen.queryByTestId('data-fill-Contact')).toBeNull();
  });

  it('names each feature the target lacks with the setting an administrator turns on, and changes none', () => {
    mockAnswer = { data: { data: differing() }, loading: false, error: null };
    renderSection();
    fireEvent.click(screen.getByTestId('data-compare-run'));
    const features = screen.getByTestId('data-features');
    expect(within(features).getByTestId('data-feature-personAccounts').textContent).toContain(
      'Salesforce Support turns them on',
    );
    expect(
      within(features).getByTestId('data-feature-stateCountryPicklists').textContent,
    ).toContain('takes only the states and countries of its lists');
    expect(within(features).getByTestId('data-feature-multiCurrency').textContent).not.toContain(
      'Setup',
    );
    expect(screen.getByTestId('data-currencies').textContent).toContain('GBP');
    expect(screen.getByTestId('data-admin-only')).toBeDefined();
  });

  it('names the record types and custom settings the target lacks, each with its way in', () => {
    mockAnswer = { data: { data: differing() }, loading: false, error: null };
    renderSection();
    fireEvent.click(screen.getByTestId('data-compare-run'));
    expect(screen.getByTestId('data-record-type-Account.Partner').textContent).toContain(
      'Deploy from Diff deploys it',
    );
    expect(screen.getByTestId('data-record-type-Case.Claim').textContent).toContain(
      'Setup › Object Manager › Case › Record Types activates it',
    );
    expect(screen.getByTestId('data-setting-Endpoints__c').textContent).toContain(
      'Source Org 3 · Target Org absent',
    );
    expect(screen.getByTestId('data-setting-Endpoints__c').textContent).toContain(
      'Setup › Custom Settings › Manage fills it',
    );
  });

  it('names the box to tick for a missing record type as the metadata comparison labels it', () => {
    mockAnswer = { data: { data: differing() }, loading: false, error: null };
    renderSection();
    fireEvent.click(screen.getByTestId('data-compare-run'));
    const hint = screen.getByTestId('data-record-type-Account.Partner').textContent;
    expect(ALL_COMPONENT_TYPES).toContain(/with (.+?) ticked/.exec(hint)?.[1]);
  });

  it('names that box as it stands in every language, where its label is not translated', () => {
    const hints = { de, es, fr, ja, 'pt-BR': ptBR };
    for (const [language, texts] of Object.entries(hints)) {
      const quoted = ALL_COMPONENT_TYPES.filter((type) =>
        texts.compare.data.hint.recordTypeAbsent.includes(type),
      );
      expect({ language, quoted }).toEqual({ language, quoted: ['RecordType'] });
    }
  });

  it('says the target holds what the source holds when nothing is missing', () => {
    mockAnswer = {
      data: {
        data: {
          ...differing(),
          objects: [{ objectApiName: 'Contact', source: 3, target: 3, counted: false }],
          traits: {
            personAccounts: { source: 'off', target: 'off' },
            multiCurrency: { source: 'off', target: 'off' },
            stateCountryPicklists: { source: 'off', target: 'off' },
            currenciesInactiveInTarget: null,
          },
          recordTypes: [],
          customSettings: [],
        },
      },
      loading: false,
      error: null,
    };
    renderSection();
    fireEvent.click(screen.getByTestId('data-compare-run'));
    expect(screen.getByTestId('data-alike')).toBeDefined();
    expect(screen.queryByTestId('data-admin-only')).toBeNull();
  });

  it('says the error a read gave, or an answer that carried no comparison, never an empty one', () => {
    mockAnswer = { data: null, loading: false, error: 'REQUEST_LIMIT_EXCEEDED' };
    const { unmount } = renderSection();
    fireEvent.click(screen.getByTestId('data-compare-run'));
    expect(screen.getByTestId('compare-data-error').textContent).toContain(
      'REQUEST_LIMIT_EXCEEDED',
    );
    unmount();

    mockAnswer = { data: { data: { objects: 'nope' } }, loading: false, error: null };
    renderSection();
    fireEvent.click(screen.getByTestId('data-compare-run'));
    expect(screen.getByTestId('compare-data-error').textContent).toContain(
      'The answer to this section held nothing to compare.',
    );
  });

  it('reads the two orgs again when asked, after a run filled the target, the keyboard going on with the read', async () => {
    const section = () => (
      <DataComparison {...PAIR} sourceLabel="Source Org" targetLabel="Target Org" />
    );
    mockAnswer = { data: null, loading: true, error: null };
    const { rerender } = render(section());
    const press = {
      'data-compare-run': () => pressFromTheKeyboard(screen.getByTestId('data-compare-run')),
      'data-compare-again': () => {
        pressFromTheKeyboard(screen.getByTestId('data-compare-again'));
        mockAnswer = { data: null, loading: true, error: null };
        rerender(section());
      },
    };
    for (const button of ['data-compare-run', 'data-compare-again'] as const) {
      press[button]();
      expect(await keyboardWentOnTo()).toBe('data-comparison-reading');
      mockAnswer = { data: { data: differing() }, loading: false, error: null };
      rerender(section());
      await keyboardWentOnTo();
      expect(screen.getByTestId('data-comparison').contains(document.activeElement)).toBe(true);
    }
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe('readDataComparison', () => {
  it('takes an answer with its objects, its features and its custom settings, and nothing less', () => {
    expect(readDataComparison(differing())).toEqual(differing());
    expect(readDataComparison(undefined)).toBeUndefined();
    expect(readDataComparison({ ...differing(), traits: undefined })).toBeUndefined();
    expect(readDataComparison({ ...differing(), customSettings: null })).toBeUndefined();
  });
});
