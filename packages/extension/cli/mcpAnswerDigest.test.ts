import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ANSWER_READ,
  BUDGET_WORDS,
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
import { answerPathOf, readAnswer, runsDirOf, stampedId, type AnswerKept } from './mcpRuns.js';

/*
 * What a call of the MCP server answers, held to what an agent's context
 * takes. The dry runs of a clone of the whole of a test org that live gates
 * kept (`testing/allDryRuns.jsonl`, its aliases and paths made generic) are
 * 100 kB of JSON each, one of them refused past --max-total as the server
 * answered it; a synthetic dry run stands for the real orgs, where one
 * answered 350 kB after 166 kB of lines.
 */

interface Kept {
  name: string;
  answer: Record<string, unknown>;
  stderr: string;
  /** Of an answer kept as the server gave it: its exit code, the line that says it, and the server's own lines. */
  exitCode?: number;
  exit?: string;
  added?: string[];
}

const ALL_DRY_RUNS: Kept[] = readFileSync(join(__dirname, 'testing', 'allDryRuns.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Kept);

const textBytes = (result: ToolResult): number => Buffer.byteLength(result.content[0]?.text ?? '');
const jsonBytes = (result: ToolResult): number =>
  Buffer.byteLength(JSON.stringify(result.structuredContent));

/** A dry run as the server answers it: the line it ran, its exit, the script's lines, its JSON. */
function served(
  answer: Record<string, unknown>,
  stderr: string,
  added: string[] = [],
  exitCode = 0,
  exit = 'exit 0: done',
): ToolResult {
  return answered(
    [
      'ran: pnpm exec tsx packages/extension/cli/sandforge-clone.ts --source SRC --target SB --depth all --dry-run --json',
      exit,
      '',
      stderr.trimEnd(),
      ...(added.length > 0 ? ['', ...added] : []),
    ],
    { exitCode, answer },
    exitCode === 1 || exitCode === 2,
  );
}

/** A dry run kept by a live gate, as the server answered it. */
const servedRun = (run: Kept): ToolResult =>
  served(run.answer, run.stderr, run.added, run.exitCode, run.exit);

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
  it('is kept once as a real run would be refused for it, by its code', () => {
    const refused = ALL_DRY_RUNS.filter(
      (run) => ((run.answer.wouldBeRefusedCodes as unknown[] | undefined) ?? []).length > 0,
    );

    expect(refused.map((run) => run.answer.wouldBeRefusedCodes)).toEqual([['MAX_TOTAL_EXCEEDED']]);
    expect(refused[0]?.exitCode).toBe(1);
  });

  it.each(ALL_DRY_RUNS.map((run) => [run.name, run] as const))(
    '(%s) is cut to the budget, its refusals, question, totals, costs and requests whole',
    (_name, run) => {
      const whole = servedRun(run);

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
        ['wouldBeRefused'],
        ['wouldBeRefusedCodes'],
      ]) {
        expect(at(answer, ...path), path.join('.')).toEqual(at(run.answer, ...path));
      }
      for (const code of (run.answer.wouldBeRefusedCodes as string[] | undefined) ?? []) {
        expect(result.content[0]?.text).toContain(`a real run would be refused (${code}): `);
      }
      expect(result.isError).toBe(whole.isError);
      const leftOut = at(run.answer, 'wholeOrg', 'leftOut', 'objects') as unknown[];
      const cut = at(answer, 'wholeOrg', 'leftOut', 'objects') as Json;
      expect(cut).toMatchObject({ count: leftOut.length, truncated: true });
      expect(cut.first).toEqual(leftOut.slice(0, (cut.first as unknown[]).length));
      expect((cut.first as unknown[]).length).toBeGreaterThan(0);
      expect(result.structuredContent.exitCode).toBe(run.exitCode ?? 0);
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

  it('keeps a refusal whole even when it alone passes the budget, each list its first item, and says it still passes', () => {
    const refusals = Array.from(
      { length: 200 },
      (_, r) => `refusal ${r} ${'of many words '.repeat(10)}`,
    );
    const result = digestAnswer(served({ ...bigDryRun(), wouldBeRefused: refusals }, 'done'), KEPT);

    expect(at(result.structuredContent, 'answer', 'wouldBeRefused')).toEqual(refusals);
    // Emptying the lists would not bring it under the budget: they keep their first item.
    expect(jsonBytes(result)).toBeGreaterThan(STRUCTURED_BUDGET);
    expect(at(result.structuredContent, 'answer', 'writePlan', 'objects')).toMatchObject({
      count: 120,
      first: [{ objectApiName: 'Object0__c' }],
      truncated: true,
    });
    expect(result.content[0]?.text).toContain(
      `Cut as far as it goes, it still passes ${BUDGET_WORDS}: what is never cut holds more.`,
    );
  });
});

/** The neutralized words of a delete the org refused, as an empty_run pass gives them. */
const DELETE_REFUSED =
  'DELETE_FAILED: Your attempt to delete A record could not be completed because it is associated with the following entitlements.: Another record\n';

/**
 * What empty_run answered on a test org, its shape kept and its words
 * neutralized: 204 passes, the 198th refused one delete in the org's words,
 * beside a preview of 1116 objects left out.
 */
function emptyRun(): Json {
  const objects = Array.from({ length: 204 }, (_, i) => (i === 197 ? 'Account' : `Object${i}__c`));
  return {
    tool: 'sandforge-empty',
    target: 'SB',
    action: 'empty',
    dryRun: false,
    preview: {
      mode: 'org',
      deleteMode: 'recycle',
      passes: objects.map((objectApiName) => ({
        objectApiName,
        records: { records: 0 },
        sent: { records: 0 },
      })),
      leftOut: Array.from({ length: 1_116 }, (_, i) => ({
        objectApiName: `Setup${i}`,
        reason: 'setup',
      })),
      refusals: [
        { code: 'standardPriceBook', objectApiName: 'Pricebook2', records: { records: 1 } },
      ],
    },
    result: {
      runId: 'em-20261205-101500-abcd',
      status: 'partial',
      passes: objects.map((objectApiName, i) =>
        i === 197
          ? {
              objectApiName,
              planned: 7,
              deleted: 6,
              gone: 0,
              refused: 1,
              reasons: [DELETE_REFUSED],
            }
          : { objectApiName, planned: 0, deleted: 0, gone: 0, refused: 0, reasons: [] },
      ),
      totals: { deleted: 10_214, gone: 0, refused: 1, notReached: 0 },
    },
  };
}

/**
 * A preview of the removal of a clone that wrote 240 objects, each changed
 * since by 50 users, with what its sweep would take, refused with each of the
 * 3 codes a removal is refused with: its refusal of the objects the user may
 * not delete names each of them.
 */
function removalPreview(): Json {
  const objects = Array.from({ length: 240 }, (_, i) => `Object${i}__c`);
  const user = (n: number) => `005${String(n).padStart(12, '0')}AAA`;
  const refused = {
    PRODUCTION_TARGET:
      'SB is a production org: a removal is refused there. Nothing was read or deleted.',
    AUTOMATION_NOT_ACCEPTED:
      'What SB runs as the records go deletes or creates other records: accept it (--accept-automation) or mute it.',
    UNDELETABLE_NOT_LEFT:
      'The user SandForge connects as may not delete the records of ' +
      `${objects.map((name) => `${name} (40 records)`).join(', ')} in SB: a removal stops before ` +
      'its first delete, unless given --leave-undeletable, which deletes the rest and leaves ' +
      'those.',
  };
  const codes = Object.keys(refused);
  return {
    tool: 'sandforge-clone',
    version: 1,
    action: 'remove-preview',
    summary: '/journal/clone-runs/clone-20261205.summary.json',
    target: 'SB',
    includeChanged: false,
    preview: {
      planned: 9_600,
      objects: objects.map((objectApiName, i) => ({
        objectApiName,
        planned: 40,
        toDelete: 38,
        alreadyGone: 1,
        changedSince: 1,
        keptChanged: 1,
        changedBy: Object.fromEntries(Array.from({ length: 50 }, (_, u) => [user(i * 100 + u), 1])),
        undeletable: 0,
        notVisible: 0,
        unread: 0,
        reasons: [],
      })),
      undeletable: objects.map((objectApiName) => ({ objectApiName, records: 40 })),
      userNames: Object.fromEntries(Array.from({ length: 300 }, (_, u) => [user(u), `User ${u}`])),
    },
    sweepListing: {
      looked: objects,
      found: objects.map((objectApiName) => ({
        objectApiName,
        count: 12,
        // A record's name runs to 255 characters.
        names: Array.from(
          { length: 20 },
          (_, n) => `${n}: ${'a record the run made, '.repeat(10)}`,
        ),
        classes: { made: 10, madeOver: 1, late: 1, untied: 0 },
      })),
      unread: objects.map((objectApiName) => ({
        objectApiName,
        reason: `INVALID_TYPE: ${'sObject type is not supported by this API. '.repeat(22)}`,
      })),
      handWork: objects.map((objectApiName) => ({ objectApiName, count: 3 })),
    },
    refusals: Object.values(refused),
    refusalCodes: codes,
    notes: Array.from(
      { length: 12 },
      (_, n) => `${n}: ${'what the removal reads first '.repeat(32)}`,
    ),
    elapsedMs: 4_000,
  };
}

describe('a refusal past the first items of a list, or under a removal’s keys', () => {
  it('keeps a pass of empty_run that the org refused a delete of under also, the org’s words with it', () => {
    const run = emptyRun();
    const result = digestAnswer(served(run, 'done', [], 3, 'exit 3: partial'), KEPT);

    expect(jsonBytes(served(run, 'done'))).toBeGreaterThan(STRUCTURED_BUDGET);
    expect(jsonBytes(result)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
    const passes = at(result.structuredContent, 'answer', 'result', 'passes') as Json;
    expect(passes).toMatchObject({ count: 204, truncated: true });
    // Positive control: the pass refused is past the first ones.
    expect((passes.first as unknown[]).length).toBeLessThan(197);
    // A pass that refused nothing and gave no reason stays left out.
    expect(passes.also).toEqual([
      {
        at: 197,
        item: {
          objectApiName: 'Account',
          planned: 7,
          deleted: 6,
          gone: 0,
          refused: 1,
          reasons: [DELETE_REFUSED],
        },
      },
    ]);
    expect(at(result.structuredContent, 'answer', 'result', 'totals')).toEqual({
      deleted: 10_214,
      gone: 0,
      refused: 1,
      notReached: 0,
    });
  });

  it('takes for a refusal a count past 0 under a key of refusal, and the org’s reasons, each alone', () => {
    const items = Array.from({ length: 400 }, (_, i) => ({
      objectApiName: `Object${i}__c`,
      planned: 10,
      deleted: 10,
      refused: 0,
      reasons: [] as string[],
      ...(i === 300 ? { deleted: 8, refused: 2 } : {}),
      ...(i === 350 ? { reasons: ['ENTITY_IS_LOCKED: the record is locked for approval'] } : {}),
    }));

    const cut = at(
      digestAnswer(served({ tool: 'sandforge-empty', passes: items }, 'done'), KEPT)
        .structuredContent,
      'answer',
      'passes',
    ) as Json;

    expect(cut).toMatchObject({ count: 400, truncated: true });
    expect((cut.first as unknown[]).length).toBeLessThan(300);
    expect(cut.also).toEqual([
      { at: 300, item: items[300] },
      { at: 350, item: items[350] },
    ]);
  });

  it.each(['failed', 'failedCount'])(
    'keeps an object of the middle of a long list whose %s says records the org refused',
    (key) => {
      const items = Array.from({ length: 2_000 }, (_, i) => ({
        objectApiName: `Object${i}__c`,
        created: 10,
        [key]: i === 1_000 ? 3 : 0,
      }));

      const { structuredContent } = digestAnswer(served({ items }, 'done', [], 3), KEPT);

      const cut = at(structuredContent, 'answer', 'items') as Json;
      expect((cut.first as unknown[]).length).toBeLessThan(1_000);
      expect(cut.also).toEqual([{ at: 1_000, item: items[1_000] }]);
    },
  );

  it('keeps the count of what failed among the entries of an object of more keys than a record holds', () => {
    const answer = {
      ...Object.fromEntries(
        Array.from({ length: 400 }, (_, i) => [`Object${i}__c`, 'x'.repeat(50)]),
      ),
      failed: 3,
    };
    const { structuredContent } = digestAnswer(served({ answer }, 'done', [], 3), KEPT);
    const cut = at(structuredContent, 'answer', 'answer') as Json;
    expect(cut).toMatchObject({ count: 401, truncated: true });
    expect(at(cut, 'first', 'failed')).toBe(3);
  });

  it('keeps every refusal of a removal preview and its code whole, its 240 heavy objects cut', () => {
    const preview = removalPreview();

    const result = digestAnswer(served(preview, 'done'), KEPT);

    expect(jsonBytes(result)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
    const answer = result.structuredContent.answer as Json;
    expect(answer.refusals).toEqual(preview.refusals);
    expect(answer.refusalCodes).toEqual(preview.refusalCodes);
    // Positive controls: a list of as many items as there are codes would be
    // cut, and a refusal naming each object is past the longest string kept.
    const notes = answer.notes as Json;
    expect(notes).toMatchObject({ count: 12, truncated: true });
    expect((notes.first as unknown[]).length).toBeLessThan(3);
    expect(String((preview.refusals as string[])[2]).length).toBeGreaterThan(5_000);
  });

  it('shows a few of the items past the first that hold a refusal, with their count, and fits', () => {
    const items = Array.from({ length: 2_000 }, (_, i) => ({
      objectApiName: `Object${i}__c`,
      refused: `the org refused the record of Object${i}__c, a rule of its own`,
    }));

    const result = digestAnswer(served({ tool: 'sandforge-seed', items }, 'done'), KEPT);

    expect(jsonBytes(result)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
    const cut = at(result.structuredContent, 'answer', 'items') as Json;
    const first = (cut.first as unknown[]).length;
    expect(cut.also).toMatchObject({ count: 2_000 - first, truncated: true });
    expect(at(cut, 'also', 'first')).toEqual(
      Array.from({ length: 10 }, (_, i) => ({ at: first + i, item: items[first + i] })),
    );
  });
});

describe('the lines of an answer', () => {
  /** 3000 lines of a run on many objects, one in `every` a line kept wherever it is. */
  const scattered = (every: number, says: (i: number) => string): string =>
    [
      'ran: pnpm exec tsx packages/extension/cli/sandforge-empty.ts --target SB --json',
      'exit 3: partial',
      '',
      ...Array.from({ length: 3_000 }, (_, i) =>
        i % every === 0
          ? says(i)
          : `Object${i}__c: deleting what the run planned, ${'a line of progress '.repeat(3)}`,
      ),
      'done in 81000ms',
    ].join('\n');
  const asAnswer = (text: string): ToolResult => ({
    content: [{ type: 'text', text }],
    structuredContent: { exitCode: 3, answer: { tool: 'sandforge-empty' } },
    isError: false,
  });

  it.each([
    [
      'a refusal counted in one line of 12',
      12,
      (i: number) => `Object${i}__c: 6 deleted, 1 refused`,
    ],
    ['the storage in one line of 20', 20, (i: number) => `Object${i}__c: storage 2 MB`],
  ])(
    'stay under the budget when the lines kept wherever they are lie scattered: %s',
    (_name, every, says) => {
      const text = scattered(every, says);

      const result = digestAnswer(asAnswer(text), KEPT);

      const cut = result.content[0]?.text ?? '';
      expect(Buffer.byteLength(text)).toBeGreaterThan(TEXT_BUDGET);
      expect(textBytes(result)).toBeLessThanOrEqual(TEXT_BUDGET);
      expect(cut.startsWith('ran: pnpm exec tsx packages/extension/cli/sandforge-empty.ts')).toBe(
        true,
      );
      expect(cut).toContain('\ndone in 81000ms\n');
      expect(cut).toMatch(/\[… \d+ lines left out: answer_read with path "lines"/);
    },
  );

  it('keeps a refusal by its code among them, wherever it is', () => {
    const text = scattered(12, (i) =>
      i === 1_500
        ? 'a real run would be refused (MAX_TOTAL_EXCEEDED): past --max-total 10000.'
        : `Object${i}__c: 6 deleted, 1 refused`,
    );

    const cut = digestAnswer(asAnswer(text), KEPT).content[0]?.text ?? '';

    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(TEXT_BUDGET);
    expect(cut).toContain(
      '\na real run would be refused (MAX_TOTAL_EXCEEDED): past --max-total 10000.\n',
    );
  });
});

describe('an answer it cannot cut under the budget', () => {
  let journal: string;
  beforeEach(async () => {
    journal = await mkdtemp(join(tmpdir(), 'mcp-digest-'));
  });
  afterEach(async () => {
    await rm(journal, { recursive: true, force: true });
  });

  it('is said so on stderr and in its text, its objects of a record’s keys kept as they are', async () => {
    // Objects of 50 keys, as many as a record holds, inside one another: nothing reads as a list.
    const record = (depth: number): Json =>
      Object.fromEntries(
        Array.from({ length: depth === 0 ? 5 : 50 }, (_, k) => [
          `Field${k}__c`,
          depth === 0 ? 'a value' : record(depth - 1),
        ]),
      );
    const said: string[] = [];

    const result = await boundedAnswer(
      served({ tool: 'sandforge-seed', nested: record(2) }, 'done'),
      {
        dir: runsDirOf(journal),
        handle: ID,
        tool: 'seed_run',
        now: () => new Date(),
        log: (line) => said.push(line),
      },
    );

    expect(jsonBytes(result)).toBeGreaterThan(STRUCTURED_BUDGET);
    expect(at(result.structuredContent, 'cut', 'at')).toEqual([]);
    expect(result.content[0]?.text).toContain(
      `Cut as far as it goes, it still passes ${BUDGET_WORDS}: what is never cut holds more.`,
    );
    expect(said).toEqual([
      expect.stringMatching(
        new RegExp(
          `^sandforge mcp: the answer of seed_run \\(${ID}\\), cut, still passes ${BUDGET_WORDS}: \\d+ bytes of text and \\d+ of JSON$`,
        ),
      ),
    ]);
  });

  it('says nothing on stderr of an answer the cut brings under the budget', async () => {
    const said: string[] = [];

    await boundedAnswer(served(bigDryRun(), bigStderr()), {
      dir: runsDirOf(journal),
      handle: ID,
      tool: 'clone_org_plan',
      now: () => new Date(),
      log: (line) => said.push(line),
    });

    expect(said).toEqual([]);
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
    expect(unknown.content[0]?.text).toMatch(/^answer_read: no answer "[^"]+" is kept on this/);

    // There, and cut short: never said to be gone.
    const cut = stampedId('mr');
    writeFileSync(answerPathOf(dir, cut), '{"answer":');
    const unread = await answerRead(dir, { answer: cut, path: '' });
    expect(unread).toMatchObject({ structuredContent: { refusal: { code: 'ANSWER_UNKNOWN' } } });
    expect(unread.content[0]?.text).toContain(
      `answer_read: the answer "${cut}" is kept on this machine and does not read. `,
    );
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

  it('reads a line too long for a slice of lines by its characters, as the slice says, path "lines/N"', () => {
    const long = `graph: left out ${'Object__c, '.repeat(4_000)}`;
    const whole = kept({ answer: {} }, `ran: x\n${long}\nexit 0: done`);

    // The slice before it stops short of it; the next one gives it, shortened.
    const before = answerSlice(whole, { answer: ID, path: 'lines' }) as ToolResult;
    const lines = answerSlice(whole, { answer: ID, path: 'lines', offset: 1 }) as ToolResult;
    const shown = (lines.structuredContent.slice as string[])[0] ?? '';
    const said =
      /\[…\d+ characters left out: answer_read with path "lines\/1" and offset (\d+) gives them\]$/.exec(
        shown,
      );
    expect(before.structuredContent).toMatchObject({ shown: 1, next: 1 });
    expect(lines.structuredContent).toMatchObject({ shown: 1, next: 2 });
    expect(said).not.toBeNull();
    const from = Number(said?.[1]);
    expect(shown.startsWith(long.slice(0, from))).toBe(true);
    let read = long.slice(0, from);
    let offset: number | undefined = from;
    let slices = 0;
    while (offset !== undefined) {
      const slice = answerSlice(whole, { answer: ID, path: 'lines/1', offset }) as ToolResult;
      expect(textBytes(slice)).toBeLessThanOrEqual(TEXT_BUDGET);
      expect(jsonBytes(slice)).toBeLessThanOrEqual(STRUCTURED_BUDGET);
      expect(slice.structuredContent).toMatchObject({ of: 'characters', count: long.length });
      read += slice.structuredContent.slice as string;
      offset = slice.structuredContent.next as number | undefined;
      slices++;
    }
    expect(read).toBe(long);
    expect(slices).toBeGreaterThan(1);
    expect(answerSlice(whole, { answer: ID, path: 'lines/3' })).toMatchObject({
      code: 'PATH_UNKNOWN',
    });
    expect(ANSWER_READ.args.safeParse({ answer: ID, path: 'lines/1' }).success).toBe(true);
    expect(ANSWER_READ.args.safeParse({ answer: ID, path: 'lines/01' }).success).toBe(false);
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
