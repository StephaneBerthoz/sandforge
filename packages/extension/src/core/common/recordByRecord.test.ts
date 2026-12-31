import { describe, expect, it } from 'vitest';

import {
  atOnce,
  givenBack,
  inTurn,
  lettingOthersAnswer,
  type RecordByRecord,
} from './recordByRecord.js';

/** Work the processor for `ms` milliseconds. */
function hold(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

/** `count` records of `ms` milliseconds each, the places of those done added to `done`. */
function* records(count: number, ms: number, done: number[] = []): RecordByRecord<string> {
  for (let at = 0; at < count; at++) {
    hold(ms);
    done.push(at);
    yield undefined;
  }
  return `${count} done`;
}

describe('atOnce', () => {
  it('does every record and gives what the work gives', () => {
    const done: number[] = [];
    expect(atOnce(records(5, 0, done))).toBe('5 done');
    expect(done).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('lettingOthersAnswer', () => {
  it('gives what the work gives, what waited answered before it ends', async () => {
    let answered = 0;
    const waiting = setInterval(() => answered++, 1);
    try {
      expect(await lettingOthersAnswer(records(30, 10))).toBe('30 done');
    } finally {
      clearInterval(waiting);
    }
    expect(answered).toBeGreaterThanOrEqual(3);
  });

  it('gives a short work without giving the process back', async () => {
    let asked = 0;
    await lettingOthersAnswer(records(3, 0), () => void asked++);
    expect(asked).toBe(0);
  });

  it('ends at the record it had come to when the run is cancelled', async () => {
    const done: number[] = [];
    let cancelled = false;
    setTimeout(() => (cancelled = true), 0);

    await expect(
      lettingOthersAnswer(records(1000, 10, done), () => {
        if (cancelled) throw new Error('cancelled');
      }),
    ).rejects.toThrow('cancelled');

    expect(done.length).toBeGreaterThan(0);
    expect(done.length).toBeLessThan(100);
  });

  it('waits while the run is paused', async () => {
    const done: number[] = [];
    let atThePause: number | undefined;
    await lettingOthersAnswer(records(10, 10, done), async () => {
      if (atThePause !== undefined) return;
      atThePause = done.length;
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(done.length).toBe(atThePause);
    });
    expect(done).toHaveLength(10);
  });

  it('gives the error of the work', async () => {
    // eslint-disable-next-line require-yield
    const broken = function* (): RecordByRecord<void> {
      throw new Error('a record that cannot be read');
    };
    await expect(lettingOthersAnswer(broken())).rejects.toThrow('a record that cannot be read');
  });
});

describe('inTurn', () => {
  const tens = [10, 20, 30];
  const never = (): boolean => false;

  it('gives what is made of each record, in their order', async () => {
    expect(await inTurn(tens, (ten, at) => ten + at, never)).toEqual([10, 21, 32]);
  });

  it('gives nothing once stopped, and goes no further', async () => {
    let made = 0;
    const each = (): void => {
      hold(10);
      made++;
    };
    expect(await inTurn(Array.from({ length: 1000 }), each, () => made > 0)).toBeUndefined();
    expect(made).toBeLessThan(100);
  });

  it('gives the error of a record', async () => {
    const each = (): never => {
      throw new Error('a record that cannot be read');
    };
    await expect(inTurn(tens, each, never)).rejects.toThrow('a record that cannot be read');
  });
});

describe('givenBack', () => {
  it('answers what waited between two records of a loop that waits by itself', async () => {
    let answered = 0;
    const waiting = setInterval(() => answered++, 1);
    const others = givenBack();
    try {
      for (let at = 0; at < 30; at++) {
        await others();
        hold(10);
      }
    } finally {
      clearInterval(waiting);
    }
    expect(answered).toBeGreaterThanOrEqual(3);
  });

  it('costs a short loop no turn of the process', async () => {
    let turned = false;
    setImmediate(() => (turned = true));
    const others = givenBack();
    for (let at = 0; at < 3; at++) await others();
    expect(turned).toBe(false);
  });
});
