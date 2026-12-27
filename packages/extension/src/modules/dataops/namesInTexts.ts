/**
 * What a run in the mode `everything` says of the names it read its texts
 * for (`NamesInTexts`), as the command line prints it: how many people and
 * companies, what its bound left out, and the objects whose names an org
 * refused. A bounded read is not said as a whole one: a text may then still
 * name someone.
 */

import type { NamesInTexts } from '@sandforge/shared';

import type { RunNames } from './runNames.js';

/** The report as the lines read it: one read back from storage may lack what is not a count. */
type Report = Readonly<NamesInTexts>;

/**
 * What a run says of the names it read its texts for: nothing when it held no
 * name and missed none.
 *
 * @param unread - The objects whose names could not be read, with why.
 * @param requests - The requests that read them ahead, where they are said apart.
 */
export function namesInTextsOf(
  names: Pick<RunNames, 'empty' | 'size' | 'companiesHeld' | 'past' | 'most'>,
  unread: NonNullable<Report['unread']>,
  requests?: number,
): { namesInTexts?: NamesInTexts } {
  if (names.empty && unread.length === 0) return {};
  const { past, most } = names;
  return {
    namesInTexts: {
      people: names.size,
      companies: names.companiesHeld,
      ...(past.people || past.companies ? { past: { most, ...past } } : {}),
      ...(unread.length > 0 ? { unread: unread.map((each) => ({ ...each })) } : {}),
      ...(requests !== undefined ? { requests } : {}),
    },
  };
}

/** What a text keeps of a name whatever the run holds. */
const STAYS =
  'a first or a last name alone stays, and so does the name of someone the run does not copy';

/** What the bound left out, as a phrase. */
export function pastWords({ people, companies }: NonNullable<Report['past']>): string {
  return [...(people ? ['people'] : []), ...(companies ? ['companies'] : [])].join(' and ');
}

/** The objects whose names were not read, each with why. */
const unreadWords = (unread: NonNullable<Report['unread']>): string =>
  unread.map(({ objectApiName, code }) => `${objectApiName} (${code})`).join(', ');

/** What a delta run's next one does of the texts written without a name, and what is left to do. */
function nextRunWords(unread: NonNullable<Report['unread']>): string[] {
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
    ...(changed
      ? [
          `${changed}: the next run reads only what changed since this one. Give the user read ` +
            'access to the object, to its fields and to its records, then have the texts written ' +
            'again by a full run: "Run full next time" beside the configuration, or its mode set ' +
            'to full',
        ]
      : []),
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
  const unread = result.anonymization?.namesInTexts?.unread ?? [];
  if (unread.length === 0) return undefined;
  return [
    `the names of ${unreadWords(unread)} could not be read, and a text may still say one of them`,
    ...nextRunWords(unread),
  ].join('; ');
}

/**
 * The lines of a run's results on the names of its other records.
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
  const finds = finder ? `; ${finder} finds those left in a copy` : '';
  const ahead =
    report.requests === undefined
      ? ''
      : `, ${dryRun ? 'as this dry run read them' : 'read'} in ${report.requests} ` +
        'request(s) to the source besides those of the records';
  const lines = [
    `texts ${dryRun ? 'it would read' : 'read'} for the names of the run: ` +
      `${report.people} people by first and last name, ${report.companies} company name(s) on ` +
      `the records tied to them${ahead} (${STAYS})`,
  ];
  if (report.past) {
    lines.push(
      `  more ${pastWords(report.past)} than the ${report.past.most} a run keeps the names of: a ` +
        `text may still name one of the others${finds}`,
    );
  }
  if (report.unread && report.unread.length > 0) {
    lines.push(
      '  names not read: ' +
        `${unreadWords(report.unread)}: ` +
        `a text may still name one of them, so the run is partial${finds}`,
    );
    lines.push(...nextRunWords(report.unread).map((said) => `  ${said}`));
  }
  if (report.textsLeft) {
    lines.push(
      `  ${report.textsLeft} text(s) left as the target has them: they differ from the source's, ` +
        'and a name not read could have gone over a made-up one',
    );
  }
  return lines;
}
