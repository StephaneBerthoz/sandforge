/**
 * What a clone's result says of the links its records went without because
 * the record each names is not in the clone, the rows it left aside for want
 * of one, and the records whose owner the target holds inactive.
 *
 * The clone gives each among its `errors`, counted neither failed nor
 * attempted, as the row was written or was never to be: an environment that
 * read the failures alone said "applied" of contacts with no account. Read
 * back here to the object, the field and how many, never the words of the
 * report, which may name a record.
 */
import { z } from 'zod';
import { API_NAME_RE } from '../removal/sweepCli.js';

/** `result.errors` of a clone, as the links are read from it: a report of another shape says none. */
export const cloneReportsSchema = z.array(
  z.object({
    objectApiName: z.string().min(1),
    failedCount: z.number().int().nonnegative(),
    samples: z.array(z.unknown()).optional(),
  }),
);

export type CloneReports = z.infer<typeof cloneReportsSchema>;

/** A sample of a report: the record or the field it is about, and what is said of it. */
export const reportSampleSchema = z.object({
  recordSummary: z.string(),
  messages: z.array(z.string()),
});

/** `AccountId → Account (2 records)`, as `ForgeExecutor.ts` writes it: the object when it is told. */
const SUMMARY = /^(\w+)(?: → (\w+))? \((\d+) records?\)$/;

/** A link as its line says it: the field, the object it names, the rows it is said of. */
interface Link {
  objectApiName: string;
  field: string;
  /** `the Account it names`, or `the record it names` when the object is not told. */
  named: string;
  rows: number;
  dryRun: boolean;
}

const rowsOf = (rows: number): string => `${rows} row${rows === 1 ? '' : 's'}`;

const emptied =
  (why: string) =>
  ({ objectApiName, field, named, rows, dryRun }: Link): string =>
    `${objectApiName}: ${dryRun ? 'would be written' : 'written'} without ${field} on ` +
    `${rowsOf(rows)}: ${named} ${why}`;

/**
 * What a report without a failure says, by how its message starts, and the
 * line said of it. One of another start — rows the platform writes itself,
 * calls made smaller — empties no link, and is not said here.
 */
const KINDS: ReadonlyArray<{ starts: RegExp; line: (link: Link) => string }> = [
  {
    starts: /^Written without \w+: the target holds no record of these ids, outside the run/,
    line: emptied('is not in the clone, nor in the org to fill'),
  },
  {
    starts: /^Written without \w+: the record it names is one the run holds back or leaves aside/,
    line: emptied('is one the clone holds back or leaves aside'),
  },
  {
    starts: /^Written with the lookup empty: /,
    line: emptied('is not in the clone'),
  },
  {
    starts: /^Left aside, not written: /,
    line: ({ objectApiName, field, named, rows, dryRun }) =>
      `${objectApiName}: ${rowsOf(rows)} ${dryRun ? 'would be left aside' : 'left aside'}, ` +
      `not written: ${field} may not be left empty, and ${named} is not in the clone`,
  },
  {
    starts: /^Written with the user the run writes as for owner: /,
    line: ({ objectApiName, rows, dryRun }) =>
      `${objectApiName}: ${rowsOf(rows)} ${dryRun ? 'would be written' : 'written'} with ` +
      'the user the clone writes as for owner: the org to fill holds their owners inactive',
  },
];

/**
 * What an environment's plan and its apply say of them, a line an object, a
 * link and why, the rows of a link said more than once counted together.
 */
export function linksLeftEmptyNotes(reports: CloneReports | undefined, dryRun: boolean): string[] {
  const links = new Map<string, { link: Link; line: (link: Link) => string }>();
  for (const { objectApiName, failedCount, samples = [] } of reports ?? []) {
    if (failedCount > 0 || !API_NAME_RE.test(objectApiName)) continue;
    for (const each of samples) {
      const sample = reportSampleSchema.safeParse(each);
      if (!sample.success) continue;
      const { recordSummary, messages } = sample.data;
      const kind = KINDS.findIndex(({ starts }) => starts.test(messages[0] ?? ''));
      const [, field, parent, rows] = SUMMARY.exec(recordSummary) ?? [];
      if (kind < 0 || field === undefined || rows === undefined) continue;
      const key = `${kind} ${objectApiName}.${field} ${parent ?? ''}`;
      const seen = links.get(key)?.link.rows ?? 0;
      links.set(key, {
        link: {
          objectApiName,
          field,
          named: `the ${parent ?? 'record'} it names`,
          rows: seen + Number(rows),
          dryRun,
        },
        line: KINDS[kind].line,
      });
    }
  }
  return [...links.values()].map(({ link, line }) => line(link));
}
