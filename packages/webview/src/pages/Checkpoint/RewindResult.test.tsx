import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { actNote, type OrgCheckpoint, type RewindResult as RewindOutcome } from '@sandforge/shared';
import {
  USERS,
  deletedObject,
  fakeHost,
  polyfillDialog,
  readyCheckpoint,
  restoredObject,
  rewindResult,
  undeletedObject,
  withoutUndo,
} from './testing/checkpointFixtures';
import type { FakeHost } from './testing/checkpointFixtures';
import type { RunKind } from './RewindResult';

const host = vi.hoisted(() => ({ current: null as null | FakeHost }));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

import { RewindResult } from './RewindResult';

/** A checkpoint that holds Cases, whose `Last_Touched__c` a flow sets on every save. */
function caseCheckpoint(overrides: Partial<OrgCheckpoint> = {}): OrgCheckpoint {
  const base = readyCheckpoint();
  return readyCheckpoint({
    objects: [
      ...base.objects,
      {
        objectApiName: 'Case',
        records: 30,
        inBin: 0,
        readOrder: 3,
        readMode: 'query',
        undeletable: true,
        cascadeParents: [],
        fingerprint: 'd'.repeat(64),
        fields: ['Id', 'SystemModstamp', 'Subject', 'Last_Touched__c'],
        leftOutFields: [],
      },
    ],
    ...overrides,
  });
}

/** What a rewind did, rendered with spies for what it asks its page. */
function renderResult(
  result: RewindOutcome = rewindResult(),
  kind: RunKind = 'rewind',
  checkpoint: OrgCheckpoint = caseCheckpoint(),
  said: { estimatedRequests?: number } = {},
) {
  const spies = {
    onUndo: vi.fn(),
    onRewindAgain: vi.fn(),
    onIgnored: vi.fn(),
    onDone: vi.fn(),
  };
  render(
    <RewindResult
      kind={kind}
      orgName="DEV-SB"
      checkpoint={checkpoint}
      result={result}
      userNames={{ [USERS.alice]: 'Alice Martin' }}
      {...said}
      {...spies}
    />,
  );
  return spies;
}

/** The first line of the result. */
function headline(): string {
  return screen.getByTestId('checkpoint-result-headline').textContent ?? '';
}

describe('RewindResult', () => {
  beforeEach(() => {
    host.current = fakeHost();
    polyfillDialog();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-22T14:02:30.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says the org is back at the checkpoint, read again with nothing that differs, with Undo and Done', () => {
    const { onUndo, onDone, onRewindAgain } = renderResult();
    expect(headline()).toBe(
      'DEV-SB is back at “Before UAT”. Read again: nothing differs among the objects and fields it holds.',
    );
    expect(screen.getByTestId('checkpoint-result-undo').textContent).toBe(
      'This rewind can be undone until Nov 6, 2026, sooner if the recycle bin fills.',
    );
    expect(screen.queryByTestId('checkpoint-result-rewind-again')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo this rewind' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onRewindAgain).not.toHaveBeenCalled();
  });

  it('says what the rewind muted of the org’s automation, under its first line, and nothing unasked', () => {
    renderResult();
    expect(screen.queryByTestId('checkpoint-result-muted')).toBeNull();
    cleanup();

    renderResult({
      ...rewindResult(),
      mutedAutomation: {
        state: 'muted',
        assigned: ['Touch_Bypass'],
        held: [],
        permissions: ['Skip_Touch'],
        silenced: [
          {
            objectApiName: 'Account',
            kind: 'flow',
            name: 'Account touch',
            permission: 'Skip_Touch',
          },
        ],
        stillRan: [],
        released: true,
      },
    });
    expect(screen.getByTestId('checkpoint-result-muted-said').textContent).toBe(
      'Touch_Bypass was assigned to the user the run wrote as in DEV-SB, for the run alone.',
    );
    expect(screen.getByTestId('checkpoint-result-muted-released').textContent).toBe(
      'Taken back as the run ended.',
    );
  });

  it('says object by object what it brought back, gave back and deleted, in the rewind’s words', () => {
    renderResult();
    const undeleted = screen.getByTestId('checkpoint-result-undeleted');
    expect(within(undeleted).getByRole('heading').textContent).toBe(
      'Brought back from the recycle bin of DEV-SB',
    );
    expect(screen.getByTestId('checkpoint-result-undeleted-Account').textContent).toBe(
      'Account, brought back with their Ids: 1 of 1',
    );
    const restored = screen.getByTestId('checkpoint-result-restored');
    expect(within(restored).getByRole('heading').textContent).toBe(
      'Given their checkpoint values back in DEV-SB',
    );
    expect(screen.getByTestId('checkpoint-result-restored-Account').textContent).toBe(
      'Account: 4 of 4 given their checkpoint values back',
    );
    const deleted = screen.getByTestId('forge-removal-result');
    expect(within(deleted).getByRole('heading').textContent).toBe(
      'No record added since the checkpoint is left in DEV-SB.',
    );
    expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
      'Contact: 5 deleted',
    );
    expect(screen.getByTestId('checkpoint-result-requests').textContent).toBe(
      '96 API requests used · 14,804 left today',
    );
  });

  it('says how many requests went before its first write and after, beside what its preview said', () => {
    renderResult(
      rewindResult({ apiRequests: { used: 96, beforeWriting: 31, leftToday: 14_804 } }),
      'rewind',
      caseCheckpoint(),
      { estimatedRequests: 1_090 },
    );
    expect(screen.getByTestId('checkpoint-result-request-parts').textContent).toBe(
      'Before the first write, to read and check the org: 31 · from it on: 65 · said in the ' +
        'preview: about 1,090',
    );
  });

  it('says them of an undo, which no preview announced, and nothing of one that wrote nothing', () => {
    renderResult(
      rewindResult({ apiRequests: { used: 40, beforeWriting: 12, leftToday: 14_804 } }),
      'undo',
    );
    expect(screen.getByTestId('checkpoint-result-request-parts').textContent).toBe(
      'Before the first write, to read and check the org: 12 · from it on: 28',
    );
    cleanup();
    renderResult();
    expect(screen.queryByTestId('checkpoint-result-request-parts')).toBeNull();
  });

  it('says what it made again with new Ids, object by object, and what the org refused to make, in its words', () => {
    renderResult(
      rewindResult({
        recreated: [
          { objectApiName: 'Account', planned: 1, created: 1, refused: 0, reasons: [] },
          {
            objectApiName: 'Contact',
            planned: 3,
            created: 2,
            refused: 1,
            reasons: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: A phone is required'],
          },
        ],
      }),
    );
    const recreated = screen.getByTestId('checkpoint-result-recreated');
    expect(within(recreated).getByRole('heading').textContent).toBe(
      'Made again in DEV-SB, with new Ids',
    );
    expect(screen.getByTestId('checkpoint-result-recreated-Account').textContent).toBe(
      'Account: 1 of 1 made again',
    );
    expect(screen.getByTestId('checkpoint-result-recreated-Contact').textContent).toBe(
      'Contact: 2 of 3 made again · refused by DEV-SB: 1 (FIELD_CUSTOM_VALIDATION_EXCEPTION: A phone is required)',
    );
  });

  it('names the fields the records made again went without, and how to have them written', () => {
    renderResult(
      rewindResult({
        recreated: [
          {
            objectApiName: 'Account',
            planned: 1,
            created: 1,
            refused: 0,
            reasons: [],
            without: ['Industry', 'Rating', 'Phone'],
            withoutMasked: ['Phone'],
          },
        ],
      }),
    );
    expect(screen.getByTestId('checkpoint-result-recreated-Account').textContent).toBe(
      'Account: 1 of 1 made again' +
        'Made without Industry and Rating, which you chose not to compare. To write them, untick them under More, Stop comparing fields…, then rewind again.' +
        'Made without Phone, masked since this checkpoint. To write what they held before the masking, tick “Give back the values from before the masking, unmasking the org” in the preview of the next rewind.',
    );
  });

  it('names the field a record was made with a made-up value in, and what writes what the checkpoint holds', () => {
    const recreated = [
      {
        objectApiName: 'Case',
        planned: 1,
        created: 1,
        refused: 0,
        reasons: [],
        madeUp: ['Subject'],
      },
    ];
    renderResult(rewindResult({ recreated }));
    expect(screen.getByTestId('checkpoint-result-recreated-Case').textContent).toBe(
      'Case: 1 of 1 made again' +
        'Made with a made-up value in Subject, which Salesforce requires and DataOps masked since this checkpoint. To write what the checkpoint holds instead, tick “Give back the values from before the masking, unmasking the org” in the preview of the next rewind.',
    );
    cleanup();
    renderResult(
      rewindResult({ recreated }),
      'rewind',
      caseCheckpoint({ ignoredFields: ['case.subject'] }),
    );
    expect(screen.getByTestId('checkpoint-result-recreated-Case').textContent).toContain(
      'untick Subject under More, Stop comparing fields…, then tick “Give back',
    );
  });

  it('says of a field both not compared and masked since the two things that have it written: neither is enough alone', () => {
    renderResult(
      rewindResult({
        recreated: [
          {
            objectApiName: 'Case',
            planned: 1,
            created: 1,
            refused: 0,
            reasons: [],
            without: ['Subject', 'Last_Touched__c'],
            withoutMasked: ['Subject', 'Last_Touched__c'],
          },
        ],
      }),
      'rewind',
      caseCheckpoint({ ignoredFields: ['case.subject'] }),
    );
    expect(screen.getByTestId('checkpoint-result-recreated-Case').textContent).toBe(
      'Case: 1 of 1 made again' +
        'Made without Last_Touched__c, masked since this checkpoint. To write what they held before the masking, tick “Give back the values from before the masking, unmasking the org” in the preview of the next rewind.' +
        'Made without Subject, which you chose not to compare and DataOps masked since this checkpoint. To write what they held before the masking, untick them under More, Stop comparing fields…, then tick “Give back the values from before the masking, unmasking the org” in the preview of the next rewind.',
    );
  });

  it('says what each left, and names records changed by someone else during the rewind as theirs', () => {
    renderResult(
      rewindResult({
        status: 'unstable',
        restored: [restoredObject('Account', { planned: 4, restored: 3, keptChanged: 1 })],
        deleted: [deletedObject('Contact', { planned: 5, deleted: 4, keptChanged: 1 })],
        undeleted: [undeletedObject('Account', { planned: 2, undeleted: 1, goneForGood: 1 })],
        residual: [
          {
            objectApiName: 'Account',
            reason: 'changedDuringRewind',
            by: USERS.alice,
            count: 1,
            ids: [],
          },
        ],
      }),
    );
    expect(screen.getByTestId('checkpoint-result-restored-Account').textContent).toBe(
      'Account: 3 of 4 given their checkpoint values back · changed by someone else during the rewind, left as they made them: 1',
    );
    expect(screen.getByTestId('checkpoint-result-undeleted-Account').textContent).toBe(
      'Account, brought back with their Ids: 1 of 2 · no longer in the recycle bin, gone for good: 1',
    );
    expect(
      within(screen.getByTestId('forge-removal-result')).getByRole('heading').textContent,
    ).toBe(
      'Records added since the checkpoint were deleted from DEV-SB; the others stay, as listed.',
    );
    expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
      'Contact: 4 deleted · 1 kept, changed by someone else during the rewind',
    );
  });

  it('says what still differs, grouped by why, with Rewind again', () => {
    const { onRewindAgain } = renderResult(
      rewindResult({
        status: 'partial',
        residual: [
          {
            objectApiName: 'Lead',
            reason: 'refused',
            count: 2,
            ids: ['00Q000000000001AAA', '00Q000000000002AAA'],
            message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Close date must be in the future',
          },
          { objectApiName: 'Case', reason: 'goneForGood', count: 1, ids: [] },
          { objectApiName: 'Account', reason: 'changedSincePreview', count: 3, ids: [] },
        ],
      }),
    );
    expect(headline()).toBe('DEV-SB is back at “Before UAT”, except 6 records:');
    const groups = screen.getByTestId('checkpoint-result-residual');
    expect(
      within(groups)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['Changed since the preview', 'Refused by DEV-SB', 'Gone for good']);
    expect(
      screen.getByTestId('checkpoint-result-residual-changedSincePreview-Account').textContent,
    ).toBe('Account: 3 records changed since the preview: rewind again to include them');
    expect(screen.getByTestId('checkpoint-result-residual-refused-Lead').textContent).toBe(
      'Lead: 2 records' +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Close date must be in the future' +
        '00Q000000000001AAA, 00Q000000000002AAA',
    );
    expect(screen.getByTestId('checkpoint-result-residual-goneForGood-Case').textContent).toBe(
      'Case: 1 record deleted since cannot come back: the recycle bin no longer holds it, and it could not be made again — a file, or a record deleted while the checkpoint was taken',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Rewind again' }));
    expect(onRewindAgain).toHaveBeenCalledTimes(1);
  });

  it('says of the records the org answered are no longer in the recycle bin, left, that Salesforce still lists them as deleted and what makes them again, before what it refused (live: five emptied records)', () => {
    renderResult(
      rewindResult({
        status: 'failure',
        residual: [
          { objectApiName: 'Lead', reason: 'refused', count: 1, ids: [], message: 'Locked' },
          { objectApiName: 'Account', reason: 'notInBin', count: 2, ids: [] },
          { objectApiName: 'Contact', reason: 'notInBin', count: 1, ids: [] },
        ],
      }),
    );
    const groups = screen.getByTestId('checkpoint-result-residual');
    expect(
      within(groups)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['No longer in the recycle bin', 'Refused by DEV-SB']);
    expect(screen.getByTestId('checkpoint-result-residual-notInBin-Account').textContent).toBe(
      'Account: 2 records Salesforce still lists as deleted but will not bring back — emptied from the recycle bin, or kept there for good: rewind again with “Recreate, with new Ids, records already emptied from the Recycle Bin” ticked to make them again, with new Ids',
    );
    expect(screen.getByTestId('checkpoint-result-residual-notInBin-Contact').textContent).toBe(
      'Contact: 1 record Salesforce still lists as deleted but will not bring back — emptied from the recycle bin, or kept there for good: rewind again with “Recreate, with new Ids, records already emptied from the Recycle Bin” ticked to make it again, with a new Id',
    );
  });

  it('says the duplicate record sets an undo brought back without their items, gone for good (live: a set back, empty, in every order)', () => {
    renderResult(
      withoutUndo(
        rewindResult({
          status: 'partial',
          residual: [
            {
              objectApiName: 'DuplicateRecordSet',
              reason: 'notBack',
              count: 1,
              ids: [],
              message: '2 of their items',
            },
          ],
        }),
      ),
      'undo',
    );
    const groups = screen.getByTestId('checkpoint-result-residual');
    expect(
      within(groups)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['Brought back without their items']);
    expect(
      screen.getByTestId('checkpoint-result-residual-notBack-DuplicateRecordSet').textContent,
    ).toBe(
      'DuplicateRecordSet: 1 record brought back without its items, gone for good: Salesforce brings a deleted duplicate record set back without its items' +
        '2 of their items',
    );
  });

  it('says the relations an undo did not bring back, gone for good (live: the contact and the account both deleted)', () => {
    renderResult(
      withoutUndo(
        rewindResult({
          status: 'partial',
          residual: [
            { objectApiName: 'AccountContactRelation', reason: 'relationGone', count: 2, ids: [] },
          ],
        }),
      ),
      'undo',
    );
    const groups = screen.getByTestId('checkpoint-result-residual');
    expect(
      within(groups)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['Relations gone for good']);
    expect(
      screen.getByTestId('checkpoint-result-residual-relationGone-AccountContactRelation')
        .textContent,
    ).toBe(
      'AccountContactRelation: 2 records not brought back, gone for good: Salesforce brings back no relation between a contact and another account once both were deleted',
    );
  });

  it('says what went with the records it deleted and is not of the checkpoint, per object, and nothing when there is none', () => {
    renderResult(rewindResult({ outsideWent: { Contact: 1, Event: 12 } }));
    expect(screen.getByTestId('checkpoint-result-outside-went').textContent).toBe(
      'Deleted with them, outside the checkpoint: Contact 1, Event 12',
    );
    cleanup();
    renderResult();
    expect(screen.queryByTestId('checkpoint-result-outside-went')).toBeNull();
  });

  it('says an undo deleted again what the rewind made again, with what the org deleted with it, never that it was brought back (live: two accounts and a contact, two contacts gone with their account)', () => {
    renderResult(
      withoutUndo(
        rewindResult({
          deleted: [
            deletedObject('Account', { planned: 2, deleted: 2 }),
            deletedObject('Contact', { planned: 3, deleted: 1, alreadyGone: 2 }),
          ],
          remade: [
            { objectApiName: 'Account', count: 2 },
            { objectApiName: 'Contact', count: 3 },
          ],
          restored: [],
          undeleted: [],
        }),
      ),
      'undo',
    );
    expect(screen.getByTestId('checkpoint-result-remade').textContent).toBe(
      'Deleted again in DEV-SB: 3 records the rewind made again, with what the org deleted with them',
    );
  });

  it('says what it brought back for a moment, object by object, deleted again with what came back with it, beside what it brought back and deleted (P-B1: an account made since that took a contact of the checkpoint along)', () => {
    renderResult(
      rewindResult({
        deleted: [deletedObject('Account', { planned: 1, deleted: 1 })],
        restored: [restoredObject('Contact', { planned: 1, restored: 1 })],
        undeleted: [undeletedObject('Account', { planned: 1, undeleted: 1 })],
        carriers: [{ objectApiName: 'Account', count: 1 }],
        passes: 2,
      }),
    );
    const carriers = screen.getByTestId('checkpoint-result-carriers');
    expect(within(carriers).getByRole('heading').textContent).toBe(
      'Brought back for a moment from the recycle bin of DEV-SB, to bring back the records of the checkpoint deleted with them',
    );
    expect(screen.getByTestId('checkpoint-result-carriers-Account').textContent).toBe(
      'Account: 1 record the checkpoint does not hold',
    );
    expect(screen.getByTestId('checkpoint-result-carriers-deleted-again').textContent).toBe(
      'Deleted again once those records were back, with what came back with them: in the recycle bin, as before the rewind.',
    );
    expect(screen.queryByTestId('checkpoint-result-carriers-stopped')).toBeNull();
  });

  it('says a rewind stopped before it was through may have left in the org what it brought back for a moment, which Rewind again deletes', () => {
    renderResult(
      rewindResult({
        status: 'cancelled',
        deleted: [],
        undeleted: [undeletedObject('Account', { planned: 2, undeleted: 2 })],
        carriers: [{ objectApiName: 'Account', count: 2 }],
      }),
    );
    expect(screen.getByTestId('checkpoint-result-carriers-Account').textContent).toBe(
      'Account: 2 records the checkpoint does not hold',
    );
    expect(screen.getByTestId('checkpoint-result-carriers-stopped').textContent).toBe(
      'Stopped before the rewind was through: what of them it had not deleted again yet is still in DEV-SB. Rewind again deletes it, with what came back with it.',
    );
    expect(screen.queryByTestId('checkpoint-result-carriers-deleted-again')).toBeNull();
    expect(screen.getByRole('button', { name: 'Rewind again' })).toBeInTheDocument();
  });

  it('names the order a stopped rewind made again as a draft and left before its status went back, by its new Id, with what Rewind again does (GC2)', () => {
    renderResult(
      rewindResult({
        status: 'cancelled',
        deleted: [],
        recreated: [{ objectApiName: 'Order', planned: 1, created: 1, refused: 0, reasons: [] }],
        draftsLeft: [{ objectApiName: 'Order', count: 1, ids: ['801000000000007AAA'] }],
      }),
    );
    const drafts = screen.getByTestId('checkpoint-result-drafts-left');
    expect(within(drafts).getByRole('heading').textContent).toBe('Left as drafts in DEV-SB');
    expect(screen.getByTestId('checkpoint-result-drafts-left-Order').textContent).toBe(
      'Order: 1 record made again as a draft (801000000000007AAA), its status not given back yet',
    );
    expect(drafts.textContent).toContain(
      'The rewind stopped before it gave them back the status the checkpoint holds. Rewind again gives it back to them, an update, which runs what DEV-SB runs as one is updated.',
    );
    expect(screen.getByRole('button', { name: 'Rewind again' })).toBeInTheDocument();
  });

  it('names no draft of a rewind that left none', () => {
    renderResult(
      rewindResult({
        recreated: [{ objectApiName: 'Order', planned: 1, created: 1, refused: 0, reasons: [] }],
      }),
    );
    expect(screen.queryByTestId('checkpoint-result-drafts-left')).toBeNull();
  });

  it('says nothing was brought back for a moment by a rewind that wrote nothing', () => {
    renderResult(
      rewindResult({ status: 'failure', carriers: [{ objectApiName: 'Account', count: 1 }] }),
    );
    expect(screen.queryByTestId('checkpoint-result-carriers')).toBeNull();
  });

  it('says an undo sent back to the recycle bin on its own what had gone there with a record the rewind brought back for a moment, which stays there (P-B1: the org refuses a lookup to a record in the bin)', () => {
    renderResult(
      withoutUndo(
        rewindResult({
          deleted: [deletedObject('Contact', { planned: 1, deleted: 1 })],
          carriedAlone: [{ objectApiName: 'Contact', count: 1 }],
          restored: [],
          undeleted: [],
        }),
      ),
      'undo',
    );
    expect(screen.getByTestId('checkpoint-result-carried-alone-Contact').textContent).toBe(
      'Back in the recycle bin of DEV-SB on its own: 1 Contact record that had gone there with a record the rewind brought back for a moment, which stays there. It comes back alone, under the parent the checkpoint gave it.',
    );
    expect(screen.queryByTestId('checkpoint-result-carriers')).toBeNull();
  });

  it('names the records an undo left as someone changed them, and who, and nothing of them on a rewind', () => {
    const kept = {
      keptAsChanged: [
        { objectApiName: 'Account', count: 1, records: [{ id: '001000000000001AAA', by: 'u1' }] },
      ],
      userNames: { u1: 'Jane Doe' },
    };
    renderResult(withoutUndo(rewindResult(kept)), 'undo');
    expect(screen.getByTestId('checkpoint-result-kept-Account').textContent).toBe(
      'Account, last changed by Jane Doe: 001000000000001AAA',
    );
    cleanup();
    renderResult(rewindResult(kept));
    expect(screen.queryByTestId('checkpoint-result-kept')).toBeNull();
  });

  it('says what a rewind did to the links between files and records, only the parts that apply, and the links the org refused', () => {
    renderResult(
      rewindResult({
        status: 'partial',
        files: { unlinked: 2, relinked: 1, linksUpdated: 0, linksRefused: 1 },
        residual: [
          {
            objectApiName: 'ContentDocumentLink',
            reason: 'refused',
            count: 1,
            ids: [],
            message: 'INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on object id',
          },
        ],
      }),
    );
    const section = screen.getByTestId('checkpoint-result-files');
    expect(within(section).getByRole('heading').textContent).toBe(
      'Links between files and records in DEV-SB',
    );
    expect(
      within(section)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      '2 links added since removed: their files stay',
      '1 link removed since put back, under a new Id',
      '1 link DEV-SB refused to write',
    ]);
  });

  it('says what an undo did to the links in the undo’s words: those the rewind put back removed again, those it removed put back', () => {
    renderResult(
      withoutUndo(
        rewindResult({ files: { unlinked: 1, relinked: 2, linksUpdated: 1, linksRefused: 0 } }),
      ),
      'undo',
    );
    expect(
      within(screen.getByTestId('checkpoint-result-files'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      '1 link the rewind put back, removed again',
      '2 links the rewind removed, put back under new Ids',
      '1 link given back the sharing it had before the rewind',
    ]);
  });

  it('says nothing of links for a rewind that wrote none', () => {
    renderResult(rewindResult());
    expect(screen.queryByTestId('checkpoint-result-files')).toBeNull();
  });

  it('says a file left attached to what a rewind of a checkpoint that holds files deleted stays as the checkpoint holds it, never that it does not cover files', () => {
    const deleted = [
      deletedObject('Account', {
        planned: 1,
        deleted: 1,
        filesLeft: { count: 1, names: ['Signed contract.pdf'] },
      }),
    ];
    renderResult(
      rewindResult({ deleted }),
      'rewind',
      caseCheckpoint({ files: { documents: 3, links: 4, anchored: 3 } }),
    );
    expect(screen.getByTestId('forge-removal-files-Account').textContent).toBe(
      '1 file attached to them stays in DEV-SB: the checkpoint holds it, or it is attached to a record outside the checkpoint too: Signed contract.pdf',
    );
  });

  it('says a file left attached to what a rewind of a checkpoint taken before files were held deleted stays as the checkpoint does not cover files', () => {
    const deleted = [
      deletedObject('Account', {
        planned: 1,
        deleted: 1,
        filesLeft: { count: 1, names: ['Signed contract.pdf'] },
      }),
    ];
    renderResult(rewindResult({ deleted }));
    expect(screen.getByTestId('forge-removal-files-Account').textContent).toBe(
      '1 file attached to them stays in DEV-SB, as the checkpoint does not cover files: Signed contract.pdf',
    );
  });

  it('says a partial rewind whose records still differ only as its parts list them', () => {
    renderResult(rewindResult({ status: 'partial' }));
    expect(headline()).toBe('DEV-SB is back at “Before UAT”, except what is listed below.');
  });

  it('offers to stop comparing the fields the org’s automation set again, among that object’s fields only', () => {
    const { onIgnored } = renderResult(
      rewindResult({
        status: 'partial',
        residual: [{ objectApiName: 'Case', reason: 'automation', count: 12, ids: [] }],
      }),
    );
    expect(headline()).toBe('DEV-SB is back at “Before UAT”, except 12 records:');
    expect(screen.getByTestId('checkpoint-result-residual-automation-Case').textContent).toBe(
      'Case: 12 records your automation set again on save',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop comparing these fields…' }));
    const fields = screen.getByTestId('checkpoint-stop-comparing-fields');
    expect(
      within(fields)
        .getAllByRole('checkbox')
        .map((box) => box.parentElement?.textContent),
    ).toEqual(['Case.Subject', 'Case.Last_Touched__c']);
    fireEvent.click(screen.getByTestId('checkpoint-stop-comparing-Case.Last_Touched__c'));
    fireEvent.click(screen.getByTestId('checkpoint-stop-comparing-save'));
    expect(host.current?.lastPayload('checkpoint:ignore-fields')).toEqual({
      checkpointId: 'ck-20261020-140512-a1b2',
      fields: ['Case.Last_Touched__c'],
    });
    const saved = caseCheckpoint({ ignoredFields: ['Case.Last_Touched__c'] });
    act(() =>
      host.current?.answer('checkpoint:ignore-fields', 'checkpoint:ignore-fields:response', {
        checkpoint: saved,
      }),
    );
    expect(onIgnored).toHaveBeenCalledWith(saved);
    expect(screen.getByTestId('checkpoint-result-stopped-comparing').textContent).toBe(
      'Not compared from now on: Case.Last_Touched__c. Rewind again to read DEV-SB without them.',
    );
    expect(screen.queryByTestId('checkpoint-stop-comparing-fields')).toBeNull();
  });

  it('says someone kept writing during the rewind, by name, the most first, and asks to rewind once they stopped', () => {
    renderResult(
      rewindResult({
        status: 'unstable',
        residual: [
          {
            objectApiName: 'Case',
            reason: 'changedDuringRewind',
            by: USERS.unnamed,
            count: 2,
            ids: [],
          },
          {
            objectApiName: 'Case',
            reason: 'changedDuringRewind',
            by: USERS.alice,
            count: 14,
            ids: [],
          },
        ],
      }),
    );
    expect(headline()).toBe(
      `Someone kept writing to DEV-SB during the rewind: Alice Martin changed 14 records and ${USERS.unnamed} changed 2 records, left as they made them. Rewind again once they have stopped.`,
    );
    const lines = within(screen.getByTestId('checkpoint-result-residual-changedDuringRewind'))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(lines).toEqual([
      `Case: 2 records changed by ${USERS.unnamed}, left as they made them`,
      'Case: 14 records changed by Alice Martin, left as they made them',
    ]);
    expect(screen.getByRole('button', { name: 'Rewind again' })).toBeInTheDocument();
  });

  it('says someone kept writing during the rewind even when it does not say who', () => {
    renderResult(
      rewindResult({
        status: 'unstable',
        residual: [{ objectApiName: 'Case', reason: 'changedDuringRewind', count: 3, ids: [] }],
      }),
    );
    expect(headline()).toBe(
      'Someone kept writing to DEV-SB during the rewind: what they changed is left as they made it. Rewind again once they have stopped.',
    );
  });

  it('names someone the preview had not read, by the name the rewind read', () => {
    renderResult(
      rewindResult({
        status: 'unstable',
        residual: [
          {
            objectApiName: 'Case',
            reason: 'changedDuringRewind',
            by: USERS.unnamed,
            byName: 'Grace Tester',
            count: 1,
            ids: [],
          },
        ],
      }),
    );
    expect(headline()).toContain('Grace Tester changed 1 record');
    expect(screen.getByTestId('checkpoint-result-residual-changedDuringRewind')).toHaveTextContent(
      'Case: 1 record changed by Grace Tester',
    );
    expect(screen.queryByTestId('checkpoint-result-written-over')).toBeNull();
  });

  it('says what someone changed just as the rewind wrote it may have been written over, never that nothing differs', () => {
    renderResult(
      rewindResult({
        status: 'unstable',
        writtenOver: [
          {
            objectApiName: 'Case',
            by: USERS.unnamed,
            byName: 'Grace Tester',
            count: 1,
            ids: ['500000000000001AAA'],
          },
        ],
      }),
    );
    expect(headline()).toBe(
      'Someone changed records of DEV-SB just as the rewind wrote them: what they changed may have been written over, as listed below.',
    );
    expect(screen.getByTestId('checkpoint-result-written-over-Case').textContent).toBe(
      'Case: 1 record changed by Grace Tester in the second before the rewind wrote it (500000000000001AAA)',
    );
  });

  it('says a rewind stopped part way, where the org stands, and that Undo still reaches the state before it', () => {
    renderResult(rewindResult({ status: 'cancelled' }));
    expect(headline()).toBe(
      'Stopped part way: DEV-SB is between “Before UAT” and now. Rewind again to finish: it takes up from what still differs. Undo still returns DEV-SB to how it was before the rewind.',
    );
    expect(screen.getByRole('button', { name: 'Rewind again' })).toBeInTheDocument();
  });

  it('says the field history a stopped rewind did not read, and where to look for a change it may have written over', () => {
    renderResult(rewindResult({ status: 'cancelled', historyUnread: ['Account', 'Contact'] }));
    expect(screen.getByTestId('checkpoint-result-history-unread').textContent).toBe(
      'The field history of the Account and Contact records the rewind updated was not read, or not for all of them. DEV-SB is asked to refuse an update over a change someone just made; one it let through would not be named here. Where such a change must not be lost, look for it in the field history of these records in DEV-SB.',
    );
    cleanup();
    renderResult(rewindResult({ status: 'cancelled' }));
    expect(screen.queryByTestId('checkpoint-result-history-unread')).toBeNull();
  });

  it('says what a rewind noted beside its counts, once each: why a field history was not read in the place of the line that says it was not', async () => {
    renderResult(
      rewindResult({
        historyUnread: ['Contact'],
        notices: [
          actNote(
            'The field history of the Contact records given back could not be read (EACCES): an ' +
              'update the org let through over a change someone had just made would not be named.',
          ),
          actNote(
            '2 Contact record(s) the rewind had given back were changed by someone since it ' +
              'stopped: what they typed is kept, and Undo gives that back, not the values from ' +
              'before the rewind.',
          ),
        ],
      }),
    );
    expect(screen.queryByTestId('checkpoint-result-history-unread')).toBeNull();
    const notes = await screen.findByTestId('checkpoint-result-notes');
    expect(
      within(notes)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'The field history of the Contact records given back could not be read (EACCES): an update the org let through over a change someone had just made would not be named.',
    ]);
  });

  it('says what the undo of a rewind noted', async () => {
    renderResult(
      rewindResult({
        notices: [
          actNote(
            'The checkpoint could not be told the rewind was undone (EACCES): its list may still ' +
              'offer to undo it.',
          ),
        ],
      }),
      'undo',
    );
    expect((await screen.findByTestId('checkpoint-result-notes')).textContent).toContain(
      'its list may still offer to undo it.',
    );
  });

  it('says a rewind stopped before it wrote, without an Undo to offer, left the org as it was before it: not between the checkpoint and now (w50f)', () => {
    renderResult(withoutUndo(rewindResult({ status: 'cancelled' })));
    expect(headline()).toBe(
      'Stopped before it wrote anything: DEV-SB is as it was before this rewind. Rewind again to rewind it to “Before UAT”.',
    );
    expect(screen.getByRole('button', { name: 'Rewind again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo this rewind' })).toBeNull();
  });

  it('says a rewind that ended before it was through', () => {
    renderResult(rewindResult({ status: 'failure' }));
    expect(headline()).toBe(
      'The rewind of DEV-SB to “Before UAT” ended before it was through: what it did is listed below. Rewind again to take up from what still differs.',
    );
  });

  it('names what Undo could not bring back of what the rewind deleted', () => {
    renderResult(
      rewindResult({
        undo: {
          until: '2026-11-06T14:02:00.000Z',
          cannot: [{ objectApiName: 'OpportunityLineItem', count: 3 }],
        },
      }),
    );
    expect(screen.getByTestId('checkpoint-result-undo-cannot').textContent).toBe(
      'Undo could not bring back 3 OpportunityLineItem records this rewind deleted: Salesforce undeletes them only with their parent record.',
    );
  });

  it('says in a sentence of its own what Undo could not bring back as deleted before a record it points at, which the rewind deleted next (F41)', () => {
    renderResult(
      rewindResult({
        undo: {
          until: '2026-11-06T14:02:00.000Z',
          cannot: [
            { objectApiName: 'OpportunityLineItem', count: 3 },
            { objectApiName: 'Case', count: 1, reason: 'deletedBeforeParent' },
          ],
        },
      }),
    );
    expect(
      within(screen.getByTestId('checkpoint-result-undo-cannot'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Undo could not bring back 3 OpportunityLineItem records this rewind deleted: Salesforce undeletes them only with their parent record.',
      'Undo could not bring back 1 Case record this rewind deleted before a record it points at, which the rewind deleted next: Salesforce cannot bring it back after that.',
    ]);
  });

  it('says an undo put the org back as it was before its last rewind, in the undo’s words, with nothing more to offer', () => {
    const undone = rewindResult({
      deleted: [deletedObject('Account', { planned: 1, deleted: 1 })],
      restored: [restoredObject('Account', { planned: 4, restored: 4 })],
      undeleted: [undeletedObject('Contact', { planned: 5, undeleted: 5 })],
    });
    renderResult(withoutUndo(undone), 'undo');
    expect(headline()).toBe('DEV-SB is back as it was before its last rewind.');
    expect(
      within(screen.getByTestId('checkpoint-result-undeleted')).getByRole('heading').textContent,
    ).toBe('What the rewind deleted, brought back from the recycle bin of DEV-SB');
    expect(screen.getByTestId('checkpoint-result-restored-Account').textContent).toBe(
      'Account: 4 of 4 given back their values from before the rewind',
    );
    expect(
      within(screen.getByTestId('forge-removal-result')).getByRole('heading').textContent,
    ).toBe(
      'Every record the rewind brought back or made again is in the recycle bin of DEV-SB now.',
    );
    // It made nothing again: nothing is said deleted again.
    expect(screen.queryByTestId('checkpoint-result-remade')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo this rewind' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rewind again' })).toBeNull();
  });

  it('says what an undo kept in the org for what hangs from it, and why, never as what the rewind kept', () => {
    renderResult(
      rewindResult({
        status: 'partial',
        deleted: [
          deletedObject('EmailMessage', { planned: 1, keptDependents: 1, heldBy: ['Task'] }),
          deletedObject('Account', { planned: 1, keptChanged: 1 }),
        ],
        restored: [],
        undeleted: [],
        residual: [
          {
            objectApiName: 'EmailMessage',
            reason: 'kept',
            count: 1,
            ids: ['02s000000000001AAA'],
            message:
              'Kept: records changed or added since the rewind hang from them (Task), and Undo ' +
              'deletes none of those.',
          },
        ],
      }),
      'undo',
    );

    // Not "except 1 record changed": what it kept for the task is said with it.
    expect(headline()).toBe(
      'DEV-SB is back as it was before its last rewind, except what is listed below.',
    );
    const kept = screen.getByTestId('checkpoint-result-residual-kept');
    expect(within(kept).getByRole('heading').textContent).toBe(
      'Left in DEV-SB, for what hangs from them',
    );
    expect(screen.getByTestId('checkpoint-result-residual-kept-EmailMessage').textContent).toBe(
      'EmailMessage: 1 record the rewind brought back or made again, not deletedKept: records ' +
        'changed or added since the rewind hang from them (Task), and Undo deletes none of those.',
    );
    expect(screen.getByTestId('forge-removal-result-EmailMessage').textContent).toBe(
      'EmailMessage: 1 kept, records of Task that stay depend on it',
    );
  });

  it('says what an undo left as changed since the rewind', () => {
    renderResult(
      rewindResult({
        status: 'partial',
        deleted: [deletedObject('Account', { planned: 2, deleted: 1, keptChanged: 1 })],
        restored: [restoredObject('Contact', { planned: 5, restored: 2, keptChanged: 3 })],
        undeleted: [],
      }),
      'undo',
    );
    expect(headline()).toBe(
      'DEV-SB is back as it was before its last rewind, except 4 records changed since the rewind wrote them, left as they are now.',
    );
    expect(screen.getByTestId('checkpoint-result-restored-Contact').textContent).toBe(
      'Contact: 2 of 5 given back their values from before the rewind · changed since the rewind, left as they are now: 3',
    );
    expect(screen.getByTestId('forge-removal-result-Account').textContent).toBe(
      'Account: 1 deleted · 1 kept, changed since the rewind',
    );
  });

  it('says apart what an undo left for a colleague who changed it as the rewind wrote, and whose changes it read as the org’s automation’s', () => {
    const redatedByAutomation = { count: 1, users: ['005000000000066AAA'] };
    renderResult(
      rewindResult({
        status: 'partial',
        deleted: [
          deletedObject('Account', {
            planned: 3,
            deleted: 1,
            keptChanged: 2,
            keptChangedDuring: 1,
            redatedByAutomation,
          }),
        ],
        restored: [
          restoredObject('Contact', {
            planned: 5,
            restored: 2,
            keptChanged: 3,
            keptChangedDuring: 3,
            redatedByAutomation,
          }),
        ],
        undeleted: [],
        userNames: { '005000000000066AAA': 'Data Integration' },
      }),
      'undo',
    );

    expect(screen.getByTestId('checkpoint-result-restored-Contact').textContent).toContain(
      'Contact: 2 of 5 given back their values from before the rewind · changed by someone else while the rewind was still writing, left as they are now: 3',
    );
    expect(screen.getByTestId('forge-removal-result-Account').textContent).toContain(
      'Account: 1 deleted · 1 kept, changed since the rewind · 1 kept, changed by someone else while the rewind was still writing',
    );
    for (const testId of [
      'checkpoint-result-restored-redated-by-automation-Contact',
      'forge-removal-redated-by-automation-Account',
    ]) {
      expect(screen.getByTestId(testId).textContent).toMatch(
        /^1 last changed as the rewind wrote by Data Integration, who .* read as the org's automation/,
      );
    }
  });

  it('says an undo stopped part way, and where it is taken up again', () => {
    renderResult(rewindResult({ status: 'cancelled' }), 'undo');
    expect(headline()).toBe(
      'Stopped part way: undo the rewind again from the list of checkpoints to finish; it takes up from where it stopped.',
    );
  });

  it('says an undo stopped before it wrote anything as nothing written, the rewind still to undo', () => {
    // Stopped once under way but before its first write, it was said
    // stopped part way.
    renderResult(
      rewindResult({ status: 'cancelled', deleted: [], restored: [], undeleted: [] }),
      'undo',
    );
    expect(headline()).toBe(
      'Stopped before it wrote anything: DEV-SB is as the rewind left it, and the rewind can still be undone.',
    );
  });
});

describe('RewindResult of a rewind limited to some objects', () => {
  beforeEach(() => {
    host.current = fakeHost();
    polyfillDialog();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-22T14:02:30.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A rewind of the contacts alone, as a scratch org answered one: the contact
   * made since deleted, the accounts left as they are, four of their records
   * still differing.
   */
  function contactsAlone(overrides: Partial<RewindOutcome> = {}): RewindOutcome {
    return rewindResult({
      deleted: [deletedObject('Contact', { planned: 1, deleted: 1 })],
      restored: [],
      undeleted: [],
      scope: { objects: ['Contact'], notRewound: { objects: ['Account'], records: 4 } },
      ...overrides,
    });
  }

  it('says the objects it was limited to are back, then what still differs in the others apart, and stays a success, with Rewind again for them', () => {
    const { onRewindAgain } = renderResult(contactsAlone());
    expect(headline()).toBe(
      'Contact of DEV-SB: back at “Before UAT”. Read again, nothing differs among them.',
    );
    const icon = screen.getByTestId('checkpoint-result-headline').querySelector('svg');
    expect(icon?.getAttribute('class')).toContain('text-status-success');
    expect(screen.getByTestId('checkpoint-result-not-rewound').textContent).toBe(
      'Not rewound: 4 records of Account still differ from “Before UAT”, left as they are — this rewind was limited to the objects ticked.',
    );
    // Never among what still differs, which would call it partial.
    expect(screen.queryByTestId('checkpoint-result-residual')).toBeNull();
    expect(screen.getByRole('button', { name: 'Undo this rewind' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rewind again' }));
    expect(onRewindAgain).toHaveBeenCalledTimes(1);
  });

  it('says the objects not ticked match the checkpoint too when nothing differs in them, with nothing more to rewind', () => {
    renderResult(
      contactsAlone({
        scope: { objects: ['Contact', 'Case'], notRewound: { objects: [], records: 0 } },
      }),
    );
    expect(headline()).toBe(
      'Contact and Case of DEV-SB: back at “Before UAT”. Read again, nothing differs among them.',
    );
    expect(screen.getByTestId('checkpoint-result-not-rewound').textContent).toBe(
      'The objects not ticked match “Before UAT” too.',
    );
    expect(screen.queryByTestId('checkpoint-result-rewind-again')).toBeNull();
  });

  it('says what still differs among the objects it was limited to, as its plan left it, with the others apart (live: a contact deleted with its account, left)', () => {
    renderResult(
      contactsAlone({
        status: 'partial',
        residual: [
          {
            objectApiName: 'Contact',
            reason: 'kept',
            count: 1,
            ids: [],
            message:
              'Left: it comes back only with a parent this rewind leaves deleted, or a lookup of it names a record this rewind leaves deleted (Account), which the org refuses to point at. Rewind Account with it to put it back.',
          },
        ],
      }),
    );
    expect(headline()).toBe('Contact of DEV-SB: back at “Before UAT”, except 1 record:');
    expect(screen.getByTestId('checkpoint-result-residual-kept-Contact')).toHaveTextContent(
      'Rewind Account with it to put it back.',
    );
    expect(screen.getByTestId('checkpoint-result-not-rewound').textContent).toBe(
      'Not rewound: 4 records of Account still differ from “Before UAT”, left as they are — this rewind was limited to the objects ticked.',
    );
  });

  it('says nothing of the objects not ticked when it stopped before reading the org again', () => {
    renderResult(
      contactsAlone({
        status: 'cancelled',
        scope: { objects: ['Contact'], notRewound: { objects: [], records: 0 } },
      }),
    );
    expect(screen.queryByTestId('checkpoint-result-not-rewound')).toBeNull();
  });

  it('says of an undo nothing of what its rewind was limited to', () => {
    renderResult(withoutUndo(contactsAlone()), 'undo');
    expect(headline()).toBe('DEV-SB is back as it was before its last rewind.');
    expect(screen.queryByTestId('checkpoint-result-not-rewound')).toBeNull();
  });
});

describe('RewindResult in another language', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says in French why records were left, and what one was made again without', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    renderResult(
      rewindResult({
        recreated: [
          {
            objectApiName: 'Contact',
            planned: 2,
            created: 1,
            refused: 1,
            reasons: ['The checkpoint holds no values of it.'],
          },
        ],
        residual: [
          {
            objectApiName: 'Case',
            reason: 'kept',
            count: 1,
            ids: ['500000000000001AAA'],
            message:
              'Kept: records it does not delete hang from it (Task, Event), and its deletion ' +
              'would delete them too.',
          },
          {
            objectApiName: 'Contact',
            reason: 'refused',
            count: 1,
            ids: ['003000000000001AAA'],
            message: 'DELETE_FAILED: a Case still names it',
          },
        ],
      }),
    );

    expect(screen.getByTestId('checkpoint-result-recreated-Contact').textContent).toContain(
      "(Le point de contrôle n'en contient aucune valeur.)",
    );
    expect(screen.getByTestId('checkpoint-result-residual-kept-Case').textContent).toContain(
      "Gardé : des enregistrements qu'il ne supprime pas en dépendent (Task et Event), et sa " +
        'suppression les supprimerait aussi.',
    );
    expect(screen.getByTestId('checkpoint-result-residual-refused-Contact').textContent).toContain(
      'DELETE_FAILED: a Case still names it',
    );
  });
});
