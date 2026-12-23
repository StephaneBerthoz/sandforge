import { describe, expect, it } from 'vitest';
import { CHANGED_IN_FILE, changedWhys } from './envChangedWhy.js';
import { readEnvFile, type EnvFileResource } from './envFile.js';
import type { EnvReplayCheckpointRead } from './kinds/replay.js';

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

/** A resource of a file, as a plan resolves it. */
function resourceOf(
  resource: Record<string, unknown>,
  checkpoint?: EnvReplayCheckpointRead,
): EnvFileResource {
  const read = readEnvFile(
    { version: 1, name: 'qa', orgs: { uat: { alias: 'UAT' } }, resources: { data: resource } },
    '/nowhere/project',
    {},
    checkpoint !== undefined ? { checkpoints: { data: checkpoint } } : {},
  );
  if ('refusals' in read) throw new Error(JSON.stringify(read.refusals));
  const [one] = read.resolved.resources;
  if (one === undefined) throw new Error('no resource');
  return one;
}

const byName = (over: Record<string, unknown> = {}) => ({
  kind: 'replay',
  checkpoint: { name: 'nightly' },
  from: 'uat',
  ...over,
});
const newerWhy =
  `the checkpoint it names is no longer the one it was applied from: ${NEWER.checkpointId}, ` +
  `taken ${NEWER.takenAt}, in place of ${OLDER.checkpointId}`;

describe('why a resource applied before would write something else', () => {
  it('is nothing for one applied from the same fingerprint', () => {
    const now = resourceOf(byName(), OLDER);
    expect(changedWhys(now, now.fingerprint, {}, OLDER)).toEqual([]);
  });

  it('is the newer checkpoint a name resolves to, beside a change in the file when there is one', () => {
    const applied = resourceOf(byName(), OLDER).fingerprint;

    expect(changedWhys(resourceOf(byName(), NEWER), applied, {}, OLDER)).toEqual([newerWhy]);
    expect(changedWhys(resourceOf(byName({ mask: true }), NEWER), applied, {}, OLDER)).toEqual([
      CHANGED_IN_FILE,
      newerWhy,
    ]);
  });

  it('is the file for a checkpoint it names by its id, and for a replay whose run does not say what it replayed', () => {
    const applied = resourceOf(byName(), OLDER).fingerprint;
    const byId = resourceOf({ kind: 'replay', checkpoint: { id: NEWER.checkpointId } }, NEWER);

    expect(changedWhys(byId, applied, {}, OLDER)).toEqual([CHANGED_IN_FILE]);
    expect(changedWhys(resourceOf(byName(), NEWER), applied, {})).toEqual([CHANGED_IN_FILE]);
  });

  it('is the file or what its query chooses for a clone of the records of a query, and the file for one of a record by its id', () => {
    const clone = (over: Record<string, unknown>) =>
      resourceOf({ kind: 'forge', source: 'uat', depth: 'direct', ...over });
    const applied = 'a'.repeat(64);

    expect(
      changedWhys(
        clone({ records: { object: 'Account', where: 'Id != null', limit: 5 } }),
        applied,
        {},
      ),
    ).toEqual([
      'what it clones changed since it was applied: in the file, or in what its query chooses ' +
        'in the uat org',
    ]);
    expect(changedWhys(clone({ record: { id: '001000000000001AAA' } }), applied, {})).toEqual([
      CHANGED_IN_FILE,
    ]);
  });
});
