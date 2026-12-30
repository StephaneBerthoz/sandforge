/**
 * What a run in the mode `everything` says of the names it read its texts
 * for (`NamesInTexts`), as the command line prints it: how many people and
 * companies, what its bound left out, and the objects whose names an org
 * refused. A bounded read is not said as a whole one: a text may then still
 * name someone.
 */

import type { NamesInTexts } from '@sandforge/shared';

import { NAME_HIDDEN } from './hiddenNames.js';
import type { RunNames } from './runNames.js';

/** The report as the lines read it: one read back from storage may lack what is not a count. */
type Report = Readonly<NamesInTexts>;

/**
 * What a run says of the names it read its texts for: nothing when it held no
 * name, missed none and looked for users too.
 *
 * @param unread - The objects whose names could not be read, with why.
 * @param read - The requests that read them ahead, where they are said apart,
 *   whether they were read in whole tables (`NamesInTexts.wholeTables`), and
 *   whether the run keeps the owners by name (`NamesInTexts.ownersKept`).
 */
export function namesInTextsOf(
  names: Pick<RunNames, 'empty' | 'size' | 'companiesHeld' | 'sendersApart' | 'past' | 'most'>,
  unread: NonNullable<Report['unread']>,
  {
    requests,
    wholeTables = false,
    ownersKept = false,
  }: { requests?: number; wholeTables?: boolean; ownersKept?: boolean } = {},
): { namesInTexts?: NamesInTexts } {
  if (names.empty && unread.length === 0 && !ownersKept) return {};
  const { past, most, sendersApart } = names;
  return {
    namesInTexts: {
      people: names.size,
      companies: names.companiesHeld,
      ...(sendersApart > 0 ? { sendersApart } : {}),
      ...(wholeTables ? { wholeTables } : {}),
      ...(ownersKept ? { ownersKept } : {}),
      ...(past.people || past.companies ? { past: { most, ...past } } : {}),
      ...(unread.length > 0 ? { unread: unread.map((each) => ({ ...each })) } : {}),
      ...(requests !== undefined ? { requests } : {}),
    },
  };
}

/** What a text keeps of the names a run holds, said as a clause the rest of what stays follows. */
export const NAME_ALONE_STAYS =
  'the first or last name alone of someone the record is not about stays, but for a last name ' +
  'after a title such as Mrs';

/**
 * Whose names a run read its texts for, and what a text keeps of a name
 * whatever the run holds: those of whole tables (`NamesInTexts.wholeTables`),
 * records it does not copy included, or those of the records it copies and of
 * the people these point at.
 */
const WHOSE = {
  wholeTables: {
    of: 'the names read in the source',
    besides: ', those of records the run does not copy included',
    stays: `${NAME_ALONE_STAYS}, and so does a name the run did not read`,
  },
  run: {
    of: 'the names of the run',
    besides: '',
    stays:
      `${NAME_ALONE_STAYS}, and so does the name of someone the run does not copy and none of ` +
      'its records points at',
  },
} as const;

/**
 * What a clone that keeps the owners by name says of its texts, before it
 * runs and after: it looks for no user in them, whoever its records point at.
 */
export const USERS_LEFT_NAMED =
  'the names of users stay in the texts, those its records point at included, as the run keeps ' +
  'the same owners: --owners me has them replaced, each record then going to the user who runs it';

/**
 * How many names whoever wrote in gave are looked for in the texts about
 * their own message alone, as a run's results and a verification say it.
 */
export function sendersApartWords(count: number): string {
  return (
    `${count} name(s) given on a web form or by an email's sender, with an address that does not ` +
    'say the name is theirs, looked for in the texts about their own message alone: a text about ' +
    'something else may still say one'
  );
}

/** What the bound left out, as a phrase. */
export function pastWords({ people, companies }: NonNullable<Report['past']>): string {
  return [...(people ? ['people'] : []), ...(companies ? ['companies'] : [])].join(' and ');
}

/** The objects whose names were not read, each with why. */
const unreadWords = (unread: NonNullable<Report['unread']>): string =>
  unread.map(({ objectApiName, code }) => `${objectApiName} (${code})`).join(', ');

/** What a delta run's next one does of the texts not written for a name, and what is left to do. */
function nextRunWords({ unread = [], textsLeft }: Pick<Report, 'unread' | 'textsLeft'>): string[] {
  const named = (next: 'again' | 'changed'): string =>
    unread
      .filter((each) => each.next === next)
      .map(({ objectApiName }) => objectApiName)
      .join(', ');
  const [again, changed] = [named('again'), named('changed')];
  return [
    ...(again
      ? [
          `${again}: the failure may pass, so the next run reads the same records again, once, ` +
            'for their texts to be written with these names',
        ]
      : []),
    ...(changed && textsLeft !== 0
      ? [
          `${changed}: the next run reads only what changed since this one. Give the user read ` +
            'access to the object, to its fields and to its records, then have the texts written ' +
            'by a full run: "Run full next time" beside the configuration, or its mode set to full',
        ]
      : []),
  ];
}

/** Whether the names of an object were not read for a field its user does not see. */
const isHidden = ({ code }: NonNullable<Report['unread']>[number]): boolean => code === NAME_HIDDEN;

/**
 * Why the hidden names were not read, and the access that has them looked for,
 * unless what the run did not write, or what the next one does, gives it.
 */
function hiddenWords({ unread = [], textsLeft }: Report, dryRun: boolean): string[] {
  const objects = unread
    .filter((each) => isHidden(each) && each.next !== 'changed')
    .map(({ objectApiName }) => objectApiName);
  if (objects.length === 0) return [];
  const why =
    `  ${objects.join(', ')}: the user this run reads with does not see a field that holds these ` +
    'names, the first or the last name of a person';
  if (textsLeft) return [why];
  const access = `${why}. Give them Read access to both (field-level security)`;
  if (dryRun) return [`${access} before the run, for it to look for these names`];
  return [
    `${access}, and the next run looks for these names` +
      // A Sync writes no text that may say one: there is none to write again.
      (textsLeft === undefined
        ? '; what this one wrote keeps its texts until a run writes them again'
        : ''),
  ];
}

/**
 * What a Sync run says of the names it could not read where no page shows its
 * results: a schedule's notification, a pipeline's step. Partial for them
 * alone, a schedule announced "some records failed" of a run the target
 * refused nothing. Nothing when it read them all.
 *
 * @param result - The run's result, with what it anonymized.
 */
export function namesNotReadSaid(result: {
  anonymization?: { namesInTexts?: Report };
}): string | undefined {
  const { unread = [], textsLeft } = result.anonymization?.namesInTexts ?? {};
  if (unread.length === 0) return undefined;
  return [
    `the names of ${unreadWords(unread)} could not be read` +
      (textsLeft ? `, and ${textsLeft} text(s) that may say one of them were not written` : ''),
    ...nextRunWords({ unread, textsLeft }),
  ].join('; ');
}

/** What a Sync run did of the texts that may say a name it could not read, and what writes them. */
function textsLeftLines(report: Pick<Report, 'unread' | 'textsLeft'>, dryRun: boolean): string[] {
  const { textsLeft } = report;
  const next = nextRunWords(report).map((said) => `  ${said}`);
  if (!textsLeft) return next;
  const access = 'read access to these objects, to their fields and to their records';
  if (dryRun) {
    return [
      `  ${textsLeft} text(s) it would not write, as each may say one of these names, unless the ` +
        `user is given ${access} first`,
    ];
  }
  return [
    `  ${textsLeft} text(s) not written, as each may say one of these names: a record the target ` +
      'holds keeps the text it has, a new one goes without it, or with [REDACTED] where the ' +
      'target requires it',
    ...(next.length > 0
      ? next
      : [
          `  to have them written, give the user ${access}, then run it again; an insert does not ` +
            'write a record a second time: delete the records this run created first',
        ]),
  ];
}

/**
 * The lines of a run's results on the names of its other records, and whose
 * they are, as its report says it.
 *
 * @param dryRun - A dry run says what it would read.
 * @param finder - What finds a name left in a copy, where the command has it.
 */
export function namesInTextsLines(
  report: Report | undefined,
  dryRun: boolean,
  finder?: string,
): string[] {
  if (!report) return [];
  const { of, besides, stays } = WHOSE[report.wholeTables ? 'wholeTables' : 'run'];
  const finds = finder ? `; ${finder} finds those left in a copy` : '';
  const ahead =
    report.requests === undefined
      ? ''
      : `, ${dryRun ? 'as this dry run read them' : 'read'} in ${report.requests} ` +
        'request(s) to the source besides those of the records';
  const lines = [
    `texts ${dryRun ? 'it would read' : 'read'} for ${of}: ` +
      `${report.people} people by first and last name, ${report.companies} company name(s) on ` +
      `the records tied to them${besides}${ahead} (${stays})`,
  ];
  if (report.ownersKept) lines.push(`  ${USERS_LEFT_NAMED}`);
  if (report.sendersApart) lines.push(`  ${sendersApartWords(report.sendersApart)}`);
  if (report.past) {
    lines.push(
      `  more ${pastWords(report.past)} than the ${report.past.most} a run keeps the names of: a ` +
        `text may still name one of the others${finds}`,
    );
  }
  if (report.unread && report.unread.length > 0) {
    // A verification reads what the user sees: a hidden name is in none.
    const found = report.unread.every(isHidden) ? '' : finds;
    lines.push(
      `  names not read: ${unreadWords(report.unread)}: ` +
        (report.textsLeft === undefined
          ? 'a text may still name one of them, so the run'
          : 'the run') +
        ` is partial${found}`,
      ...hiddenWords(report, dryRun),
      ...textsLeftLines(report, dryRun),
    );
  }
  return lines;
}
