/**
 * A clone that anonymizes, played whole between two orgs in memory, of a
 * record whose clone meets an object only as it reads its records: the org is
 * asked then how it classifies the object's fields.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { endOfAThrow, main } from './sandforge-clone.js';
import { loadOrg, makeConn } from './sfSession.js';
import { targetConn, type TargetCreate } from './testing/cloneRootsWorld.js';
import { endingAs, ranToItsExit } from './testing/refusalContract.js';
import {
  CONTACT_OF_THE_REGION,
  DENIED,
  REGION_DESCRIBES,
  STEWARD,
  regionConn,
} from './testing/regionWorld.js';

let root: string;
let creates: TargetCreate[];
let asked: string[][];

/** Both orgs, the source saying of the region what `ofTheRegion` is. */
const between = (ofTheRegion: 'personal' | 'refused'): void => {
  const source = regionConn(ofTheRegion);
  const target = targetConn(undefined, { describes: REGION_DESCRIBES });
  ({ creates } = target);
  ({ asked } = source);
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias.toLowerCase()}@example.invalid`,
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
  vi.mocked(makeConn).mockImplementation((org) =>
    org.alias === 'SRC' ? source.conn : target.conn,
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(join(tmpdir(), 'sandforge-objects-met-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(root, 'journal'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const clone = (...more: string[]) =>
  ranToItsExit(() =>
    endingAs(
      main,
      endOfAThrow,
    )([
      'node',
      'sandforge-clone.ts',
      '--record',
      CONTACT_OF_THE_REGION,
      '--source',
      'SRC',
      '--target',
      'TGT',
      '--depth',
      'direct',
      ...more,
    ]),
  );
const regions = (): Array<Record<string, unknown>> =>
  creates.filter(({ name }) => name === 'Region__c').flatMap(({ rows }) => rows);

describe('a clone that meets an object only as it reads its records', () => {
  it('anonymizes the field of it the org alone classifies as personal, and says which', async () => {
    between('personal');
    const run = await clone('--anonymize');
    expect(run.stderr).toBe('');
    expect(run.code).toBe(0);
    expect(asked.at(-1)).toEqual(['Region__c']);
    expect(run.stdout).toContain('met as the records were read, and asked about then: Region__c');
    expect(run.stdout).toContain('Region__c.Origin_Note__c: GDPR');
    expect(regions()).toEqual([expect.objectContaining({ Name: 'North' })]);
    expect(JSON.stringify(creates)).not.toContain(STEWARD);
  });

  it('writes nothing while the org does not say it, exit 2, and goes once it is accepted by name', async () => {
    between('refused');
    const run = await clone('--anonymize', '--json');
    expect(run.code).toBe(2);
    const { refused } = JSON.parse(run.stdout) as { refused: { code: string; message: string } };
    expect(refused.code).toBe('CLASSIFICATION_UNREAD');
    expect(refused.message).toContain(DENIED);
    expect(refused.message).toMatch(
      /--accept-unread-classification Region__c\b.* Nothing was written\.$/,
    );
    expect(creates).toEqual([]);

    const accepted = await clone('--anonymize', '--accept-unread-classification', 'Region__c');
    expect(accepted.code).toBe(0);
    expect(regions()).toEqual([expect.objectContaining({ Origin_Note__c: STEWARD })]);
  });

  it('says so in a dry run, exit 1', async () => {
    between('refused');
    const run = await clone('--anonymize', '--dry-run');
    expect(run.code).toBe(1);
    expect(run.stdout).toMatch(
      /a real run would be refused \(CLASSIFICATION_UNREAD\): .*Region__c/,
    );
    expect(creates).toEqual([]);
  });

  it('asks nothing of it when it does not anonymize', async () => {
    between('refused');
    const run = await clone();
    expect(run.code).toBe(0);
    expect(asked).toEqual([]);
    expect(regions()).toEqual([expect.objectContaining({ Origin_Note__c: STEWARD })]);
  });
});
