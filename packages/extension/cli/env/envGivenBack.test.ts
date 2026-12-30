import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { givenBackOfRewind } from '../../src/modules/checkpoint/givenBack.js';
import { OrgCheckpointStore } from '../../src/modules/checkpoint/OrgCheckpointStore.js';
import { envCheckpointStoreOf } from './envCheckpoints.js';
import {
  forgetWhatResetsGaveBack,
  keepWhatResetGaveBack,
  withWhatResetsGaveBack,
} from './envGivenBack.js';
import { openEnvStore, type EnvStore } from './envState.js';

const ORG_ID = '00D000000000009CAA';
const CHECKPOINT = 'ck-20261022-090000-a1b2';
const REWIND = 'rw-20261022-100000-c3d4';
const AGAIN = 'rw-20261022-110000-e5f6';
const WHERE = { organizationId: ORG_ID, env: 'pool' };
const STATE = { env: 'pool', org: { organizationId: ORG_ID } } as Parameters<
  typeof keepWhatResetGaveBack
>[1];

let dir: string;
let journalDir: string;
let locksDir: string;
let store: EnvStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-given-back-'));
  mkdirSync(join(dir, 'project', '.git'), { recursive: true });
  journalDir = join(dir, 'journal');
  locksDir = join(dir, 'locks');
  const opened = openEnvStore({ journalDir, fileFolder: join(dir, 'project') });
  if ('refusal' in opened) throw new Error(opened.refusal);
  store = opened.store;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The line of an account a rewind gave back. */
const line = (n: number, was: string, now: string): string =>
  `${JSON.stringify({ id: `00100000000000${n}AAA`, was, now })}\n`;

/** What the rewind `rewindId` left beside its journal. */
function rewindLeft(rewindId: string, content: string): void {
  const folder = new OrgCheckpointStore({
    root: envCheckpointStoreOf(journalDir),
    locksDir,
  }).folderOf(ORG_ID, CHECKPOINT);
  const file = givenBackOfRewind(folder, rewindId);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** The Ids of the state's list, each with its first and last date. */
const kept = (): string[][] =>
  readFileSync(store.fileOf(ORG_ID, 'pool', 'given-back.ndjson'), 'utf8')
    .split('\n')
    .filter((text) => text !== '')
    .map((text) => JSON.parse(text) as Record<string, string>)
    .map(({ id = '', was = '', now = '' }) => [
      id.slice(0, 15),
      was.slice(11, 13),
      now.slice(11, 13),
    ])
    .sort();

describe('what the resets of an environment gave back, kept with its state', () => {
  const deps = () => ({ store, journalDir, locksDir });

  it('is kept from the reset’s own list, one reset adding to the one before it, and handed to the removals', async () => {
    expect(withWhatResetsGaveBack(store, WHERE)).toEqual({});
    rewindLeft(
      REWIND,
      line(1, '2026-10-22T09:00:00.000Z', '2026-10-22T10:00:00.000Z') +
        line(2, '2026-10-22T09:00:00.000Z', '2026-10-22T10:00:00.000Z'),
    );
    rewindLeft(AGAIN, line(2, '2026-10-22T09:00:00.000Z', '2026-10-22T11:00:00.000Z'));

    await keepWhatResetGaveBack(deps(), STATE, CHECKPOINT, { rewindId: REWIND });
    await keepWhatResetGaveBack(deps(), STATE, CHECKPOINT, { rewindId: AGAIN });

    expect(kept()).toEqual([
      ['001000000000001', '09', '10'],
      ['001000000000002', '09', '11'],
    ]);
    expect(withWhatResetsGaveBack(store, WHERE)).toEqual({
      givenBack: store.fileOf(ORG_ID, 'pool', 'given-back.ndjson'),
    });
  });

  it('stays as it was after a reset that left no list, stopped or with nothing to write, or whose answer names no rewind', async () => {
    await keepWhatResetGaveBack(deps(), STATE, CHECKPOINT, { rewindId: REWIND });
    await keepWhatResetGaveBack(deps(), STATE, CHECKPOINT, undefined);

    expect(withWhatResetsGaveBack(store, WHERE)).toEqual({});
  });

  it('is written anew in place of one that does not read, which is kept beside it', async () => {
    rewindLeft(REWIND, line(1, '2026-10-22T09:00:00.000Z', '2026-10-22T10:00:00.000Z'));
    const file = await store.prepareFile(ORG_ID, 'pool', 'given-back.ndjson');
    writeFileSync(file, 'not a list');

    await keepWhatResetGaveBack(deps(), STATE, CHECKPOINT, { rewindId: REWIND });

    expect(kept()).toEqual([['001000000000001', '09', '10']]);
    const aside = readdirSync(dirname(file)).filter((name) =>
      name.startsWith('given-back.ndjson.unread-'),
    );
    expect(aside.map((name) => readFileSync(join(dirname(file), name), 'utf8'))).toEqual([
      'not a list',
    ]);
  });

  it('goes once the environment is taken back, and asked to go when there is none says nothing', async () => {
    rewindLeft(REWIND, line(1, '2026-10-22T09:00:00.000Z', '2026-10-22T10:00:00.000Z'));
    await keepWhatResetGaveBack(deps(), STATE, CHECKPOINT, { rewindId: REWIND });

    await forgetWhatResetsGaveBack(store, WHERE);
    await forgetWhatResetsGaveBack(store, WHERE);

    expect(existsSync(store.fileOf(ORG_ID, 'pool', 'given-back.ndjson'))).toBe(false);
    expect(withWhatResetsGaveBack(store, WHERE)).toEqual({});
  });
});
