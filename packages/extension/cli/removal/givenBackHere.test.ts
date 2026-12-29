import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GIVEN_BACK_VARIABLE } from '../scriptRunner.js';
import { givenBackHere } from './givenBackHere.js';

const ACCOUNT = '001000000000001AAA';
const USER = '005000000000001AAA';
const APPLIED = '2026-10-22T09:00:00.000Z';
const RESET = '2026-10-22T10:00:00.000Z';
const ROW = { Id: ACCOUNT, LastModifiedDate: RESET, LastModifiedById: USER };

let dir: string;
let said: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-given-back-here-'));
  said = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    said.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** An org that answers one account, dated by the reset. */
const org: Parameters<typeof givenBackHere>[0] = {
  query: () => Promise.resolve({ totalSize: 1, records: [ROW] }),
  queryDeleted: () => Promise.resolve({ records: [] }),
};

/** The script handed `content` as the list, or none. */
function handed(content?: string): void {
  const file = join(dir, 'given-back.ndjson');
  if (content !== undefined) writeFileSync(file, content);
  vi.stubEnv(GIVEN_BACK_VARIABLE, content === undefined ? undefined : file);
}

describe('the list of what a reset gave back, handed to a script', () => {
  it('has the org read those records as they were before the reset', async () => {
    handed(
      `${JSON.stringify({ id: ACCOUNT, was: APPLIED, wasBy: USER, now: RESET, nowBy: USER })}\n`,
    );

    const answer = await givenBackHere(org).query('');

    expect(answer.records).toEqual([{ ...ROW, LastModifiedDate: APPLIED }]);
    expect(said).toEqual([]);
  });

  it('leaves the org as it is when the script was handed none, as a person runs it', () => {
    handed();

    expect(givenBackHere(org)).toBe(org);
  });

  it('says once a list it cannot read, and reads the records as the org dates them: kept, never taken by mistake', async () => {
    handed('{"id":"not an id"}\n');
    const read = givenBackHere(org);

    expect((await read.query('')).records).toEqual([ROW]);
    expect((await read.query('')).records).toEqual([ROW]);

    expect(said).toHaveLength(1);
    expect(said[0]).toContain('what a reset gave back could not be read');
    expect(said[0]).toContain('those records are read as changed since the run');
  });
});
