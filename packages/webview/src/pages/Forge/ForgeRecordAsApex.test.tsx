import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BaseMessage, SalesforceOrg } from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { ForgeRecordAsApex, type ForgeRecordAsApexProps } from './ForgeRecordAsApex';

const REQUEST = 'forge:record-as-apex:request';
const RECORD = '500000000000001AAA';
const CHECK =
  'sf project deploy start --dry-run --metadata ApexClass:CaseTestSetup ' +
  '--test-level RunSpecifiedTests --tests CaseTestSetup --target-org DEV';
const SAVED = {
  status: 'saved',
  className: 'CaseTestSetup',
  path: '/project/force-app/main/default/classes/CaseTestSetup.cls',
  records: 3,
  objects: 2,
  leftOut: 6,
  notCreated: ['Task'],
  judgedByName: ['Case', 'Product2'],
  textsAsRead: ['Case.Subject'],
  valuesAsRead: ['Case.Hospital_Stay__c', 'Case.Status'],
  check: CHECK,
};

const org = (more: Partial<SalesforceOrg> = {}): SalesforceOrg =>
  ({ id: 'org-dev', alias: 'DEV', username: 'dev@example.invalid', ...more }) as SalesforceOrg;

const sent = (type = REQUEST): Array<BaseMessage & { payload: Record<string, unknown> }> =>
  mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);

function answer(type: string, payload: unknown): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: 'answer',
          type,
          timestamp: 0,
          correlationId: sent().at(-1)?.id,
          payload,
        },
        origin: '',
      }),
    );
  });
}

const draw = (more: Partial<ForgeRecordAsApexProps> = {}): React.ReactElement => (
  <ForgeRecordAsApex sourceOrg={org()} recordId={RECORD} depth="direct" {...more} />
);
const button = (): HTMLButtonElement => screen.getByTestId('forge-as-apex-btn');

describe('ForgeRecordAsApex', () => {
  beforeEach(() => mockPostMessage.mockReset());

  it('asks for the class of the record from the source org, and names no target', () => {
    render(draw({ depth: 'custom', customDepth: 2, maxRecordsPerObject: 10 }));
    expect(button().textContent).toBe('Save as an Apex test class');
    expect(screen.getByTestId('forge-as-apex-hint').textContent).toContain(
      'no target org is needed, and no org is written to. ' +
        'Every field told as personal is anonymized.',
    );
    fireEvent.click(button());
    expect(sent().map((m) => m.payload)).toEqual([
      {
        sourceOrgId: 'org-dev',
        recordId: RECORD,
        depth: 'custom',
        customDepth: 2,
        maxRecordsPerObject: 10,
      },
    ]);
  });

  it('sends a custom depth with that depth alone', () => {
    render(draw({ customDepth: 3 }));
    fireEvent.click(button());
    expect(sent()[0].payload).toEqual({
      sourceOrgId: 'org-dev',
      recordId: RECORD,
      depth: 'direct',
    });
  });

  it('names the records left aside, and what of the setup each must name', () => {
    render(draw());
    fireEvent.click(button());
    answer('forge:record-as-apex:response', {
      ...SAVED,
      notCreated: [],
      setupRecords: [{ objectApiName: 'CaseTeamMember', names: 'CaseTeamRole' }],
    });
    expect(screen.getByTestId('forge-as-apex-setup-records').textContent).toBe(
      'Left aside: CaseTeamMember. Each of these records must name a CaseTeamRole of the ' +
        "org's setup, which no class creates. The class creates the others without them.",
    );
    expect(screen.getByTestId('forge-as-apex-saved').textContent).not.toContain('Not created');
  });

  it('says where the class is, what it leaves, and the line that checks it', () => {
    render(draw());
    fireEvent.click(button());
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('forge-as-apex-status').textContent).toContain('a dialog asks where');
    answer('forge:record-as-apex:response', SAVED);

    const saved = screen.getByTestId('forge-as-apex-saved').textContent;
    expect(saved).toContain(`Saved to ${SAVED.path}. The class creates 3 records (2 objects).`);
    expect(saved).toContain('6 fields are left out: the top of the class names them');
    expect(saved).toContain(
      'Not created, or not all of them: Task. The top of the class says why.',
    );
    expect(screen.queryByTestId('forge-as-apex-setup-records')).toBeNull();
    expect(screen.queryByTestId('forge-as-apex-more-objects')).toBeNull();
    expect(screen.getByTestId('forge-as-apex-as-read').textContent).toContain('Case.Subject');
    expect(screen.getByTestId('forge-as-apex-values-as-read').textContent).toMatch(
      /are as the org holds them.*before you commit the class: Case\.Hospital_Stay__c, Case\.Status\.$/,
    );
    expect(screen.getByTestId('forge-as-apex-by-name').textContent).toMatch(
      /found by name alone.*before you commit the class: Case, Product2\./,
    );
    expect(screen.getByTestId('forge-as-apex-check').textContent).toBe(CHECK);
    expect(button().disabled).toBe(false);
    expect(screen.queryByTestId('forge-as-apex-cancel')).toBeNull();
  });

  it('names ten of the values as the org holds them, and counts those the class names besides', () => {
    render(draw());
    fireEvent.click(button());
    const valuesAsRead = Array.from({ length: 14 }, (_, n) => `Case.Field_${n + 1}__c`);
    answer('forge:record-as-apex:response', { ...SAVED, valuesAsRead });
    const said = screen.getByTestId('forge-as-apex-values-as-read').textContent;
    expect(said).toContain('Case.Field_10__c and 4 more, which the top of the class names.');
    expect(said).not.toContain('Case.Field_11__c');
  });

  it('says nothing of such values when the class holds none', () => {
    render(draw());
    fireEvent.click(button());
    answer('forge:record-as-apex:response', { ...SAVED, valuesAsRead: [] });
    expect(screen.queryByTestId('forge-as-apex-values-as-read')).toBeNull();
  });

  it('says a clone that stopped before every related object', () => {
    render(draw());
    fireEvent.click(button());
    answer('forge:record-as-apex:response', { ...SAVED, moreObjects: true, judgedByName: [] });
    expect(screen.getByTestId('forge-as-apex-more-objects').textContent).toContain(
      'records of others may be missing',
    );
    expect(screen.queryByTestId('forge-as-apex-by-name')).toBeNull();
  });

  it('says a refusal in the words it came with, and takes another request', () => {
    render(draw());
    fireEvent.click(button());
    const message = 'The clone did not anonymize Contact.Email, … No class was written.';
    answer('forge:record-as-apex:error', { message, code: 'APEX_NOT_ANONYMIZED' });
    expect(screen.getByRole('alert').textContent).toBe(message);
    fireEvent.click(button());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sent()).toHaveLength(2);
  });

  it('says why no class was written in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(draw());
      fireEvent.click(button());
      answer('forge:record-as-apex:error', {
        code: 'APEX_NOT_ANONYMIZED',
        message:
          'The clone did not anonymize Contact.Email, and the class would hold the personal data ' +
          'of the org as read. Choose a smaller depth to leave a related record out, or start ' +
          'from a record that leaves the field empty. No class was written.',
      });
      await waitFor(() =>
        expect(screen.getByTestId('forge-as-apex-error').textContent).toBe(
          "Le clone n'a pas anonymisé Contact.Email, et la classe porterait les données " +
            "personnelles de l'org telles quelles. Choisissez une profondeur moindre pour laisser " +
            "de côté un enregistrement lié, ou partez d'un enregistrement où ce champ est vide. " +
            "Aucune classe n'a été écrite.",
        ),
      );
    } finally {
      cleanup();
      await i18n.changeLanguage('en');
    }
  });

  it('says nothing of another record once the field holds a new one', () => {
    const { rerender } = render(draw());
    fireEvent.click(button());
    answer('forge:record-as-apex:response', SAVED);
    rerender(draw({ recordId: '500000000000002AAA' }));
    expect(screen.queryByTestId('forge-as-apex-saved')).toBeNull();
  });

  it.each([
    ['where the class is', 'forge:record-as-apex:response', SAVED, 'forge-as-apex-saved-line'],
    [
      'that it was cancelled',
      'forge:record-as-apex:response',
      { status: 'cancelled' },
      'forge-as-apex-status',
    ],
    [
      'why it was refused',
      'forge:record-as-apex:error',
      { message: 'No class was written.', code: 'APEX_NOT_ANONYMIZED' },
      'forge-as-apex-error',
    ],
  ])(
    'keeps the keyboard on its button and on Cancel while it reads, then puts it on %s',
    (_what, type, payload, said) => {
      render(draw());
      pressFromTheKeyboard(button());
      expect(keyboardOn()).toBe('forge-as-apex-btn');
      pressFromTheKeyboard(screen.getByTestId('forge-as-apex-cancel'));
      expect(keyboardOn()).toBe('forge-as-apex-cancel');
      answer(type, payload);
      expect(keyboardOn()).toBe(said);
    },
  );

  it('cancels under the id of its request, and says no class was written', () => {
    render(draw());
    fireEvent.click(button());
    fireEvent.click(screen.getByTestId('forge-as-apex-cancel'));
    expect(sent('execution:abort').map((m) => m.payload)).toEqual([{ operationId: sent()[0].id }]);
    answer('forge:record-as-apex:response', { status: 'cancelled' });
    expect(screen.getByTestId('forge-as-apex-status').textContent).toBe(
      'Cancelled: no class was written.',
    );
  });

  it.each([
    ['no source org', { sourceOrg: undefined }, 'Pick a source org and paste a record ID first.'],
    ['no record', { recordId: null }, 'Pick a source org and paste a record ID first.'],
    ['a record no clone starts from', { blocked: 'Paste another.' }, 'Paste another.'],
  ])('is off with %s, and says what to do', (_what, props, said) => {
    render(draw(props));
    expect(button().disabled).toBe(true);
    expect(screen.getByTestId('forge-as-apex-hint').textContent).toContain(said);
  });

  it('tells how to name an org with no alias of its own, which the line cannot', () => {
    render(draw({ sourceOrg: org({ alias: 'dev@example.invalid', organizationName: 'Dev' }) }));
    fireEvent.click(button());
    answer('forge:record-as-apex:response', { ...SAVED, check: CHECK.replace('DEV', '<alias>') });
    expect(screen.getByTestId('forge-as-apex-saved').textContent).toContain(
      'Dev has no alias of its own',
    );
  });

  it.each([
    ['fr', fr],
    ['de', de],
    ['es', es],
    ['pt-BR', ptBR],
    ['ja', ja],
  ])('says it all in %s', async (language, words) => {
    i18n.addResourceBundle(language, 'translation', words, true, true);
    await i18n.changeLanguage(language);
    try {
      render(draw());
      expect(button().textContent).toBe(words.forgeAsApex.action);
      fireEvent.click(button());
      answer('forge:record-as-apex:response', { ...SAVED, moreObjects: true });
      const saved = screen.getByTestId('forge-as-apex-saved').textContent ?? '';
      expect(saved).toContain(SAVED.path);
      expect(saved).not.toMatch(/forgeAsApex\.|\{\{|The c|fields/);
    } finally {
      cleanup();
      await i18n.changeLanguage('en');
    }
  });
});
