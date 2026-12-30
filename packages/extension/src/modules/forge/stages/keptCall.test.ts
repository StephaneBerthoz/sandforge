import { describe, expect, it, vi } from 'vitest';

import { sendUntilAnswered } from '../../../core/engine/sameSentTwice.js';
import type { InsertCallJournal } from './BatchWriter.js';
import { KeptCall } from './keptCall.js';

/** A journal that keeps its calls in memory, and those still open. */
function journal() {
  const lines: string[] = [];
  let calls = 0;
  const kept: InsertCallJournal = {
    sending: (object, rows) => {
      const id = String(++calls);
      lines.push(`${id} ${object} ${String(rows[0]?.sourceId)}`);
      return id;
    },
    answered: (id) => void lines.push(`${id} answered`),
  };
  return { kept, lines };
}

const ROW = { sourceId: 'src', payload: { Name: 'Example' } };

describe('KeptCall', () => {
  it('is kept before it goes, and closed once settled', async () => {
    const { kept, lines } = journal();
    const call = new KeptCall(kept, 'Account', ROW);
    await call.through(async () => void lines.push('sent'));
    call.answered();
    call.answered();
    expect(lines).toEqual(['1 Account src', 'sent', '1 answered']);
  });

  it('is kept anew each time it goes again, the send before it closed', async () => {
    const { kept, lines } = journal();
    const call = new KeptCall(kept, 'Account', ROW);
    const send = vi
      .fn(async () => void lines.push('sent'))
      .mockRejectedValueOnce(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));

    await call.through(() =>
      sendUntilAnswered(send, { sameTwice: false, wait: async () => undefined }),
    );

    expect(lines).toEqual(['1 Account src', '2 Account src', '1 answered', 'sent']);
    call.answered();
    expect(lines.at(-1)).toBe('2 answered');
  });

  it('sends the record of a run that keeps no journal', async () => {
    const call = new KeptCall(undefined, 'Account', ROW);
    await expect(call.through(async () => 'sent')).resolves.toBe('sent');
    call.goesAgain();
    call.answered();
  });
});
