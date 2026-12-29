import { describe, expect, it } from 'vitest';
import { appliedFrom, CHANGED_IN_FILE, changedWhys, modeMovedWhy } from './envChangedWhy.js';
import { readEnvFile, type EnvFileResource } from './envFile.js';
import type { EnvSourceRead } from './kinds/forge.js';
import { canonicalJson, sha256 } from './kinds/common.js';
import type { EnvReplayCheckpointRead } from './kinds/replay.js';
import { seedWritten } from './kinds/seed.js';

/*
 * Why a resource applied before runs again, where its fingerprint alone says
 * it: the file changed, or what the file names outside it did.
 */

const ORG = '00D000000000008AAA';
const OLDER = { checkpointId: 'ck-20261114-174750-5e38', organizationId: ORG };
const NEWER = {
  checkpointId: 'ck-20261117-091400-b2c3',
  organizationId: ORG,
  takenAt: '2026-11-17T09:14:00.000Z',
};

/** A resource of a file, as a plan resolves it with what it read outside the file. */
function resourceOf(
  resource: Record<string, unknown>,
  read: { checkpoint?: EnvReplayCheckpointRead; source?: EnvSourceRead } = {},
): EnvFileResource {
  const file = readEnvFile(
    { version: 1, name: 'qa', orgs: { uat: { alias: 'UAT' } }, resources: { data: resource } },
    '/nowhere/project',
    {},
    {
      ...(read.checkpoint !== undefined ? { checkpoints: { data: read.checkpoint } } : {}),
      ...(read.source !== undefined ? { sources: { data: read.source } } : {}),
    },
  );
  if ('refusals' in file) throw new Error(JSON.stringify(file.refusals));
  const [one] = file.resolved.resources;
  if (one === undefined) throw new Error('no resource');
  return one;
}

const runOf = (resource: EnvFileResource) => {
  if (resource.kind !== 'seed') throw new Error('a seed resource');
  return resource.run;
};
const byName = (over: Record<string, unknown> = {}) => ({
  kind: 'replay',
  checkpoint: { name: 'nightly' },
  from: 'uat',
  ...over,
});
/** What a plan reads of a checkpoint this machine no longer keeps. */
const NOT_KEPT = {
  code: 'REPLAY_CHECKPOINT_NOT_FOUND',
  refusal: "no checkpoint of UAT named 'nightly' is kept on this machine",
};
/** A replay of `resource`, its checkpoint read as `checkpoint` says. */
const replay = (resource: Record<string, unknown>, checkpoint: EnvReplayCheckpointRead) =>
  resourceOf(resource, { checkpoint });
/** A clone from the uat role, its source read as `source` says, or not read at all. */
const clone = (over: Record<string, unknown>, source?: EnvSourceRead) =>
  resourceOf(
    { kind: 'forge', source: 'uat', depth: 'direct', ...over },
    source !== undefined ? { source } : {},
  );
const ONE_RECORD = { record: { id: '001000000000001AAA' } };
const UNREACHED = { refusal: 'the uat org (UAT) could not be reached: ENOTFOUND' };
const newerWhy =
  `the checkpoint it names is no longer the one it was applied from: ${NEWER.checkpointId}, ` +
  `taken ${NEWER.takenAt}, in place of ${OLDER.checkpointId}`;

describe('why a resource applied before would write something else', () => {
  it('is nothing for one applied from the same fingerprint', () => {
    const now = replay(byName(), OLDER);
    expect(changedWhys(now, now.fingerprint, {}, OLDER)).toEqual([]);
  });

  it('is the newer checkpoint a name resolves to, beside a change in the file when there is one', () => {
    const applied = replay(byName(), OLDER).fingerprint;

    expect(changedWhys(replay(byName(), NEWER), applied, {}, OLDER)).toEqual([newerWhy]);
    expect(changedWhys(replay(byName({ mask: true }), NEWER), applied, {}, OLDER)).toEqual([
      CHANGED_IN_FILE,
      newerWhy,
    ]);
  });

  it('is the file for a checkpoint it names by its id, and for a replay whose run does not say what it replayed', () => {
    const applied = replay(byName(), OLDER).fingerprint;
    const byId = replay({ kind: 'replay', checkpoint: { id: NEWER.checkpointId } }, NEWER);

    expect(changedWhys(byId, applied, {}, OLDER)).toEqual([CHANGED_IN_FILE]);
    expect(changedWhys(replay(byName(), NEWER), applied, {})).toEqual([CHANGED_IN_FILE]);
  });

  it('is nothing for a replay whose checkpoint is not kept any more, and the file where the file gives another choice or another id', () => {
    const applied = replay(byName(), OLDER).fingerprint;
    const byId = (id: string) => replay({ kind: 'replay', checkpoint: { id } }, NOT_KEPT);

    expect(changedWhys(replay(byName(), NOT_KEPT), applied, {}, OLDER)).toEqual([]);
    expect(changedWhys(byId(OLDER.checkpointId), applied, {}, OLDER)).toEqual([]);
    expect(changedWhys(byId(NEWER.checkpointId), applied, {}, OLDER)).toEqual([CHANGED_IN_FILE]);
    expect(changedWhys(replay(byName({ mask: true }), NOT_KEPT), applied, {}, OLDER)).toEqual([
      CHANGED_IN_FILE,
    ]);
    // Its run does not say what it replayed: nothing to compare with.
    expect(changedWhys(replay(byName(), NOT_KEPT), applied, {})).toEqual([]);
  });

  it('is the file, or what a clone reads outside it: what its query chooses, or the org its role reaches', () => {
    const applied = 'a'.repeat(64);
    const read = { organizationId: ORG };
    const query = { records: { object: 'Account', where: 'Id != null', limit: 5 } };

    expect(changedWhys(clone(query, read), applied, {})).toEqual([
      'what it clones changed since it was applied: in the file, or in what its query chooses ' +
        'in the uat org',
    ]);
    expect(changedWhys(clone(ONE_RECORD, read), applied, {})).toEqual([
      'what it clones changed since it was applied: in the file, or in the org its uat role ' +
        'reaches',
    ]);
  });

  it('is, for a seed that gives an object twice, that only its last entry was written, and its file for any other', () => {
    const accounts = (count: number, ...more: number[]) =>
      resourceOf({
        kind: 'seed',
        objects: [count, ...more].map((each) => ({
          object: 'Account',
          count: each,
          fields: [
            { fieldApiName: 'Name', ruleType: 'faker', config: { fakerMethod: 'company.name' } },
          ],
        })),
      });
    const twice = accounts(20, 10);
    // As the release that wrote the last entry alone kept it: with no word of the entries.
    const { everyEntry, ...before } = seedWritten(runOf(twice));
    const applied = sha256(canonicalJson({ ...before, dependsOn: {} }));

    expect(everyEntry).toBe(true);
    expect(changedWhys(twice, applied, {})).toEqual([
      'only the last entry of Account was written when it was applied: each is written now',
    ]);
    expect(changedWhys(accounts(20, 5), applied, {})).toEqual([CHANGED_IN_FILE]);
    expect(seedWritten(runOf(accounts(20)))).not.toHaveProperty('everyEntry');
    expect(changedWhys(accounts(20), accounts(10).fingerprint, {})).toEqual([CHANGED_IN_FILE]);
  });

  it('is nothing for a clone whose source the plan did not read', () => {
    const applied = clone(ONE_RECORD, { organizationId: ORG }).fingerprint;

    for (const read of [undefined, UNREACHED]) {
      expect(changedWhys(clone(ONE_RECORD, read), applied, {})).toEqual([]);
    }
  });
});

describe('what a resource kept was applied from', () => {
  it('is the same file, once what it names outside it was read', () => {
    expect(appliedFrom(replay(byName(), OLDER), OLDER)).toBe('applied from the same file');
    expect(appliedFrom(clone(ONE_RECORD, { organizationId: ORG }))).toBe(
      'applied from the same file',
    );
  });

  it('is the checkpoint its last run replayed when the one it names could not be read, not known when that run does not say', () => {
    const gone = replay(byName(), NOT_KEPT);

    expect(appliedFrom(gone, OLDER)).toBe(`applied from the checkpoint ${OLDER.checkpointId}`);
    expect(appliedFrom(gone)).toBe(
      'applied before; whether what it replays changed since is not known until its checkpoint ' +
        'can be read',
    );
  });

  it('is not known for a clone whose source could not be read', () => {
    expect(appliedFrom(clone(ONE_RECORD, UNREACHED))).toBe(
      'applied before; whether what it clones changed since is not known until its source can ' +
        'be read',
    );
  });
});

describe('the mode its last run went in', () => {
  it('is said once it is no longer the one asked, to the mode everything or from it, and never between the two others', () => {
    const everything = { everything: true };
    // The last run alone: the first went in the mode it goes in now.
    const ran = (last: 'none' | 'standard' | 'everything') =>
      new Map([
        [1, 'none'],
        [2, last],
      ] as const);

    expect(modeMovedWhy(replay(byName(), NEWER), ran('everything'))).toBe(
      'it was applied in the mode everything, which nothing asks of it now: set ' +
        'SANDFORGE_ANONYMIZATION=everything again, or give it mask: { everything: true }, to ' +
        'keep it so',
    );
    expect(modeMovedWhy(replay(byName({ mask: everything }), NEWER), ran('standard'))).toBe(
      'it was applied in the mode standard, and goes in the mode everything now, as its mask: ' +
        '{ everything: true } asks',
    );
    expect(modeMovedWhy(replay(byName({ mask: true }), NEWER), ran('none'))).toBeUndefined();
    expect(
      modeMovedWhy(replay(byName({ mask: everything }), NEWER), ran('everything')),
    ).toBeUndefined();
    // No run says it, or a kind that has none.
    expect(modeMovedWhy(clone({ ...ONE_RECORD, anonymize: everything }), undefined)).toBe(
      undefined,
    );
    expect(
      modeMovedWhy(
        resourceOf({
          kind: 'seed',
          objects: [
            {
              object: 'Account',
              count: 1,
              fields: [
                { fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'SFENV' } },
              ],
            },
          ],
        }),
        ran('everything'),
      ),
    ).toBeUndefined();
  });
});
