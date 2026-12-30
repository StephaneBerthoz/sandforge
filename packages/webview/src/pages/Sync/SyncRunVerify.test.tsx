import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { BaseMessage, SyncRunVerification } from '@sandforge/shared';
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

import { SyncRunVerify, SyncVerificationParts } from './SyncRunVerify';

/*
 * The verification of a Sync run from its results or its history entry: the
 * run named, never its records, and what the extension found said in place,
 * the records as Forge says them, what Sync adds under them.
 */

const rid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** Every record there and its lookups holding; a field rewritten; an address someone reads. */
const FOUND: SyncRunVerification = {
  verdict: 'partial',
  recordsVerdict: 'verified',
  verifiedAt: '2026-10-01T09:00:00.000Z',
  attempts: 2,
  objects: [
    {
      objectApiName: 'Contact',
      expected: 3,
      present: 3,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 2,
      linksBroken: 0,
      brokenLinks: [],
    },
  ],
  writes: [{ objectApiName: 'Contact', created: 2, updated: 1 }],
  rewritten: [
    {
      objectApiName: 'Contact',
      compared: 2,
      sourceChanged: 1,
      targetChanged: 0,
      notInSource: 0,
      fields: [{ field: 'Title', records: 2 }],
    },
  ],
  contactPoints: {
    records: 3,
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

describe('SyncRunVerify', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
  });

  it('says the texts a name of the source was left in, those to read again, and whom it looked for nowhere', () => {
    render(
      <SyncVerificationParts
        verification={{
          ...FOUND,
          rewritten: [
            {
              ...FOUND.rewritten[0]!,
              namesLeft: [{ field: 'Description', records: 2 }],
              namesToRead: [{ field: 'Title', records: 1 }],
            },
          ],
          peopleNotRead: [
            { objectApiName: 'Lead', code: 'INSUFFICIENT_ACCESS', people: 1, from: ['Task'] },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('sync-verification-names-left').textContent).toContain(
      'Contact.Description still holds a name of the source, whole or half of it, on 2 records',
    );
    expect(screen.getByTestId('sync-verification-names-to-read').textContent).toContain(
      'Contact.Title holds words that may be a name',
    );
    expect(screen.getByTestId('sync-verification-not-read').textContent).toContain('Lead');
  });

  it('heads a verification a name left makes partial with it', () => {
    render(<SyncRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('sync-verify-run'));
    answer('sync:verify', 'sync:verify:response', {
      verification: {
        ...FOUND,
        rewritten: [{ ...FOUND.rewritten[0]!, namesLeft: [{ field: 'Description', records: 1 }] }],
        contactPoints: { records: 3, reachable: 0, fields: [] },
      },
    });
    expect(screen.getByTestId('sync-verification-verdict').textContent).toContain(
      'a text the run anonymized still holds a name of the source',
    );
  });

  it('offers to verify what the run wrote, and says it writes nothing', () => {
    render(<SyncRunVerify runId="run-1" />);
    const action = screen.getByTestId('sync-verify-run');
    expect(action.textContent).toBe('Verify what this run wrote');
    const hint = document.getElementById(action.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('Nothing is written.');
  });

  it('sends the run, never its records, and says the target is being read', () => {
    render(<SyncRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('sync-verify-run'));

    expect(sentAll('sync:verify').map((m) => m.payload)).toEqual([{ runId: 'run-1' }]);
    expect(screen.getByTestId('sync-verifying').textContent).toBe(
      'Verifying: the target is read again until two readings agree…',
    );
  });

  it('heads a verification its contact points leave partial with that verdict, as the command line and the audit trail say it, then the records as Forge says them, and offers to verify again', () => {
    // Headed only by the records' green Verified, the panel said otherwise
    // than `sandforge sync --verify`, which exits 3, and the audit trail.
    render(<SyncRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('sync-verify-run'));
    answer('sync:verify', 'sync:verify:response', { verification: FOUND });

    const verdict = screen.getByTestId('sync-verification-verdict');
    expect(verdict.textContent).toBe(
      'Partial: every record read back is there and every lookup checked holds, but email ' +
        'addresses or phone numbers someone can be reached at are in fields the run should have ' +
        'written unreachable, as listed below.',
    );
    expect(verdict.className).toContain('text-status-warning');
    expect(
      verdict.compareDocumentPosition(screen.getByTestId('forge-verification-verdict')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByTestId('forge-verification-verdict').textContent).toContain('Verified');
    expect(screen.getByTestId('sync-verification-contact-points').className).toContain(
      'text-status-warning',
    );
    expect(screen.getByTestId('sync-verify-run').textContent).toBe('Verify again');
  });

  it('heads one whose contact points could not all be read as partial, saying so, and adds no verdict to one Forge’s already says', () => {
    const { unmount } = render(<SyncRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('sync-verify-run'));
    answer('sync:verify', 'sync:verify:response', {
      verification: {
        ...FOUND,
        contactPoints: {
          records: 3,
          reachable: 0,
          fields: [],
          unchecked: 'Contact: INVALID_FIELD',
        },
      },
    });
    expect(screen.getByTestId('sync-verification-verdict').textContent).toBe(
      'Partial: every record read back is there and every lookup checked holds, but the email ' +
        'addresses and phone numbers were not all read: they are not proven unreachable.',
    );
    unmount();

    render(<SyncRunVerify runId="run-2" />);
    fireEvent.click(screen.getByTestId('sync-verify-run'));
    answer('sync:verify', 'sync:verify:response', {
      verification: {
        ...FOUND,
        verdict: 'verified',
        contactPoints: { records: 3, reachable: 0, fields: [] },
      },
    });
    expect(screen.getByTestId('forge-verification-verdict').textContent).toContain('Verified');
    expect(screen.queryByTestId('sync-verification-verdict')).toBeNull();
  });

  it('heads as partial one whose sample an org did not answer the read of, with the button that reads it again', () => {
    render(<SyncRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('sync-verify-run'));
    answer('sync:verify', 'sync:verify:response', {
      verification: {
        ...FOUND,
        contactPoints: { records: 3, reachable: 0, fields: [] },
        rewritten: [
          {
            objectApiName: 'Contact',
            compared: 0,
            sourceChanged: 0,
            targetChanged: 0,
            notInSource: 0,
            fields: [],
            unchecked: 'socket hang up',
            mayPass: true,
          },
        ],
      },
    });
    const verdict = screen.getByTestId('sync-verification-verdict').textContent ?? '';
    expect(verdict).toContain('an org did not answer the read of a sample to compare');
    expect(verdict).toContain(`“${screen.getByTestId('sync-verify-run').textContent}”`);
    expect(screen.getByTestId('sync-verification-fields').textContent).toContain(
      'not compared: socket hang up',
    );
  });

  it('heads as partial one whose source did not answer who the texts may name, whom it says it looked for nowhere', () => {
    render(<SyncRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('sync-verify-run'));
    answer('sync:verify', 'sync:verify:response', {
      verification: {
        ...FOUND,
        contactPoints: { records: 3, reachable: 0, fields: [] },
        peopleNotRead: [
          { objectApiName: 'Lead', code: 'ECONNRESET', people: 1, from: ['Task'], mayPass: true },
        ],
      },
    });
    expect(screen.getByTestId('sync-verification-verdict').textContent).toContain(
      'an org did not answer the read of a sample to compare, or of the people its texts may ' +
        'name, as said below',
    );
    expect(screen.getByTestId('sync-verification-not-read').textContent).toContain('Lead');
    const parts = screen.getByTestId('sync-verify').textContent;
    expect(parts).toContain('Verify again once the org answers.');
    expect(parts).not.toContain('Give the user who reads them access');
  });

  it('says why the extension refused or failed', () => {
    render(<SyncRunVerify runId="run-1" />);
    fireEvent.click(screen.getByTestId('sync-verify-run'));
    answer('sync:verify', 'sync:verify:error', {
      message:
        'The org the run wrote to is no longer connected: connect it again to verify the run.',
      code: 'ORG_GONE',
      retryable: false,
    });
    expect(screen.getByTestId('sync-verify-error').textContent).toContain(
      'The org the run wrote to is no longer connected',
    );
  });
});

describe('SyncVerificationParts', () => {
  it('says what the run wrote, the fields the target holds otherwise, and the contact points, counts and names only', () => {
    render(<SyncVerificationParts verification={FOUND} />);

    expect(screen.getByTestId('sync-verification-writes').textContent).toBe(
      'Contact · 2 created · 1 written over',
    );
    expect(screen.getByTestId('sync-verification-fields').textContent).toContain(
      'Contact: 2 records compared · 1 changed in the source since the run began, not compared · Title held otherwise on 2 records',
    );
    expect(screen.getByTestId('sync-verification-fields').textContent).toContain(
      'rewritten after the run wrote it',
    );
    const points = screen.getByTestId('sync-verification-contact-points');
    expect(points.textContent).toContain(
      '1 email address or phone number someone can be reached at, which the run should have written unreachable:',
    );
    expect(points.textContent).toContain('Contact.Email: 1');
  });

  it('says that the run may have anonymized a field held otherwise, when its file does not name those it did', () => {
    render(
      <SyncVerificationParts
        verification={{
          ...FOUND,
          rewritten: [{ ...FOUND.rewritten[0], anonymizationUnknown: true }],
        }}
      />,
    );

    const said = screen.getByTestId('sync-verification-fields').textContent;
    expect(said).toContain('rewritten by the target, or anonymized by the run itself');
    expect(said).not.toContain('rewritten after the run wrote it');
  });

  it('says the fields the run anonymized apart, not compared: they hold its pseudonyms', () => {
    render(
      <SyncVerificationParts
        verification={{
          ...FOUND,
          rewritten: [{ ...FOUND.rewritten[0], fields: [], anonymized: ['Email', 'LastName'] }],
        }}
      />,
    );

    expect(screen.getByTestId('sync-verification-fields').textContent).toContain(
      '2 fields the run anonymized, not compared: Email, LastName',
    );
  });

  it('says the short texts the run read apart from the fields it anonymized, neither compared', () => {
    // Said together, a title written as read counted as a field the run anonymized.
    render(
      <SyncVerificationParts
        verification={{
          ...FOUND,
          rewritten: [
            {
              ...FOUND.rewritten[0],
              fields: [],
              anonymized: ['Email', 'LastName'],
              shortTexts: ['Title'],
            },
          ],
        }}
      />,
    );

    const said = screen.getByTestId('sync-verification-fields').textContent;
    expect(said).toContain('2 fields the run anonymized, not compared: Email, LastName');
    expect(said).toContain('1 short text the run read for personal data, not compared: Title');
  });

  it('names the fields the run left as the source holds them, which its verdict says nothing of, and none when it left none', () => {
    const { unmount } = render(
      <SyncVerificationParts
        verification={{
          ...FOUND,
          leftAsRead: { Opportunity: ['Name'], Contact: ['Badge__c'] },
        }}
      />,
    );
    expect(screen.getByTestId('sync-verification-left-as-read').textContent).toBe(
      '2 fields that are personal or hold personal data are there as the source holds them, ' +
        'since a write finds records by them: Opportunity.Name, Contact.Badge__c',
    );
    unmount();

    render(<SyncVerificationParts verification={FOUND} />);
    expect(screen.queryByTestId('sync-verification-left-as-read')).toBeNull();
  });

  it('says no record was compared, and why, of a sample none of whose records the target holds: never every field as the run wrote it', () => {
    render(
      <SyncVerificationParts
        verification={{
          ...FOUND,
          rewritten: [
            {
              ...FOUND.rewritten[0],
              compared: 0,
              sourceChanged: 0,
              notInTarget: 1,
              fields: [],
            },
          ],
        }}
      />,
    );

    const fields = screen.getByTestId('sync-verification-fields').textContent ?? '';
    expect(fields).toContain(
      'Contact: no record compared · 1 no longer in the target, not compared',
    );
    expect(fields).not.toContain('every field as the run wrote it');
  });

  it('says the contact points a run kept as the source holds them without a warning, and none when there are none', () => {
    const { rerender } = render(
      <SyncVerificationParts
        verification={{ ...FOUND, contactPoints: { ...FOUND.contactPoints, kept: true } }}
      />,
    );
    const kept = screen.getByTestId('sync-verification-contact-points');
    expect(kept.className).not.toContain('text-status-warning');
    expect(kept.textContent).toContain('kept as the source holds it');

    rerender(
      <SyncVerificationParts
        verification={{ ...FOUND, contactPoints: { records: 3, reachable: 0, fields: [] } }}
      />,
    );
    expect(screen.getByTestId('sync-verification-contact-points').textContent).toBe(
      'No email address or phone number someone can be reached at, in the 3 records read.',
    );

    rerender(
      <SyncVerificationParts
        verification={{ ...FOUND, contactPoints: { records: 0, reachable: 0, fields: [] } }}
      />,
    );
    expect(screen.getByTestId('sync-verification-contact-points').textContent).toBe(
      'No field the run wrote holds an email address or a phone number.',
    );
  });

  it('says why no field was compared when the source could not be read', () => {
    render(
      <SyncVerificationParts
        verification={{
          ...FOUND,
          rewritten: [],
          rewrittenUnchecked: 'The org this run read from is no longer connected.',
        }}
      />,
    );
    expect(screen.getByTestId('sync-verification-fields-unchecked').textContent).toBe(
      'Fields not compared with the source: The org this run read from is no longer connected.',
    );
    expect(screen.queryByText(rid('003', 1))).toBeNull();
  });
});
