import { describe, expect, it } from 'vitest';
import { RUN_REACTION_MOST } from './run-reaction';

describe('RUN_REACTION_MOST', () => {
  it('leaves the count of what was made the thirty requests a command-line run gives it', () => {
    expect(RUN_REACTION_MOST / 2).toBe(30);
  });
});
