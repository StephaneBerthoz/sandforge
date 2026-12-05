import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  STRUCTURED_BUDGET,
  TEXT_BUDGET,
  answerRead,
  answerSlice,
  answered,
  boundedAnswer,
  digestAnswer,
  fitsWhole,
  type ToolResult,
} from './mcpAnswerDigest.js';
import { readAnswer, runsDirOf, stampedId, type AnswerKept } from './mcpRuns.js';

/*
 * What a call of the MCP server answers, held to what an agent's context
 * takes. The dry runs of a clone of the whole of a test org that a live gate
 * kept (`testing/allDryRuns.jsonl`, its aliases and paths made generic) are
 * 100 kB of JSON each; a synthetic dry run stands for the real orgs, where
 * one answered 350 kB after 166 kB of lines.
 */

interface Kept {
  name: string;
  answer: Record<string, unknown>;
  stderr: string;
}

const ALL_DRY_RUNS: Kept[] = readFileSync(join(__dirname, 'testing', 'allDryRuns.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Kept);

const textBytes = (result: ToolResult): number => Buffer.byteLength(result.content[0]?.text ?? '');
const jsonBytes = (result: ToolResult): number =>
  Buffer.byteLength(JSON.stringify(result.structuredContent));

/** A dry run as the server answers it: the line it ran, its exit, the script's lines, its JSON. */
function served(answer: Record<string, unknown>, stderr: string, added: string[] = []): ToolResult {
  return answered(
    [
      'ran: pnpm exec tsx packages/extension/cli/sandforge-clone.ts --source SRC --target SB --depth all --dry-run --json',
      'exit 0: done',
      '',
      stderr.trimEnd(),
      ...(added.length > 0 ? ['', ...added] : []),
    ],
    { exitCode: 0, answer },
    false,
  );
}

const ID = 'mr-20261205-101500-abcd';
const KEPT = { answer: ID, file: `/journal/mcp-runs/${ID}.answer.json` };

type Json = Record<string, unknown>;
const at = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>((each, key) => (each as Json | undefined)?.[key], value);

/** What a real run would be refused for, by code. */
const REFUSALS: ReadonlyArray<readonly [string, string]> = [
  ['MAX_TOTAL_EXCEEDED', 'it would write 34216 records, past --max-total 10000.'],
  ['STORAGE_EXCEEDED', 'it would take 66.8 MB of the 50 MB of data storage SB has left.'],
  ['EMAILS_NOT_ACCEPTED', 'it would send about 12 emails, and SB delivers them.'],
  ['API_REQUESTS_EXCEEDED', 'it would send 9877 API requests to SRC, of the 5000 it has left.'],
  ['AUTOMATION_NOT_ACCEPTED', 'what SB runs as the records go in sends messages.'],
  ['REQUIRED_FIELDS', '250 fields SB requires are empty in SRC.'],
  ['BULK_BATCHES_EXCEEDED', 'it would take 80 Bulk API batches, of the 40 SB has left.'],
  ['CHECKPOINT_TOO_LARGE', 'its checkpoint would hold 70 MB, past the 50 MB asked.'],
  ['VALIDATION_RULES', '750 validation rules of SB would refuse rows as they are.'],
  ['DUPLICATE_RULES', '12 duplicate rules of SB block what it would write.'],
];

/** What a real org's dry run of a clone holds: 250 gaps, 15 admin changes of 50 each, 120 objects. */
function bigDryRun(): Json {
  const objects = Array.from({ length: 120 }, (_, i) => `Object${i}__c`);
  return {
    tool: 'sandforge-clone',
    version: 1,
    source: 'SRC',
    target: 'SB',
    dryRun: true,
    result: { wouldInsertCount: 34_216, failedCount: 0 },
    writePlan: {
      totalRows: 34_216,
      storageBytes: 70_074_368,
      objects: objects.map((objectApiName, i) => ({
        objectApiName,
        rows: 300 - i,
        storageBytes: (300 - i) * 2048,
      })),
    },
    targetAutomation: {
      objectsRead: objects,
      objects: objects.slice(0, 23).map((objectApiName) => ({
        objectApiName,
        flows: Array.from({ length: 40 }, (_, f) => ({
          name: `${objectApiName} flow ${f}`,
          developerName: `${objectApiName.replace('__c', '')}_Flow_${f}`,
          trigger: 'afterSave',
          sendsEmail: f % 7 === 0,
        })),
      })),
      requests: 31,
    },
    targetGaps: {
      gaps: Array.from({ length: 250 }, (_, g) => ({
        id: `required_field|${objects[g % 120]}|Field${g}__c||`,
        source: 'metadata',
        rows: 40 + g,
        kind: 'required_field',
        severity: 'error',
        objectApiName: objects[g % 120],
        detail: { field: `Field${g}__c`, label: `A field the target requires, number ${g}` },
        decisions: ['default', 'skip', 'ignore'],
        // One gap the run would be refused for, far past the first ones.
        ...(g === 200
          ? { refused: { code: 'GAP_UNANSWERED', message: 'Field200__c is required and empty.' } }
          : {}),
      })),
      unread: [],
      requests: 22,
    },
    adminChanges: Array.from({ length: 15 }, (_, a) => ({
      objectApiName: objects[a],
      changes: Array.from({ length: 50 }, (_, c) => ({
        kind: 'validationRule',
        name: `Rule_${a}_${c}`,
        change: 'deactivate for the run, or answer it with a default',
      })),
    })),
    apiRequests: {
      target: { verdict: 'fits', estimate: 6_220, max: 5_000_000, remaining: 4_990_000 },
      source: { verdict: 'fits', estimate: 9_877, max: 5_000_000, remaining: 4_980_000 },
    },
    emails: { perDay: 5_000, wouldSend: 12, remaining: 4_988 },
    checkpoint: {
      state: 'planned',
      estimate: { records: 34_216, bytes: 70_074_368 },
      objects,
      added: [],
      notHeld: [],
      keepDays: 7,
    },
    // More refusals than the lists keep first items: nothing but their being kept whole keeps them.
    wouldBeRefused: REFUSALS.map(([, message]) => message),
    wouldBeRefusedCodes: REFUSALS.map(([code]) => code),
    journal: '/journal/forge/runs/clone-20261205.ndjson',
    elapsedMs: 81_000,
  };
}

/** A thousand lines of what a dry run says, a refusal, a question and the journal among them. */
function bigStderr(): string {
  return Array.from({ length: 1_000 }, (_, i) => {
    if (i === 300) return 'journal: /journal/forge/runs/clone-20261205.ndjson';
    if (i === 500)
      return 'a real run would be refused (MAX_TOTAL_EXCEEDED): it would write 34216 records, past --max-total 10000.';
    if (i === 700) return 'Write 34216 record(s) of 120 object(s) of SRC into SB?';
    if (i === 800) return `graph: left out ${'Object__c, '.repeat(500)}`;
    return `discovery: describing Object${i}__c, ${'its fields and what refers to it, '.repeat(4)}`;
  }).join('\n');
}

describe('an answer that fits', () => {
  let dir: string;
  beforeEach(async () => {
    dir = runsDirOf(await mkdtemp(join(tmpdir(), 'mcp-digest-')));
  });
  afterEach(async () => {
    await rm(join(dir, '..'), { recursive: true, force: true });
  });

  it('is answered as it is, and nothing is kept', async () => {
    const small = served({ tool: 'sandforge-clone', result: { wouldInsertCount: 3 } }, 'done');

    const result = await boundedAnswer(small, {
      dir,
      handle: ID,
      tool: 'clone_record',
      now: () => new Date(),
      log: () => undefined,
    });

    expect(fitsWhole(small)).toBe(true);
    expect(result).toBe(small);
    await expect(readdir(dir)).rejects.toThrow();
  });
});

describe('the dry run of a clone of the whole of a test org', () => {
  it.each(ALL_DRY_RUNS.map((run) => [run.name, run] as const))(
    '(%s) is cut to the budget, its question, totals, costs and requests whole',
    (_name, run) => {
      const whole = served(run.answer, run.stderr);

      const result = digestAnswer(whole, KEPT);

      // Positive control: as it was answered, it does not fit.
      expect(jsonBytes(whole)).toBeGreaterThan(90_000);
      expect(fitsWhole(whole)).toBe(false);
      expect(textBytes(result)).toBeLessThanOrEqual(TEXT_BUDGET);
      expect(jsonBytes(result)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
      expect(result.content[1]?.text).toBe(JSON.stringify(result.structuredContent));
      const answer = result.structuredContent.answer;
      for (const path of [
        ['wholeOrg', 'question'],
        ['wholeOrg', 'totalRows'],
        ['wholeOrg', 'requests'],
        ['wholeOrg', 'storage'],
        ['wholeOrg', 'durationSeconds'],
        ['writePlan', 'totalRows'],
        ['writePlan', 'storageBytes'],
        ['result'],
        ['apiRequests'],
        ['source'],
        ['target'],
        ['dryRun'],
      ]) {
        expect(at(answer, ...path), path.join('.')).toEqual(at(run.answer, ...path));
      }
      const leftOut = at(run.answer, 'wholeOrg', 'leftOut', 'objects') as unknown[];
      const cut = at(answer, 'wholeOrg', 'leftOut', 'objects') as Json;
      expect(cut).toMatchObject({ count: leftOut.length, truncated: true });
      expect(cut.first).toEqual(leftOut.slice(0, (cut.first as unknown[]).length));
      expect((cut.first as unknown[]).length).toBeGreaterThan(0);
      expect(result.structuredContent.exitCode).toBe(0);
      expect(at(result.structuredContent, 'cut')).toMatchObject({
        answer: ID,
        file: KEPT.file,
        at: expect.arrayContaining([
          expect.objectContaining({
            path: '/answer/wholeOrg/leftOut/objects',
            count: leftOut.length,
            of: 'items',
          }),
        ]) as unknown,
      });
      const text = result.content[0]?.text ?? '';
      expect(text).toContain(`answer_read with answer "${ID}"`);
      expect(text).toContain(`"/answer/wholeOrg/leftOut/objects" its ${leftOut.length} items`);
      // The script's lines fit: they are all there.
      expect(text).toContain(run.stderr.trimEnd());
    },
  );
});

describe('the dry run of a clone of a real org', () => {
  const whole = served(bigDryRun(), bigStderr(), [
    'acceptAutomation, named above, is this tool’s acceptAutomation: true.',
  ]);

  it('is cut to the budget, each code a real run would be refused with kept, and one past the first items by where it is', () => {
    const result = digestAnswer(whole, KEPT);

    expect(jsonBytes(whole)).toBeGreaterThan(200_000);
    expect(textBytes(whole)).toBeGreaterThan(100_000);
    expect(textBytes(result)).toBeLessThanOrEqual(TEXT_BUDGET);
    expect(jsonBytes(result)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
    const answer = result.structuredContent.answer as Json;
    const original = bigDryRun();
    for (const key of [
      'wouldBeRefused',
      'wouldBeRefusedCodes',
      'apiRequests',
      'emails',
      'journal',
      'result',
    ]) {
      expect(answer[key], key).toEqual(original[key]);
    }
    expect(at(answer, 'writePlan', 'totalRows')).toBe(34_216);
    expect(at(answer, 'writePlan', 'storageBytes')).toBe(70_074_368);
    expect(at(answer, 'checkpoint', 'keepDays')).toBe(7);
    const gaps = at(answer, 'targetGaps', 'gaps') as Json;
    expect(gaps).toMatchObject({ count: 250, truncated: true });
    // Positive control: a list of as many items as there are codes would be cut.
    expect((gaps.first as unknown[]).length).toBeLessThan(REFUSALS.length);
    expect(gaps.also).toEqual([
      {
        at: 200,
        item: expect.objectContaining({
          refused: { code: 'GAP_UNANSWERED', message: 'Field200__c is required and empty.' },
        }) as unknown,
      },
    ]);
    // Every list is cut to the same first items, the inner ones too.
    const objects = at(answer, 'targetAutomation', 'objects') as Json;
    const first = (objects.first as Json[])[0];
    expect(first?.flows).toMatchObject({ count: 40, truncated: true });
  });

  it('keeps the start and the end of its lines, the refusal, the question and the journal among them', () => {
    const text = digestAnswer(whole, KEPT).content[0]?.text ?? '';

    expect(text.startsWith('ran: pnpm exec tsx packages/extension/cli/sandforge-clone.ts')).toBe(
      true,
    );
    expect(text).toContain('\nexit 0: done\n');
    expect(text).toContain(
      'a real run would be refused (MAX_TOTAL_EXCEEDED): it would write 34216 records, past --max-total 10000.',
    );
    expect(text).toContain('Write 34216 record(s) of 120 object(s) of SRC into SB?');
    expect(text).toContain('journal: /journal/forge/runs/clone-20261205.ndjson');
    expect(text).toContain('acceptAutomation, named above, is this tool’s acceptAutomation: true.');
    expect(text).toMatch(
      /\[… \d+ lines left out: answer_read with path "lines", offset \d+ and limit \d+ gives them\]/,
    );
    expect(text).toContain(`"lines" the ${bigStderr().split('\n').length + 5} lines of this text`);
  });

  it('is pure: the same answer gives the same cut, and the answer given is left as it was', () => {
    const before = JSON.stringify(whole);

    const once = digestAnswer(whole, KEPT);
    const again = digestAnswer(whole, KEPT);

    expect(again).toEqual(once);
    expect(JSON.stringify(whole)).toBe(before);
  });

  it('says its whole could not be kept, what is cut said nowhere else, and only a dry run’s line to run again', () => {
    const unkept = { unkept: 'EACCES: permission denied' };
    const text = digestAnswer(whole, unkept).content[0]?.text;
    // The same answer of a run that wrote: its line would write again.
    const wrote = whole.content[0]?.text.replace(' --dry-run --json', ' --json') ?? '';
    const ofAWrite = digestAnswer({ ...whole, content: [{ type: 'text', text: wrote }] }, unkept)
      .content[0]?.text;

    expect(text).toContain('could not be kept on this machine (EACCES: permission denied)');
    expect(text).toContain(
      'what is cut is said nowhere else. Its line, a dry run, says it whole run again on a terminal.',
    );
    expect(text).not.toContain('answer_read');
    expect(wrote).not.toContain('--dry-run');
    expect(ofAWrite).toContain('what is cut is said nowhere else.');
    expect(ofAWrite).not.toContain('run again');
  });

  it('keeps a refusal whole even when it alone passes the budget', () => {
    const refusals = Array.from(
      { length: 200 },
      (_, r) => `refusal ${r} ${'of many words '.repeat(10)}`,
    );
    const result = digestAnswer(served({ ...bigDryRun(), wouldBeRefused: refusals }, 'done'), KEPT);

    expect(at(result.structuredContent, 'answer', 'wouldBeRefused')).toEqual(refusals);
  });
});

describe('the whole of an answer cut, and answer_read', () => {
  let journal: string;
  let dir: string;
  beforeEach(async () => {
    journal = await mkdtemp(join(tmpdir(), 'mcp-digest-'));
    dir = runsDirOf(journal);
  });
  afterEach(async () => {
    await rm(journal, { recursive: true, force: true });
  });

  const run = ALL_DRY_RUNS[0] as Kept;
  const keep = (answer: ToolResult, handle = stampedId('mr')) =>
    boundedAnswer(answer, {
      dir,
      handle,
      tool: 'clone_org_plan',
      now: () => new Date('2026-12-05T10:15:00.000Z'),
      log: () => undefined,
    });

  it('is kept by the handle of the call, its owner’s alone, and named in the answer cut', async () => {
    const handle = stampedId('mr');
    const whole = served(run.answer, run.stderr);

    const result = await keep(whole, handle);

    const file = join(dir, `${handle}.answer.json`);
    expect(at(result.structuredContent, 'cut')).toMatchObject({ answer: handle, file });
    expect(await readAnswer(dir, handle)).toEqual({
      answer: handle,
      tool: 'clone_org_plan',
      keptAt: '2026-12-05T10:15:00.000Z',
      text: whole.content[0]?.text,
      structuredContent: whole.structuredContent,
      isError: false,
    });
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
  });

  it('gives back every item of a list cut, a slice at a time, each under the budget', async () => {
    const result = await keep(served(run.answer, run.stderr));
    const answer = String(at(result.structuredContent, 'cut', 'answer'));
    const path = '/answer/wholeOrg/leftOut/objects';
    const items: unknown[] = [];
    let offset: number | undefined = 0;
    let slices = 0;
    while (offset !== undefined) {
      const slice = await answerRead(dir, { answer, path, offset });
      expect(slice.isError).toBe(false);
      expect(textBytes(slice)).toBeLessThanOrEqual(TEXT_BUDGET);
      expect(jsonBytes(slice)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
      items.push(...(slice.structuredContent.slice as unknown[]));
      offset = slice.structuredContent.next as number | undefined;
      slices++;
    }

    expect(items).toEqual(at(run.answer, 'wholeOrg', 'leftOut', 'objects'));
    expect(slices).toBeGreaterThan(1);
  });

  it('gives back the lines of its text, and a limit holds a slice to fewer', async () => {
    const whole = served(run.answer, run.stderr);
    const result = await keep(whole);
    const answer = String(at(result.structuredContent, 'cut', 'answer'));

    const first = await answerRead(dir, { answer, path: 'lines', offset: 0, limit: 3 });

    const lines = (whole.content[0]?.text ?? '').split('\n');
    expect(first.structuredContent).toMatchObject({
      of: 'lines',
      count: lines.length,
      offset: 0,
      shown: 3,
      next: 3,
      slice: lines.slice(0, 3),
    });
    expect(first.content[0]?.text).toContain(lines[0]);
    expect(first.content[0]?.text).toContain('answer_read with offset 3 gives the next.');
  });

  it('refuses an answer no call kept, and a path that names nothing, reading nothing else', async () => {
    const result = await keep(served(run.answer, run.stderr));
    const answer = String(at(result.structuredContent, 'cut', 'answer'));

    const unknown = await answerRead(dir, { answer: stampedId('mr'), path: '' });
    const nowhere = await answerRead(dir, { answer, path: '/answer/wholeOrg/leftOut/first' });

    expect(unknown).toMatchObject({
      isError: true,
      structuredContent: { refusal: { code: 'ANSWER_UNKNOWN' } },
    });
    expect(nowhere).toMatchObject({
      isError: true,
      structuredContent: { refusal: { code: 'PATH_UNKNOWN' } },
    });
    expect(textBytes(nowhere)).toBeLessThan(1_000);
  });
});

describe('a slice of a whole answer', () => {
  const kept = (structuredContent: Json, text = 'ran: x\nexit 0: done'): AnswerKept => ({
    answer: ID,
    tool: 'env_plan',
    keptAt: '2026-12-05T10:15:00.000Z',
    text,
    structuredContent,
    isError: false,
  });

  it('reads a key with a slash as a JSON Pointer writes it, entries of an object and characters of a string', () => {
    const whole = kept({
      answer: { 'a/b': { x: 1, y: 2, z: 3 }, words: 'abcdefghij' },
    });

    expect(
      answerSlice(whole, { answer: ID, path: '/answer/a~1b', offset: 1, limit: 1 }),
    ).toMatchObject({
      structuredContent: { of: 'entries', count: 3, offset: 1, shown: 1, next: 2, slice: { y: 2 } },
    });
    expect(
      answerSlice(whole, { answer: ID, path: '/answer/words', offset: 4, limit: 3 }),
    ).toMatchObject({
      structuredContent: { of: 'characters', count: 10, shown: 3, next: 7, slice: 'efg' },
    });
    expect(answerSlice(whole, { answer: ID, path: '/answer/a~1b/y' })).toMatchObject({
      structuredContent: { of: 'value', slice: 2 },
    });
  });

  it('says nothing follows past the end, and cuts an item too long for one slice to fit, its own lists read further on', () => {
    const big = Array.from({ length: 2_000 }, (_, i) => ({ objectApiName: `Object${i}__c` }));
    const whole = kept({ answer: { list: [1, 2], items: [{ big }] } });

    const past = answerSlice(whole, { answer: ID, path: '/answer/list', offset: 5 });
    const cut = answerSlice(whole, { answer: ID, path: '/answer/items' });

    expect(past).toMatchObject({ structuredContent: { shown: 0, count: 2 } });
    expect((past as ToolResult).structuredContent.next).toBeUndefined();
    expect((past as ToolResult).content[0]?.text).toContain('Nothing of it follows these.');
    expect(jsonBytes(cut as ToolResult)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
    expect((cut as ToolResult).structuredContent.slice).toMatchObject([
      { big: { count: 2_000, truncated: true } },
    ]);
  });

  it('answers an answer it cannot cut whole, as before there was a cut, and says so in the log', async () => {
    const said: string[] = [];
    // A value JSON cannot write: nothing measures or cuts it.
    const odd: ToolResult = {
      content: [{ type: 'text', text: 'ran: x' }],
      structuredContent: { exitCode: 0, answer: { n: BigInt(1) } },
      isError: false,
    };

    const result = await boundedAnswer(odd, {
      dir: join(tmpdir(), 'never-written'),
      handle: ID,
      tool: 'seed_run',
      now: () => new Date(),
      log: (line) => said.push(line),
    });

    expect(result).toBe(odd);
    expect(said).toEqual([
      expect.stringMatching(
        /^sandforge mcp: the answer of seed_run \(mr-.+\) is given whole: it could not be cut/,
      ),
    ]);
  });

  it('cuts the answer all the same when its whole cannot be kept, saying so in the answer and the log', async () => {
    const journal = await mkdtemp(join(tmpdir(), 'mcp-digest-'));
    const notADir = join(journal, 'mcp-runs');
    await writeFile(notADir, 'a file where the folder goes');
    const said: string[] = [];
    try {
      const result = await boundedAnswer(served(bigDryRun(), bigStderr()), {
        dir: notADir,
        handle: ID,
        tool: 'clone_records',
        now: () => new Date(),
        log: (line) => said.push(line),
      });

      expect(at(result.structuredContent, 'cut', 'unkept')).toEqual(expect.any(String));
      expect(jsonBytes(result)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
      expect(said).toEqual([
        expect.stringMatching(
          /^sandforge mcp: the whole answer of clone_records \(mr-.+\) could not be kept: /,
        ),
      ]);
    } finally {
      await rm(journal, { recursive: true, force: true });
    }
  });
});
