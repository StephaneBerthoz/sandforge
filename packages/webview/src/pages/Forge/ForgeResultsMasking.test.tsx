import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import {
  FIELDS_NOT_RECORDED,
  type BaseMessage,
  type ForgeExecutionResult,
  type MaskingVerification,
} from '@sandforge/shared';
import i18n from '../../i18n';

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

import { ForgeResultsMasking } from './ForgeResultsMasking';
import { useForgeStore } from '../../stores/useForgeStore';

/*
 * The values of what a run that anonymized created, verified from its
 * results: the run named, never its records, and what the extension found
 * said in place, with its attestation.
 */

const COPY = '003000000000101AAA';

/** The run on screen: a contact created, its personal fields anonymized. */
const RUN: ForgeExecutionResult = {
  forgeId: 'forge-on-screen',
  status: 'success',
  graph: { nodes: [], edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
  duration: 1000,
  timestamp: '2026-10-01T08:00:00.000Z',
  idRemapCount: 1,
  createdCount: 1,
  idRemapTable: { '003000000000001SRC': COPY },
  idRemapCreated: [{ objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] }],
  config: {
    inputMode: 'record',
    depth: 'direct',
    anonymizePII: true,
    skipEmpty: true,
    batchSize: 'auto',
  },
};

/** What the verification found: an address of the source in a description, a number that reaches someone. */
const FOUND: MaskingVerification = {
  verificationId: 'forge-verify-values-1',
  backupId: 'forge-on-screen',
  from: 'clone',
  org: { name: 'UAT', type: 'Sandbox' },
  source: { name: 'Production copy' },
  anonymizationMode: 'standard',
  rules: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
  objects: [
    {
      objectApiName: 'Contact',
      kept: 1,
      verified: 1,
      gone: 0,
      notRead: 0,
      fields: [{ fieldApiName: 'Email', compared: 1, left: 0, asItsRuleWrites: 0 }],
      elsewhere: [{ fieldApiName: 'Description', as: 'email', records: 1, ids: [COPY] }],
      textFields: 4,
      reachable: [{ fieldApiName: 'MobilePhone', as: 'phone', records: 1, ids: [COPY] }],
      changedInSource: 1,
    },
  ],
  totals: {
    kept: 1,
    verified: 1,
    valuesLeft: 0,
    foundElsewhere: 1,
    gone: 0,
    notRead: 0,
    notKept: 0,
    historyLeft: 0,
    reachable: 1,
    changedInSource: 1,
    sourceGone: 0,
  },
  reads: { requests: 4, maxRequests: 1000, stoppedAtBound: false, durationMs: 1200 },
  verdict: 'left',
  verifiedAt: '2026-10-01T09:00:00.000Z',
  history: null,
};

function sentAll(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

function answer(requestType: string, type: string, payload: unknown): void {
  const request = sentAll(requestType).pop();
  if (!request) throw new Error(`no '${requestType}' was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${type}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

describe('ForgeResultsMasking', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useForgeStore.setState({ result: RUN });
  });

  it('offers nothing for a run that did not anonymize', () => {
    const { container } = render(
      <ForgeResultsMasking run={{ ...RUN, config: { ...RUN.config!, anonymizePII: false } }} />,
    );

    expect(container.innerHTML).toBe('');
  });

  it('asks the extension for the run by its id, never its records, and says what it found', () => {
    render(<ForgeResultsMasking run={RUN} />);

    fireEvent.click(screen.getByTestId('forge-results-masking-run'));
    expect(sentAll('forge:verify-masking:request').map((m) => m.payload)).toEqual([
      { forgeId: 'forge-on-screen' },
    ]);
    answer('forge:verify-masking:request', 'forge:verify-masking:response', {
      verification: FOUND,
    });

    expect(screen.getByTestId('masking-verify-verdict').textContent).toContain(
      'Values left: copies still hold a value of their source record',
    );
    expect(screen.getByTestId('masking-verify-totals').textContent).toContain(
      'Copied: 1 · Verified: 1 · Gone from the copy: 0 · Not read: 0',
    );
    expect(screen.getByTestId('masking-verify-source-apart').textContent).toContain(
      'Changed in the source since the run: 1',
    );
    expect(
      screen.getByTestId('masking-verify-reachable-Contact-MobilePhone').textContent,
    ).toContain('Contact.MobilePhone holds a phone number that still reaches someone, on 1 record');
    expect(screen.getByTestId('forge-results-masking-run').textContent).toContain(
      'Verify the values again',
    );
  });

  it('says how many names were looked for in the texts about their own message alone', () => {
    const { unmount } = render(
      <ForgeResultsMasking run={{ ...RUN, maskingVerification: FOUND }} />,
    );
    expect(screen.queryByTestId('masking-verify-senders-apart')).toBeNull();
    unmount();

    render(
      <ForgeResultsMasking
        run={{ ...RUN, maskingVerification: { ...FOUND, sendersApart: 1200 } }}
      />,
    );
    expect(screen.getByTestId('masking-verify-senders-apart').textContent).toMatch(
      /^1,200 names given on a web form or by an email's sender/,
    );
  });

  it('says the people it could look for nowhere, how many, on which objects, and what to do', () => {
    const { unmount } = render(
      <ForgeResultsMasking run={{ ...RUN, maskingVerification: FOUND }} />,
    );
    expect(screen.queryByTestId('masking-verify-people-not-read')).toBeNull();
    expect(screen.queryByTestId('masking-verify-owners-kept')).toBeNull();
    unmount();

    render(
      <ForgeResultsMasking
        run={{
          ...RUN,
          maskingVerification: {
            ...FOUND,
            verdict: 'incomplete',
            peopleNotRead: [
              { objectApiName: 'Contact', code: 'INVALID_FIELD', people: 1200, from: ['Case'] },
              { objectApiName: 'Contact', code: 'INVALID_FIELD', from: ['Account'] },
            ],
            ownersKept: true,
          },
        }}
      />,
    );

    expect(
      screen.getAllByTestId('masking-verify-people-not-read').map((line) => line.textContent),
    ).toEqual([
      'Not looked for: the names of 1,200 Contact records that the Case records point at, ' +
        'which could not be read (INVALID_FIELD).',
      'Not looked for: the names the Account records lead to through Contact, which could not ' +
        'be read (INVALID_FIELD).',
    ]);
    const said = (testId: string): string => screen.getByTestId(testId).textContent ?? '';
    expect(said('masking-verify-result')).toContain(
      'Give the user who reads them access to these records',
    );
    expect(said('masking-verify-owners-kept')).toBe(
      'The names of users were not looked for: the run kept the same owners.',
    );
    expect(said('masking-verify-verdict')).toMatch(
      /or the name of someone or of a company they point at could not be read\.$/,
    );
  });

  it('says the accounts past the names it holds, whose texts are read by someone', () => {
    const past = { objectApiName: 'Account', code: 'PAST_THE_NAMES_HELD', from: ['Contact'] };
    const verified = (people: number) => ({
      ...RUN,
      maskingVerification: {
        ...FOUND,
        verdict: 'incomplete' as const,
        peopleNotRead: [{ ...past, people }],
      },
    });
    const { unmount } = render(<ForgeResultsMasking run={verified(1200)} />);
    const said = (): string =>
      screen.getByTestId('masking-verify-people-not-read').textContent ?? '';

    expect(said()).toBe(
      'Not looked for: the names of 1,200 Account records that the Contact records point at, ' +
        'past the most names a verification holds. Read the texts of these records yourself.',
    );
    // No access would have them looked for.
    expect(screen.getByTestId('masking-verify-result').textContent).not.toContain('Give the user');
    unmount();
    render(<ForgeResultsMasking run={verified(1)} />);
    expect(said()).toMatch(/^Not looked for: the name of 1 Account record that/);
  });

  it('keeps what it found on the results on screen, which the report says', () => {
    render(<ForgeResultsMasking run={RUN} />);

    fireEvent.click(screen.getByTestId('forge-results-masking-run'));
    answer('forge:verify-masking:request', 'forge:verify-masking:response', {
      verification: FOUND,
    });

    expect(useForgeStore.getState().result?.maskingVerification).toEqual(FOUND);
  });

  it('saves the attestation of what it found, and opens a copy it listed, by the verification', () => {
    render(<ForgeResultsMasking run={{ ...RUN, maskingVerification: FOUND }} />);

    fireEvent.click(screen.getByTestId('masking-verify-export-md'));
    fireEvent.click(screen.getAllByTestId('masking-verify-open')[0]!);

    expect(sentAll('dataops:anonymize:verify:export').map((m) => m.payload)).toEqual([
      { verificationId: 'forge-verify-values-1', format: 'markdown' },
    ]);
    expect(sentAll('dataops:anonymize:verify:open').map((m) => m.payload)).toEqual([
      { verificationId: 'forge-verify-values-1', recordId: COPY },
    ]);
  });

  it('says the copies of an object whose fields the run’s record does not name were not compared, and why', () => {
    // A parent read from outside the graph had its fields chosen by the
    // detector as the run wrote it; a run recorded before that choice was
    // kept leaves them unsaid. The line said the org refused the read.
    const invoice = {
      objectApiName: 'Invoice__c',
      kept: 2,
      verified: 0,
      gone: 0,
      notRead: 2,
      notReadCode: FIELDS_NOT_RECORDED,
      fields: [],
      elsewhere: [],
      textFields: 0,
    };
    render(
      <ForgeResultsMasking
        run={{
          ...RUN,
          maskingVerification: {
            ...FOUND,
            objects: [...FOUND.objects, invoice],
            verdict: 'incomplete',
          },
        }}
      />,
    );

    const said = screen.getByTestId('masking-verify-not-recorded-Invoice__c').textContent ?? '';
    expect(said).toContain('Invoice__c: not compared.');
    expect(said).toContain('recorded before SandForge kept that choice');
    expect(screen.queryByText(/Invoice__c: records not read, the org refused the read/)).toBeNull();
  });

  it('names the fields the target does not show, which the run wrote to no copy, as nothing missed', () => {
    render(
      <ForgeResultsMasking
        run={{
          ...RUN,
          maskingVerification: {
            ...FOUND,
            objects: [{ ...FOUND.objects[0]!, fieldsNotWritten: ['Birthdate', 'Fax'] }],
          },
        }}
      />,
    );

    expect(screen.getByTestId('masking-verify-not-written-Contact').textContent).toBe(
      'Contact: the target does not show Birthdate, Fax, so the run wrote none of them: no copy ' +
        'holds one to compare.',
    );
    expect(screen.queryByText(/Contact: not compared/)).toBeNull();
  });

  it('names the fields the run was to anonymize and did not, and what to do', () => {
    render(
      <ForgeResultsMasking
        run={{
          ...RUN,
          maskingVerification: {
            ...FOUND,
            objects: [
              {
                ...FOUND.objects[0]!,
                objectApiName: 'Account',
                fieldsNotAnonymized: ['Name', 'Description'],
              },
            ],
          },
        }}
      />,
    );

    expect(screen.getByTestId('masking-verify-not-anonymized-Account').textContent).toBe(
      'Account: this run did not anonymize Name, Description, though it was to: the graph it ' +
        'started from did not select them. Unless you had unticked them yourself, delete what ' +
        'this run created and clone again: a new clone anonymizes them.',
    );
  });

  it('says clean but for the names of users of a run that kept the same owners', () => {
    const clean = {
      ...FOUND,
      verdict: 'clean' as const,
      objects: [],
      totals: { ...FOUND.totals, foundElsewhere: 0, reachable: 0 },
    };
    const { rerender } = render(
      <ForgeResultsMasking run={{ ...RUN, maskingVerification: clean }} />,
    );
    expect(screen.getByTestId('masking-verify-verdict').textContent).toMatch(
      /^No value left: every copy was read/,
    );

    rerender(
      <ForgeResultsMasking
        run={{ ...RUN, maskingVerification: { ...clean, ownersKept: true as const } }}
      />,
    );
    const verdict = screen.getByTestId('masking-verify-verdict');
    expect(verdict.getAttribute('data-verdict')).toBe('clean');
    expect(verdict.textContent).toMatch(
      /^No value left but the names of users: .* none holds another personal value of it/,
    );
    expect(verdict.textContent).toContain(
      'the texts keep the names of the users their records point at',
    );
  });

  it('lists the texts to read again under a clean verdict, why, and opens the copies', () => {
    const again = '500000000000009AAA';
    render(
      <ForgeResultsMasking
        run={{
          ...RUN,
          maskingVerification: {
            ...FOUND,
            verdict: 'clean',
            objects: [
              {
                ...FOUND.objects[0]!,
                objectApiName: 'Case',
                elsewhere: [],
                reachable: [],
                toReadAgain: [{ fieldApiName: 'Subject', as: 'sender', records: 2, ids: [again] }],
              },
            ],
            totals: { ...FOUND.totals, foundElsewhere: 0, reachable: 0, toReadAgain: 2 },
          },
        }}
      />,
    );

    expect(screen.getByTestId('masking-verify-verdict').getAttribute('data-verdict')).toBe('clean');
    expect(screen.getByTestId('masking-verify-to-read-again-Case-Subject').textContent).toContain(
      "To read again: Case.Subject holds a name given on a web form or by an email's sender, on 2 records",
    );
    expect(screen.getByTestId('masking-verify-to-read-again-note').textContent).toContain(
      'The verdict does not count it. Open these records',
    );
    fireEvent.click(screen.getByTestId('masking-verify-open'));
    expect(sentAll('dataops:anonymize:verify:open').map((m) => m.payload)).toEqual([
      { verificationId: 'forge-verify-values-1', recordId: again },
    ]);
  });

  it('says the numbers already fictional in the source, copied as they are, beside a verdict true of them', () => {
    render(
      <ForgeResultsMasking
        run={{
          ...RUN,
          maskingVerification: {
            ...FOUND,
            verdict: 'clean',
            objects: [
              {
                ...FOUND.objects[0]!,
                fields: [
                  {
                    fieldApiName: 'Phone',
                    compared: 3,
                    left: 0,
                    asItsRuleWrites: 3,
                    alreadyFictional: 2,
                  },
                  { fieldApiName: 'Email', compared: 3, left: 0, asItsRuleWrites: 0 },
                ],
                elsewhere: [],
                reachable: [],
              },
            ],
            totals: { ...FOUND.totals, foundElsewhere: 0, reachable: 0, alreadyFictional: 2 },
          },
        }}
      />,
    );

    expect(screen.getByTestId('masking-verify-verdict').textContent).toContain(
      'no value looked for was found in one',
    );
    expect(screen.getByTestId('masking-verify-fictional-Contact-Phone').textContent).toBe(
      'Contact.Phone already held a number of the range kept for fiction (+33 6 39 98 …) in the ' +
        'source, on 2 records: copied as they are',
    );
    expect(screen.queryByTestId('masking-verify-fictional-Contact-Email')).toBeNull();
  });

  it.each([
    ['everything', 'maskingVerify.clone.cannotSee'],
    ['standard', 'maskingVerify.clone.cannotSeeStandard'],
  ] as const)(
    'says under any verdict what a verification of the mode %s cannot see',
    (anonymizationMode, key) => {
      for (const verdict of ['clean', 'left'] as const) {
        const maskingVerification = { ...FOUND, anonymizationMode, verdict };
        const { unmount } = render(<ForgeResultsMasking run={{ ...RUN, maskingVerification }} />);
        expect(screen.getByTestId('masking-verify-cannot-see').textContent).toBe(i18n.t(key));
        unmount();
      }
      expect(i18n.t(key)).toContain('the name of someone the run did not copy');
      expect(i18n.t(key)).toContain('a first or a last name alone');
      expect(i18n.t(key)).toContain('nor that of a company');
    },
  );

  it('says nothing to read again when there is none', () => {
    render(<ForgeResultsMasking run={{ ...RUN, maskingVerification: FOUND }} />);

    expect(screen.queryByTestId('masking-verify-to-read-again-note')).toBeNull();
  });

  it('says why it was refused, with the code', () => {
    render(<ForgeResultsMasking run={RUN} />);

    fireEvent.click(screen.getByTestId('forge-results-masking-run'));
    answer('forge:verify-masking:request', 'forge:verify-masking:error', {
      message: 'The org this run read from is no longer registered.',
      code: 'SOURCE_UNAVAILABLE',
      retryable: false,
    });

    expect(screen.getByTestId('forge-results-masking-error').textContent).toContain(
      'The org this run read from is no longer registered.',
    );
  });

  it('folds on a line of the history what an earlier verification found, and opens a fresh one', () => {
    render(<ForgeResultsMasking run={{ ...RUN, maskingVerification: FOUND }} compact />);

    const button = screen.getByTestId('forge-results-masking-run');
    expect(button.getAttribute('title')).toContain('Reads each copy of the objects');
    const found = screen.getByTestId('forge-results-masking-found') as HTMLDetailsElement;
    expect(found.open).toBe(false);
    expect(found.querySelector('summary')?.textContent).toMatch(/^What was found on 2026-10-01 /);

    fireEvent.click(button);
    answer('forge:verify-masking:request', 'forge:verify-masking:response', {
      verification: { ...FOUND, verificationId: 'forge-verify-values-2' },
    });
    expect((screen.getByTestId('forge-results-masking-found') as HTMLDetailsElement).open).toBe(
      true,
    );
    expect(screen.getByTestId('masking-verify-export-md')).toBeDefined();
  });
});
