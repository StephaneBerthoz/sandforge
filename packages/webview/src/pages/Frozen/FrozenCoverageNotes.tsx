import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  FrozenArchivedActivities,
  FrozenExclusionCost,
  FrozenGraphCoverage,
  FrozenLeftToThePlatform,
  FrozenPeopleNotRead,
  FrozenRootsNotRead,
  FrozenRowsOfDrafts,
  FrozenValuesNotKept,
} from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { isOfACalendar } from './calendarLeftOut';
import { fieldsCounted } from './fieldsCounted';

/** How many of the fields emptied for want of a rule are named: the manifest gives those that matter first. */
const CLEARED_NAMED = 12;

/** Props for {@link FrozenCoverageNotes}. */
export interface FrozenCoverageNotesProps {
  /** How far discovery reached. */
  graph?: FrozenGraphCoverage;
  /** Root records of the selection the extraction did not read. */
  rootsNotRead?: FrozenRootsNotRead;
  /** Objects read without the `CreatedDate <= asOf` bound. */
  unboundedObjects?: readonly string[];
  /** Objects left out because they carry files, whose bytes an extraction does not read. */
  filesLeftOut?: readonly string[];
  /** Records left out because the platform writes them, or what they depend on, itself. */
  leftToThePlatform?: readonly FrozenLeftToThePlatform[];
  /** Records held that cannot be loaded as they are, for an object `excludedObjects` leaves out. */
  exclusionCosts?: readonly FrozenExclusionCost[];
  /** Records under one in Draft, of an object discovery stopped before. */
  rowsOfDrafts?: readonly FrozenRowsOfDrafts[];
  /** Fields, as `Object.Field`, the source requires and the rules leave empty. */
  requiredLeftEmpty?: readonly string[];
  /** Per field kept without a rule, the values emptied: no word of the schema, or a contact point. */
  valuesNotKept?: readonly FrozenValuesNotKept[];
  /** Per field the rules file has no rule for, the values the dataset holds empty for it. */
  clearedWithoutARule?: readonly FrozenValuesNotKept[];
  /** Per field, the texts cut to the length it takes once redacted. */
  textsCut?: readonly FrozenValuesNotKept[];
  /** First and last names of people, as `Object.Field`, the source's user does not see. */
  hiddenNames?: readonly string[];
  /** People and companies its records point at whose name it did not read, by object. */
  peopleNotRead?: readonly FrozenPeopleNotRead[];
  /** The tasks and events the source archived, left out or taken. */
  archivedActivities?: readonly FrozenArchivedActivities[];
  /** Test id of the list. */
  testId: string;
}

/**
 * What a dataset does not hold, said where it is shown.
 *
 * A frozen dataset is used as a reference, so one that stopped short has to
 * say so: read at the default object cap, an Opportunity's dataset held nine
 * records where there were twenty-one, and nothing on the screen told.
 * Renders nothing when there is nothing to say.
 */
export const FrozenCoverageNotes: React.FC<FrozenCoverageNotesProps> = ({
  graph,
  rootsNotRead,
  unboundedObjects = [],
  filesLeftOut = [],
  leftToThePlatform = [],
  exclusionCosts = [],
  rowsOfDrafts = [],
  requiredLeftEmpty = [],
  valuesNotKept = [],
  clearedWithoutARule = [],
  textsCut = [],
  hiddenNames = [],
  peopleNotRead = [],
  archivedActivities = [],
  testId,
}) => {
  const { t } = useTranslation();
  const truncated = graph?.truncated === true;
  // One count the source refused is said: left out, no number tells it.
  const archived = (taken: boolean): string =>
    archivedActivities
      .filter((of) => of.taken === taken && of.count !== 0)
      .map((of) => `${of.objectApiName} (${of.count ?? t('frozen.coverage.archivedUncounted')})`)
      .join(', ');
  const notGiven = peopleNotRead.filter(({ past }) => past === undefined);
  const past = peopleNotRead.filter((each) => each.past !== undefined);
  const archivedLeftOut = archived(false);
  const archivedTaken = archived(true);
  const clearedNamed = clearedWithoutARule.slice(0, CLEARED_NAMED);
  const clearedMore = clearedWithoutARule.length - clearedNamed.length;
  const clearedFields =
    clearedMore > 0
      ? t('frozen.coverage.clearedMore', {
          count: clearedMore,
          formatted: formatNumber(clearedMore),
          fields: fieldsCounted(clearedNamed),
        })
      : fieldsCounted(clearedNamed);
  if (
    !truncated &&
    !rootsNotRead &&
    unboundedObjects.length === 0 &&
    filesLeftOut.length === 0 &&
    leftToThePlatform.length === 0 &&
    exclusionCosts.length === 0 &&
    rowsOfDrafts.length === 0 &&
    requiredLeftEmpty.length === 0 &&
    valuesNotKept.length === 0 &&
    clearedWithoutARule.length === 0 &&
    textsCut.length === 0 &&
    hiddenNames.length === 0 &&
    peopleNotRead.length === 0 &&
    archivedLeftOut === '' &&
    archivedTaken === ''
  ) {
    return null;
  }
  return (
    <ul className="flex flex-col gap-0.5" data-testid={testId}>
      {/* Discovery raises its cap, up to twice it, for the parents a record
          cannot be written without: past the cap, the note says why, where
          "400 objects (cap 200)" read as a cap that did not hold. Empty
          tables take no place under it, and stop discovery at the most it
          examines: "26 objects (cap 50)" named a limit it had not met. */}
      {truncated && graph && (
        <li className="text-[11px] text-status-warning">
          {t(
            graph.examined !== undefined
              ? 'frozen.coverage.truncatedExamined'
              : graph.objects > graph.maxNodes
                ? 'frozen.coverage.truncatedRaised'
                : 'frozen.coverage.truncated',
            { objects: graph.objects, maxNodes: graph.maxNodes, examined: graph.examined },
          )}
        </li>
      )}
      {rootsNotRead && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.rootsNotRead', {
            missing: rootsNotRead.missing,
            of: rootsNotRead.of,
          })}
        </li>
      )}
      {unboundedObjects.length > 0 && (
        <li className="text-[11px] text-text-secondary">
          {t('frozen.coverage.unbounded', { objects: unboundedObjects.join(', ') })}
        </li>
      )}
      {filesLeftOut.length > 0 && (
        <li className="text-[11px] text-text-secondary">
          {t('frozen.coverage.filesLeftOut', { objects: filesLeftOut.join(', ') })}
        </li>
      )}
      {archivedLeftOut !== '' && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.archivedLeftOut', { objects: archivedLeftOut })}
        </li>
      )}
      {archivedTaken !== '' && (
        <li className="text-[11px] text-text-secondary">
          {t('frozen.coverage.archivedTaken', { objects: archivedTaken })}
        </li>
      )}
      {(['leftToThePlatform', 'calendarLeftOut'] as const).map((key) => {
        const left = leftToThePlatform.filter(
          (l) => isOfACalendar(l) === (key === 'calendarLeftOut'),
        );
        return left.length > 0 ? (
          <li key={key} className="text-[11px] text-text-secondary">
            {t(`frozen.coverage.${key}`, {
              objects: left.map((l) => `${l.objectApiName} (${formatNumber(l.count)})`).join(', '),
            })}
          </li>
        ) : null;
      })}
      {leftToThePlatform.map(({ untied, count }) =>
        untied ? (
          // Said here and not by EmailRelationsUntied, which the first screen would fetch a file for.
          <li
            key={untied}
            className="text-[11px] text-text-secondary"
            data-testid={`${testId}-email-relations-untied`}
          >
            {t(`runResults.emailRelationsUntied.${untied}`, { count: formatNumber(count) })}
          </li>
        ) : null,
      )}
      {exclusionCosts.length > 0 && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.exclusionCosts', {
            objects: exclusionCosts
              .map((c) => `${c.objectApiName} (${formatNumber(c.count)}) → ${c.excludedObject}`)
              .join(', '),
          })}
        </li>
      )}
      {/* The object is in the dataset: what it lacks of it, no list tells. */}
      {rowsOfDrafts.length > 0 && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.rowsOfDrafts', {
            objects: rowsOfDrafts
              .map((of) => `${of.objectApiName} (${of.count}) → ${of.parent}`)
              .join(', '),
          })}
        </li>
      )}
      {/* Looked for in no text of the dataset, which may still say them. */}
      {hiddenNames.length > 0 && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.hiddenNames', { fields: hiddenNames.join(', ') })}
        </li>
      )}
      {valuesNotKept.length > 0 && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.valuesNotKept', { fields: fieldsCounted(valuesNotKept) })}
        </li>
      )}
      {/* An empty rules file empties every field: the first are named, the others counted. */}
      {clearedWithoutARule.length > 0 && (
        <li className="text-[11px] text-status-warning" data-testid={`${testId}-cleared`}>
          {t('frozen.coverage.clearedWithoutARule', { fields: clearedFields })}
        </li>
      )}
      {textsCut.length > 0 && (
        <li className="text-[11px] text-status-warning" data-testid={`${testId}-cut`}>
          {t('frozen.coverage.textsCut', { fields: fieldsCounted(textsCut) })}
        </li>
      )}
      {notGiven.length > 0 && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.peopleNotRead', {
            people: notGiven
              .map(({ object, people }) =>
                people === undefined ? object : `${object} (${formatNumber(people)})`,
              )
              .join(', '),
          })}
        </li>
      )}
      {past.length > 0 && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.peoplePast', {
            most: formatNumber(past[0]?.past ?? 0),
            objects: past.map(({ object }) => object).join(', '),
          })}
        </li>
      )}
      {/* Said as the dataset is frozen: a real dataset's first load asked for
          eighteen values the rules file could have settled beforehand. */}
      {requiredLeftEmpty.length > 0 && (
        <li className="text-[11px] text-status-warning">
          {t('frozen.coverage.requiredLeftEmpty', { fields: requiredLeftEmpty.join(', ') })}
        </li>
      )}
    </ul>
  );
};
