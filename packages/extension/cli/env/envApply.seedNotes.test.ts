import { describe, expect, it } from 'vitest';
import type { EnvRunResult, EnvStepResult } from '@sandforge/shared';
import { runResultLines } from './envApply.js';
import { readSeedRun, seedNoteLines, seedRunCount } from './kinds/seed.js';

/*
 * An apply's step of a seed whose calls a limit of the target cut: since the
 * note left the seed's errors for its notes, the step's object had no reason
 * and the apply said nothing of the cut, in text or in `--json`. Read as the
 * apply reads the seed's answer (`readSeedRun`), kept in the step, and said
 * under it, apart from what the org refused.
 */

const NOTE =
  'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 150: sent 75 at a time, 3 calls more.';

/** The answer `sandforge seed --json` prints of a run, its one object as given. */
const summary = (object: Record<string, unknown>): string =>
  JSON.stringify({
    tool: 'sandforge-seed',
    target: 'TGT',
    seed: 1,
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: '2026-12-01T10:01:00.000Z',
    emails: { checks: [] },
    elapsedMs: 10,
    dryRun: false,
    result: {
      operationId: 'op-1',
      status: 'success',
      objectResults: [
        {
          objectApiName: 'Contact',
          recordsCreated: 200,
          recordsFailed: 0,
          createdIds: [],
          errors: [],
          ...object,
        },
      ],
      totalRecordsCreated: 200,
      totalRecordsFailed: 0,
    },
  });

/** The step an apply keeps of that run: its objects counted, its answer as read. */
function stepOf(stdout: string): EnvStepResult {
  const answer = readSeedRun(stdout);
  const count = seedRunCount(answer);
  return {
    resource: 'contacts',
    action: 'create',
    phase: 'run',
    run: 1,
    script: 'sandforge-seed',
    exitCode: 0,
    status: 'applied',
    objects: count.objects.map((object) => ({
      object: object.object,
      created: object.created,
      refused: object.refused,
      deleted: 0,
      kept: 0,
    })),
    answer,
  };
}

const resultOf = (step: EnvStepResult): EnvRunResult =>
  ({ steps: [step], status: 'success', state: { serial: 2 } }) as unknown as EnvRunResult;

describe('an apply of a seed a limit made cut its calls', () => {
  it('keeps the note in the step, apart from what the org refused, and says it under the step', () => {
    const step = stepOf(summary({ notes: [NOTE] }));

    expect(runResultLines(resultOf(step), 'apply')).toEqual([
      '',
      '  contacts run 1: exit 0, applied  Contact 200 created',
      `      ${NOTE}`,
      'apply: success; state serial 2',
    ]);
    // What --json carries of the step: the seed's own answer, its note in it.
    expect(JSON.parse(JSON.stringify(step))).toMatchObject({
      objects: [{ object: 'Contact', created: 200 }],
      answer: { result: { objectResults: [{ objectApiName: 'Contact', notes: [NOTE] }] } },
    });
    expect(step.objects[0]).not.toHaveProperty('reason');
  });

  it('names five notes of an object and counts the others, all of them kept in the step', () => {
    const notes = Array.from({ length: 40 }, (_, at) => `Contact: note ${at + 1}`);
    const step = stepOf(summary({ notes }));

    expect(runResultLines(resultOf(step), 'apply')).toEqual([
      '',
      '  contacts run 1: exit 0, applied  Contact 200 created',
      '      Contact: note 1',
      '      Contact: note 2',
      '      Contact: note 3',
      '      Contact: note 4',
      '      Contact: note 5',
      '      Contact: and 35 more like these, which --json lists',
      'apply: success; state serial 2',
    ]);
    expect(step.answer).toMatchObject({ result: { objectResults: [{ notes }] } });
    // Six are said whole: a line that counts one note is no shorter than the note.
    expect(seedNoteLines(readSeedRun(summary({ notes: notes.slice(0, 6) })))).toHaveLength(6);
  });

  it('names the object before a note that does not, as that of the emails its file sets', () => {
    const note = 'Email: the file sets email addresses someone may be reached at; the records get';
    expect(seedNoteLines(readSeedRun(summary({ notes: [note, NOTE] })))).toEqual([
      `      Contact: ${note}`,
      `      ${NOTE}`,
    ]);
  });

  it('says nothing more of a seed that cut none, nor of an answer that is not a seed’s', () => {
    expect(runResultLines(resultOf(stepOf(summary({}))), 'apply')).toEqual([
      '',
      '  contacts run 1: exit 0, applied  Contact 200 created',
      'apply: success; state serial 2',
    ]);
    expect(seedNoteLines({ tool: 'sandforge-frozen' })).toEqual([]);
    expect(seedNoteLines(undefined)).toEqual([]);
  });
});
