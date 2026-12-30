import { describe, expect, it } from 'vitest';
import { lostCallLines } from './autopilotLostCalls.js';
import { commandOf } from './invocation.js';

describe('lostCallLines', () => {
  it('names the objects of the calls whose answer was lost, and the line that finds their records', () => {
    expect(
      lostCallLines(
        { Account: {}, Contact: { mayHaveWritten: true }, Lead: { mayHaveWritten: true } },
        '/runs/a.ndjson',
        'DEV',
      ),
    ).toEqual([
      'a call that created records of Contact, Lead broke once it was out, its answer never back: ' +
        'DEV may hold records of it that no count of the run holds. From ten minutes after the ' +
        `call, ${commandOf('sync')} --remove /runs/a.ndjson --target DEV --sweep-list lists ` +
        'those it knows by the values the call sent, and --sweep in its place deletes them with ' +
        'the rest of the run',
    ]);
  });

  it('says nothing of a run each call of which was answered', () => {
    expect(lostCallLines({ Account: {} }, '/runs/a.ndjson', 'DEV')).toEqual([]);
    expect(lostCallLines(undefined, '/runs/a.ndjson', 'DEV')).toEqual([]);
  });
});
