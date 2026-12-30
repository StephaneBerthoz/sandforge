import { describe, expect, it } from 'vitest';

import { callRecordLines, callWindowLines, recordLines, recordNamed } from './recordLines.js';

const names = (count: number) => Array.from({ length: count }, (_, i) => `Record ${i + 1}`);

describe('recordLines', () => {
  it('names a few on one line, more one per line, and counts those past two hundred', () => {
    expect(recordLines('Case', [])).toEqual([]);
    expect(recordLines('Case', names(2))).toEqual(['    Case: Record 1, Record 2']);
    expect(recordLines('Case', names(30))).toEqual([
      '    Case:',
      ...names(30).map((name) => `      ${name}`),
    ]);
    const many = recordLines('Case', names(230));
    expect(many).toHaveLength(202);
    expect(many.at(-1)).toBe('      and 30 more, which --json lists');
  });

  it('names a record by its Id alone when it has no name', () => {
    expect(recordNamed({ id: '001000000000001AAA', name: 'Acme' })).toBe(
      'Acme (001000000000001AAA)',
    );
    expect(recordNamed({ id: '001000000000001AAA' })).toBe('001000000000001AAA');
  });
});

describe('callRecordLines', () => {
  it('names each record of a call of thirty, with its Id and when it was created', () => {
    const callRecords = names(30).map((name, i) => ({
      id: `001${String(i + 1).padStart(12, '0')}AAA`,
      name,
      created: '2026-09-20T10:02:45Z',
    }));

    const lines = callRecordLines({ callRecords });

    expect(lines).toHaveLength(31);
    expect(lines[0]).toBe('    written by that call:');
    expect(lines[30]).toBe('      Record 30 (001000000000030AAA), created 2026-09-20T10:02:45Z');
    expect(callRecordLines({})).toEqual([]);
  });
});

describe('callWindowLines', () => {
  it('says until when each object of a call is looked for', () => {
    expect(
      callWindowLines({ callWindows: [{ objectApiName: 'Lead', until: '2026-09-20T10:12:05Z' }] }),
    ).toEqual([
      'it looks for Lead until 2026-09-20T10:12:05Z, the end of the ten minutes the org lets a ' +
        'call last: a call of the run that wrote it got no answer',
    ]);
    expect(callWindowLines({})).toEqual([]);
  });
});
