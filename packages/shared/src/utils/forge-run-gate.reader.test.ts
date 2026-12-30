import { describe, expect, it } from 'vitest';
import * as z from 'zod';

import { FORGE_ROOTS_MAX, FORGE_RUN_GATE_CODES, forgeRunGateStopOf } from './forge-run-gate.js';

/*
 * The stop of a run at its gate was read by a zod schema, which put zod and
 * the module of Forge's schemas in what the Forge page parses before it
 * paints. It is read by hand now, and has to take what the schema took and
 * give back what it gave. The schema is kept here as it was, with what the
 * reader made of its answer, and both read the same values: thousands of
 * stops drawn from the values each field takes, its bounds and what lies
 * just past them, some fields left out, some present with nothing in them,
 * some of another type, and keys no stop names.
 */

const OBJECT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

const stopSchema = z.object({
  code: z.enum(FORGE_RUN_GATE_CODES),
  storage: z
    .object({
      estimateMB: z.number().nonnegative(),
      remainingMB: z.number(),
      kind: z.enum(['data', 'files']).optional(),
      uncountedWrites: z
        .object({
          mb: z.number().positive(),
          runs: z.number().int().nonnegative(),
          minutes: z.number().int().positive(),
          writing: z.number().int().positive().optional(),
        })
        .optional(),
      roundingMB: z.number().positive().optional(),
    })
    .optional(),
  ceiling: z.number().int().positive().optional(),
  reason: z
    .string()
    .regex(/^[A-Z][A-Z_]{0,39}$/)
    .optional(),
  api: z
    .object({
      kind: z.enum(['requests', 'bulkBatches']),
      org: z.enum(['source', 'target']),
      estimate: z.number().int().nonnegative(),
      remaining: z.number().int(),
      drawing: z
        .object({
          share: z.number().positive().max(1),
          draw: z.enum(['uniform', 'recent', 'oldest']),
          restricted: z.boolean().optional(),
        })
        .optional(),
      reading: z.object({ bound: z.number().int().positive() }).optional(),
    })
    .optional(),
  readBound: z
    .object({
      bound: z.number().int().positive(),
      objects: z
        .array(
          z.object({
            objectApiName: z.string().min(1).max(255),
            rows: z.number().int().nonnegative(),
          }),
        )
        .min(1)
        .max(200),
      of: z.literal('roots').optional(),
    })
    .optional(),
  roots: z
    .object({
      objectApiName: z.string().regex(OBJECT_NAME),
      cap: z.number().int().min(1).max(FORGE_ROOTS_MAX).optional(),
      total: z.number().int().nonnegative().optional(),
      fits: z.number().int().min(1).max(FORGE_ROOTS_MAX).optional(),
      ordered: z.literal(true).optional(),
      named: z.literal(true).optional(),
      notCloned: z.enum(['copy', 'series', 'platform', 'both']).optional(),
      plan: z.enum(['gone', 'otherOrg', 'otherQuery', 'changed']).optional(),
    })
    .optional(),
  sample: z
    .object({
      needMB: z.number().nonnegative().optional(),
      budgetMB: z.number().nonnegative().optional(),
      heaviest: z.array(z.string().min(1).max(255)).max(20).optional(),
      limitedBy: z
        .enum([
          'storage',
          'within',
          'maxTotal',
          'targetRequests',
          'bulkBatches',
          'sourceRequests',
          'heavyRoots',
          'whole',
          'draw',
        ])
        .optional(),
      rows: z.number().int().nonnegative().optional(),
      most: z.number().int().nonnegative().optional(),
      plan: z.enum(['gone', 'changed', 'otherOrg', 'otherSetup', 'otherSha']).optional(),
      fittedMB: z.number().nonnegative().optional(),
      holdsMB: z.number().nonnegative().optional(),
      requests: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

const SAMPLE_CODES = new Set([
  'SAMPLE_STORAGE_UNREAD',
  'SAMPLE_CANNOT_FIT',
  'SAMPLE_TOO_LARGE',
  'SAMPLE_PLAN_MISMATCH',
  'SAMPLE_PLAN_GONE',
  'SAMPLE_DRAW_INVALID',
  'SAMPLE_DRAW_EMPTY',
  'STORAGE_EXCEEDED',
]);
const ROOTS_CODES = new Set([
  'ROOTS_QUERY_REFUSED',
  'NO_ROOTS',
  'ROOTS_EXCEEDED',
  'ROOTS_PLAN_MISMATCH',
  'ROOTS_PLAN_GONE',
]);

/** The stop as the schema read it. */
function stopAsTheSchemaRead(value: unknown): unknown {
  const parsed = stopSchema.safeParse(value);
  if (!parsed.success) return null;
  const { code, storage, ceiling, reason, api, readBound, sample, roots } = parsed.data;
  return {
    code,
    ...(storage
      ? {
          storage: {
            estimateMB: storage.estimateMB,
            remainingMB: storage.remainingMB,
            ...(storage.kind !== undefined ? { kind: storage.kind } : {}),
            ...(storage.uncountedWrites !== undefined
              ? { uncountedWrites: storage.uncountedWrites }
              : {}),
            ...(storage.roundingMB !== undefined ? { roundingMB: storage.roundingMB } : {}),
          },
        }
      : {}),
    ...(ceiling !== undefined ? { ceiling } : {}),
    ...(reason !== undefined && code === 'CHECKPOINT_REFUSED' ? { reason } : {}),
    ...(api && code === 'API_BUDGET_EXCEEDED' ? { api } : {}),
    ...(readBound && code === 'READ_BOUND_EXCEEDED' ? { readBound } : {}),
    ...(sample && SAMPLE_CODES.has(code) ? { sample } : {}),
    ...(roots && (ROOTS_CODES.has(code) || code === 'STORAGE_EXCEEDED') ? { roots } : {}),
  };
}

/** A generator of numbers in [0, 1), the same each run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Draw = (random: () => number) => unknown;

const pick = <T>(random: () => number, values: readonly T[]): T =>
  values[Math.floor(random() * values.length)] as T;

/** Values of no field's type, or past every field's bounds. */
const STRAY: readonly unknown[] = [
  undefined,
  null,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  2 ** 53,
  -(2 ** 53),
  '1',
  '',
  'x',
  true,
  false,
  [],
  {},
  -1,
  0.5,
];

/** A field's value: mostly one it takes, sometimes one just past its bounds, or a stray one. */
const field =
  (takes: readonly unknown[], past: readonly unknown[] = []): Draw =>
  (random) => {
    const roll = random();
    if (roll < 0.9) return pick(random, takes);
    return roll < 0.95 && past.length > 0 ? pick(random, past) : pick(random, STRAY);
  };

/** Marks a key left out of the object drawn. */
const LEFT_OUT = Symbol('left out');

/** A part of an object, present only so often. */
const sometimes =
  (draw: Draw, present: number): Draw =>
  (random) =>
    random() < present ? draw(random) : LEFT_OUT;

/** An object of `fields`, some left out, some present with nothing in them, some extra. */
const object =
  (fields: Record<string, Draw>): Draw =>
  (random) => {
    if (random() < 0.02) return pick(random, STRAY);
    const drawn: Record<string, unknown> = {};
    for (const [key, draw] of Object.entries(fields)) {
      const roll = random();
      if (roll < 0.05) continue;
      if (roll < 0.07) {
        drawn[key] = undefined;
        continue;
      }
      const value = draw(random);
      if (value !== LEFT_OUT) drawn[key] = value;
    }
    if (random() < 0.1) drawn.extra = pick(random, STRAY);
    return drawn;
  };

/** An array of `item`, at one of `lengths`. */
const array =
  (item: Draw, lengths: readonly number[]): Draw =>
  (random) => {
    if (random() < 0.03) return pick(random, STRAY);
    return Array.from({ length: pick(random, lengths) }, () => item(random));
  };

const MB = [0, -0, 0.25, 1, 3.6, 1e6];
const NEGATIVE_MB = [-2, -0.5];
const WHOLE = [0, 1, 2, 7, 200, 2_000, Number.MAX_SAFE_INTEGER];
const NOT_WHOLE = [-3, 1.5, 2_001];
const NAMES = ['Account', 'Region__c', 'A', 'a'.repeat(80)];
const NOT_NAMES = ['a'.repeat(81), '1Account', 'Acc-ount'];
// A name of emoji is as long as zod counts it: one character each, two UTF-16 units.
const LABELS = [
  'Account',
  'x',
  'a'.repeat(255),
  '😀'.repeat(255),
  '\uD83D',
  `${'a'.repeat(254)}😀`,
];
const NOT_LABELS = ['a'.repeat(256), '', '😀'.repeat(256)];

const drawStop = object({
  // The codes whose stop keeps a part of its own come up more often.
  code: field(
    [
      ...FORGE_RUN_GATE_CODES,
      ...Array.from({ length: 4 }, () => [
        'API_BUDGET_EXCEEDED',
        'READ_BOUND_EXCEEDED',
        'CHECKPOINT_REFUSED',
        'STORAGE_EXCEEDED',
      ]).flat(),
    ],
    ['EXECUTE_ERROR', 'production_target'],
  ),
  storage: sometimes(
    object({
      estimateMB: field(MB, NEGATIVE_MB),
      remainingMB: field([...MB, ...NEGATIVE_MB]),
      kind: field(['data', 'files'], ['logs']),
      uncountedWrites: sometimes(
        object({
          mb: field(MB.slice(2), [0, -0]),
          runs: field(WHOLE, NOT_WHOLE.slice(0, 2)),
          minutes: field(WHOLE.slice(1), [0, ...NOT_WHOLE]),
          writing: sometimes(field(WHOLE.slice(1), [0]), 0.5),
        }),
        0.5,
      ),
      roundingMB: sometimes(field(MB.slice(2), [0]), 0.5),
    }),
    0.35,
  ),
  ceiling: sometimes(field(WHOLE.slice(1), [0, ...NOT_WHOLE]), 0.35),
  reason: sometimes(
    field(['DISK', 'RUN_WRITING', 'A'.repeat(40)], ['disk', 'The disk is full', 'A'.repeat(41)]),
    0.35,
  ),
  api: sometimes(
    object({
      kind: field(['requests', 'bulkBatches'], ['calls']),
      org: field(['source', 'target'], ['both']),
      estimate: field(WHOLE, NOT_WHOLE.slice(0, 2)),
      remaining: field([...WHOLE, -3], [1.5]),
      drawing: sometimes(
        object({
          share: field([0.1, 1, 0.5], [1.0001, 0]),
          draw: field(['uniform', 'recent', 'oldest'], ['newest']),
          restricted: sometimes(field([true, false], ['yes']), 0.5),
        }),
        0.5,
      ),
      reading: sometimes(object({ bound: field(WHOLE.slice(1), [0]) }), 0.5),
    }),
    0.35,
  ),
  readBound: sometimes(
    object({
      bound: field(WHOLE.slice(1), [0, ...NOT_WHOLE]),
      // As many objects as a stop names at most, and one more, each as it should be.
      objects: (random) =>
        random() < 0.1
          ? Array.from({ length: pick(random, [200, 201]) }, (_, i) => ({
              objectApiName: `O${i}`,
              rows: i,
            }))
          : array(
              object({ objectApiName: field(LABELS, NOT_LABELS), rows: field(WHOLE) }),
              [1, 2, 3, 0],
            )(random),
      of: sometimes(field(['roots'], ['records']), 0.5),
    }),
    0.35,
  ),
  roots: sometimes(
    object({
      objectApiName: field(NAMES, NOT_NAMES),
      cap: sometimes(field([1, 200, 2_000], [0, 2_001]), 0.5),
      total: sometimes(field(WHOLE, NOT_WHOLE), 0.5),
      fits: sometimes(field([1, 200, 2_000], [0, 2_001]), 0.5),
      ordered: sometimes(field([true], [false]), 0.5),
      named: sometimes(field([true], [false]), 0.5),
      notCloned: sometimes(field(['copy', 'series', 'platform', 'both'], ['event']), 0.5),
      plan: sometimes(field(['gone', 'otherOrg', 'otherQuery', 'changed'], ['otherSha']), 0.5),
    }),
    0.35,
  ),
  sample: sometimes(
    object({
      needMB: sometimes(field(MB, NEGATIVE_MB), 0.5),
      budgetMB: sometimes(field(MB, NEGATIVE_MB), 0.5),
      heaviest: sometimes(array(field(LABELS, NOT_LABELS), [0, 1, 20, 21]), 0.5),
      limitedBy: sometimes(
        field(
          [
            'storage',
            'within',
            'maxTotal',
            'targetRequests',
            'bulkBatches',
            'sourceRequests',
            'heavyRoots',
            'whole',
            'draw',
          ],
          ['room'],
        ),
        0.5,
      ),
      rows: sometimes(field(WHOLE, NOT_WHOLE), 0.5),
      most: sometimes(field(WHOLE, NOT_WHOLE), 0.5),
      plan: sometimes(
        field(['gone', 'changed', 'otherOrg', 'otherSetup', 'otherSha'], ['otherQuery']),
        0.5,
      ),
      fittedMB: sometimes(field(MB, NEGATIVE_MB), 0.5),
      holdsMB: sometimes(field(MB, NEGATIVE_MB), 0.5),
      requests: sometimes(field(WHOLE, NOT_WHOLE), 0.5),
    }),
    0.35,
  ),
});

describe('the stop of a run at its gate, read without zod', () => {
  it('takes and gives back what the schema it was read by took and gave', () => {
    const random = seeded(65);
    const taken = new Map<string, number>();
    let refused = 0;
    for (let i = 0; i < 40_000; i += 1) {
      const value = drawStop(random);
      const expected = stopAsTheSchemaRead(value);
      const read = forgeRunGateStopOf(value);
      expect(read, JSON.stringify(value)).toStrictEqual(expected);
      if (read === null) refused += 1;
      else for (const key of Object.keys(read)) taken.set(key, (taken.get(key) ?? 0) + 1);
    }
    // Neither side always refuses nor always takes, and every part of a stop
    // was read at least a hundred times.
    expect(refused).toBeGreaterThan(1_000);
    expect(taken.get('code')).toBeGreaterThan(1_000);
    for (const key of ['storage', 'ceiling', 'reason', 'api', 'readBound', 'roots', 'sample']) {
      expect(taken.get(key) ?? 0, key).toBeGreaterThan(100);
    }
  });

  it('keeps a part present with nothing in it as the schema kept it, and reads a key a prototype holds', () => {
    const values: unknown[] = [
      { code: 'STORAGE_EXCEEDED', storage: { estimateMB: 1, remainingMB: 0, kind: undefined } },
      {
        code: 'STORAGE_EXCEEDED',
        storage: {
          estimateMB: 1,
          remainingMB: 0,
          uncountedWrites: { mb: 1, runs: 1, minutes: 1, writing: undefined },
        },
      },
      {
        code: 'API_BUDGET_EXCEEDED',
        api: { kind: 'requests', org: 'target', estimate: 1, remaining: 0, reading: undefined },
      },
      { code: 'SAMPLE_CANNOT_FIT', sample: { needMB: undefined, heaviest: [] } },
      Object.create({ code: 'NO_ROOTS' }) as unknown,
      { code: 'NO_ROOTS', __proto__: { roots: { objectApiName: 'Account' } } },
      [],
      'PRODUCTION_TARGET',
    ];
    for (const value of values) {
      expect(forgeRunGateStopOf(value)).toStrictEqual(stopAsTheSchemaRead(value));
    }
  });
});
