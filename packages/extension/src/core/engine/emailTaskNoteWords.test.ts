import type { LinkedWithoutField } from '@sandforge/shared';
import { runNoteWords, runTitleWords } from '@sandforge/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EmailsTiedLate } from '../../modules/forge/stages/EmailsTiedLate.js';
import { LoadLateTies } from '../../modules/frozendataset/loadLateTies.js';
import { LateEmailTies, type LateTiesSettled } from '../common/lateEmailTies.js';
import { giveTasksTheirFields } from '../common/emailTasks.js';

const task = (n: number): string => `00T0000000000${String(n).padStart(2, '0')}AAA`;
const REFUSAL = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: An email is done, and stays so';

/** What became of the tasks of the emails tied. */
const settled = (some: Partial<LateTiesSettled>): LateTiesSettled => ({
  moved: new Map(),
  made: new Set(),
  held: new Map(),
  lost: new Map(),
  without: [],
  deleted: [],
  twice: new Map(),
  ...some,
});
const without = (field: string, why: LinkedWithoutField['why'], refusal?: string) => ({
  field,
  records: 1,
  why,
  ...(refusal === undefined ? {} : { refusal }),
});

/** Every fate a task may meet: some with a task in their place, some with none, some twice. */
const EVERY_FATE = settled({
  moved: new Map([
    [task(1), task(11)],
    [task(2), task(12)],
    [task(3), task(13)],
  ]),
  made: new Set([task(13)]),
  without: [
    without('Subject', 'fixed'),
    without('Priority', 'stopped'),
    without('Status', 'refused', REFUSAL),
    without('Type', 'refused'),
  ],
  lost: new Map([
    [task(4), REFUSAL],
    [task(5), REFUSAL],
  ]),
  deleted: [task(14)],
  twice: new Map(Array.from({ length: 7 }, (_, n) => [task(20 + n), REFUSAL])),
  unread: 'socket hang up',
});

const target = async (): Promise<never[]> => [];

/** What a clone taken up says of the tasks of the emails it tied. */
const saidByTheClone = async (fate: LateTiesSettled) => {
  vi.spyOn(LateEmailTies.prototype, 'settle').mockResolvedValue(fate);
  const run = {
    config: { writtenBefore: { byTheRunRetried: () => true } },
    remapper: { get: () => undefined, add: () => undefined },
    simulated: null,
  };
  const said = await new EmailsTiedLate(target, async () => [], new Set()).settle(run, {
    withItsEmail: () => undefined,
  });
  return said.flatMap(({ samples }) => samples);
};

/** What a Frozen load says of those of the emails the target held. */
const saidByTheLoad = async (fate: LateTiesSettled): Promise<readonly string[]> => {
  vi.spyOn(LateEmailTies.prototype, 'settle').mockResolvedValue(fate);
  vi.spyOn(LateEmailTies.prototype, 'about').mockResolvedValue();
  const ties = new LoadLateTies({
    query: target,
    fields: async () => [],
    judge: async () => undefined,
    writes: { update: async () => [], insert: async () => [], remove: async () => [] },
  });
  const [email, contact] = ['EmailMessage-000001', 'Contact-000001'];
  await ties.about(
    [
      {
        referenceId: 'EmailMessageRelation-000001',
        fields: { EmailMessageId: email, RelationId: contact },
      } as unknown as Parameters<LoadLateTies['about']>[0][number],
    ],
    new Map([
      [email, '02s000000000001AAA'],
      [contact, '003000000000001AAA'],
    ]),
    new Set([email]),
  );
  return (await ties.settle(new Map(), new Set()))?.notes ?? [];
};

const keysOf = (line: string): string[] | undefined => {
  const words = runNoteWords(line);
  // A word of the log left before the sentence would show in English.
  return words?.before === ''
    ? words.words.map(({ key }) => key.replace(/^runNotes\./, ''))
    : undefined;
};

afterEach(() => vi.restoreAllMocks());

describe('what a run says of the tasks of emails, as the panel is told it', () => {
  it('words each line of a clone taken up, one for each field a task went without', async () => {
    const samples = await saidByTheClone(EVERY_FATE);

    expect(samples.flatMap(({ messages }) => messages).map(keysOf)).toEqual([
      ['forge.emailTasks.given'],
      ['forge.emailTasks.madeAgain'],
      ['linkedWithout.fixed'],
      ['linkedWithout.stopped'],
      ['linkedWithout.refused'],
      ['linkedWithout.unsaid'],
      ['forge.emailTasks.lost'],
      ['forge.emailTasks.deleted'],
      ['forge.emailTasks.twice'],
      ['forge.emailTasks.unread'],
    ]);
    expect(samples.map(({ recordSummary }) => runTitleWords(recordSummary ?? '')?.key)).toEqual(
      samples.map(() => 'runNotes.title.tasksOfTiedEmails'),
    );
  });

  it('words each line of a Frozen load, one for each field a task went without', async () => {
    expect((await saidByTheLoad(EVERY_FATE)).map(keysOf)).toEqual([
      ['load.emailTasks.given'],
      ['linkedWithout.fixed'],
      ['linkedWithout.stopped'],
      ['linkedWithout.refused'],
      ['linkedWithout.unsaid'],
      ['load.emailTasks.madeAgain'],
      ['load.emailTasks.deleted'],
      ['load.emailTasks.lost'],
      ['load.emailTasks.twice'],
      ['load.emailTasks.unread'],
    ]);
  });

  it('keeps the ids and the refusal whole', async () => {
    const [twice] = await saidByTheLoad(
      settled({ twice: new Map(Array.from({ length: 7 }, (_, n) => [task(n), REFUSAL])) }),
    );

    expect(runNoteWords(twice)?.words).toEqual([
      {
        key: 'runNotes.load.emailTasks.twice',
        params: {
          count: 7,
          ids: `${[0, 1, 2, 3, 4].map(task).join(', ')}, …`,
          why: REFUSAL,
        },
      },
    ]);
  });

  it('words why a task was given nothing, when no target said it', async () => {
    const [{ refusal = '' }] = (
      await giveTasksTheirFields(
        [{ id: task(1), given: { Subject: 'Email: Re: broken' }, lost: [] }],
        undefined,
      )
    ).without;

    expect(keysOf(refusal)).toEqual(['emailTasks.noUpdate']);
    expect(keysOf('the target did not say what it held')).toEqual(['emailTasks.heldUnsaid']);
    expect(keysOf('the run creates nothing')).toEqual(['emailTasks.noInsert']);
    expect(keysOf('the run deletes nothing')).toEqual(['emailTasks.noDelete']);
  });
});
