import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  valueRefusedOn,
  type ForgeRedatedByAutomation,
  type SyncRestoreObjectResult,
  type SyncUndeleteObjectResult,
} from '@sandforge/shared';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { withColon } from '../../i18n/typography';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { removalReasonText } from '../../utils/removalReason';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { RedatedByAutomationLine, type WrittenBy } from './RedatedByAutomationLine';

/**
 * The keys of what {@link RestoredResult} says. The title takes `{{org}}`;
 * the line of an object takes `{{object}}`, `{{restored}}` and `{{planned}}`;
 * each count left takes `{{n}}` and `{{org}}`, and `underwayUntil` `{{date}}`
 * beside. The two of the records the org may still be writing are a run's
 * removal's: a rewind and its undo wait for such a call before they begin.
 */
export interface RestoredResultWords {
  title: string;
  restored: string;
  keptChanged: string;
  /** Of the records left as changed, those someone else changed while it was still writing. */
  keptChangedDuring: string;
  alreadyGone: string;
  refused: string;
  notKept: string;
  notReached: string;
  restoredWithout: string;
  /** Records the org may still be writing, left for the next removal. */
  underway?: string;
  /** The same, when it is known from when that removal finds them written. */
  underwayUntil?: string;
}

/**
 * The keys of what {@link UndeletedResult} says. The title takes `{{org}}`;
 * the line of an object takes `{{object}}`, `{{undeleted}}` and `{{planned}}`;
 * each count left takes `{{n}}` and `{{org}}`, and `underwayUntil` `{{date}}`
 * beside. The two of the records the org may still be deleting are a run's
 * removal's: a rewind and its undo wait for such a delete before they begin.
 */
export interface UndeletedResultWords {
  title: string;
  undeleted: string;
  /** Records the recycle bin gives back no more, made again: a run's removal's alone. */
  madeAgain?: string;
  alreadyBack: string;
  goneForGood: string;
  refused: string;
  notReached: string;
  /** Records the org may still be deleting, left for the next removal. */
  underway?: string;
  /** The same, when it is known from when that removal finds them. */
  underwayUntil?: string;
  /**
   * What had gone along with them and came back with them, a run's removal's
   * alone: takes `{{org}}` and `{{along}}`, and `alongUnread` `{{org}}`,
   * `{{object}}` and `{{reason}}`.
   */
  along?: string;
  alongUnread?: string;
}

/** One object's line, said: what it did, what it left, and the org's reasons. */
interface ObjectLine {
  objectApiName: string;
  line: string;
  left: string[];
  reasons: string[];
  /** Those taken back though someone else was the last to change them. */
  redated?: ForgeRedatedByAutomation;
}

/** A count, and the key that says it when it is not zero. */
type CountSaid = readonly [count: number, key: string];

/** The reasons of an object's result, each said once in the interface language. */
function reasonsSaid(reasons: readonly string[], t: TFunction): string[] {
  return [...new Set(reasons.map((reason) => removalReasonText(reason, t)))];
}

/** What an object left, said: each count that is not zero, in its words, in the order given. */
function leftSaid(t: TFunction, org: string, counts: readonly CountSaid[]): string[] {
  return counts.flatMap(([count, key]) =>
    count > 0 ? [t(key, { n: formatNumber(count), org })] : [],
  );
}

/** The records the org may still be deleting or writing, said with when to come back for them, when known. */
function underwaySaid(
  t: TFunction,
  org: string,
  { underway = 0, retryAt }: Pick<SyncUndeleteObjectResult, 'underway' | 'retryAt'>,
  words: Pick<UndeletedResultWords, 'underway' | 'underwayUntil'>,
): string[] {
  if (underway === 0) return [];
  const n = formatNumber(underway);
  const date = formatStoredDate(retryAt, 'yyyy-MM-dd HH:mm');
  if (date !== null && words.underwayUntil) return [t(words.underwayUntil, { n, org, date })];
  return words.underway ? [t(words.underway, { n, org })] : [];
}

/**
 * The part both results share: a heading naming the section, then one line
 * per object, what it left after a middle dot, and the org's reasons beneath.
 */
const ObjectResults: React.FC<{
  /** The result it says, new with each act. */
  of: unknown;
  title: string;
  lines: ObjectLine[];
  testId: string;
  /** What wrote the records, and the names of the users read as its target's automation. */
  writtenBy?: WrittenBy;
  userNames?: Readonly<Record<string, string>> | undefined;
}> = ({ of, title, lines, testId, writtenBy, userNames }) => {
  const headingId = useId();
  const heading = useOutcomeFocus<HTMLHeadingElement>(of);
  return (
    <section
      aria-labelledby={headingId}
      data-testid={testId}
      className="flex flex-col gap-1 mt-1.5 text-[11px]"
    >
      <h4
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="text-[11px] font-semibold text-text-primary focus:outline-hidden"
      >
        {title}
      </h4>
      <ul className="flex flex-col gap-1">
        {lines.map((object) => (
          <li
            key={object.objectApiName}
            data-testid={`${testId}-${object.objectApiName}`}
            className="text-text-secondary"
          >
            {object.line}
            {object.left.length > 0 && ` · ${object.left.join(' · ')}`}
            <RedatedByAutomationLine
              redated={object.redated}
              userNames={userNames}
              {...(writtenBy ? { of: writtenBy } : {})}
              testId={`${testId}-redated-by-automation-${object.objectApiName}`}
            />
            {object.reasons.length > 0 && (
              <ul className="ml-3 mt-0.5 list-disc list-inside wrap-break-word">
                {object.reasons.map((reason) => (
                  <li key={reason}>{withoutItsStatement(reason)}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

/** Props for {@link RestoredResult}. */
export interface RestoredResultProps {
  restored: readonly SyncRestoreObjectResult[];
  /** The org written to, as the user knows it. */
  org: string;
  words: RestoredResultWords;
  /** What wrote over the records: a run unless said. */
  writtenBy?: WrittenBy;
  /** What the users read as the target's automation are called, by Id. */
  userNames?: Readonly<Record<string, string>> | undefined;
  /** Test id of the section, and the start of each object's. */
  testId: string;
}

/**
 * What a removal or a rewind gave back of what was written over, per object:
 * the records holding their earlier values again, and those it left, with
 * why — changed since, or by someone else while it was still writing, gone,
 * refused, no longer kept, not reached, given back but for fields the org no
 * longer takes, still being written. The words are the caller's, so that the removal of a Sync run
 * and a rewind each say these counts their own way.
 */
export const RestoredResult: React.FC<RestoredResultProps> = ({
  restored,
  org,
  words,
  writtenBy,
  userNames,
  testId,
}) => {
  const { t } = useTranslation();
  const lines = restored.map((object): ObjectLine => ({
    objectApiName: object.objectApiName,
    line: t(words.restored, {
      object: object.objectApiName,
      restored: formatNumber(object.restored),
      planned: formatNumber(object.planned),
    }),
    left: leftSaid(t, org, [
      [object.keptChanged - (object.keptChangedDuring ?? 0), words.keptChanged],
      [object.keptChangedDuring ?? 0, words.keptChangedDuring],
      [object.alreadyGone, words.alreadyGone],
      [object.refused, words.refused],
      [object.notKept, words.notKept],
      [object.notReached ?? 0, words.notReached],
      [object.restoredWithout ?? 0, words.restoredWithout],
    ]).concat(underwaySaid(t, org, object, words)),
    // Beneath the reasons, the records each value the org no longer takes is missing on.
    reasons: [
      ...reasonsSaid(object.reasons, t),
      ...(object.valuesRefused ?? []).map(valueRefusedOn),
    ],
    ...(object.redatedByAutomation ? { redated: object.redatedByAutomation } : {}),
  }));
  return (
    <ObjectResults
      of={restored}
      title={t(words.title, { org })}
      lines={lines}
      testId={testId}
      userNames={userNames}
      {...(writtenBy ? { writtenBy } : {})}
    />
  );
};

/** What came back with an object's records of what had gone along with them. */
function alongSaid(
  t: TFunction,
  org: string,
  { cameAlong = [] }: SyncUndeleteObjectResult,
  words: UndeletedResultWords,
): string[] {
  const read = cameAlong.filter(({ unread }) => unread === undefined);
  return [
    ...(words.along && read.length > 0
      ? [
          t(words.along, {
            org,
            along: read
              .map(
                ({ objectApiName, back, planned }) =>
                  `${withColon(objectApiName)} ${formatNumber(back)}/${formatNumber(planned)}`,
              )
              .join(', '),
          }),
        ]
      : []),
    ...cameAlong.flatMap(({ objectApiName: object, unread: reason }) =>
      words.alongUnread && reason !== undefined
        ? [t(words.alongUnread, { org, object, reason })]
        : [],
    ),
  ];
}

/** Props for {@link UndeletedResult}. */
export interface UndeletedResultProps {
  undeleted: readonly SyncUndeleteObjectResult[];
  /** The org written to, as the user knows it. */
  org: string;
  words: UndeletedResultWords;
  /** Test id of the section, and the start of each object's. */
  testId: string;
}

/**
 * What a removal or a rewind brought back from the recycle bin, per object:
 * the records back in the org, those made again under a new Id, and those it
 * left deleted, with why — back already, gone for good, refused, not reached, still being deleted. The
 * words are the caller's, as for {@link RestoredResult}.
 */
export const UndeletedResult: React.FC<UndeletedResultProps> = ({
  undeleted,
  org,
  words,
  testId,
}) => {
  const { t } = useTranslation();
  const lines = undeleted.map((object): ObjectLine => ({
    objectApiName: object.objectApiName,
    line: t(words.undeleted, {
      object: object.objectApiName,
      undeleted: formatNumber(object.undeleted),
      planned: formatNumber(object.planned),
    }),
    left: leftSaid(t, org, [
      ...(words.madeAgain ? [[object.madeAgain ?? 0, words.madeAgain] as const] : []),
      [object.alreadyBack, words.alreadyBack],
      [object.goneForGood, words.goneForGood],
      [object.refused, words.refused],
      [object.notReached ?? 0, words.notReached],
    ]).concat(underwaySaid(t, org, object, words), alongSaid(t, org, object, words)),
    reasons: reasonsSaid(object.reasons, t),
  }));
  return (
    <ObjectResults of={undeleted} title={t(words.title, { org })} lines={lines} testId={testId} />
  );
};
