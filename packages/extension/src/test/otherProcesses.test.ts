import { describe, expect, it } from 'vitest';
import { A_THIRD_PID, ANOTHER_PID, otherPids } from './otherProcesses.js';

describe('the numbers of the processes a test makes up', () => {
  it('are neither the number of this process nor each other’s', () => {
    expect(new Set([process.pid, ANOTHER_PID, A_THIRD_PID]).size).toBe(3);
  });

  it('stay so in a process that has one of them', () => {
    for (const own of otherPids(0)) {
      const others = otherPids(own);
      expect(others).not.toContain(own);
      expect(new Set(others).size).toBe(2);
      expect(others.every((pid) => Number.isInteger(pid) && pid > 0)).toBe(true);
    }
  });
});
