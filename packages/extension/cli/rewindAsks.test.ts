import { describe, expect, it } from 'vitest';
import type {
  ForgeTargetAutomation,
  ForgeTriggerEvent,
  RunCheckpointUndoCannot,
} from '@sandforge/shared';
import { stagingRefusal } from '../src/modules/checkpoint/stagingQuestion.js';
import { rewindAsksLines, rewindHint, rewindRunsOf, withoutRewindAsks } from './rewindAsks.js';

const CASE: RunCheckpointUndoCannot = {
  objectApiName: 'Case',
  when: 'beforeParent',
  fields: ['AccountId', 'ContactId'],
};

/** What a run read of the automation of its target: Apex triggers, by their events. */
const readOf = (
  triggers: Record<string, ForgeTriggerEvent[]>,
  unread: ForgeTargetAutomation['unread'] = [],
): ForgeTargetAutomation => ({
  objectsRead: Object.keys(triggers),
  objects: Object.entries(triggers).map(([objectApiName, events]) => ({
    objectApiName,
    triggers: [{ name: `${objectApiName}Trigger`, events }],
    flows: [],
  })),
  unread,
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 1,
});

describe('rewindRunsOf', () => {
  it('names the objects whose records run something as they are changed, deleted or brought back, which the run read as it wrote', () => {
    const automation = readOf({
      Account: ['beforeInsert'],
      Case: ['beforeDelete'],
      Contact: ['afterInsert', 'afterUpdate'],
      Lead: ['afterDelete'],
    });

    // Lead is not in the checkpoint: the rewind leaves its records.
    expect(rewindRunsOf({ firing: [], automation }, ['Account', 'Contact', 'Case'])).toEqual({
      objects: ['Case', 'Contact'],
    });
  });

  it('says what the run did not read of it, and nothing of a target that runs nothing', () => {
    const quiet = readOf({ Account: ['afterInsert'] });
    expect(rewindRunsOf({ firing: [], automation: quiet }, ['Account'])).toBeUndefined();
    const refused = readOf({}, [{ part: 'triggers', reason: 'INSUFFICIENT_ACCESS' }] as never);
    expect(rewindRunsOf({ firing: [], automation: refused }, ['Account'])).toEqual({
      objects: [],
      unread: true,
    });
    expect(rewindRunsOf({ firing: [] }, ['Account'])).toEqual({ objects: [], unread: true });
    // Task, which a flow creates, is held too, and what runs on it was not read.
    expect(rewindRunsOf({ firing: [], automation: quiet }, ['Account', 'Task'])).toEqual({
      objects: [],
      unread: true,
    });
  });
});

describe('rewindAsksLines', () => {
  it('says nothing when the run knows of nothing that would refuse the rewind', () => {
    expect(rewindAsksLines({}, 'TGT')).toEqual([]);
  });

  it('says of each object which records an undo could not bring back, the flag, and what it accepts', () => {
    expect(
      rewindAsksLines(
        {
          undoCannot: [
            CASE,
            { objectApiName: 'AccountContactRelation', when: 'otherAccount' },
            { objectApiName: 'OpportunityLineItem', when: 'parentStays' },
          ],
        },
        'TGT',
      ),
    ).toEqual([
      '  that rewind is refused without --accept-no-undo when it deletes records an undo could ' +
        'not bring back: Case records whose AccountId or ContactId names a record it deletes ' +
        'too; AccountContactRelation records of a contact to another account than its own; ' +
        'OpportunityLineItem records whose parent record stays. The flag accepts that an undo ' +
        'leaves them deleted.',
    ]);
  });

  it('names five at most, and says where the others are named', () => {
    const many = Array.from({ length: 7 }, (_, at): RunCheckpointUndoCannot => ({
      objectApiName: `Line${at}__c`,
      when: 'parentStays',
    }));

    const [line] = rewindAsksLines({ undoCannot: many }, 'TGT');

    expect(line).toContain(
      'Line4__c records whose parent record stays; and 2 more, which checkpoint.undoCannot ' +
        'names under --json. The flag',
    );
    expect(line).not.toContain('Line5__c');
  });

  it('says that the automation its rewind fires asks for its flag, and what keeps some of it quiet', () => {
    const runs = { rewindRuns: { objects: ['Case', 'Contact'] } };

    expect(rewindAsksLines(runs, 'TGT')).toEqual([
      '  TGT runs automation as records of Case, Contact are changed, deleted or brought ' +
        'back: that rewind is refused without --accept-automation when it fires some, and without --accept-emails ' +
        'when it sends an email TGT delivers. Each flag accepts it; --mute-automation keeps ' +
        'quiet what a bypass of TGT holds.',
    ]);
    // Of a run that muted, the command mutes already.
    expect(rewindAsksLines(runs, 'TGT', true)[0]).toMatch(/TGT delivers\. Each flag accepts it\.$/);
  });

  it('says of an automation the run did not read that its rewind may fire some', () => {
    const [both] = rewindAsksLines({ rewindRuns: { objects: ['Case'], unread: true } }, 'TGT');
    expect(both).toContain(
      'records of Case are changed, deleted or brought back, and what else it runs was not all ' +
        'read: that rewind is refused without --accept-automation when it fires some',
    );
    expect(rewindAsksLines({ rewindRuns: { objects: [], unread: true } }, 'TGT')).toEqual([
      '  what TGT runs as that rewind writes was not all read: that rewind is refused without ' +
        '--accept-automation when something does, and without --accept-emails when it sends an ' +
        'email TGT delivers. Each flag accepts it; --mute-automation keeps quiet what a bypass ' +
        'of TGT holds.',
    ]);
  });

  it('says in a sandbox marked Staging what that rewind’s own refusal says there', () => {
    const [line] = rewindAsksLines({ staging: true }, 'TGT');

    expect(line).toBe(
      '  TGT is a sandbox marked Staging, which may hold real data. SandForge asks before a ' +
        'rewind deletes records there, or writes more than 10,000: with --yes, ' +
        'that rewind is refused without --accept-staging, which accepts it.',
    );
    expect(stagingRefusal('TGT', 'rewind').message).toContain(line.trim().split(': with')[0]);
  });
});

describe('withoutRewindAsks', () => {
  it('leaves out these lines, whatever a command puts before them, and no other', () => {
    const lines = [
      'refused (AUTOMATION): give --accept-automation',
      ...rewindAsksLines(
        { undoCannot: [CASE], staging: true, rewindRuns: { objects: ['Case'] } },
        'TGT',
      ).map((line) => `| ${line}`),
      '  not in the checkpoint: FeedItem',
    ];

    expect(withoutRewindAsks(lines.join('\n'))).toBe(`${lines[0]}\n${lines[4]}`);
  });
});

describe('rewindHint', () => {
  const taken = { state: 'taken', checkpointId: 'ck-20261101-110000-c3d4' };

  it('gives the call that rewinds to the checkpoint a run kept, and nothing of any other answer', () => {
    expect(rewindHint({ checkpoint: taken })).toEqual([
      'checkpoint_rewind with checkpoint "ck-20261101-110000-c3d4" returns the org to how it ' +
        'was before this run, and takes back what anyone did since on the objects it holds: ' +
        'checkpoint_preview says what it would do first.',
    ]);
    for (const answer of [
      undefined,
      'text',
      {},
      { checkpoint: { state: 'planned' } },
      { checkpoint: { state: 'deleted', deleted: 'nothingWritten' } },
    ]) {
      expect(rewindHint(answer)).toEqual([]);
    }
  });

  it('names the parameters that rewind needs, the person’s to give, by what each accepts', () => {
    const said = rewindHint({ checkpoint: { ...taken, undoCannot: [CASE], staging: true } });

    expect(said.slice(1)).toEqual([
      'It is refused without acceptNoUndo: true when it deletes records an undo could not bring ' +
        'back: Case records whose AccountId or ContactId names a record it deletes too. Give it ' +
        'only once the person using you has accepted that an undo leaves them deleted.',
      'The org is a sandbox marked Staging, which may hold real data: it is refused without ' +
        'acceptStaging: true when it deletes records there. Give it only once the person using ' +
        'you has accepted that it does.',
    ]);
  });

  it('names acceptAutomation, acceptEmails and muteAutomation where that rewind may fire automation', () => {
    const hint = (rewindRuns: object) =>
      rewindHint({ checkpoint: { ...taken, rewindRuns } }).slice(1);

    expect(hint({ objects: ['Case', 'Contact'] })).toEqual([
      'The org runs automation as records of Case, Contact are changed, deleted or brought back: ' +
        'it is refused without acceptAutomation: true when it fires some, and without acceptEmails: true when ' +
        'it sends an email the org delivers. Give each only once the person using you has ' +
        'accepted that it does; muteAutomation: true keeps quiet what a bypass of the org holds.',
    ]);
    expect(hint({ objects: [], unread: true })[0]).toMatch(
      /^What the org runs as it writes was not all read: it is refused without acceptAutomation/,
    );
  });
});
