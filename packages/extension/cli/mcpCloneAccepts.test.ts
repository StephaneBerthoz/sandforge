import { describe, expect, it } from 'vitest';
import { acceptSecondCopy, CLONE_ACCEPT_FLAGS, CLONE_REMOVE_WORDS } from './mcpCloneAccepts.js';
import { parseArgs } from './sandforge-clone';

describe('what the clone tools accept', () => {
  it('is named by flags the clone takes', () => {
    const args = parseArgs([
      'node',
      'sandforge-clone.ts',
      ...['--source', 'SRC', '--target', 'TGT', '--record', '001000000000001AAA'],
      ...Object.keys(CLONE_ACCEPT_FLAGS),
    ]);

    for (const param of Object.values(CLONE_ACCEPT_FLAGS)) expect(args[param]).toBe(true);
  });

  it('is given or not, and says the removal that leaves no second copy', () => {
    expect(acceptSecondCopy().safeParse(undefined).success).toBe(true);
    expect(acceptSecondCopy().safeParse('yes').success).toBe(false);
    expect(acceptSecondCopy().description).toContain('run_remove with module "forge"');
    expect(CLONE_REMOVE_WORDS).toContain('preview: true');
  });
});
