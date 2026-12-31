import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { BaseMessage, ForgeExecutionResult, ForgeRunVerification } from '@sandforge/shared';
import '../../i18n';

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

import { atTheClock } from '../../test/atTheClock';
import { ForgeResultsVerify, ForgeVerificationView } from './ForgeResultsVerify';

/*
 * The verification of the run on screen, from its results: the run named,
 * never its records, and what the extension found said in place.
 */

const rid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const sid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;

/** The run on screen: an account and two contacts created, an account linked to. */
const RUN: ForgeExecutionResult = {
  forgeId: 'forge-on-screen',
  status: 'success',
  graph: { nodes: [], edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
  duration: 1000,
  timestamp: '2026-10-01T08:00:00.000Z',
  idRemapCount: 4,
  createdCount: 3,
  idRemapTable: {
    [sid('001', 1)]: rid('001', 1),
    [sid('001', 2)]: rid('001', 9),
    [sid('003', 1)]: rid('003', 1),
    [sid('003', 2)]: rid('003', 2),
  },
  idRemapExisting: [sid('001', 2)],
  idRemapCreated: [
    { objectApiName: 'Account', sourceIds: [sid('001', 1)] },
    { objectApiName: 'Contact', sourceIds: [sid('003', 1), sid('003', 2)] },
  ],
};

/** A verification that found a contact deleted, a lookup moved, and an account changed. */
const PARTIAL: ForgeRunVerification = {
  verdict: 'partial',
  verifiedAt: '2026-10-01T09:00:00.000Z',
  attempts: 2,
  objects: [
    {
      objectApiName: 'Contact',
      expected: 2,
      present: 1,
      deleted: 1,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [rid('003', 2)],
      notVisibleIds: [],
      linksChecked: 2,
      linksBroken: 1,
      brokenLinks: [
        {
          recordId: rid('003', 1),
          field: 'AccountId',
          expected: rid('001', 1),
          found: rid('001', 7),
        },
      ],
    },
    {
      objectApiName: 'Account',
      expected: 1,
      present: 1,
      deleted: 0,
      notVisible: 0,
      changed: 1,
      changedRecords: [{ recordId: rid('001', 1), modifiedAt: '2026-10-01T08:30:00.000+0000' }],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 0,
      linksBroken: 0,
      brokenLinks: [],
    },
  ],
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

describe('ForgeResultsVerify', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
  });

  it('offers to verify what the run wrote, and says it writes nothing', () => {
    render(<ForgeResultsVerify run={RUN} />);
    const action = screen.getByTestId('forge-results-verify-run');
    expect(action.textContent).toBe('Verify what this run wrote');
    const hint = document.getElementById(action.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('Nothing is written.');
  });

  it('offers nothing for a simulation, which wrote nothing', () => {
    render(<ForgeResultsVerify run={{ ...RUN, dryRun: true, wouldInsertCount: 3 }} />);
    expect(screen.queryByTestId('forge-results-verify')).toBeNull();
  });

  it('offers nothing for a run that created nothing, nor one kept before runs said what they created', () => {
    const { rerender } = render(<ForgeResultsVerify run={{ ...RUN, idRemapCreated: [] }} />);
    expect(screen.queryByTestId('forge-results-verify')).toBeNull();
    rerender(<ForgeResultsVerify run={{ ...RUN, idRemapCreated: undefined }} />);
    expect(screen.queryByTestId('forge-results-verify')).toBeNull();
  });

  it('sends the run, never its records, and says the target is being read', () => {
    render(<ForgeResultsVerify run={RUN} />);
    fireEvent.click(screen.getByTestId('forge-results-verify-run'));

    expect(sentAll('forge:verify:request').map((m) => m.payload)).toEqual([
      { forgeId: 'forge-on-screen' },
    ]);
    expect(screen.getByTestId('forge-results-verifying').textContent).toBe(
      'Verifying: the target is read again until two readings agree…',
    );
  });

  it('shows the verdict in place, then offers to verify again', () => {
    render(<ForgeResultsVerify run={RUN} />);
    fireEvent.click(screen.getByTestId('forge-results-verify-run'));
    answer('forge:verify:request', 'forge:verify:response', { verification: PARTIAL });

    expect(screen.getByTestId('forge-verification-verdict').textContent).toBe(
      "Partial, for what is listed below: a record not there, a lookup that does not hold, a part that could not be checked, or more records created by the run's user during the run than the run wrote.",
    );
    expect(screen.getByTestId('forge-results-verify-run').textContent).toBe('Verify again');
    expect(screen.queryByTestId('forge-results-verifying')).toBeNull();
  });

  it('shows the verification the run already carries', () => {
    render(
      <ForgeResultsVerify run={{ ...RUN, verification: { ...PARTIAL, verdict: 'verified' } }} />,
    );
    expect(screen.getByTestId('forge-verification-verdict').textContent).toContain('Verified');
    expect(screen.getByTestId('forge-results-verify-run').textContent).toBe('Verify again');
  });

  it('says why the extension refused or failed', () => {
    render(<ForgeResultsVerify run={RUN} />);
    fireEvent.click(screen.getByTestId('forge-results-verify-run'));
    answer('forge:verify:request', 'forge:verify:error', {
      message: 'The org this run wrote to is no longer registered.',
      code: 'ORG_NOT_FOUND',
      retryable: false,
    });
    expect(screen.getByTestId('forge-results-verify-error').textContent).toContain(
      'The org this run wrote to is no longer registered.',
    );
  });
});

describe('ForgeVerificationView', () => {
  it('says per object the records there and those not, and each lookup that does not hold', () => {
    render(<ForgeVerificationView verification={PARTIAL} />);

    const contact = screen.getByTestId('forge-verification-Contact');
    expect(contact.firstChild?.textContent).toBe('Contact');
    expect(contact.textContent).toContain(
      'Contact: 1 of 2 there · 1 in the recycle bin · Lookups checked: 2, 1 does not hold',
    );
    expect(
      within(contact)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      `${rid('003', 1)}: AccountId points at ${rid('001', 7)}; the run set it to ${rid('001', 1)}`,
    ]);
    expect(screen.getByTestId('forge-verification-Account').textContent).toBe(
      'Account: 1 of 1 there · 1 changed since the run · no lookup the run set to check',
    );
  });

  it('says when the run’s user created more records of an object during the run than the run wrote', () => {
    const [contact] = PARTIAL.objects;
    render(
      <ForgeVerificationView
        verification={{
          ...PARTIAL,
          objects: [
            {
              ...contact,
              present: 2,
              deleted: 0,
              deletedIds: [],
              linksBroken: 0,
              brokenLinks: [],
              moreInTheWindow: 200,
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-verification-Contact').textContent).toContain(
      'Contact: 2 of 2 there · 200 more created during the run by the user it wrote as than the run wrote',
    );
  });

  it('names the feed items more than the run wrote by their types', () => {
    const [contact] = PARTIAL.objects;
    render(
      <ForgeVerificationView
        verification={{
          ...PARTIAL,
          objects: [
            {
              ...contact,
              objectApiName: 'FeedItem',
              moreInTheWindow: 1202,
              moreInTheWindowByType: { CallLogPost: 2, TextPost: 1200 },
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-verification-FeedItem').textContent).toContain(
      'or a call written twice (CallLogPost 2, TextPost 1,200)',
    );
  });

  it('lists the records changed since the run, which a removal keeps', () => {
    render(<ForgeVerificationView verification={PARTIAL} />);
    const changed = screen.getByTestId('forge-verification-changed');
    expect(changed.textContent).toContain(
      '1 record changed since the run: a removal keeps it unless you also delete the records changed since the run.',
    );
    expect(changed.textContent).toContain(
      `Account ${rid('001', 1)}: modified ${atTheClock('2026-10-01T08:30:00.000Z', 'short')}`,
    );
  });

  it('tells a record out of sight from one deleted, and a lookup left empty from one moved', () => {
    render(
      <ForgeVerificationView
        verification={{
          ...PARTIAL,
          objects: [
            {
              ...PARTIAL.objects[0],
              deleted: 0,
              deletedIds: [],
              notVisible: 1,
              notVisibleIds: [rid('003', 2)],
              brokenLinks: [
                {
                  recordId: rid('003', 1),
                  field: 'AccountId',
                  expected: rid('001', 1),
                  found: null,
                },
              ],
              recycleBinUnread: 'INVALID_FIELD: No such column IsDeleted',
            },
          ],
        }}
      />,
    );
    const contact = screen.getByTestId('forge-verification-Contact');
    expect(contact.textContent).toContain(
      '1 neither there nor in the recycle bin: out of your sight, not taken for deleted',
    );
    expect(contact.textContent).not.toContain('in the recycle bin ·');
    expect(
      within(contact)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      `${rid('003', 1)}: AccountId is empty; the run set it to ${rid('001', 1)}`,
      'The recycle bin could not be read: INVALID_FIELD: No such column IsDeleted',
    ]);
  });

  it('names the lookups found empty that the run may have left out on purpose, when nothing says which it did', () => {
    const [contacts, accounts] = PARTIAL.objects;
    const { rerender } = render(<ForgeVerificationView verification={PARTIAL} />);
    expect(screen.queryByText(/by choice/)).toBeNull();

    rerender(
      <ForgeVerificationView
        verification={{
          ...PARTIAL,
          objects: [{ ...contacts, emptyPerhapsByTheRun: ['AccountId', 'ReportsToId'] }, accounts],
        }}
      />,
    );

    expect(screen.getByTestId('forge-verification-Contact').textContent).toContain(
      'Found empty: AccountId, ReportsToId. What was read of this run does not say every lookup it left out by choice',
    );
  });

  it('says the lookups the target explains apart from those that hold, each with why, under a verified verdict', () => {
    render(
      <ForgeVerificationView
        verification={{
          verdict: 'verified',
          verifiedAt: '2026-10-01T09:00:00.000Z',
          attempts: 2,
          objects: [
            {
              objectApiName: 'Case',
              expected: 20,
              present: 20,
              deleted: 0,
              notVisible: 0,
              changed: 0,
              changedRecords: [],
              deletedIds: [],
              notVisibleIds: [],
              linksChecked: 20,
              linksBroken: 0,
              brokenLinks: [],
              linksLeftEmptyByFilter: 3,
              linksSetByAutomation: 1,
              explainedLinks: [
                {
                  recordId: rid('500', 1),
                  field: 'AssetId',
                  expected: rid('02i', 1),
                  found: null,
                  cause: 'lookup-filter',
                },
                {
                  recordId: rid('500', 2),
                  field: 'Cloned_Risk__c',
                  expected: rid('02i', 1),
                  found: rid('02i', 7),
                  cause: 'automation',
                },
              ],
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-verification-verdict').textContent).toBe(
      'Verified: every record read back is there, and every lookup checked points where the run ' +
        'set it, is left empty as the run said, or is where the target put it: left empty by its ' +
        'lookup filter, or set by its automation during the run.',
    );
    const cases = screen.getByTestId('forge-verification-Case');
    expect(cases.textContent).toContain(
      "Case: 20 of 20 there · Lookups checked: 20, 16 hold · 3 left empty by the target's lookup " +
        "filter, as the run said · 1 set by the target's automation during the run",
    );
    expect(
      within(cases)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      `${rid('500', 1)}: AssetId is empty: the target's lookup filter refused ${rid('02i', 1)}, and the run left it empty`,
      `${rid('500', 2)}: Cloned_Risk__c points at ${rid('02i', 7)}, which the target's automation created during the run; the run set it to ${rid('02i', 1)}`,
    ]);
  });

  it('says the lookups the run left empty as it said apart from those that hold, and the records the platform wrote with its own, under a verified verdict', () => {
    // A clone of the whole org leaves the opportunity's synced quote empty and
    // says so; the platform wrote a contact with each of its person accounts.
    const there = {
      deleted: 0,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [],
      notVisibleIds: [],
      linksBroken: 0,
      brokenLinks: [],
    };
    render(
      <ForgeVerificationView
        verification={{
          verdict: 'verified',
          verifiedAt: '2026-10-01T09:00:00.000Z',
          attempts: 2,
          objects: [
            {
              ...there,
              objectApiName: 'Opportunity',
              expected: 24,
              present: 24,
              linksChecked: 24,
              linksLeftEmptyByFilter: 0,
              linksSetByAutomation: 0,
              linksLeftEmptyByTheRun: 1,
              explainedLinks: [
                {
                  recordId: rid('006', 1),
                  field: 'SyncedQuoteId',
                  expected: rid('0Q0', 1),
                  found: null,
                  cause: 'run',
                },
              ],
            },
            {
              ...there,
              objectApiName: 'Contact',
              expected: 22,
              present: 22,
              linksChecked: 0,
              withTheirRecord: 10,
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('forge-verification-verdict').textContent).toContain(
      'is left empty as the run said',
    );
    const opportunities = screen.getByTestId('forge-verification-Opportunity');
    expect(opportunities.textContent).toContain(
      'Opportunity: 24 of 24 there · Lookups checked: 24, 23 hold · 1 left empty by the run, as it said',
    );
    expect(
      within(opportunities)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      `${rid('006', 1)}: SyncedQuoteId is empty: left empty by the run, as it said, rather than set to ${rid('0Q0', 1)}`,
    ]);
    expect(screen.getByTestId('forge-verification-Contact').textContent).toBe(
      'Contact: 22 of 22 there · plus 10 written by the platform with their record · no lookup the run set to check',
    );
  });

  it("says of an object the run wrote none of what the platform wrote of it with the run's records, and more of it in the run’s window", () => {
    const role = {
      objectApiName: 'OpportunityContactRole',
      expected: 0,
      present: 0,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 0,
      linksBroken: 0,
      brokenLinks: [],
      withTheirRecord: 1,
    };
    render(
      <ForgeVerificationView
        verification={{
          verdict: 'partial',
          verifiedAt: '2026-10-01T09:00:00.000Z',
          attempts: 2,
          objects: [role, { ...role, objectApiName: 'OpportunityTeamMember', moreInTheWindow: 2 }],
        }}
      />,
    );

    expect(screen.getByTestId('forge-verification-OpportunityContactRole').textContent).toBe(
      'OpportunityContactRole: none written by the run · 1 written by the platform with their record',
    );
    expect(screen.getByTestId('forge-verification-OpportunityTeamMember').textContent).toContain(
      'none written by the run · 1 written by the platform with their record · ',
    );
  });

  it('says an unstable verification as one to run again, and the lookups it could not check', () => {
    render(
      <ForgeVerificationView
        verification={{
          ...PARTIAL,
          verdict: 'unstable',
          attempts: 3,
          linksUnchecked: 'The org this run read from is no longer registered.',
        }}
      />,
    );
    expect(screen.getByTestId('forge-verification-verdict').textContent).toBe(
      'Unstable: no two readings agreed, something is still writing to these records. Verify again once it is done.',
    );
    expect(screen.getByTestId('forge-verification').textContent).toContain('3 readings,');
    expect(screen.getByTestId('forge-verification-links-unchecked').textContent).toBe(
      'Lookups not checked: The org this run read from is no longer registered.',
    );
  });

  it('says a count of what was created during the run the org did not answer, of an object and of the run', () => {
    render(
      <ForgeVerificationView
        verification={{
          ...PARTIAL,
          objects: [{ ...PARTIAL.objects[1]!, createdUnread: 'QUERY_TIMEOUT' }],
          createdUnread: 'socket hang up',
        }}
      />,
    );
    const words = (reason: string): string =>
      'Whether more records were created during the run than it wrote could not be read ' +
      `(${reason}): click “Verify again” once the org answers.`;
    expect(
      screen.getByTestId(`forge-verification-${PARTIAL.objects[1]!.objectApiName}`).textContent,
    ).toContain(words('QUERY_TIMEOUT'));
    expect(screen.getByTestId('forge-verification-created-unread').textContent).toBe(
      words('socket hang up'),
    );
  });

  it('says why an object could not be read', () => {
    render(
      <ForgeVerificationView
        verification={{
          ...PARTIAL,
          objects: [
            {
              ...PARTIAL.objects[1],
              error: 'INVALID_TYPE: Invoice__c',
              changed: 0,
              changedRecords: [],
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('forge-verification-Account').textContent).toBe(
      'Account: not read: INVALID_TYPE: Invoice__c',
    );
  });
});
