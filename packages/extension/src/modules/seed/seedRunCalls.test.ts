import { describe, it, expect } from 'vitest';
import { seedInsertCalls, seedWriterCalls } from './seedRunCalls';
import type { SeedRunRecorder } from './SeedRunCreations';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A recorder writing down what it is told, in order. */
function recorder(): Pick<SeedRunRecorder, 'sending' | 'answered'> & { told: string[] } {
  const told: string[] = [];
  return {
    told,
    sending: (object, rows, call) => {
      told.push(
        `sending ${object} ${rows}${call?.job ? ` job ${call.job}` : ''}${call?.upsert ? ' upsert' : ''}`,
      );
    },
    answered: (object, ids) => told.push(`answered ${object} ${ids.join(',')}`),
  };
}

describe('seedWriterCalls', () => {
  it('keeps each insert call before it goes, its job once opened, and every row it wrote once it answers', () => {
    const kept = recorder();
    const counted: number[] = [];
    const calls = seedWriterCalls(kept, (count) => counted.push(count));

    calls.sending('Contact', 'insert', 2);
    calls.opened?.('Contact', 'insert', 2, fakeId('750', 1));
    calls.answered('Contact', 'insert', [
      { success: true, id: fakeId('003', 1), errors: [] },
      { success: false, errors: ['REQUIRED_FIELD_MISSING'] },
    ]);

    expect(kept.told).toEqual([
      'sending Contact 2',
      `sending Contact 2 job ${fakeId('750', 1)}`,
      `answered Contact ${fakeId('003', 1)}`,
    ]);
    expect(counted).toEqual([1]);
  });

  it('keeps of an upsert the rows the org created, never one it wrote over', () => {
    const kept = recorder();
    const calls = seedWriterCalls(kept);

    calls.sending('Account', 'upsert', 2);
    calls.answered('Account', 'upsert', [
      { success: true, id: fakeId('001', 1), created: false, errors: [] },
      { success: true, id: fakeId('001', 2), created: true, errors: [] },
    ]);

    expect(kept.told).toEqual(['sending Account 2 upsert', `answered Account ${fakeId('001', 2)}`]);
  });

  it('keeps nothing of an update or a delete, which create nothing the run owns', () => {
    const kept = recorder();
    const calls = seedWriterCalls(kept);

    calls.sending('EventRelation', 'update', 3);
    calls.opened?.('EventRelation', 'update', 3, fakeId('750', 2));
    calls.answered('EventRelation', 'update', [
      { success: true, id: fakeId('0RE', 1), errors: [] },
    ]);
    calls.sending('Account', 'delete', 1);

    expect(kept.told).toEqual([]);
  });
});

describe('the rows of a call, handed on for its records to be known by', () => {
  const sent = [{ LastName: 'One' }, { LastName: 'Two' }];

  it('hands the recorder those of a REST call that creates, a seed’s own insert included', () => {
    const handed: unknown[] = [];
    const kept: Pick<SeedRunRecorder, 'sending' | 'answered'> = {
      sending: (_object, _rows, call) => void handed.push(call),
      answered: () => undefined,
    };

    seedWriterCalls(kept).sending('Contact', 'insert', 2, undefined, undefined, sent);
    seedWriterCalls(kept).sending('Contact', 'upsert', 2, undefined, undefined, sent);
    seedInsertCalls(kept).sending('Contact', 2, { sent });

    expect(handed).toEqual([{ sent }, { upsert: true, sent }, { sent }]);
  });
});

describe('the line each call waits for', () => {
  /** A recorder whose every `sending` hands back the promise of its line, kept in order. */
  function lineKeeping() {
    const lines: Array<Promise<void>> = [];
    const kept: Pick<SeedRunRecorder, 'sending' | 'answered' | 'broken'> = {
      sending: () => {
        const line = Promise.resolve();
        lines.push(line);
        return line;
      },
      answered: () => undefined,
    };
    return { kept, lines };
  }

  it("hands the writer back the recorder's line of each call that creates, and of its job once opened", () => {
    const { kept, lines } = lineKeeping();
    const calls = seedWriterCalls(kept);

    const sent = calls.sending('Contact', 'insert', 2);
    const opened = calls.opened?.('Contact', 'upsert', 2, fakeId('750', 1));

    expect(lines).toHaveLength(2);
    expect(sent).toBe(lines[0]);
    expect(opened).toBe(lines[1]);
    // An update creates nothing of the run's: no line, nothing to wait for.
    expect(calls.sending('Contact', 'update', 2)).toBeUndefined();
  });

  it("hands a seed's own insert back the recorder's line of each call", () => {
    const { kept, lines } = lineKeeping();
    const calls = seedInsertCalls(kept);

    const sent = calls.sending('Contact', 2);
    const opened = calls.sending('Contact', 2, { job: fakeId('750', 1) });

    expect([sent, opened]).toEqual(lines);
    expect(sent).toBe(lines[0]);
  });
});
