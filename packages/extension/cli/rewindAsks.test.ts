import { describe, expect, it } from 'vitest';
import type { RunCheckpointUndoCannot } from '@sandforge/shared';
import { stagingRefusal } from '../src/modules/checkpoint/stagingQuestion.js';
import { rewindAsksLines, rewindHint, withoutRewindAsks } from './rewindAsks.js';

const CASE: RunCheckpointUndoCannot = {
  objectApiName: 'Case',
  when: 'beforeParent',
  fields: ['AccountId', 'ContactId'],
};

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
      ...rewindAsksLines({ undoCannot: [CASE], staging: true }, 'TGT').map((line) => `| ${line}`),
      '  not in the checkpoint: FeedItem',
    ];

    expect(withoutRewindAsks(lines.join('\n'))).toBe(`${lines[0]}\n${lines[3]}`);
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
});
