import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { homeOfRunFile } from './homeOfRunFile.js';

describe('homeOfRunFile', () => {
  const home = resolve('storage');

  it.each(['sync-runs', 'seed-runs', 'forge-runs'])(
    'is the folder above %s, where the rest the run kept is',
    (folder) => {
      expect(homeOfRunFile(join(home, folder, 'run-1.ndjson'))).toBe(home);
      // Typed from where the command runs, as from anywhere.
      expect(homeOfRunFile(join('storage', folder, 'run-1.ndjson'))).toBe(home);
    },
  );

  it('is not known of a file taken out of these folders', () => {
    expect(homeOfRunFile(join(home, 'run-1.ndjson'))).toBeUndefined();
    expect(homeOfRunFile(join(home, 'sync-runs', 'copies', 'run-1.ndjson'))).toBeUndefined();
  });
});
