import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import {
  readEachKept,
  readKept,
  readKeptText,
  sayKept,
  sayUnknownLine,
  sayUnread,
  sayUnreadThrough,
  unreadWords,
} from './unreadKept.js';

const runSchema = z.object({ run: z.object({ startedAt: z.string(), rows: z.number() }) });

const said = vi.fn<(line: string) => void>();
const lines = (): string[] => said.mock.calls.map(([line]) => line);

beforeEach(() => {
  said.mockClear();
  sayUnreadThrough(said);
});
afterEach(() => {
  sayUnreadThrough();
  vi.restoreAllMocks();
});

describe('unreadWords', () => {
  const refused = (value: unknown, schema: z.ZodType = runSchema): z.ZodError =>
    schema.safeParse(value).error!;

  it('names where each part refused is, and why', () => {
    expect(unreadWords(refused({ run: { rows: 'two' } }))).toBe(
      'run.startedAt: Invalid input: expected string, received undefined; ' +
        'run.rows: Invalid input: expected number, received string',
    );
  });

  it('says where the part read stands in its file', () => {
    expect(unreadWords(refused({ run: 7 }), 'head.resume')).toMatch(/^head\.resume\.run: /);
    expect(unreadWords(refused(7))).toMatch(/^Invalid input: /);
  });

  it('names three parts at most, and never what they hold', () => {
    const many = refused(['a-name', 'b', 'c', 'd', 'e'], z.array(z.number()));
    expect(unreadWords(many).split('; ')).toHaveLength(3);
    expect(unreadWords(many)).not.toContain('a-name');
  });
});

describe('what is said of a kept file', () => {
  it('is said once, whoever reads it again', () => {
    sayUnread('The plan p-1', 'status: Invalid option');
    sayUnread('The plan p-1', 'status: Invalid option');
    sayUnread('The plan p-2', 'status: Invalid option');
    expect(lines()).toEqual([
      'The plan p-1 is kept, and does not read: status: Invalid option. It is left out.',
      'The plan p-2 is kept, and does not read: status: Invalid option. It is left out.',
    ]);
  });

  it('is said on standard error unless told where', () => {
    sayUnreadThrough();
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    sayKept('kept as plans.json.unread-1');
    expect(written.mock.calls).toEqual([['kept as plans.json.unread-1\n']]);
    expect(said).not.toHaveBeenCalled();
  });

  it('is a whole line its reader does not know, never one cut short', () => {
    sayUnknownLine('the file of the run r-1', undefined);
    expect(lines()).toEqual([]);
    // Its keys say nothing to who reads them: `at`, of a line that dates itself first.
    sayUnknownLine('the file of the run r-1', { at: '2026-12-30T08:00:00.000Z', moved: 12 });
    sayUnknownLine('the file of the run r-1', 7);
    expect(lines()).toEqual([
      'A line of the file of the run r-1 is kept, and does not read: ' +
        'this version reads no line of this kind. It is left out.',
    ]);
  });
});

describe('readKept', () => {
  const run = { run: { startedAt: '2026-12-29', rows: 2 } };

  it('gives what reads, and nothing, unsaid, for nothing kept', () => {
    expect(readKept(runSchema, run, 'The run')).toEqual(run);
    expect(readKept(runSchema, undefined, 'The run')).toBeUndefined();
    expect(readKeptText(runSchema, JSON.stringify(run), 'The run')).toEqual(run);
    expect(readKeptText(runSchema, undefined, 'The run')).toBeUndefined();
    expect(lines()).toEqual([]);
  });

  it('says what does not read, by its name', () => {
    expect(readKept(runSchema, { run: { ...run.run, rows: '2' } }, 'The run r-1')).toBeUndefined();
    expect(readKeptText(runSchema, '{"run":', 'The run r-2')).toBeUndefined();
    expect(lines()).toEqual([
      expect.stringMatching(/^The run r-1 is kept, and does not read: run\.rows: /),
      'The run r-2 is kept, and does not read: it is not JSON. It is left out.',
    ]);
  });
});

describe('readEachKept', () => {
  it('tells what reads from what does not, which it hands back as it is', () => {
    const { read, unread } = readEachKept(z.number(), [1, 'two', 3, null], 'The rows');
    expect(read).toEqual([1, 3]);
    expect(unread).toEqual(['two', null]);
    expect(lines()).toHaveLength(2);
    expect(lines()[0]).toMatch(/^An entry of the rows is kept, and does not read: /);
  });

  it('says a value that is no list, and nothing of one never kept', () => {
    expect(readEachKept(z.number(), undefined, 'The rows')).toEqual({ read: [], unread: [] });
    expect(lines()).toEqual([]);
    expect(readEachKept(z.number(), { rows: 1 }, 'The rows')).toEqual({
      read: [],
      unread: [{ rows: 1 }],
    });
    expect(lines()).toEqual([expect.stringContaining('it is not a list')]);
  });
});
