import type {
  AnonymizationTemplateRule,
  ListedAnonymizationTemplate,
  MaskingWaiting,
} from '@sandforge/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import {
  MaskingCheckpointStore,
  maskingFingerprint,
  type MaskingCheckpoint,
} from './MaskingCheckpointStore.js';
import { askedOfMasking } from './maskingLine.js';
import {
  MaskingsWaiting,
  countedLeft,
  maskingsInWords,
  notGivenUp,
  othersAtEndSentence,
  othersWaitSentence,
  waitingWays,
} from './maskingsWaiting.js';
import { MaskingJournals } from './maskingWriteAhead.js';
import { BackupSetStore, type BackupSet } from './slices/backupSet.js';

const RULES: AnonymizationTemplateRule[] = [
  { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
  { fieldPattern: 'Lead.Email', ruleType: 'fake', description: '' },
];
const FILTER = "LastName = 'A'";

/** An id shaped as the org gives one, numbered. */
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}`;

let config: ConfigStore;
let checkpoints: MaskingCheckpointStore;
let journals: MaskingJournals;
let templates: ListedAnonymizationTemplate[];
let waiting: MaskingsWaiting;
let writes: string | undefined;
/** The maskings another process of the machine writes on the org now. */
let elsewhere: Array<{ runId: string; startedAt: string; pid: number }>;

beforeEach(() => {
  config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  checkpoints = new MaskingCheckpointStore(config);
  journals = new MaskingJournals({
    backups: () => undefined,
    checkpoints: () => checkpoints,
    log: () => undefined,
    snapshots: () => ({ taken: [], has: () => false }),
    setOpen: () => false,
    writtenByOthers: () => elsewhere,
    checks: { isAlive: () => false },
  });
  templates = [
    { id: 'tpl-1', name: 'GDPR', description: '', complianceFramework: 'GDPR', rules: RULES },
    { id: 'tpl-2', name: 'Leads', description: '', complianceFramework: 'GDPR', rules: RULES },
  ];
  writes = undefined;
  elsewhere = [];
  waiting = new MaskingsWaiting({
    checkpoints: () => checkpoints,
    journals,
    sets: () => new BackupSetStore(config),
    templateOf: (id) => templates.find((t) => t.id === id),
    slicesOn: () => writes,
    writtenByOthers: () => elsewhere,
    isKept: (backupId) => config.has(`backup:${backupId}`),
  });
});

/** Keep where run `id` stopped over an object, at an hour of the day. */
function stopped(
  id: string,
  hour: number,
  of: {
    object?: string;
    where?: string;
    templateId?: string;
    rules?: AnonymizationTemplateRule[];
  } = {},
  more: Partial<MaskingCheckpoint> = {},
): void {
  const { object = 'Contact', where, templateId = 'tpl-1', rules = RULES } = of;
  checkpoints.save({
    id,
    orgId: 'org-1',
    templateId,
    fingerprint: maskingFingerprint(rules, [object], where),
    asked: askedOfMasking({ objects: [object], where }, [object]),
    savedAt: `2026-12-01T${String(hour).padStart(2, '0')}:00:00.000Z`,
    objects: [{ objectApiName: object, done: false, afterId: idOf(9), refused: [idOf(1)] }],
    left: 5,
    snapshot: false,
    ...more,
  });
}

/** Keep a set of slices of the template over contacts of the filter, left open unless said. */
function setOpen(setId: string, state: BackupSet['state'] = 'open'): void {
  new BackupSetStore(config).save({
    setId,
    kind: 'masking',
    state,
    orgId: 'org-1',
    templateId: 'tpl-1',
    size: 500,
    startedAt: '2026-12-01T19:00:00.000Z',
    lastActivityAt: '2026-12-01T20:00:00.000Z',
    requestsSpent: 1,
    objects: [
      {
        objectApiName: 'Contact',
        select: 'Id, Email',
        where: FILTER,
        counted: 900,
        done: false,
        slices: [
          {
            index: 1,
            lastId: idOf(500),
            rows: 500,
            snapshotId: `${setId}-s0001`,
            state: 'masked',
            masked: 400,
            refused: 0,
            deletedSince: 0,
            nothingToMask: 100,
            sizeUsed: 500,
          },
        ],
      },
    ],
  });
}

/** Keep run `id` as an earlier version did: neither what it was asked for, nor what it left. */
function keptBefore(id: string, over: Partial<MaskingCheckpoint> = {}): void {
  config.set(
    'anonymization:checkpoint:org-1:tpl-1',
    {
      id,
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: maskingFingerprint(RULES, ['Contact']),
      savedAt: '2026-12-01T09:00:00.000Z',
      objects: [{ objectApiName: 'Contact', done: false, refused: [] }],
      ...over,
    },
    'anonymizationCheckpoints',
  );
}

const ids = (): string[] => waiting.saidOn('org-1').map((one) => one.id);

/** The maskings of a command line's org, which the store keeps as `org-1` too. */
function namedTwice(holds: (id: string) => boolean): MaskingsWaiting {
  return new MaskingsWaiting({
    checkpoints: () => checkpoints,
    journals,
    sets: () => new BackupSetStore(config),
    templateOf: (id) => templates.find((t) => t.id === id),
    writtenByOthers: () => [],
    alsoNamed: (orgId) =>
      orgId === 'uat-bis' ? { names: ['org-1'], holds: ({ id }) => holds(id) } : undefined,
    isKept: () => false,
  });
}

describe('the maskings of an org that stopped before their end', () => {
  it('are those of every template, the last to stop first, each with what it was given and left', () => {
    stopped('run-1', 10, { where: FILTER });
    stopped('run-2', 12, { object: 'Lead', templateId: 'tpl-2' });
    stopped('run-3', 11, { object: 'Lead' });

    expect(ids()).toEqual(['run-2', 'run-3', 'run-1']);
    expect(waiting.saidOn('org-1').at(-1)).toEqual({
      id: 'run-1',
      templateId: 'tpl-1',
      templateName: 'GDPR',
      objects: ['Contact'],
      where: FILTER,
      stoppedAt: '2026-12-01T10:00:00.000Z',
      left: 5,
      resume: { objects: ['Contact'], where: FILTER },
    });
    expect(waiting.saidOn('org-2')).toEqual([]);
  });

  it('are found under another name of the org, those another org ran left out', () => {
    stopped('run-1', 10, { where: FILTER });
    stopped('run-2', 12, { object: 'Lead', templateId: 'tpl-2' });
    const all = namedTwice(() => true);
    expect(all.saidOn('uat-bis').map((one) => one.id)).toEqual(['run-2', 'run-1']);
    expect(all.named('uat-bis', 'run-1')).toMatchObject({ orgId: 'org-1' });
    expect(all.saidOn('org-2')).toEqual([]);

    const some = namedTwice((id) => id !== 'run-1');
    expect(some.saidOn('uat-bis').map((one) => one.id)).toEqual(['run-2']);
  });

  it('are not to be resumed in another org than they ran in, a sandbox refreshed since', () => {
    stopped('run-1', 10, { where: FILTER });
    const refreshed = new MaskingsWaiting({
      checkpoints: () => checkpoints,
      journals,
      sets: () => new BackupSetStore(config),
      templateOf: (id) => templates.find((t) => t.id === id),
      writtenByOthers: () => [],
      ranElsewhere: ({ id }) => (id === 'run-1' ? 'org-was' : undefined),
      isKept: () => false,
    });
    expect(refreshed.saidOn('org-1')[0]).toMatchObject({ notResumed: 'otherOrg' });
    expect(refreshed.saidOn('org-1')[0]).not.toHaveProperty('resume');

    // A run of their line, of the org their name reaches now, takes no place of theirs.
    const [kept] = refreshed.keptOn('org-1');
    refreshed.keepApart('org-1', 'tpl-1');
    expect(refreshed.keptOn('org-1')).toEqual([]);
    expect(refreshed.keptOn('org-was')).toEqual([
      {
        ...kept,
        orgId: 'org-was',
        checkpoint: { ...kept?.checkpoint, orgId: 'org-was' },
      },
    ]);
    expect(refreshed.withdrawn('org-1', 'run-1')).toBeUndefined();
  });

  it('keep the name they have, those of the org itself', () => {
    stopped('run-1', 10, { where: FILTER });
    waiting.keepApart('org-1', 'tpl-1');
    expect(ids()).toEqual(['run-1']);
  });

  it('are carried on under the name they are kept by, a new run under the one given', () => {
    stopped('run-1', 10, { where: FILTER });
    const all = namedTwice(() => true);
    const asked = { orgId: 'uat-bis', templateId: 'tpl-1', objects: ['Contact'] };
    expect(all.nameFor({ ...asked, where: FILTER })).toBe('org-1');
    // Of other records: nothing kept is what it asks for.
    expect(all.nameFor(asked)).toBe('uat-bis');

    // A set left open stands in the way of any run of its template.
    setOpen('set-1');
    expect(all.nameFor(asked)).toBe('org-1');
    expect(namedTwice(() => false).nameFor(asked)).toBe('uat-bis');
  });

  it('say which records of the call one stopped during the org may mask, and whether a backup holds them', () => {
    const digest = 'a'.repeat(64);
    const sent = [11, 12].map((n) => ({ id: idOf(n), fields: ['Email'], digest }));
    const objects = [
      {
        objectApiName: 'Contact',
        done: false,
        afterId: idOf(12),
        refused: [],
        unconfirmed: sent,
      },
    ];
    const savedAt = new Date().toISOString();
    stopped('run-1', 10, {}, { objects, savedAt });
    const [now] = waiting.saidOn('org-1');
    expect(now.unanswered?.records).toBe(2);
    expect(Date.parse(now.unanswered?.until ?? '') - Date.parse(savedAt)).toBeLessThanOrEqual(
      10 * 60_000 + 1_000,
    );
    expect(now.unanswered).not.toHaveProperty('inBackup');

    // Ten minutes later, the call is over; and the backup of the run is kept.
    stopped('run-1', 10, {}, { objects, snapshot: true });
    config.set('backup:run-1-snapshot', {}, 'backups');
    expect(waiting.saidOn('org-1')[0].unanswered).toEqual({ records: 2, inBackup: true });

    // A run that goes on has a call out like any other.
    const [kept] = waiting.keptOn('org-1');
    expect(waiting.unansweredOf({ ...kept, goesOn: 'run-2' })).toBeUndefined();
  });

  it('tell one that read every record, and was refused some, from one that stopped', () => {
    const whole = { objectApiName: 'Contact', done: true, refused: [idOf(1)] };
    const wentToEnd = (more: Partial<MaskingCheckpoint>): boolean | undefined => {
      stopped('run-1', 10, {}, more);
      return waiting.saidOn('org-1')[0].wentToEnd;
    };
    expect(wentToEnd({ objects: [whole] })).toBe(true);
    expect(wentToEnd({})).toBeUndefined();
    expect(wentToEnd({ objects: [whole, { ...whole, objectApiName: 'Lead', done: false }] })).toBe(
      undefined,
    );
    // The org never answered its last call: the run stopped on it.
    const unconfirmed = [{ id: idOf(2), fields: ['Email'], digest: 'a'.repeat(64) }];
    expect(wentToEnd({ objects: [{ ...whole, unconfirmed }] })).toBeUndefined();
    // A stop came as it deleted the field history of what it masked, or the
    // org would not let it read some.
    const history = {
      purge: true as const,
      pending: [{ objectApiName: 'Contact', ids: [idOf(3)] }],
    };
    const masked = { ...whole, refused: [] };
    expect(wentToEnd({ objects: [masked], history })).toBeUndefined();
    expect(wentToEnd({ objects: [whole], history })).toBeUndefined();
    expect(wentToEnd({ objects: [masked], history: { ...history, wentThrough: true } })).toBe(true);
    expect(wentToEnd({ objects: [whole], history: { purge: true, pending: [] } })).toBe(true);
    // Its place made again from its journal does not say where it stood.
    expect(wentToEnd({ objects: [whole], rebuilt: true })).toBeUndefined();
    const [kept] = waiting.keptOn('org-1');
    expect(waiting.said({ ...kept, goesOn: 'run-1' })).not.toHaveProperty('wentToEnd');
  });

  it('say why no resume carries one on: rules changed, template gone, no place', () => {
    stopped('run-1', 10, { rules: [{ ...RULES[0], ruleType: 'hash' }] });
    expect(waiting.saidOn('org-1')[0]).toMatchObject({ notResumed: 'rulesChanged' });
    expect(waiting.saidOn('org-1')[0]).not.toHaveProperty('resume');

    templates = [];
    expect(waiting.saidOn('org-1')[0]).toMatchObject({ notResumed: 'templateGone' });
    expect(waiting.saidOn('org-1')[0]).not.toHaveProperty('templateName');

    config.delete(config.getKeysByPrefix('anonymization:checkpoint:')[0] ?? '');
    checkpoints.markWriting({
      runId: 'run-2',
      orgId: 'org-1',
      templateId: 'tpl-1',
      startedAt: '2026-12-01T10:00:00.000Z',
      writer: { pid: 1, hostStartedAt: '2026-12-01T09:00:00.000Z' },
      journal: 'none',
    });
    expect(waiting.saidOn('org-1')).toEqual([
      expect.objectContaining({
        id: 'run-2',
        objects: [],
        notResumed: 'noPlace',
        // Its note says when it began writing, and nothing when it stopped.
        stoppedAfter: '2026-12-01T10:00:00.000Z',
      }),
    ]);
    expect(waiting.saidOn('org-1')[0]).not.toHaveProperty('stoppedAt');
  });

  it('offer no resume of one whose snapshot is no longer kept, which would be refused', () => {
    const snapshot = 'backup:run-1-snapshot';
    const said = (): MaskingWaiting | undefined => waiting.saidOn('org-1')[0];
    for (const taken of [true, undefined]) {
      stopped('run-1', 10, { where: FILTER }, { snapshot: taken });
      config.delete(snapshot);
      expect(said()).toMatchObject({ where: FILTER, left: 5, notResumed: 'snapshotGone' });
      expect(said()).not.toHaveProperty('resume');
      config.set(snapshot, { objects: [{ objectApiName: 'Contact', where: FILTER }] }, 'backups');
      expect(said()).toMatchObject({ resume: { objects: ['Contact'], where: FILTER } });
      expect(said()).not.toHaveProperty('notResumed');
    }
    // One an earlier version kept: its rules say it had no filter, resumed or not.
    config.clearAll();
    keptBefore('run-1');
    expect(said()).toMatchObject({ notResumed: 'snapshotGone' });
    expect(said()).not.toHaveProperty('filterUnknown');
    // One that took none is resumed without, and one in slices has a backup of each.
    config.clearAll();
    stopped('run-1', 10, { where: FILTER });
    expect(said()).toHaveProperty('resume');
    setOpen('set-1');
    stopped('run-1', 10, { where: FILTER }, { setId: 'set-1', snapshot: undefined });
    expect(said()?.notResumed).not.toBe('snapshotGone');
  });

  it('read one of an earlier version: with its filter when its snapshot says it, and without when its rules say it had none', () => {
    keptBefore('run-0', { snapshot: false });
    expect(waiting.saidOn('org-1')[0]).toMatchObject({
      id: 'run-0',
      resume: { objects: ['Contact'] },
    });
    expect(waiting.saidOn('org-1')[0]).not.toHaveProperty('filterUnknown');

    // Held to a filter nothing kept says.
    keptBefore('run-0', {
      fingerprint: maskingFingerprint(RULES, ['Contact'], FILTER),
      snapshot: false,
    });
    const [unsaid] = waiting.saidOn('org-1');
    expect(unsaid).toMatchObject({ id: 'run-0', filterUnknown: true });
    expect(unsaid).not.toHaveProperty('resume');
    expect(unsaid).not.toHaveProperty('notResumed');

    config.set(
      'backup:run-0-snapshot',
      { objects: [{ objectApiName: 'Contact', where: FILTER }] },
      'backups',
    );
    expect(waiting.saidOn('org-1')[0]).toMatchObject({
      where: FILTER,
      resume: { objects: ['Contact'], where: FILTER },
    });
  });

  it('name a set of slices left open by its set, whether its place is kept or not, and one that goes on as going on', () => {
    setOpen('set-1');
    expect(waiting.saidOn('org-1')).toEqual([
      expect.objectContaining({ id: 'set-1', setId: 'set-1', where: FILTER, left: 400 }),
    ]);
    stopped('run-1', 10, { where: FILTER }, { setId: 'set-1', left: undefined });
    expect(waiting.saidOn('org-1')).toEqual([
      expect.objectContaining({ id: 'run-1', setId: 'set-1', left: 400 }),
    ]);
    writes = 'set-1';
    expect(waiting.saidOn('org-1')[0]).toMatchObject({ goesOn: true });
    setOpen('set-1', 'done');
    // Where a run was in a set ended since serves no resume.
    expect(waiting.saidOn('org-1')).toEqual([]);
  });
});

describe('a masking in slices another process of the machine writes now', () => {
  const noted = (runId: string): void => {
    elsewhere = [{ runId, startedAt: '2026-12-01T19:00:00.000Z', pid: ANOTHER_PID }];
  };

  it.each([
    { run: 'the first of its set, before its first slice and after', by: 'set-1' },
    { run: 'a resume of it, once it said where it was', by: 'run-2' },
  ])('goes on, with no line to resume it nor to give it up: $run', ({ by }) => {
    setOpen('set-1');
    if (by === 'run-2') stopped('run-2', 21, { where: FILTER }, { setId: 'set-1' });
    noted(by);

    const [listed] = waiting.saidOn('org-1');
    expect(listed).toMatchObject({ setId: 'set-1', goesOn: true });
    expect(listed).not.toHaveProperty('resume');
    expect(listed).not.toHaveProperty('notResumed');
    expect(waiting.named('org-1', 'set-1')).toMatchObject({
      goesOn: by,
      elsewhere: { runId: by, pid: ANOTHER_PID },
    });
    // A run of every record of its objects ends none that goes on.
    const whole = { rules: RULES, objects: ['Contact'] };
    expect(waiting.beside('org-1', 'tpl-1').atEnd({ id: 'run-9', whole }).covered).toBeUndefined();
  });

  it('waits when the masking that goes on there is another', () => {
    setOpen('set-1');
    noted('run-7');
    expect(waiting.saidOn('org-1')[0]).not.toHaveProperty('goesOn');
    expect(waiting.named('org-1', 'set-1')).not.toHaveProperty('elsewhere');
  });
});

describe('the masking a request gives up', () => {
  const asked = { orgId: 'org-1', templateId: 'tpl-1' };
  const idAsked = (more: Parameters<MaskingsWaiting['toGiveUp']>[0]): string | undefined => {
    const found = waiting.toGiveUp(more);
    return 'given' in found ? found.given.id : undefined;
  };

  beforeEach(() => {
    stopped('run-1', 10, { where: FILTER });
    stopped('run-2', 11);
    stopped('run-3', 12, { object: 'Lead', templateId: 'tpl-2' });
  });

  it('is the one it names, of any template, or the one of its objects and its filter', () => {
    expect(idAsked({ ...asked, abandonRun: 'run-3' })).toBe('run-3');
    expect(idAsked({ ...asked, objects: ['contact'], where: ` ${FILTER} ` })).toBe('run-1');
    expect(idAsked({ ...asked, objects: ['Contact'] })).toBe('run-2');
  });

  it('is the only one of its template when it names none, and none of several', () => {
    expect(idAsked({ ...asked, templateId: 'tpl-2' })).toBe('run-3');
    const found = waiting.toGiveUp(asked);
    expect(found).toMatchObject({ several: [{ id: 'run-2' }, { id: 'run-1' }] });
    if ('given' in found) throw new Error('one was found');
    const ways = waitingWays('page', false);
    const said = { orgName: 'UAT', ways, of: waiting.said.bind(waiting) };
    expect(notGivenUp(found, {}, said)).toEqual({
      code: 'SEVERAL_MASKINGS_STOPPED',
      message:
        '2 maskings of this template stopped before their end on UAT: run run-2 (Contact, with ' +
        'GDPR, 5 record(s) left), run run-1 (Contact, held to a filter, with GDPR, 5 record(s) ' +
        'left). Say which one to give up: Abandon, beside it on this tab. Nothing was given up.',
    });
  });

  it('names among several the one another process still writes as going on, never as stopped', () => {
    const several = [{ id: 'run-2' }, { id: 'run-1', goesOn: 'run-1' }].map((one) => ({
      ...one,
      named: true,
      orgId: 'UAT',
      templateId: 'tpl-1',
      objects: ['Contact'],
    }));
    const said = {
      orgName: 'UAT',
      ways: waitingWays('page', false),
      of: waiting.said.bind(waiting),
    };
    expect(notGivenUp({ several }, {}, said).message).toBe(
      '2 maskings of this template stopped before their end, or still go on, on UAT: run run-2 ' +
        '(Contact, whose filter was not kept, with GDPR), run run-1 (Contact, whose filter was ' +
        'not kept, with GDPR, still going on). Say which one to give up: Abandon, beside it on ' +
        'this tab. Nothing was given up.',
    );
  });

  it('is none of another object or filter, and the refusal names those that wait', () => {
    const lead = { ...asked, objects: ['Lead'] };
    const found = waiting.toGiveUp(lead);
    if ('given' in found) throw new Error('one was found');
    const said = {
      orgName: 'UAT',
      ways: waitingWays('step', true),
      of: waiting.said.bind(waiting),
    };
    const { code, message } = notGivenUp(found, lead, said);
    expect(code).toBe('NOTHING_TO_ABANDON');
    expect(message).toContain(
      'No masking run of this template, with these objects and this filter, is open or stopped ' +
        'on UAT: there is nothing to give up. 3 other maskings of the org stopped before their end',
    );
    expect(message).toContain('--abandon <its id> gives it up.');
    expect(notGivenUp({ none: true, others: [] }, { abandonRun: 'run-9' }, said).message).toBe(
      'No masking run-9 is open or stopped on UAT: there is nothing to give up.',
    );
    expect(notGivenUp({ none: true, others: [] }, {}, said).message).toBe(
      'No masking run of this template is open or stopped on UAT: there is nothing to give up.',
    );
  });

  it('says of one that went when, and why: its snapshot gone, covered by a run, or given up', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-02T09:30:00.000Z') });
    try {
      const why = (id: string): string => {
        const found = waiting.toGiveUp({ ...asked, abandonRun: id });
        if ('given' in found) throw new Error('one was found');
        const ways = waitingWays('page', false);
        const of = waiting.said.bind(waiting);
        const refused = notGivenUp(
          { ...found, others: [] },
          { abandonRun: id },
          { orgName: 'UAT', ways, of },
        );
        expect(refused.code).toBe('NOTHING_TO_ABANDON');
        return refused.message;
      };
      // As a resume refused for its snapshot takes it off, and as whoever asks for it does.
      journals.forget('org-1', 'tpl-1', 'run-1');
      const gone =
        'was withdrawn on 2026-12-02T09:30:00.000Z: no resume could carry it on, as the snapshot ' +
        'it reads back is no longer kept. There is nothing to give up.';
      expect(why('run-1')).toBe(`Masking run run-1 ${gone}`);
      stopped('run-4', 13, { object: 'Lead' }, { snapshot: true });
      waiting.giveUp(waiting.named('org-1', 'run-4')!);
      expect(why('run-4')).toBe(`Masking run run-4 ${gone}`);

      waiting.beside('org-1', 'tpl-1').atEnd({
        id: 'run-9',
        whole: { rules: RULES, objects: ['Contact'] },
      });
      expect(why('run-2')).toBe(
        'Masking run run-2 was given up on 2026-12-02T09:30:00.000Z by a run that masked every ' +
          'record it had left, with the same rules. There is nothing to give up.',
      );
      waiting.giveUp(waiting.named('org-1', 'run-3')!);
      expect(why('run-3')).toBe(
        'Masking run run-3 was given up on 2026-12-02T09:30:00.000Z. There is nothing to give up.',
      );
      // Of another org, or an id typed wrong, nothing was ever kept.
      expect(waiting.withdrawn('org-2', 'run-3')).toBeUndefined();
      expect(why('run-33')).toBe(
        'No masking run-33 is open or stopped on UAT: there is nothing to give up.',
      );
      // Kept again, it is given up as any other.
      stopped('run-3', 14, { object: 'Lead', templateId: 'tpl-2' });
      expect(idAsked({ ...asked, abandonRun: 'run-3' })).toBe('run-3');
    } finally {
      vi.useRealTimers();
    }
  });

  it('finds the rules a masking was given: of the one named, or of the same objects and filter', () => {
    const rules = [{ fieldPattern: 'Contact.Title', ruleType: 'fake' as const, description: '' }];
    stopped('run-1', 10, { where: FILTER }, { rules });
    expect(waiting.rulesOf('org-1', 'tpl-1', { resumeFrom: 'run-1' })).toEqual(rules);
    expect(waiting.rulesOf('org-1', 'tpl-1', { objects: ['Contact'], where: FILTER })).toEqual(
      rules,
    );
    expect(waiting.rulesOf('org-1', 'tpl-1', { objects: ['Contact'] })).toBeUndefined();
  });
});

describe('what the end of a run says of the others', () => {
  const contacts = { rules: RULES, objects: ['Contact'] };

  it('ends those it masked every record of, says it, and leaves and names the rest', () => {
    stopped('run-1', 10, { where: FILTER });
    stopped('run-2', 11, { object: 'Lead' });
    const beside = waiting.beside('org-1', 'tpl-1');

    const others = beside.atEnd({ id: 'run-9', whole: contacts });

    expect(others.covered?.map((one) => one.id)).toEqual(['run-1']);
    expect(others.waiting?.map((one) => one.id)).toEqual(['run-2']);
    expect(ids()).toEqual(['run-2']);
    expect(othersAtEndSentence(others, waitingWays('page', false))).toBe(
      ' It masked every record run run-1 (Contact, held to a filter, with GDPR, 5 record(s) ' +
        'left) had left, with the same rules: that one is given up, with nothing left to resume. ' +
        'Another masking of the org stopped before its end and still waits: run run-2 (Lead, ' +
        'with GDPR, 5 record(s) left). Listed on this tab, with Resume and Abandon.',
    );
  });

  it('ends none for a run held to a filter, nor one that masked by other rules', () => {
    stopped('run-1', 10, { where: FILTER });
    const beside = waiting.beside('org-1', 'tpl-1');
    expect(beside.atEnd({ id: 'run-9' }).covered).toBeUndefined();
    const other = { ...contacts, rules: [{ ...RULES[0], ruleType: 'hash' as const }] };
    expect(beside.atEnd({ id: 'run-9', whole: other }).covered).toBeUndefined();
    expect(ids()).toEqual(['run-1']);
  });

  it('ends none that stopped since it began, that had field history to delete, or that is in slices', () => {
    const beside = waiting.beside('org-1', 'tpl-1');
    stopped('run-1', 10, { where: FILTER });
    expect(beside.atEnd({ id: 'run-9', whole: contacts })).toEqual({
      waiting: [expect.objectContaining({ id: 'run-1' })],
    });
    const history = {
      purge: true as const,
      pending: [{ objectApiName: 'Contact', ids: [idOf(3)] }],
    };
    stopped('run-1', 10, { where: FILTER }, { history });
    const again = waiting.beside('org-1', 'tpl-1');
    expect(
      again.atEnd({ id: 'run-9', whole: { ...contacts, purged: true } }).covered,
    ).toBeUndefined();
    setOpen('set-1');
    const inSlices = waiting.beside('org-1', 'tpl-1');
    const ended = inSlices.atEnd({ id: 'run-9', whole: contacts });
    expect(ended.covered).toBeUndefined();
    expect(ended.waiting?.map((one) => one.setId ?? one.id)).toEqual(['set-1', 'run-1']);
  });

  it('ends one asked to delete the field history of what it masks when it deleted it too, and no other', () => {
    // Stopped with the history of all it had masked deleted: nothing is pending,
    // and the records past its place have theirs whole.
    const history = { purge: true as const, pending: [] };
    stopped('run-1', 10, { where: FILTER }, { history });
    const beside = waiting.beside('org-1', 'tpl-1');

    const without = beside.atEnd({ id: 'run-9', whole: contacts });

    expect(without).toEqual({ waiting: [expect.objectContaining({ id: 'run-1' })] });
    expect(ids()).toEqual(['run-1']);
    const purged = beside.atEnd({ id: 'run-9', whole: { ...contacts, purged: true } });
    expect(purged).toEqual({ covered: [expect.objectContaining({ id: 'run-1' })] });
    expect(ids()).toEqual([]);
  });

  it('says nothing of its own run, nor of its set', () => {
    stopped('run-1', 10);
    expect(waiting.beside('org-1', 'tpl-1').atEnd({ id: 'run-1' })).toEqual({});
    expect(othersAtEndSentence({}, waitingWays('page', false))).toBe('');
  });
});

describe('the rows of an object a masking that waits holds to', () => {
  const people = [RULES[0]];
  /** Keep one asked for nothing but its template, over Contact and the person accounts. */
  const ofPeople = (rules = people): void =>
    checkpoints.save({
      id: 'run-1',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint: maskingFingerprint(rules, ['Contact', 'Account']),
      asked: askedOfMasking({}, ['Contact', 'Account']),
      savedAt: '2026-12-01T10:00:00.000Z',
      snapshot: false,
      objects: ['Contact', 'Account'].map((objectApiName) => ({
        objectApiName,
        done: false,
        refused: [],
      })),
    });
  const rowsOf = (object: string): { where?: string } | undefined =>
    waiting.rowsOf(waiting.keptOn('org-1')[0], object);

  it('are those of its filter, or the person accounts of Account planned for them', () => {
    stopped('run-1', 10, { where: FILTER });
    expect(rowsOf('Contact')).toEqual({ where: FILTER });
    config.clearAll();
    templates[0] = { ...templates[0], rules: people };
    ofPeople();
    expect(rowsOf('Contact')).toEqual({});
    expect(rowsOf('Account')).toEqual({ where: 'IsPersonAccount = true' });
  });

  it('are those its set of slices was cut from', () => {
    setOpen('set-1');
    expect(rowsOf('contact')).toEqual({ where: FILTER });
  });

  it('are not known of Account once its rules changed or went, nor of one whose filter nothing says', () => {
    ofPeople();
    expect(rowsOf('Account')).toBeUndefined();
    expect(rowsOf('Contact')).toEqual({});
    templates = [];
    expect(rowsOf('Account')).toBeUndefined();
    stopped('run-2', 11, { where: FILTER, object: 'Account' });
    expect(rowsOf('Account')).toEqual({ where: FILTER });
  });
});

describe('several, in words', () => {
  it('says of one that masked every record the history and the posts it has still to delete', () => {
    const history = {
      purge: true as const,
      pending: [{ objectApiName: 'Contact', ids: [idOf(3), idOf(4)] }],
    };
    stopped('run-1', 10, {}, { history, left: 0 });
    const [said] = waiting.saidOn('org-1');
    expect(said).toMatchObject({ left: 0, historyOf: 2 });
    expect(maskingsInWords(said ? [said] : [])).toBe(
      'run run-1 (Contact, with GDPR, 0 record(s) left, the field history and the feed of 2 it ' +
        'masked to delete)',
    );
    stopped('run-1', 10);
    expect(waiting.saidOn('org-1')[0]).not.toHaveProperty('historyOf');
  });

  it('names three and counts the rest', () => {
    for (const [n, where] of ['a', 'b', 'c', 'd'].entries()) {
      stopped(`run-${n}`, 10 + n, { where: `LastName = '${where}'` });
    }
    expect(maskingsInWords(waiting.saidOn('org-1'))).toMatch(
      /run run-3 .*run run-1 .*, and 1 more$/,
    );
  });

  it('says apart those that stopped and those that ended with something left', () => {
    const objects = [{ objectApiName: 'Lead', done: true, refused: [idOf(1)] }];
    stopped('run-1', 10);
    stopped('run-2', 11, { object: 'Lead' }, { objects });
    const said = waiting.saidOn('org-1');
    expect(othersWaitSentence(said, waitingWays('page', false))).toBe(
      ' Another masking of the org stopped before its end and still waits: run run-1 (Contact, ' +
        'with GDPR, 5 record(s) left). Another masking of the org ended with something left and ' +
        'still waits: run run-2 (Lead, with GDPR, 5 record(s) left). Listed on this tab, with ' +
        'Resume and Abandon.',
    );
    const of = waiting.said.bind(waiting);
    const asked = { orgName: 'UAT', ways: waitingWays('page', false), of };
    expect(notGivenUp({ several: waiting.keptOn('org-1') }, {}, asked).message).toContain(
      '2 maskings of this template stopped before their end, or ended with something left, on UAT:',
    );
  });

  it('leaves the list to a line that prints it, and says where it is elsewhere', () => {
    stopped('run-1', 10);
    const said = waiting.saidOn('org-1');
    expect(othersWaitSentence(said, waitingWays(undefined, true))).toBe('');
    expect(othersWaitSentence(said, waitingWays('step', true))).toContain(
      'sandforge dataops anonymize --org <alias> --abandon <its id> gives it up.',
    );
    expect(othersWaitSentence(said, waitingWays('step', false))).toContain(
      'Listed on the Masking tab of DataOps, with Resume and Abandon.',
    );
  });
});

describe('the records a masking left, counted in the org', () => {
  const place: Pick<MaskingCheckpoint, 'objects'> = {
    objects: [
      { objectApiName: 'Contact', done: true, refused: [idOf(1), idOf(2)] },
      {
        objectApiName: 'Lead',
        done: false,
        afterId: idOf(5),
        refused: [],
        unconfirmed: [{ id: idOf(4), fields: ['Email'], digest: 'a'.repeat(64) }],
      },
    ],
  };

  it('are those past where it stopped, those refused and those of its last call', async () => {
    const countPast = vi.fn(async () => 7);
    expect(await countedLeft(place as MaskingCheckpoint, countPast)).toBe(10);
    expect(countPast).toHaveBeenCalledExactlyOnceWith('Lead', idOf(5));
  });

  it('are not known when the org will not count them', async () => {
    expect(await countedLeft(place as MaskingCheckpoint, async () => null)).toBe(undefined);
  });
});
