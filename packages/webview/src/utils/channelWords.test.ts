import { describe, expect, it } from 'vitest';
import { saidByPage, sayErrorsOf } from './channelWords';

describe('what a page says of the errors of its channel', () => {
  it('is asked of its channel alone, and of what it knows', () => {
    sayErrorsOf('a:error', (code) => (code === 'BUSY' ? 'one at a time' : undefined));
    expect(saidByPage('a:error', 'BUSY', {})).toBe('one at a time');
    expect(saidByPage('a:error', 'GONE', {})).toBeUndefined();
    expect(saidByPage('b:error', 'BUSY', {})).toBeUndefined();
  });

  it('asks each page of a channel in turn, a page loaded twice once', () => {
    const asked: string[] = [];
    const first = (code: string | null): undefined => void asked.push(`first ${code}`);
    sayErrorsOf('c:error', first);
    sayErrorsOf('c:error', first);
    sayErrorsOf('c:error', (_code, { message }) => String(message));
    expect(saidByPage('c:error', null, { message: 'said' })).toBe('said');
    expect(asked).toEqual(['first null']);
  });
});
