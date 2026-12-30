#!/usr/bin/env node
/**
 * What the canary says once it is through: a table of its summary, module by
 * module, and the issue a scheduled run that failed opens. Kept apart from
 * `canary.mjs`, which runs as it is loaded, so each can be tested without an
 * org.
 *
 *   node scripts/canary-report.mjs <verdict.json> <run url>
 *
 * prints that issue as `{"title", "body"}` from the file `canary.mjs` writes
 * where CANARY_VERDICT says, or from none: a run that broke before its end
 * writes no file, and the issue says that instead.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { maskIds } from './canary-mask.mjs';

/**
 * The modules the canary writes with: the step and the count that say what
 * each wrote, and the ones that say what was left once it was taken back. A
 * module whose removal the canary does not play has its records deleted by the
 * canary (`deletedBy`): the table is public, and says so, since that proves
 * nothing of the module's removal.
 */
export const MODULES = [
  {
    module: 'Forge',
    wrote: ['forge clone', 'written'],
    left: [
      ['forge remove', 'left'],
      ['forge sweep', 'left'],
    ],
  },
  {
    module: 'Frozen Dataset',
    wrote: ['frozen load', 'inserted'],
    left: [['frozen remove', 'left']],
  },
  {
    module: 'Autopilot',
    wrote: ['autopilot run', 'written'],
    left: [['autopilot remove', 'left']],
    deletedBy: 'this run, by the ids the copy gave',
  },
  { module: 'Seed', wrote: ['seed run', 'written'], left: [['seed remove', 'left']] },
  {
    module: 'An environment, from npm',
    wrote: ['env apply', 'written'],
    left: [['env destroy', 'left']],
  },
  {
    module: 'An environment, from this code',
    wrote: ['env apply, this code', 'written'],
    left: [['env destroy, this code', 'left']],
  },
  {
    module: 'DataOps masking',
    wrote: ['dataops anonymize', 'masked'],
    // Taken back by the restore: the contacts the canary then deletes are its
    // own. Read off their values: one can be neither restored nor failed.
    left: [['dataops restore', 'stillMasked']],
  },
  { module: 'Sync', wrote: ['sync first run', 'created'], left: [['sync remove', 'left']] },
];

/** The sum of the counts named: said in words when a step did not run, or could not count. */
function total(counts, named) {
  const values = named.map(([step, count]) => counts[step]?.[count]);
  if (values.some((value) => value === undefined)) return 'not run';
  if (values.some((value) => value === null)) return 'not counted';
  return String(values.reduce((sum, value) => sum + value, 0));
}

/** What is left of a module's records, and who deleted them where the module does not. */
function leftOf(counts, { left, deletedBy }) {
  const count = total(counts, left);
  return deletedBy && /^\d+$/.test(count) ? `${count}, deleted by ${deletedBy}` : count;
}

/** The counts of a run, by step, as a Markdown table with a row per module. */
export const moduleTable = (counts) =>
  [
    '| Module | Written | Left after the removal |',
    '| --- | --- | --- |',
    ...MODULES.map(
      (each) => `| ${each.module} | ${total(counts, [each.wrote])} | ${leftOf(counts, each)} |`,
    ),
  ].join('\n');

/** `keptChanged` as `kept changed`. */
const words = (key) => key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);

/**
 * The counts of a step as the issue says them: numbers, and what held or not.
 * Any other value is left out, since a word may be an org's own.
 */
const countsLine = (counts) =>
  Object.entries(counts ?? {})
    .flatMap(([key, value]) => {
      if (typeof value === 'number') return [`${words(key)} ${value}`];
      if (typeof value === 'boolean') return [`${words(key)}: ${value ? 'yes' : 'no'}`];
      return [];
    })
    .join(', ');

/**
 * The issue a failed run opens, or comments with.
 *
 * @param {{ name: string, ok: boolean, counts?: Record<string, unknown> }[] | undefined} steps
 *   Every step of the run; undefined when it broke before it could say.
 * @param {string} runUrl
 * @returns {{ title: string, body: string }}
 */
export function failureIssue(steps, runUrl) {
  const failed = (steps ?? []).filter((step) => !step.ok);
  const more = failed.length - 1;
  const title =
    failed.length === 0
      ? 'Weekly real-org run: it stopped before its checks were through'
      : `Weekly real-org run: ${failed[0].name}` +
        (more > 0 ? ` and ${more} more check${more > 1 ? 's' : ''}` : '') +
        ' failed';
  const body = [
    `SandForge's weekly run against the two Developer Editions kept for it failed: ${runUrl}`,
    '',
    ...failed.map(({ name, counts }) => {
      const line = countsLine(counts);
      return `- **${name}**${line ? `: ${line}` : ''}`;
    }),
    ...(failed.length > 0 ? [''] : []),
    // Only what stays true with nobody acting: no person is promised to answer.
    'It runs the code on `master`, which can differ from the version you installed, ' +
      'and writes to no other org. The issue closes on the next run that passes.',
  ].join('\n');
  return { title: maskIds(title), body: maskIds(body) };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [file, runUrl] = process.argv.slice(2);
  const steps = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
  console.log(JSON.stringify(failureIssue(steps, runUrl)));
}
