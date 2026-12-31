import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  MutedAutomationStillRunning,
  SyncLookupsFromEarlierRunsKept,
  SyncObjectResult,
} from '@sandforge/shared';
import { linkedPastCopies, mayKeepEarlierAnonymization } from '@sandforge/shared';
import { RecordTypeGivenLine } from '../shared/RecordTypeGivenLine';
import { SyncCreateOnlyKeptLine } from './SyncCreateOnlyKeptLine';
import { LinkedWithoutLines } from '../../components/ui/LinkedWithoutLines';
import { ListPricesLeftOutLine } from '../shared/ListPricesLeftOutLine';
import { SentAgainForALockLine } from '../shared/SentAgainForALockLine';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyPart } from '../../utils/loadOnce';
import { encryptedLeftOutText } from '../../utils/encryptedLeftOut';
import { useRunNoteText } from '../../utils/useRunNotes';
import { runTimeText } from '../../utils/runTime';

/*
 * The records written again without a field, loaded once a run has some: the
 * page's first screen, held to the files it may fetch, draws none of it. Its
 * words come with the results around it.
 */
const WrittenWithoutFields = lazyPart(() =>
  withEnglish(() => import('../shared/WrittenWithoutFields'), [])().then((module) => ({
    default: module.WrittenWithoutFields,
  })),
);

/** The object linked to the ones the platform writes for the run's emails. */
const TASK = 'Task';

/** What an object's result says its write did beside its refusals. */
type WrittenResult = Pick<
  SyncObjectResult,
  | 'conflictsSettled'
  | 'delta'
  | 'linkedToExisting'
  | 'linkedToCreated'
  | 'writtenByThePlatform'
  | 'linkedWithout'
  | 'directRelations'
  | 'personContacts'
  | 'lookupsLeftOut'
  | 'lookupsSetAfter'
  | 'lookupsFromEarlierRuns'
  | 'writtenWithoutFields'
  | 'createOnlyKept'
  | 'listPricesLeftOut'
  | 'pricesAtStandard'
  | 'encryptedLeftOut'
  | 'encryptedUnread'
  | 'recordTypeGiven'
  | 'sentAgainForALock'
  | 'notSentAgain'
> &
  Partial<Pick<SyncObjectResult, 'objectApiName' | 'operation'>>;

/** Props for {@link SyncWrittenLines}. */
export interface SyncWrittenLinesProps {
  /** The object's result. */
  result: WrittenResult;
  /** Test id of the list. */
  testId: string;
  /**
   * What still ran of the run's mute (`stillRanOf`), named where the records
   * went in with another record type than the describe said.
   */
  stillRan?: readonly MutedAutomationStillRunning[] | undefined;
}

/** Why records an earlier run left without a lookup still lack it, as the line says it. */
const OWED_WHY_KEYS: Readonly<Record<SyncLookupsFromEarlierRunsKept['reason'], string>> = {
  parentNotCopied: 'sync.written.owedWhy.parentNotCopied',
  unread: 'sync.written.owedWhy.unread',
  notInTarget: 'sync.written.owedWhy.notInTarget',
  limit: 'sync.written.owedWhy.limit',
  notSet: 'sync.written.owedWhy.notSet',
  notReached: 'sync.written.owedWhy.notReached',
};

/** Whether an object's write did anything {@link SyncWrittenLines} says. */
export function hasWrittenLines(result: WrittenResult): boolean {
  return (
    result.conflictsSettled !== undefined ||
    result.linkedToExisting !== undefined ||
    result.linkedToCreated !== undefined ||
    result.writtenByThePlatform !== undefined ||
    result.directRelations !== undefined ||
    result.personContacts !== undefined ||
    (result.lookupsLeftOut?.length ?? 0) > 0 ||
    result.lookupsSetAfter !== undefined ||
    result.lookupsFromEarlierRuns !== undefined ||
    result.writtenWithoutFields !== undefined ||
    result.createOnlyKept !== undefined ||
    result.listPricesLeftOut !== undefined ||
    result.pricesAtStandard !== undefined ||
    (result.encryptedLeftOut?.length ?? 0) > 0 ||
    (result.recordTypeGiven?.rows ?? 0) > 0 ||
    (result.sentAgainForALock?.rows ?? 0) > 0 ||
    result.notSentAgain !== undefined
  );
}

/**
 * Of an object's records its result counts skipped, those the run linked
 * rather than wrote: refused as a duplicate of a record the target holds, one
 * this run created included, or
 * the contact roles the platform wrote with their opportunity, the tasks it
 * wrote for their email, the relations it made of a contact with its account, or the contacts it wrote with person
 * accounts. Counted apart from what it skipped, as the lines under the counts
 * say them.
 */
export function linkedOf(
  result: Pick<
    SyncObjectResult,
    | 'linkedToExisting'
    | 'linkedToCreated'
    | 'writtenByThePlatform'
    | 'directRelations'
    | 'personContacts'
  >,
): number {
  return (
    (result.linkedToExisting?.records ?? 0) +
    (result.linkedToCreated?.records ?? 0) +
    (result.writtenByThePlatform?.records ?? 0) +
    (result.directRelations?.records ?? 0) +
    (result.personContacts?.records ?? 0)
  );
}

/**
 * What an object's write did that no refusal says, beside its other lines on
 * the results step, the Quick Sync results and the history detail: the
 * records that held other values in the target, and what the strategy decided
 * — with, where the object was read whole for a changed anonymization, that a
 * value kept may be what an earlier run wrote in clear —, the records linked to one the target already holds rather than written, those
 * written without lookups they held, with why, those given lookups at an
 * object written after them, those written again without the fields the
 * target refused them on, those that keep the target's own value of a field
 * it takes only as a record is created, the encrypted fields every record went without,
 * read masked from the source, the record type the target gave those it
 * created without one, the records sent again for a lock, and what became
 * of the lookups an earlier run left owed on records it created, in the
 * panel's language.
 *
 * Each was a sentence among the object's errors, which the pages list as
 * refusals: "1 × LINKED_TO_EXISTING", "1 × 12 record(s) written without
 * OwnerId" and "1 × 2 record(s) written again without the fields the target
 * refused them on" in red, in English, under a run that had succeeded.
 */
export const SyncWrittenLines: React.FC<SyncWrittenLinesProps> = ({ result, testId, stillRan }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  if (!hasWrittenLines(result)) return null;
  const conflicts = result.conflictsSettled;
  const linked = result.linkedToExisting;
  const linkedToHeld = linkedPastCopies(linked?.records ?? 0, linked?.copies);
  const toCreated = result.linkedToCreated;
  const byThePlatform = result.writtenByThePlatform;
  const tasks = result.objectApiName === TASK;
  const relations = result.directRelations;
  const persons = result.personContacts;
  const setAfter = result.lookupsSetAfter;
  const owed = result.lookupsFromEarlierRuns;
  const without = result.writtenWithoutFields;
  /** The target's words, or the run's own reason, after a line that names them. */
  const words = (refusal: string | undefined): React.ReactNode =>
    refusal === undefined ? null : (
      <>
        {` ${t('runResults.targetWords')} `}
        <span className="font-mono wrap-break-word">{noteText(refusal)}</span>
      </>
    );
  const encrypted = result.encryptedLeftOut ?? [];
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-text-secondary" data-testid={testId}>
      {result.notSentAgain && (
        <li className="text-status-warning" data-testid={`${testId}-notSentAgain`}>
          {t('sync.written.notSentAgain', { count: result.notSentAgain.records })}
          {result.notSentAgain.runAgain &&
            ` ${t(`sync.written.notSentAgainThen.${result.notSentAgain.runAgain}`)}`}
          {words(result.notSentAgain.refusal)}
        </li>
      )}
      {encrypted.length > 0 && (
        <li className="text-status-warning" data-testid={`${testId}-encrypted`}>
          {encryptedLeftOutText(t, encrypted, result.encryptedUnread)}
        </li>
      )}
      {conflicts && (
        <li data-testid={`${testId}-conflicts`}>
          {t('sync.written.conflicts', {
            count: conflicts.records,
            kept: conflicts.kept,
            strategy: t(`sync.conflicts.${conflicts.strategy}`),
            fields: conflicts.fields.join(', '),
          })}
        </li>
      )}
      {conflicts &&
        conflicts.kept > 0 &&
        mayKeepEarlierAnonymization(result.delta, conflicts.strategy) && (
          <li className="text-status-warning" data-testid={`${testId}-conflictsAnonymized`}>
            {t('sync.written.conflictsAfterAnonymization', {
              strategy: t('sync.conflicts.source_wins'),
            })}
          </li>
        )}
      {linked && linkedToHeld > 0 && (
        <li data-testid={`${testId}-linked`}>
          {t('sync.written.linked', { count: linkedToHeld })}
          {words(linked.refusal)}
        </li>
      )}
      {linked?.copies?.map(({ records, runAt }, at) => (
        <li key={runAt} data-testid={`${testId}-linkedToCopy`}>
          {t('sync.written.linkedToCopy', { count: records, time: runTimeText(t, runAt) })}
          {linkedToHeld === 0 && at === 0 && words(linked.refusal)}
        </li>
      ))}
      {toCreated && (
        <li data-testid={`${testId}-linkedToCreated`}>
          {t('sync.written.linkedToCreated', { count: toCreated.records })}
          {words(toCreated.refusal)}
        </li>
      )}
      {byThePlatform && (
        <li data-testid={`${testId}-byThePlatform`}>
          {t(tasks ? 'sync.written.tasksByThePlatform' : 'sync.written.byThePlatform', {
            count: byThePlatform.records,
            given: byThePlatform.given,
          })}
          {words(byThePlatform.refusal)}
        </li>
      )}
      {(result.linkedWithout ?? []).length > 0 && (
        <li data-testid={`${testId}-linkedWithout`}>
          <LinkedWithoutLines
            left={(result.linkedWithout ?? []).map((left) => ({ ...left, objectApiName: TASK }))}
          />
        </li>
      )}
      {relations && (
        <li data-testid={`${testId}-directRelations`}>
          {t('runResults.directRelations.given', {
            count: relations.records,
            given: relations.given,
          })}
          {words(relations.refusal)}
        </li>
      )}
      {relations?.without && (
        <li data-testid={`${testId}-directRelationsWithout`}>
          {t('runResults.directRelations.without', {
            count: relations.without.records,
            fields: relations.without.fields.join(', '),
          })}
          {words(relations.without.refusal)}
        </li>
      )}
      {relations?.kept && (
        <li data-testid={`${testId}-directRelationsKept`}>
          {t('runResults.directRelations.keptHeld', {
            count: relations.kept.records,
            fields: relations.kept.fields.join(', '),
          })}
        </li>
      )}
      {persons && (
        <li data-testid={`${testId}-personContacts`}>
          {result.operation === 'delete'
            ? t('sync.written.personContactsLeft', { count: persons.records })
            : t('sync.written.personContacts', { count: persons.records, given: persons.given })}
          {words(persons.refusal)}
        </li>
      )}
      {persons?.without && (
        <li data-testid={`${testId}-personContactsWithout`}>
          {t('sync.written.personContactsWithout', {
            count: persons.without.records,
            fields: persons.without.fields.join(', '),
          })}
        </li>
      )}
      {(persons?.notReached ?? 0) > 0 && (
        <li className="text-status-warning" data-testid={`${testId}-personContactsNotReached`}>
          {t('sync.written.personContactsNotReached', { count: persons?.notReached ?? 0 })}
        </li>
      )}
      {(persons?.kept ?? 0) > 0 && (
        <li data-testid={`${testId}-personContactsKept`}>
          {t('sync.written.personContactsKept', { count: persons?.kept ?? 0 })}
        </li>
      )}
      {(result.lookupsLeftOut ?? []).map(({ records, fields, reason, refusal, runAgain }, at) => (
        <li key={`${reason}:${fields.join(',')}:${at}`} data-testid={`${testId}-${reason}`}>
          {t(`sync.written.${reason}`, { count: records, fields: fields.join(', ') })}
          {runAgain && ` ${t(`sync.written.runAgain.${runAgain}`)}`}
          {words(refusal)}
        </li>
      ))}
      {setAfter && (
        <li data-testid={`${testId}-setAfter`}>
          {t('sync.written.setAfter', {
            count: setAfter.records,
            fields: setAfter.fields.join(', '),
            objects: setAfter.after.join(', '),
          })}
        </li>
      )}
      {owed && owed.set > 0 && (
        <li data-testid={`${testId}-owedSet`}>
          {t('sync.written.owedSet', { count: owed.set, fields: owed.fields.join(', ') })}
        </li>
      )}
      {owed && owed.held > 0 && (
        <li data-testid={`${testId}-owedHeld`}>
          {t('sync.written.owedHeld', { count: owed.held, fields: owed.fields.join(', ') })}
        </li>
      )}
      {owed && (owed.gone ?? 0) > 0 && (
        <li data-testid={`${testId}-owedGone`}>
          {t('sync.written.owedGone', { count: owed.gone, fields: owed.fields.join(', ') })}
        </li>
      )}
      {(owed?.kept ?? []).map(({ records, reason, refusal }) => (
        <li key={`owed:${reason}`} data-testid={`${testId}-owed-${reason}`}>
          {t('sync.written.owedKept', {
            count: records,
            fields: owed?.fields.join(', '),
            why: t(OWED_WHY_KEYS[reason]),
          })}
          {words(refusal)}
        </li>
      ))}
      {without && (
        <li data-testid={`${testId}-withoutFields`}>
          <PartBoundary>
            <PartSuspense fallback={null}>
              <WrittenWithoutFields written={without} testId={`${testId}-withoutFields`} />
            </PartSuspense>
          </PartBoundary>
        </li>
      )}
      {/* The type the target gave the records created without one, as they
          were read back: no refusal, and not always the one its describe
          names. */}
      <RecordTypeGivenLine
        as="li"
        entry={result.recordTypeGiven}
        stage="written"
        stillRan={stillRan}
        testId={`${testId}-recordType`}
      />
      {/* Written once sent again, or refused still: the log alone said it. */}
      {result.createOnlyKept && (
        <li>
          <SyncCreateOnlyKeptLine
            kept={result.createOnlyKept}
            testId={`${testId}-createOnlyKept`}
          />
        </li>
      )}
      <ListPricesLeftOutLine
        as="li"
        lines={result.listPricesLeftOut}
        prices={result.pricesAtStandard}
        testId={`${testId}-listPricesLeftOut`}
      />
      <SentAgainForALockLine
        as="li"
        entry={result.sentAgainForALock}
        testId={`${testId}-sentAgainForALock`}
      />
    </ul>
  );
};
