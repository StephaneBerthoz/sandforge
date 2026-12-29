import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { ProductionGuard } from '../../../core/precheck/ProductionGuard.js';
import { EmailTarget } from '../../../test/emailTarget.js';
import { TARGET_ORG_ID, fabricateCheckpoint, idOf } from '../../../test/replayOrgs.js';
import { TYPED, tasksHeld, tiedEmail } from '../../../test/tiedEmail.js';
import { FrozenDatasetLoader } from '../../frozendataset/FrozenDatasetLoader.js';
import { SasPathGuard } from '../../frozendataset/SasPathGuard.js';
import { TargetRecordTypeIdResolver } from '../../frozendataset/TargetRecordTypeIdResolver.js';
import type { FrozenDmlWriter, TargetOrgAccess } from '../../frozendataset/loadTypes.js';
import { openCheckpointStore } from '../OrgCheckpointStore.js';
import { convertCheckpoint } from './checkpointToDataset.js';
import { readReplayAnnex } from './replayAnnex.js';
import { ReplayStore } from './replayStore.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A checkpoint that holds an email tied to its contacts, replayed into an org
 * that writes the tasks of the email itself: a replay loads as a Frozen load
 * does, whose own tests say the rest.
 */

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const LOOKUPS: Readonly<Record<string, string[]>> = {
  EmailMessageId: ['EmailMessage'],
  RelationId: ['Contact', 'Lead', 'User'],
  ParentId: ['Case'],
  ActivityId: ['Task'],
  WhoId: ['Contact', 'Lead'],
  WhatId: ['Case'],
};

it('has the task of each contact once in the other org, with what was typed on it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-replay-emails-'));
  dirs.push(dir);
  const opened = openCheckpointStore({ root: join(dir, 'store'), locksDir: join(dir, 'locks') });
  if (!('store' in opened)) throw new Error(opened.refusal.reason);
  const source = tiedEmail();
  const fieldsOf = (objectApiName: string): string[] => [
    ...new Set((source[objectApiName] ?? []).flatMap((row) => Object.keys(row))),
  ];
  const { checkpoint, folder } = await fabricateCheckpoint(opened.store, {
    org: { tier: 'scratch', dataStorageMaxMB: 200 },
    objects: Object.entries(source).map(([objectApiName, rows]) => ({
      objectApiName,
      rows: rows.map((row) => ({ ...row, Id: String(row['Id']) })),
      fields: fieldsOf(objectApiName),
    })),
    annex: { recordTypes: [], users: [], queues: [] },
  });

  const target = new EmailTarget();
  const access: TargetOrgAccess = {
    query: async (_orgId, soql) =>
      /FROM Organization\b/.test(soql) ? [{ Id: TARGET_ORG_ID }] : target.query(soql),
    count: async () => 0,
    describe: async (_orgId, name) => ({
      name,
      createable: true,
      fields: fieldsOf(name).map((field) => ({
        name: field,
        type: field === 'Id' ? 'id' : field in LOOKUPS ? 'reference' : 'string',
        createable: field !== 'Id',
        updateable: !['Id', 'TaskSubtype', 'ActivityId'].includes(field),
        nillable: true,
        defaultedOnCreate: false,
        ...(field in LOOKUPS ? { referenceTo: LOOKUPS[field] } : {}),
      })),
    }),
    picklistValues: async () => [],
    userId: async () => idOf('005', 990),
  };
  const writer: FrozenDmlWriter = {
    insert: async (_orgId, name, records) => target.insert(name, records),
    update: async (_orgId, name, records) => target.update(name, records),
    delete: async (_orgId, _name, ids) => ids.map((id) => ({ success: true, id, errors: [] })),
  };
  const converted = await convertCheckpoint({
    folder,
    checkpoint,
    annex: await readReplayAnnex(folder),
    choices: {
      owners: 'same',
      customSettings: false,
      mask: false,
      contactPoints: 'kept',
      objects: [],
      excluded: [],
      link: [],
    },
    access,
    orgId: 'target',
    organizationId: TARGET_ORG_ID,
    runningUserId: idOf('005', 990),
    tier: 'scratch',
    targetName: 'TARGET',
    salt: 'emails',
  });
  if (!('conversion' in converted)) throw new Error(converted.refusal.message);
  const replays = new ReplayStore({ root: join(dir, 'replays') });
  const replayFolder = replays.folderOf(checkpoint.org.organizationId, checkpoint.checkpointId);
  const loader = new FrozenDatasetLoader({
    orgAccess: access,
    writer,
    guard: new ProductionGuard(),
    mockDetector: { areCalloutsMocked: async () => true },
    recordTypeResolver: new TargetRecordTypeIdResolver(access),
    mappingStore: replays.mappingStoreOf(replayFolder, TARGET_ORG_ID, {
      organizationId: TARGET_ORG_ID,
    }),
    sasGuard: new SasPathGuard(),
  });

  const report = await loader.load({
    orgId: 'target',
    orgTier: 'scratch',
    dataset: converted.conversion.dataset,
    sasDir: replayFolder.dir,
  });

  expect(target.tied()).toHaveLength(2);
  expect(target.deleted).toEqual([]);
  expect(tasksHeld(target)).toEqual([
    `Kim: ${TYPED.Status}, ${TYPED.Description}`,
    'Lee: Completed, To: kim@example.com\nCC: lee@example.com',
  ]);
  expect(report.status).toBe('completed');
});
