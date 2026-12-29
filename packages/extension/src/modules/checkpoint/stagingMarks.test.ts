import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openCheckpointStore, organizationKey } from './OrgCheckpointStore.js';
import { STAGING_FILE, keepStagingMark, markedStaging, orgMarkedStaging } from './stagingMarks.js';

const ORG_ID = '00D000000000001AAA';
const TAKEN = '2026-10-22T14:05:12.731Z';
const BEFORE = new Date('2026-10-20T09:00:00.000Z');
const AFTER = new Date('2026-10-23T09:00:00.000Z');

let root: string;
/** The org's folder in the store at `root`. */
const folder = (): string => join(root, organizationKey(ORG_ID));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sandforge-staging-'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Whether the org of a checkpoint is marked, as the store at `root` and the checkpoint say. */
const marked = (staging: boolean | undefined, store = root): Promise<boolean> =>
  markedStaging(
    { takenAt: TAKEN, org: { organizationId: ORG_ID, ...(staging ? { staging } : {}) } },
    store,
    [root],
  );

describe('keepStagingMark and markedStaging', () => {
  it('keeps a mark beside the org’s checkpoints, which a rewind to one of another store reads too', async () => {
    await expect(marked(undefined)).resolves.toBe(false);
    await keepStagingMark(ORG_ID, true, { root, now: AFTER });

    await expect(marked(undefined)).resolves.toBe(true);
    await expect(marked(undefined, join(root, 'env', 'checkpoints'))).resolves.toBe(true);
    const file = join(folder(), STAGING_FILE);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      staging: true,
      at: AFTER.toISOString(),
    });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('believes the later of the two: the mark the checkpoint was taken under, or what the editor kept since', async () => {
    // Taken marked, on this machine or another: nothing kept says otherwise.
    await expect(marked(true)).resolves.toBe(true);
    // Unmarked, and never kept: nothing to say it by.
    await keepStagingMark(ORG_ID, false, { root, now: AFTER });
    expect(readdirSync(root)).toEqual([]);

    await keepStagingMark(ORG_ID, true, { root, now: BEFORE });
    await keepStagingMark(ORG_ID, false, { root, now: AFTER });
    await expect(marked(true)).resolves.toBe(false);
    await expect(marked(undefined)).resolves.toBe(false);
  });

  it('takes a mark taken off before the checkpoint was taken marked for an older word', async () => {
    await keepStagingMark(ORG_ID, true, { root, now: new Date('2026-10-01T09:00:00.000Z') });
    await keepStagingMark(ORG_ID, false, { root, now: BEFORE });

    await expect(marked(true)).resolves.toBe(true);
  });

  it('leaves a mark kept as it is with its date, and leaves nothing half-written', async () => {
    await keepStagingMark(ORG_ID, true, { root, now: BEFORE });
    await keepStagingMark(ORG_ID, true, { root, now: AFTER });

    expect(readdirSync(folder())).toEqual([STAGING_FILE]);
    expect(JSON.parse(readFileSync(join(folder(), STAGING_FILE), 'utf8'))).toMatchObject({
      at: BEFORE.toISOString(),
    });
  });

  it('takes for marked a sandbox whose file is there and does not read, until the editor says it again', async () => {
    await keepStagingMark(ORG_ID, true, { root, now: BEFORE });
    const file = join(folder(), STAGING_FILE);
    const unread = [
      () => writeFileSync(file, '{"staging":'),
      () => writeFileSync(file, '{"staging":false}'),
      () => {
        rmSync(file);
        mkdirSync(file);
      },
    ];

    for (const breakIt of unread) {
      breakIt();
      await expect(marked(undefined)).resolves.toBe(true);
      await expect(orgMarkedStaging(ORG_ID, undefined, [root])).resolves.toBe(true);
    }
    rmSync(file, { recursive: true });
    await expect(marked(undefined)).resolves.toBe(false);

    for (const staging of [true, false]) {
      writeFileSync(file, '');
      await keepStagingMark(ORG_ID, staging, { root, now: AFTER });
      await expect(marked(undefined)).resolves.toBe(staging);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
        staging,
        at: AFTER.toISOString(),
      });
    }
  });

  it('is no checkpoint to the store, whose list stays whole', async () => {
    await keepStagingMark(ORG_ID, true, { root, now: AFTER });
    const opened = openCheckpointStore({ root, locksDir: join(root, 'locks') });
    if ('refusal' in opened) throw new Error('no store');

    await expect(opened.store.list({ organizationId: ORG_ID })).resolves.toEqual([]);
  });
});

describe('orgMarkedStaging', () => {
  it('knows a marked sandbox by its Organization Id alone, in a store of the command or a shared one', async () => {
    const own = join(root, 'own');
    await expect(orgMarkedStaging(ORG_ID, own, [root])).resolves.toBe(false);

    await keepStagingMark(ORG_ID, true, { root, now: BEFORE });
    await expect(orgMarkedStaging(ORG_ID, undefined, [root])).resolves.toBe(true);
    await expect(orgMarkedStaging(ORG_ID, own, [root])).resolves.toBe(true);
    // Another org of the same machine is not it.
    await expect(orgMarkedStaging('00D000000000002AAA', undefined, [root])).resolves.toBe(false);
  });

  it('believes the later word of two stores, and takes what is no Organization Id for no mark', async () => {
    const own = join(root, 'own');
    await keepStagingMark(ORG_ID, true, { root, now: BEFORE });
    await keepStagingMark(ORG_ID, true, { root: own, now: BEFORE });
    await keepStagingMark(ORG_ID, false, { root: own, now: AFTER });

    await expect(orgMarkedStaging(ORG_ID, own, [root])).resolves.toBe(false);
    await expect(orgMarkedStaging(ORG_ID, undefined, [root])).resolves.toBe(true);
    await expect(orgMarkedStaging('DEV', undefined, [root])).resolves.toBe(false);
  });
});
