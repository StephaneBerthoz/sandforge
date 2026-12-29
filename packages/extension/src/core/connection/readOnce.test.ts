import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { describingOnce, READ_KEPT_FOR_MS, readingOnce, readOnce } from './readOnce.js';

describe('readOnce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks the org once for what a command reads twice, two reads at once among them', async () => {
    const read = vi.fn(() => Promise.resolve('seven lists'));

    await readingOnce(async () => {
      expect(await Promise.all([readOnce('what runs', read), readOnce('what runs', read)])).toEqual(
        ['seven lists', 'seven lists'],
      );
      await readOnce('what runs', read);
      expect(read).toHaveBeenCalledTimes(1);
      await readOnce('something else', read);
    });

    expect(read).toHaveBeenCalledTimes(2);
  });

  it('asks every time outside a command, and again in another', async () => {
    const read = vi.fn(() => Promise.resolve('limits'));

    await readOnce('limits', read);
    await readOnce('limits', read);
    await readingOnce(() => readOnce('limits', read));
    await readingOnce(() => readOnce('limits', read));

    expect(read).toHaveBeenCalledTimes(4);
  });

  it('asks again once what it was told is a few minutes old: a question may have waited for its answer', async () => {
    const read = vi.fn(() => Promise.resolve('what runs'));

    await readingOnce(async () => {
      await readOnce('what runs', read);
      vi.advanceTimersByTime(READ_KEPT_FOR_MS - 1);
      await readOnce('what runs', read);
      expect(read).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      await readOnce('what runs', read);
    });

    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps neither a read that failed nor an answer that is not whole', async () => {
    const failed = vi.fn(() => Promise.reject(new Error('the connection dropped')));
    const partial = vi.fn(() => Promise.resolve({ unread: ['flows'] }));

    await readingOnce(async () => {
      await expect(readOnce('failed', failed)).rejects.toThrow('the connection dropped');
      await expect(readOnce('failed', failed)).rejects.toThrow('the connection dropped');
      const whole = (answer: { unread: string[] }): boolean => answer.unread.length === 0;
      await readOnce('partial', partial, whole);
      await readOnce('partial', partial, whole);
    });

    expect(failed).toHaveBeenCalledTimes(2);
    expect(partial).toHaveBeenCalledTimes(2);
  });
});

describe('describingOnce', () => {
  const connected = (instanceUrl: string) => {
    const describe = vi.fn((name: string) => Promise.resolve({ name }));
    return { describe, conn: { instanceUrl, describe } as unknown as Connection };
  };

  it('asks each object of an org once over all the connections of a command, whatever the case of its name', async () => {
    const [one, other, elsewhere] = [
      connected('https://one.my.salesforce.com'),
      connected('https://one.my.salesforce.com'),
      connected('https://two.my.salesforce.com'),
    ];

    await readingOnce(async () => {
      expect(await describingOnce(one.conn).describe('Contact')).toMatchObject({ name: 'Contact' });
      expect(await describingOnce(other.conn).describe('contact')).toMatchObject({
        name: 'Contact',
      });
      await describingOnce(elsewhere.conn).describe('Contact');
    });

    expect(one.describe).toHaveBeenCalledTimes(1);
    expect(other.describe).not.toHaveBeenCalled();
    expect(elsewhere.describe).toHaveBeenCalledTimes(1);
  });

  it('leaves a connection as it is outside a command', () => {
    const { conn, describe: asked } = connected('https://one.my.salesforce.com');

    expect(describingOnce(conn).describe).toBe(asked);
  });
});
