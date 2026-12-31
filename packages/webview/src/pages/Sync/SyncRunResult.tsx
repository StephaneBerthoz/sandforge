import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncExecutionResult } from '@sandforge/shared';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { RunReactionPart } from '../../components/ui/RunReactionPart';
import { useRunDeletion } from '../../stores/useRunDeletionStore';
import { ForgeContactPointsResult } from '../Forge/ForgeContactPointsResult';
import { ForgeCurrenciesResult } from '../Forge/ForgeCurrenciesResult';
import { PriceCurrenciesResult } from '../Forge/PriceCurrenciesResult';
import { stillRanOf } from '../shared/RecordTypeGivenLine';
import { SyncAnonymizedLine } from './SyncAnonymizedLine';
import { SyncDeltaLine } from './SyncDeltaLine';
import { SyncFilesLine, SyncFilesSummary } from './SyncFilesLine';
import { SyncMatchKeyLine } from './SyncMatchKeyLine';
import { SyncMatchedOnlyLines } from './SyncMatchedOnlyLines';
import { SyncObjectNotes, SyncRunOutcome, syncNotesOf, writtenOfObject } from './SyncOutcome';
import { SyncPricebookLine } from './SyncPricebookLine';
import { SyncReadCutLine, readCutOf } from './SyncReadCutLine';
import { SyncRelatedLines } from './SyncRelatedLines';
import { SyncAlreadyCopiedLine } from './SyncAlreadyCopiedLine';
import { SyncWrittenLines, hasWrittenLines } from './SyncWrittenLines';
import { SyncRunRemoval, SyncRunVerify } from './syncRemovalParts';
import { syncRunWroteRecords } from './syncRunWrote';

/** Props for {@link SyncRunResult}. */
export interface SyncRunResultProps {
  /** What the run did. */
  result: SyncExecutionResult;
  /** The target org, as the user knows it. */
  targetOrg: string;
  /** Its id: what a rewind of the run's checkpoint opens on. */
  targetOrgId: string;
}

/**
 * The results step once a run has ended: the run in one sentence, what comes
 * next of it (its removal, its verification, its checkpoint), then what it
 * did, object by object.
 */
export const SyncRunResult: React.FC<SyncRunResultProps> = ({ result, targetOrg, targetOrgId }) => {
  const { t } = useTranslation();
  const deleted = useRunDeletion(result.created?.runId)?.whole === true;
  /** The records it wrote, while the target may still hold some. */
  const wrote =
    result.created && syncRunWroteRecords(result.created) && !deleted ? result.created : undefined;
  return (
    <SyncRunOutcome
      result={result}
      org={targetOrg}
      testId="sync-result"
      next={
        (result.created || result.checkpoint) && (
          <>
            {/* What the run created, and its removal. */}
            {result.created && (
              <SyncRunRemoval runId={result.created.runId} testId="sync-result-removal" />
            )}
            {/* What the run wrote, read back from the target once asked:
                nothing of a run that only deleted, nor of one deleted since. */}
            {wrote && <SyncRunVerify runId={wrote.runId} testId="sync-result-verify" />}
            {/* What the target's automation did because of it, once asked. */}
            {wrote && (
              <RunReactionPart module="sync" runId={wrote.runId} testId="sync-result-reaction" />
            )}
            {/* Under the removal, which takes back what the run wrote
                alone: the rewind takes back everything since. */}
            <RewindBeforeRun
              checkpoint={result.checkpoint}
              orgId={targetOrgId}
              beside="run"
              muted={result.mutedAutomation !== undefined}
              testId="sync-result-checkpoint"
            />
          </>
        )
      }
    >
      {/* What the run muted of the target's automation, when the
          box beside Run was ticked. */}
      <MutedAutomationResult
        muted={result.mutedAutomation}
        org={targetOrg}
        testId="sync-result-muted"
      />
      {result.objectResults.some((obj) => obj.files) && (
        <SyncFilesSummary
          outcomes={result.objectResults.flatMap((obj) => (obj.files ? [obj.files] : []))}
          testId="sync-result-files"
        />
      )}
      {/* The emails and phone numbers it wrote, said once for the
          run as a Forge run says them: no refusal of any object. */}
      {result.contactPoints && <ForgeContactPointsResult report={result.contactPoints} />}
      {/* And what it anonymized before it wrote: names and counts. */}
      {result.anonymization && (
        <SyncAnonymizedLine report={result.anonymization} testId="sync-result-anonymized" />
      )}
      {/* And the objects it matched and never wrote. */}
      <SyncMatchedOnlyLines matched={result.matched} testId="sync-result-matched-only" />
      <SyncRelatedLines related={result.related} testId="sync-result-related" />
      {result.objectResults.map((obj) => (
        <Card key={obj.objectApiName}>
          <CardHeader
            title={obj.objectApiName}
            subtitle={`${t(`syncParts.operations.${obj.operation}`)} — ${writtenOfObject(obj)}`}
          />
          {(readCutOf(result, obj.objectApiName) !== undefined ||
            obj.delta ||
            obj.files ||
            (obj.alreadyCopied ?? 0) > 0 ||
            (obj.alreadyLinked ?? 0) > 0 ||
            obj.matchKey ||
            obj.standardPricebookMatched ||
            hasWrittenLines(obj) ||
            (obj.currenciesReplaced?.length ?? 0) > 0 ||
            (obj.pricesSettled?.length ?? 0) > 0 ||
            syncNotesOf(obj).length > 0) && (
            <CardBody>
              {/* Read up to the bound: the run copied part of
                  the object, which is why it is partial. */}
              <SyncReadCutLine
                cap={readCutOf(result, obj.objectApiName)}
                testId={`sync-result-read-cut-${obj.objectApiName}`}
              />
              {/* No refusal: said beside the object's other lines. */}
              {obj.standardPricebookMatched && (
                <SyncPricebookLine testId={`sync-result-pricebook-${obj.objectApiName}`} />
              )}
              {obj.delta && (
                <SyncDeltaLine
                  delta={obj.delta}
                  testId={`sync-result-delta-${obj.objectApiName}`}
                />
              )}
              {/* What the read of its key found: updated, created, refused. */}
              {obj.matchKey && (
                <SyncMatchKeyLine
                  matchKey={obj.matchKey}
                  testId={`sync-result-match-key-${obj.objectApiName}`}
                />
              )}
              {/* Not inserted a second time: an earlier run copied them. */}
              {obj.alreadyCopied !== undefined && obj.alreadyCopied > 0 && (
                <SyncAlreadyCopiedLine
                  count={obj.alreadyCopied}
                  anonymizes={result.anonymization !== undefined}
                  testId={`sync-result-copied-${obj.objectApiName}`}
                />
              )}
              {/* Nor those it linked to records the target held: no run copied them. */}
              {obj.alreadyLinked !== undefined && obj.alreadyLinked > 0 && (
                <SyncAlreadyCopiedLine
                  count={obj.alreadyLinked}
                  linked
                  copies={obj.alreadyLinkedToCopies}
                  testId={`sync-result-linked-${obj.objectApiName}`}
                />
              )}
              {obj.files && (
                <SyncFilesLine
                  files={obj.files}
                  testId={`sync-result-files-${obj.objectApiName}`}
                />
              )}
              {/* Linked rather than written, or written without a
                  lookup: no refusal either. */}
              <SyncWrittenLines
                result={obj}
                testId={`sync-result-written-${obj.objectApiName}`}
                stillRan={stillRanOf(result.mutedAutomation)}
              />
              {/* No refusal either: said as the run's history says them. */}
              {obj.currenciesReplaced && obj.currenciesReplaced.length > 0 && (
                <ForgeCurrenciesResult entries={obj.currenciesReplaced} />
              )}
              {obj.pricesSettled && obj.pricesSettled.length > 0 && (
                <PriceCurrenciesResult entries={obj.pricesSettled} />
              )}
              <SyncObjectNotes result={obj} testId={`sync-result-notes-${obj.objectApiName}`} />
            </CardBody>
          )}
        </Card>
      ))}
    </SyncRunOutcome>
  );
};
