import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { MaskingVerification } from '@sandforge/shared';
import { MaskingNotVerifiable, MaskingVerify } from './MaskingVerify';

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  reset: ReturnType<typeof vi.fn>;
  requestId: string | null;
}

const idle = (): MutationState => ({
  mutate: vi.fn(),
  data: null,
  loading: false,
  error: null,
  errorCode: null,
  reset: vi.fn(),
  requestId: null,
});

let verify: MutationState;
let exported: MutationState;
let opener: MutationState;

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) =>
    type === 'dataops:anonymize:verify'
      ? verify
      : type === 'dataops:anonymize:verify:export'
        ? exported
        : type === 'dataops:anonymize:verify:open'
          ? opener
          : idle(),
}));

// What the machine keeps of the org from before the masking, as its own
// component asks the host: here, what it was asked for.
vi.mock('./LocalCopiesBefore', () => ({
  LocalCopiesBefore: (props: {
    orgId: string;
    after: string;
    before?: string;
    holding: { objects: string[] };
  }) => (
    <p
      data-testid="copies-before"
      data-org={props.orgId}
      data-after={props.after}
      data-holding={JSON.stringify(props.holding)}
    >
      {props.before}
    </p>
  ),
}));

/** A verification that found an address left in Email and one copied into Description. */
function found(overrides: Partial<MaskingVerification> = {}): MaskingVerification {
  return {
    verificationId: 'v-1',
    backupId: 'run-1-snapshot',
    from: 'snapshot',
    org: { name: 'UAT', type: 'Sandbox' },
    template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
    rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake' }],
    runId: 'run-1',
    objects: [
      {
        objectApiName: 'Contact',
        kept: 3,
        verified: 3,
        gone: 0,
        notRead: 0,
        fields: [
          {
            fieldApiName: 'Email',
            method: 'fake',
            compared: 3,
            left: 1,
            asItsRuleWrites: 0,
            leftIds: ['003000000000001AAA'],
          },
        ],
        elsewhere: [
          { fieldApiName: 'Description', as: 'email', records: 2, ids: ['003000000000002AAA'] },
        ],
        textFields: 4,
      },
    ],
    totals: {
      kept: 3,
      verified: 3,
      valuesLeft: 1,
      foundElsewhere: 2,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
    },
    reads: { requests: 2, maxRequests: 1000, stoppedAtBound: false, durationMs: 1500 },
    verdict: 'left',
    verifiedAt: '2026-12-02T08:00:00.000Z',
    history: null,
    ...overrides,
  };
}

describe('MaskingVerify', () => {
  beforeEach(() => {
    verify = idle();
    exported = idle();
    opener = idle();
  });

  it('asks the host to verify the backup of the org, and nothing before the click', () => {
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);
    expect(verify.mutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('masking-verify-btn'));

    expect(verify.mutate).toHaveBeenCalledWith({ orgId: 'org-1', backupId: 'run-1-snapshot' });
  });

  it('says what a verification cannot see, beside a clean verdict that promises no more than it looked for', () => {
    verify = { ...idle(), data: found({ verdict: 'clean' }) };
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-verdict').textContent).toBe(
      'No value left: every record kept was read, and no value looked for was found in one.',
    );
    expect(screen.getByTestId('masking-verify-cannot-see').textContent).toBe(
      'This verification cannot see, in a text, a first or a last name alone of someone the ' +
        'record is not about (but for a last name after a title), nor the name of someone this ' +
        'masking did not mask.',
    );
  });

  it('says that the automatic template’s verification looks for the people the masked records point at', () => {
    const template = { id: 'tpl-auto-personal', name: 'Recognized personal fields (automatic)' };
    verify = { ...idle(), data: found({ verdict: 'clean', template }) };
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-cannot-see').textContent).toMatch(
      / nor the name of someone this masking did not mask and no record it masked points at\.$/,
    );
  });

  it('lists the words that may be a name under a clean verdict, why, and opens the records', () => {
    const task = '00T000000000001AAA';
    verify = {
      ...idle(),
      data: found({
        verdict: 'clean',
        objects: [
          {
            ...found().objects[0]!,
            objectApiName: 'Task',
            fields: [],
            elsewhere: [],
            toReadAgain: [{ fieldApiName: 'Description', as: 'words', records: 1, ids: [task] }],
          },
        ],
      }),
    };
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(
      screen.getByTestId('masking-verify-to-read-again-Task-Description-words').textContent,
    ).toContain(
      'To read again: Task.Description holds words that may be the name of someone anonymized, on 1 record',
    );
    expect(screen.getByTestId('masking-verify-may-be-name-note').textContent).toContain(
      'The verdict does not count them. Open these records',
    );
    expect(screen.queryByTestId('masking-verify-to-read-again-note')).toBeNull();
    fireEvent.click(screen.getByTestId('masking-verify-open'));
    expect(opener.mutate).toHaveBeenCalledWith({ verificationId: 'v-1', recordId: task });
  });

  it('lists the texts that hold a number of someone under a clean verdict, where it may come from, and opens the records', () => {
    const task = '00T000000000001AAA';
    verify = {
      ...idle(),
      data: found({
        verdict: 'clean',
        objects: [
          {
            ...found().objects[0]!,
            objectApiName: 'Task',
            fields: [],
            elsewhere: [],
            toReadAgain: [{ fieldApiName: 'Description', as: 'number', records: 1, ids: [task] }],
          },
        ],
      }),
    };
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(
      screen.getByTestId('masking-verify-to-read-again-Task-Description-number').textContent,
    ).toContain(
      "To read again: Task.Description holds a number that may be someone's, a phone, an identity " +
        'or an account number, on 1 record',
    );
    expect(screen.getByTestId('masking-verify-may-be-number-note').textContent).toContain(
      'they were typed since the run',
    );
    expect(screen.queryByTestId('masking-verify-may-be-name-note')).toBeNull();
    fireEvent.click(screen.getByTestId('masking-verify-open'));
    expect(opener.mutate).toHaveBeenCalledWith({ verificationId: 'v-1', recordId: task });
  });

  it('names the fields a resume left beside a verdict held to those it masked', () => {
    const clean = {
      verdict: 'clean' as const,
      objects: [],
      totals: { ...found().totals, valuesLeft: 0, foundElsewhere: 0 },
    };
    verify.data = found({ ...clean, recognizedSince: ['Contact.Title'] });
    const { unmount } = render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);
    expect(screen.getByTestId('masking-verify-verdict').textContent).toContain(
      'No value left in the fields the run masked',
    );
    expect(screen.getByTestId('masking-verify-not-masked').textContent).toContain(
      'Not masked: Contact.Title.',
    );
    expect(screen.queryByTestId('masking-verify-not-masked-unread')).toBeNull();
    unmount();

    verify.data = found({ ...clean, recognizedSinceUnread: true });
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);
    expect(screen.getByTestId('masking-verify-verdict').textContent).toContain(
      'No value left in the fields the run masked',
    );
    expect(screen.getByTestId('masking-verify-not-masked-unread')).toBeTruthy();
  });

  it('names each value left and each value found elsewhere, with the Ids to open', () => {
    verify.data = found();

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-verdict').textContent).toContain('Values left');
    expect(screen.getByTestId('masking-verify-left-Contact-Email').textContent).toBe(
      'Contact.Email: 1 value left of 3 compared' + 'Records: 003000000000001AAA',
    );
    // Two records, one Id given: the first ones, said so.
    expect(
      screen.getByTestId('masking-verify-elsewhere-Contact-Description-email').textContent,
    ).toBe(
      'Contact.Description holds an email address on 2 records' +
        'First records: 003000000000002AAA',
    );
  });

  it('opens each record listed in the org, through the host, by the verification and its Id', () => {
    verify.data = found();

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Contact 003000000000002AAA in UAT' }));

    expect(opener.mutate).toHaveBeenCalledWith({
      verificationId: 'v-1',
      recordId: '003000000000002AAA',
    });
    expect(screen.getAllByTestId('masking-verify-open')).toHaveLength(2);
  });

  it('says why a record did not open', () => {
    verify.data = found();
    opener.data = { status: 'error', message: 'VS Code did not open the page.' };

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-open-error').textContent).toBe(
      'VS Code did not open the page.',
    );
  });

  it('says per object what its field history still holds', () => {
    verify.data = found({
      history: [
        { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 2 },
        { objectApiName: 'Lead', notTracked: true },
      ],
    });

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-history-Contact').textContent).toBe(
      'Contact: 2 lines of field history (ContactHistory) still hold a value of a masked field.',
    );
    expect(screen.getByTestId('masking-verify-history-Lead').textContent).toBe(
      'Lead: keeps no field history.',
    );
  });

  it('names the objects whose feed was not read, the org not following them now, and how to read it', () => {
    verify.data = found({ history: [], feedsNotFollowed: ['Contact'] });

    const { unmount } = render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-feeds-not-followed').textContent).toMatch(
      /^The feed of Contact was not read: the org does not follow these objects now\./,
    );
    unmount();
    verify.data = found({ history: [] });
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);
    expect(screen.queryByTestId('masking-verify-feeds-not-followed')).toBeNull();
  });

  it('names the texts the org shows masked, where no value was looked for', () => {
    const base = found();
    const objects = [{ ...base.objects[0]!, textsNotRead: ['Secret__c'] }];
    verify.data = found({ verdict: 'incomplete', objects });
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-texts-not-read-Contact').textContent).toBe(
      'Contact: Secret__c not read: the org shows them masked without View Encrypted Data. No ' +
        'value was looked for there.',
    );
    expect(screen.getByTestId('masking-verify-verdict').textContent).toContain(
      'some records or fields were not read',
    );
  });

  it('says per object the records the run left with no copy in its backup, and that another run masks them', () => {
    const base = found();
    verify.data = found({
      verdict: 'incomplete',
      objects: [
        { ...base.objects[0]!, fields: [], elsewhere: [], notKept: 2 },
        { ...base.objects[0]!, objectApiName: 'Lead', fields: [], elsewhere: [] },
      ],
      totals: { ...base.totals, valuesLeft: 0, foundElsewhere: 0, notKept: 2 },
    });

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-verdict').textContent).toContain(
      'no copy of them was kept',
    );
    expect(screen.queryByTestId('masking-verify-left-unsaid')).toBeNull();
    expect(screen.getByTestId('masking-verify-not-kept-Contact').textContent).toBe(
      'Contact: this run did not mask 2 records. Its backup holds no copy of them, so they were ' +
        "left as they were. Another run masks them: verify that run's own backup, as this one " +
        'stays incomplete.',
    );
    expect(screen.queryByTestId('masking-verify-not-kept-Lead')).toBeNull();
  });

  it('says that the run did not say all it left, by a line of its own', () => {
    const base = found();
    verify.data = found({
      verdict: 'incomplete',
      leftUnsaid: true,
      objects: [{ ...base.objects[0]!, fields: [], elsewhere: [] }],
      totals: { ...base.totals, valuesLeft: 0, foundElsewhere: 0 },
    });

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-left-unsaid').textContent).toContain(
      'did not say, with its backup, every record it left as it was',
    );
  });

  it('says per object what a set stopped before its end did not reach, and what masks it', () => {
    const base = found();
    verify.data = found({
      backupId: 'run-1',
      from: 'slices',
      verdict: 'incomplete',
      objects: [{ ...base.objects[0]!, fields: [], elsewhere: [] }],
      totals: { ...base.totals, valuesLeft: 0, foundElsewhere: 0 },
      slices: {
        read: 1,
        restored: 0,
        notTaken: 0,
        notReached: [{ objectApiName: 'Contact', records: 1500 }, { objectApiName: 'Lead' }],
        lateNotCounted: ['Account'],
      },
    });

    render(<MaskingVerify orgId="org-1" backupId="run-1" />);

    const line = (id: string): string => screen.getByTestId(id).textContent ?? '';
    expect(line('masking-verify-not-reached-Contact')).toBe(
      'Contact: the run stopped before 1,500 records, which no slice holds: they were not masked. ' +
        'Resumed to its end, it masks them; abandoned, a new run does.',
    );
    expect(line('masking-verify-not-reached-Lead')).toBe(
      'Lead: the run stopped before its last record, and how many it left is not known: they were ' +
        'not masked. Resumed to its end, it masks them; abandoned, a new run does.',
    );
    expect(line('masking-verify-late-not-counted-Account')).toContain(
      'Account: the records created during the run were not counted',
    );
  });

  it('says the values are on another host, or their file damaged, rather than an org that refused the read', () => {
    const base = found();
    const answered = (notReadCode: string): string => {
      verify.data = found({
        verdict: 'incomplete',
        objects: [
          { ...base.objects[0]!, fields: [], elsewhere: [], verified: 0, notRead: 3, notReadCode },
        ],
        totals: { ...base.totals, verified: 0, notRead: 3, valuesLeft: 0, foundElsewhere: 0 },
      });
      const { container, unmount } = render(
        <MaskingVerify orgId="org-1" backupId="run-1-snapshot" />,
      );
      const text = container.textContent ?? '';
      unmount();
      return text;
    };

    expect(answered('NOT_ON_THIS_MACHINE')).toContain(
      'Contact: the values this masking wrote over are not on this host, so there is nothing to ' +
        'compare its records with. Verify it from a window on the host where the masking ran.',
    );
    expect(answered('SNAPSHOT_DAMAGED')).toContain('no longer gives them all back');
    expect(answered('INSUFFICIENT_ACCESS')).toContain(
      'the org refused the read (INSUFFICIENT_ACCESS)',
    );
  });

  it('says a clean verification, and its counts', () => {
    verify.data = found({
      verdict: 'clean',
      objects: [{ ...found().objects[0]!, fields: [], elsewhere: [] }],
      totals: { ...found().totals, valuesLeft: 0, foundElsewhere: 0 },
    });

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.getByTestId('masking-verify-verdict').textContent).toContain('No value left');
    expect(screen.getByTestId('masking-verify-totals').textContent).toContain('Verified: 3');
  });

  it('offers, once a masking is verified clean, to delete the copies taken up to its snapshot', () => {
    // The snapshot Keep the values first took was the one copy of the values
    // the masking wrote over, kept 30 days: a verification that found none
    // left said nothing of it.
    verify.data = found({
      verdict: 'clean',
      keptAt: '2026-12-01T09:00:00.000Z',
      objects: [{ ...found().objects[0]!, fields: [], elsewhere: [] }],
      totals: { ...found().totals, valuesLeft: 0, foundElsewhere: 0 },
    });

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    const offer = screen.getByTestId('copies-before');
    expect(offer.textContent).toBe('2026-12-01T09:00:00.000Z');
    expect(offer.getAttribute('data-org')).toBe('org-1');
    expect(offer.getAttribute('data-after')).toBe('masking');
    // Of the objects masked alone: a checkpoint of others is no copy of them.
    expect(offer.getAttribute('data-holding')).toBe('{"objects":["Contact"]}');
  });

  it('offers no deletion while a value is left, or when it cannot say when the values were kept', () => {
    // The snapshot is what a masking run again, or a restore, reads.
    verify.data = found({ keptAt: '2026-12-01T09:00:00.000Z' });
    const { unmount } = render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);
    expect(screen.queryByTestId('copies-before')).toBeNull();
    unmount();

    verify.data = found({
      verdict: 'clean',
      objects: [{ ...found().objects[0]!, fields: [], elsewhere: [] }],
      totals: { ...found().totals, valuesLeft: 0, foundElsewhere: 0 },
    });
    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);
    expect(screen.queryByTestId('copies-before')).toBeNull();
  });

  it('shows no answer given for another backup', () => {
    verify.data = found({ backupId: 'other-snapshot' });

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

    expect(screen.queryByTestId('masking-verify-result')).toBeNull();
  });

  it('exports the attestation of the verification shown, and says where it went', () => {
    verify.data = found();
    exported.data = {
      verificationId: 'v-1',
      format: 'json',
      sha256: 'ab'.repeat(32),
      saved: { status: 'saved', path: '/home/me/attestation.json' },
    };

    render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);
    fireEvent.click(screen.getByTestId('masking-verify-export-md'));

    expect(exported.mutate).toHaveBeenCalledWith({ verificationId: 'v-1', format: 'markdown' });
    expect(screen.getByTestId('masking-verify-exported').textContent).toContain(
      `/home/me/attestation.json. SHA-256 of its JSON: ${'ab'.repeat(32)}`,
    );
  });

  it('says why a verification was refused', () => {
    verify.error = 'Backup by-hand keeps no masking.';

    render(<MaskingVerify orgId="org-1" backupId="by-hand" />);

    expect(screen.getByRole('alert').textContent).toBe('Backup by-hand keeps no masking.');
  });

  it.each([
    ['BACKUP_NOT_FOUND', /^Les valeurs que ce masquage a écrasées ne sont plus sur cette machine/],
    ['MASKING_NOT_VERIFIABLE', /^Cette sauvegarde n'est pas celle d'un masquage/],
  ])('says %s in the language of the page', async (code, words) => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      Object.assign(verify, { error: 'No backup of this org is kept here.', errorCode: code });

      render(<MaskingVerify orgId="org-1" backupId="run-1-snapshot" />);

      expect(screen.getByRole('alert').textContent).toMatch(words);
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('MaskingNotVerifiable', () => {
  it('says a run that kept no values cannot be verified, and how to keep them next time', () => {
    render(<MaskingNotVerifiable />);

    expect(screen.getByTestId('masking-verify-not-kept').textContent).toContain(
      'Keep the values first',
    );
  });
});
