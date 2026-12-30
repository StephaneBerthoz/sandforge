import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytesFreeUnder, ofAnEnvironment } from './dataopsOfAnEnvironment.js';

const line =
  (given: Record<string, string>) =>
  (flag: string): string | undefined =>
    given[flag];

describe('what an environment tells the dry run of its masking', () => {
  it('is its file and the store its runs keep, each when given', () => {
    const both = line({ '--environment': 'sandforge.yaml', '--run-store': '/kept' });
    expect(ofAnEnvironment(both, true)).toEqual({
      environment: 'sandforge.yaml',
      runStore: '/kept',
    });
    expect(ofAnEnvironment(line({}), false)).toEqual({});
  });

  it('is refused of a run, which says neither', () => {
    expect(ofAnEnvironment(line({ '--run-store': '/kept' }), false)).toEqual({
      refusal: '--run-store: a dry run alone says it. Add --dry-run, or leave it out.',
    });
  });

  it('measures the disk of a store not made yet under the folder that will hold it', async () => {
    const free = await bytesFreeUnder(join(tmpdir(), 'sandforge-none', 'dataops', 'customers'));
    expect(free).toBeGreaterThan(0);
  });
});
