import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { BaseMessage, SeedRunVerification } from '@sandforge/shared';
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

import { SeedRunVerify, SeedVerificationParts } from './SeedRunVerify';

/*
 * The verification of a Seed run from its results or the list of earlier
 * seeds: the run named, never its records, and what the extension found said
 * in place, the records as Forge says them, what Seed adds under them.
 */

const rid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** Every record there; a contact's lookup emptied since; an address someone reads. */
const FOUND: SeedRunVerification = {
  verdict: 'partial',
  recordsVerdict: 'partial',
  verifiedAt: '2026-10-01T09:00:00.000Z',
  attempts: 2,
  objects: [
    {
      objectApiName: 'Contact',
      expected: 2,
      present: 2,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 2,
      linksBroken: 1,
      brokenLinks: [
        {
          recordId: rid('003', 2),
          field: 'AccountId',
          expected: 'Account',
          found: null,
          parents: 'run',
        },
      ],
    },
  ],
  linksBy: 'declared',
  contactPoints: {
    records: 2,
    reachable: 1,
    fields: [{ objectApiName: 'Contact', field: 'Email', values: 1 }],
  },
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

describe('SeedRunVerify', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
  });

  it('offers to verify what the run wrote, and says it writes nothing and compares no value', () => {
    render(<SeedRunVerify runId="run-1" />);
    const action = screen.getByTestId('seed-verify-run');
    expect(action.textContent).toBe('Verify what this run wrote');
    const hint = document.getElementById(action.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('Its values are not compared. Nothing is written.');
  });

  it('sends the run, never its records, and says the org is being read', () => {
    render(<SeedRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('seed-verify-run'));

    expect(sentAll('seed:verify').map((m) => m.payload)).toEqual([{ runId: 'run-1' }]);
    expect(screen.getByTestId('seed-verifying').textContent).toBe(
      'Verifying: the org is read again until two readings agree…',
    );
  });

  it('says what the records come to as Forge says it, a lookup by what it was to point at, then what Seed adds', () => {
    render(<SeedRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('seed-verify-run'));
    answer('seed:verify', 'seed:verify:response', { verification: FOUND });

    expect(screen.getByTestId('forge-verification-verdict').textContent).toContain('Partial');
    expect(screen.getByTestId('forge-verification-Contact').textContent).toContain(
      `${rid('003', 2)}: AccountId is empty; the run set it to a record of Account the run created`,
    );
    expect(screen.getByTestId('seed-verification-contact-points').className).toContain(
      'text-status-warning',
    );
    expect(screen.getByTestId('seed-verify-run').textContent).toBe('Verify again');
  });

  it('says a lookup pointed elsewhere, or set by the org’s automation, by what it was to point at', () => {
    render(<SeedRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('seed-verify-run'));
    const [contacts] = FOUND.objects;
    answer('seed:verify', 'seed:verify:response', {
      verification: {
        ...FOUND,
        objects: [
          {
            ...contacts,
            brokenLinks: [{ ...contacts.brokenLinks[0], found: rid('001', 9), parents: 'ids' }],
            linksSetByAutomation: 1,
            explainedLinks: [
              {
                recordId: rid('003', 1),
                field: 'AccountId',
                expected: 'Account',
                found: rid('001', 8),
                parents: 'org',
                cause: 'automation',
              },
            ],
          },
        ],
      },
    });

    const line = screen.getByTestId('forge-verification-Contact').textContent ?? '';
    expect(line).toContain(
      `${rid('003', 2)}: AccountId points at ${rid('001', 9)}; the run set it to one of the records of Account it was given by Id`,
    );
    expect(line).toContain(
      `${rid('003', 1)}: AccountId points at ${rid('001', 8)}, which the org's automation created during the run; the run set it to a record of Account the org held before the run`,
    );
  });

  it('says why the extension refused or failed', () => {
    render(<SeedRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('seed-verify-run'));
    answer('seed:verify', 'seed:verify:error', {
      message: 'A removal deleted every record this run created: there is nothing of it to verify.',
      code: 'NOTHING_TO_VERIFY',
      retryable: false,
    });
    expect(screen.getByTestId('seed-verify-error').textContent).toContain(
      'A removal deleted every record this run created',
    );
  });
});

describe('SeedVerificationParts', () => {
  it('says how the lookups were checked and the contact points, counts and names only', () => {
    render(<SeedVerificationParts verification={FOUND} />);

    expect(screen.getByTestId('seed-verification-links').textContent).toBe(
      'Lookups checked by what each points at, as the run declared them when it began.',
    );
    const points = screen.getByTestId('seed-verification-contact-points');
    expect(points.textContent).toContain(
      '1 email address or phone number someone can be reached at, where the run draws values that reach nobody:',
    );
    expect(points.textContent).toContain('Contact.Email: 1');
  });

  it('says the lookups of a run kept before runs declared them were read from the describe', () => {
    render(<SeedVerificationParts verification={{ ...FOUND, linksBy: 'described' }} />);

    expect(screen.getByTestId('seed-verification-links').textContent).toContain(
      "Lookups read from the org's describe",
    );
  });

  it('says the contact points an import kept as read without a warning, and none when there are none', () => {
    const { rerender } = render(
      <SeedVerificationParts
        verification={{ ...FOUND, contactPoints: { ...FOUND.contactPoints, kept: true } }}
      />,
    );
    expect(screen.getByTestId('seed-verification-contact-points').className).not.toContain(
      'text-status-warning',
    );
    expect(screen.getByTestId('seed-verification-contact-points').textContent).toContain(
      'kept as read, as the run was set to',
    );

    rerender(
      <SeedVerificationParts
        verification={{ ...FOUND, contactPoints: { records: 2, reachable: 0, fields: [] } }}
      />,
    );
    expect(screen.getByTestId('seed-verification-contact-points').textContent).toBe(
      'No email address or phone number someone can be reached at, in the 2 records read.',
    );
  });

  it('says the articles online and the cases linked against what the run said, warning short of it', () => {
    render(
      <SeedVerificationParts
        verification={{
          ...FOUND,
          knowledge: { articles: 2, published: 1, publishedSaid: 2, linked: 1 },
        }}
      />,
    );

    const knowledge = screen.getByTestId('seed-verification-knowledge');
    expect(knowledge.textContent).toContain(
      'Knowledge articles online: 1 of 2, where the run published 2.',
    );
    expect(knowledge.textContent).toContain('Case links to an article: 1.');
    expect(knowledge.className).toContain('text-status-warning');
  });
});
