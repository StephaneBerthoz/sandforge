import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AutopilotCompleted,
  AutopilotLookupsNotFilled,
  AutopilotObjectCutShort,
  AutopilotPlanDuplicateRules,
  AutopilotRunStatus,
  AutopilotStatusesNotApplied,
  AutopilotStopLeftover,
  ForgeContactPointsReport,
  ForgeFieldsAnonymized,
  ForgeFieldsLeftOut,
  HeldInKeys,
  TextsCut,
  FrozenSmallerCalls,
  MutedAutomation,
  NamesInTexts,
  RunPauseAsked,
  StatusesGivenShort,
} from '@sandforge/shared';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { useSendMessage } from '../../../hooks/useMessageBus';
import { buildMessage } from '../../../bridge/messageHelpers';
import { handleTabListKeyDown } from '../../../components/ui/tabListKeys';
import { LiveStats } from './LiveStats';
import { NodeDetailPart } from './NodeDetailPart';
import { AnonymizationPreview } from './AnonymizationPreview';
import { ComplianceStatus } from './ComplianceStatus';
import { ObjectsCutShortPart } from './ObjectsCutShortPart';
import { RunFieldsKeptPart } from './RunFieldsKeptPart';
import { RunRelationsPart } from './RunRelationsPart';
import { SmallerCallsPart } from './SmallerCallsPart';
import { ActNotesPart } from '../../../components/ui/ActNotesPart';
import { MutedAutomationResult } from '../../../components/ui/MutedAutomationResult';
import { RewindBeforeRun } from '../../../components/ui/RewindBeforeRun';
import { RewoundMark } from '../../../components/ui/RewoundMark';
import { StatusesGivenShortNote } from '../../../components/ui/StatusesGivenShortNote';
import { useOutcomeFocus } from '../../../hooks/useOutcomeFocus';
import { useRewoundMarks } from '../../../hooks/useRewoundMarks';
import { useOrgStore } from '../../../stores/useOrgStore';
import { ForgeContactPointsResult } from '../../Forge/ForgeContactPointsResult';
import { DuplicateRules } from '../DuplicateRules';
import { OneLineTextsResult } from '../OneLineTexts';
import { AutopilotFitResultLine } from '../AutopilotWizard/AutopilotFitPanel';
import { orgDisplayName } from '@sandforge/shared';
import { formatNumber } from '../../../utils/formatters';
import { listWords } from '../../../utils/listWords';

/**
 * Tab identifiers for the control panel: the run's progress, and the object
 * picked on the graph. Four tabs were two too many: Anonymization Preview
 * said "Select a node to view details" as Node Detail did, and Compliance
 * said NONE beside three zeros for a run with no framework.
 */
type ControlTab = 'stats' | 'node';

/** ControlPanel component props. */
export interface ControlPanelProps {
  /**
   * The id of the run's `autopilot:execute` request, under which the
   * extension registers the run: what `execution:abort` names to stop it.
   */
  runOperationId?: string | null;
  /** Set once a run stopped, or cut short, has ended: the objects it did not write whole. */
  notWritten?: string[];
  /** What cut the run short once it had written, in the org's words. */
  diedWith?: string;
  /** Once the run ended, the objects cut short by what their read or a call of theirs threw. */
  cutShort?: readonly AutopilotObjectCutShort[];
  /** Once the run ended, the command line that deletes what it created. */
  takeBack?: string;
  /** Set when the run wrote and no line deletes it: it is deleted in the org itself. */
  deleteInOrg?: boolean;
  /**
   * What such a run wrote and left unfinished, per object: records that
   * keep a lookup empty, records left a draft.
   */
  leftByStop?: readonly AutopilotStopLeftover[];
  /**
   * The emails a stopped run read and held back until their task was in,
   * and never sent: the stop came first.
   */
  emailsHeldForTheirTask?: number;
  /**
   * What the run muted of the target's automation once it ended, when it
   * was asked to: said above the tabs, as a stopped run's leftovers are.
   */
  mutedAutomation?: MutedAutomation;
  /** Of a fitted plan's run once it ended, the records held back since the fit. */
  cutSinceFit?: number;
  /** How the run ended, once it has. */
  runStatus?: AutopilotRunStatus;
  /** Once the run ended, how many records the target refused. */
  failureCount?: number;
  /** Of a run that anonymized everything, the texts of one line it read, by object. */
  shortTexts?: readonly ForgeFieldsAnonymized[];
  /** And the names it read them for, with those it could not read. */
  namesInTexts?: NamesInTexts;
  /** The keys it wrote as read that hold personal data. */
  heldInKeys?: HeldInKeys;
  /** The texts it cut to the length their field takes. */
  textsCut?: TextsCut;
  /** The encrypted fields the source showed masked, left out of every record. */
  encryptedFieldsLeftOut?: readonly ForgeFieldsLeftOut[];
  /** Once the run ended, per object, the records it wrote that keep a lookup empty, and why. */
  lookupsNotFilled?: readonly AutopilotLookupsNotFilled[];
  /** Once the run ended, per object, the records it wrote that stay drafts, and why. */
  statusesNotApplied?: readonly AutopilotStatusesNotApplied[];
  /** Once the run ended, per object, the orders it activated without all of their products. */
  statusesGivenShort?: ReadonlyArray<StatusesGivenShort & { objectApiName: string }>;
  /** Once the run ended, what a Salesforce limit of the target cost it in smaller calls. */
  smallerCalls?: readonly FrozenSmallerCalls[];
  /** Once the run ended, the target's duplicate rules on the objects it wrote records of. */
  duplicateRules?: AutopilotPlanDuplicateRules;
  /** Once the run ended, what it did with the emails and phone numbers it wrote. */
  contactPoints?: ForgeContactPointsReport;
  /** Once the run ended, the relations of contacts with their accounts it linked, and what they were given. */
  directRelations?: AutopilotCompleted['payload']['directRelations'];
  /** Once the run ended, the relations of events it linked without a field of the source's. */
  linkedWithout?: AutopilotCompleted['payload']['linkedWithout'];
  /** Once the run ended, the fields someone set in its records before it did: it left them. */
  valuesSetSince?: AutopilotCompleted['payload']['valuesSetSince'];
}

/** Tesla-style side panel with live stats, node detail, anonymization preview, and compliance. */
export const ControlPanel: React.FC<ControlPanelProps> = ({
  runOperationId,
  notWritten,
  diedWith,
  cutShort = [],
  takeBack,
  deleteInOrg = false,
  leftByStop = [],
  emailsHeldForTheirTask = 0,
  mutedAutomation,
  cutSinceFit,
  runStatus,
  failureCount = 0,
  shortTexts,
  namesInTexts,
  heldInKeys,
  textsCut,
  encryptedFieldsLeftOut,
  lookupsNotFilled = [],
  statusesNotApplied = [],
  statusesGivenShort = [],
  smallerCalls = [],
  duplicateRules,
  contactPoints,
  directRelations,
  linkedWithout = [],
  valuesSetSince,
}) => {
  const { t } = useTranslation();
  const targetOrgId = useAutopilotStore((s) => s.targetOrgId);
  const target = useOrgStore((s) => s.orgs.find((o) => o.id === targetOrgId));
  const runEnd = useAutopilotStore((s) => s.runEnd);
  const fitted = useAutopilotStore((s) => s.plan?.scope?.fitted);
  // A run has no history to carry the mark of the rewind that took it back:
  // its result does, for as long as the page keeps it.
  const { markOf, notices: rewindNotices } = useRewoundMarks(runEnd === null);
  const rewound = runEnd
    ? markOf({
        orgId: runEnd.orgId,
        startedAt: runEnd.startedAt,
        endedAt: runEnd.endedAt,
        objects: runEnd.objects,
        ...(runEnd.checkpoint?.state === 'taken'
          ? { checkpointId: runEnd.checkpoint.checkpointId }
          : {}),
      })
    : undefined;
  const [activeTab, setActiveTab] = useState<ControlTab>('stats');
  /** The run Stop was sent for: its button waits for the run to end. */
  const [stopSentFor, setStopSentFor] = useState<string | null>(null);
  const executionStatus = useAutopilotStore((s) => s.executionStatus);
  const setExecutionStatus = useAutopilotStore((s) => s.setExecutionStatus);
  const selectedNodeName = useAutopilotStore((s) => s.selectedNodeName);
  const complianceFramework = useAutopilotStore((s) => s.complianceFramework);
  const cutObjects = new Set(cutShort.map((object) => object.objectApiName));
  const nodeFailed = useAutopilotStore(
    (s) =>
      s.graph?.nodes.some(
        (node) => node.status === 'failed' && !cutObjects.has(node.objectApiName),
      ) ?? false,
  );
  /** The records of calls that broke, which the lines of their object say: none was refused. */
  const unansweredCount = cutShort.reduce((sum, object) => sum + (object.unanswered ?? 0), 0);
  /** Whether every record sent went in, whole: the sentence of the others says records were refused. */
  const allWritten =
    failureCount <= unansweredCount &&
    !nodeFailed &&
    lookupsNotFilled.length === 0 &&
    statusesNotApplied.length === 0;
  /**
   * Why the run is partial: an object cut short, the names it could not read
   * and nothing else, or the relations of contacts, or of events, that went
   * without a field.
   */
  const partialFor = !allWritten
    ? 'autopilot.control.runPartial'
    : cutShort.length > 0
      ? 'autopilot.control.runPartialCutShort'
      : (namesInTexts?.unread ?? []).length > 0
        ? 'autopilot.control.runPartialNames'
        : directRelations?.refusal !== undefined || directRelations?.without !== undefined
          ? 'autopilot.control.runPartialRelations'
          : linkedWithout.length > 0
            ? 'autopilot.control.runPartialInvitations'
            : 'autopilot.control.runPartial';
  // Read once the run has stopped: before, each step of a node would draw the panel again.
  const nodesAtTheStop = useAutopilotStore((s) => (notWritten ? s.graph?.nodes : undefined)) ?? [];
  /** The objects a call of which the org never answered: it may hold records the run did not count. */
  const unanswered = nodesAtTheStop
    .filter((node) => node.mayHaveWritten)
    .map((node) => node.objectApiName);
  /** Whether a stopped run left records in the target, none of them deleted by a rewind since. */
  const wroteAtTheStop = !rewound && nodesAtTheStop.some((node) => (node.successCount ?? 0) > 0);
  /** What a stopped run says of the objects it did not write whole. */
  const stoppedLine = (left: readonly string[]): string => {
    if (unanswered.length === 0) {
      return left.length > 0
        ? t('autopilot.control.stoppedNotWritten', { list: left.join(', ') })
        : t('autopilot.control.stoppedAllWritten');
    }
    // Neither that a call ran to its end, nor that all was written, is known.
    const others = left.filter((name) => !unanswered.includes(name));
    return [
      t('autopilot.control.stoppedUnanswered', {
        count: unanswered.length,
        objects: unanswered.join(', '),
      }),
      ...(others.length > 0
        ? [t('autopilot.control.stoppedNotWhole', { list: others.join(', ') })]
        : []),
    ].join(' ');
  };
  /** What a run cut short says: why, what is in the target of each object, and what is not. */
  const cutShortLines = (reason: string, left: readonly string[]): string[] => {
    const written = nodesAtTheStop.filter((node) => (node.successCount ?? 0) > 0);
    const others = left.filter((name) => !unanswered.includes(name));
    return [
      t('autopilot.control.cutShort', { reason }),
      ...(written.length > 0
        ? [
            t('autopilot.control.cutShortWritten', {
              org: orgDisplayName(target, targetOrgId ?? ''),
              objects: listWords(
                written.map(
                  (node) => `${node.objectApiName} (${formatNumber(node.successCount ?? 0)})`,
                ),
                (key) => t(key),
              ),
            }),
          ]
        : []),
      ...(unanswered.length > 0
        ? [
            t('autopilot.control.cutShortUnanswered', {
              count: unanswered.length,
              objects: unanswered.join(', '),
            }),
          ]
        : []),
      ...(others.length > 0
        ? [t('autopilot.control.stoppedNotWhole', { list: others.join(', ') })]
        : []),
    ];
  };
  const updateNodeStatus = useAutopilotStore((s) => s.updateNodeStatus);
  const sendMessage = useSendMessage();

  const isPaused = executionStatus === 'paused';
  const isExecuting = executionStatus === 'executing' || executionStatus === 'paused';

  /*
   * The run's end takes its actions off the page, and what says how it went
   * comes in their place: a sentence for a run that did not write everything,
   * else its figures, in the open tab.
   */
  const stopped = notWritten !== undefined;
  const short = !stopped && (runStatus === 'partial' || runStatus === 'failure');
  const stoppedSaid = useOutcomeFocus<HTMLDivElement>(stopped ? 'stopped' : null);
  const shortSaid = useOutcomeFocus<HTMLParagraphElement>(short ? runStatus : null);
  const figures = useOutcomeFocus<HTMLDivElement>(
    executionStatus === 'completed' && !stopped && !short ? 'completed' : null,
  );

  const tabs: { id: ControlTab; label: string }[] = [
    { id: 'stats', label: t('common.progress') },
    { id: 'node', label: t('autopilot.control.nodeDetail') },
  ];
  const tabIds = tabs.map((tab) => tab.id);

  // A node picked on the graph, by a click or by Enter, opens on its details:
  // what the node's own description says Enter does.
  const pickedBefore = useRef(selectedNodeName);
  useEffect(() => {
    const before = pickedBefore.current;
    pickedBefore.current = selectedNodeName;
    if (selectedNodeName !== null && selectedNodeName !== before) setActiveTab('node');
  }, [selectedNodeName]);

  /**
   * Pause/resume of the run on screen, named: another may be under way, into
   * another org. Its status is shown at once, then as the extension says it.
   */
  const handlePauseResume = (): void => {
    sendMessage(
      buildMessage<RunPauseAsked>(
        isPaused ? 'autopilot:resume' : 'autopilot:pause',
        runOperationId ? { requestId: runOperationId } : {},
      ),
    );
    setExecutionStatus(isPaused ? 'executing' : 'paused');
  };

  /**
   * Stop the run. The run had pause and skip and no way to end it: a run
   * started on the wrong objects wrote wave after wave until it was done.
   * `execution:abort` reaches the run through the registry, as Live
   * Operations' Cancel does; the batch in flight is answered, and none is
   * sent after it.
   */
  const handleStop = (): void => {
    if (!runOperationId || stopping) return;
    sendMessage(
      buildMessage<{ operationId: string }>('execution:abort', { operationId: runOperationId }),
    );
    setStopSentFor(runOperationId);
  };
  const stopping = runOperationId !== undefined && stopSentFor === runOperationId;

  /** Skip the selected node — bridge command, optimistic local status. */
  const handleSkipNode = (): void => {
    if (selectedNodeName) {
      sendMessage(buildMessage('autopilot:skip-node', { objectApiName: selectedNodeName }));
      updateNodeStatus(selectedNodeName, 'skipped');
    }
  };

  return (
    <div className="flex flex-col h-full" data-testid="control-panel">
      {/* Header */}
      <div className="px-4 py-3 border-b border-(--sf-border)">
        <h3 className="text-sm font-semibold text-text-primary">{t('autopilot.control.title')}</h3>
      </div>

      {/* Tabs: the tab pattern, as every tab bar of the panel has it. They
          were plain buttons, the open one told by its underline alone. */}
      <div
        className="flex border-b border-(--sf-border)"
        role="tablist"
        aria-label={t('autopilot.control.title')}
        data-testid="control-tabs"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`control-tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`control-tabpanel-${tab.id}`}
            tabIndex={activeTab === tab.id ? 0 : -1}
            className={`flex-1 px-2 py-1.5 text-[10px] font-medium transition-colors ${
              activeTab === tab.id
                ? 'text-text-primary border-b-2 border-(--sf-accent)'
                : 'text-text-secondary hover:text-text-primary'
            }`}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(event) =>
              handleTabListKeyDown(event, tabIds, activeTab, (id) => setActiveTab(id as ControlTab))
            }
            data-testid={`control-tab-${tab.id}`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {notWritten !== undefined && (
        <div
          ref={stoppedSaid}
          tabIndex={-1}
          className="px-4 py-2 text-xs text-text-primary border-b border-(--sf-border)"
          role="status"
          data-testid="control-run-stopped"
        >
          {diedWith === undefined ? (
            <p data-testid="control-stopped">{stoppedLine(notWritten)}</p>
          ) : (
            // The review gave the org's words alone: neither what they left
            // in the target nor what deletes it was said anywhere.
            <div className="flex flex-col gap-1" data-testid="control-cut-short">
              {cutShortLines(diedWith, notWritten).map((line) => (
                <p key={line} className="wrap-anywhere">
                  {line}
                </p>
              ))}
            </div>
          )}
          {/* Read and waiting for the task each names, they were never
              sent and counted nowhere: the email node read as written. */}
          {emailsHeldForTheirTask > 0 && (
            <p className="mt-1" data-testid="control-stopped-emails-held">
              {t('autopilot.control.stoppedEmailsHeld', { count: emailsHeldForTheirTask })}
            </p>
          )}
          {/* The stop sends neither the second pass nor the statuses set
              aside at insert: records it wrote keep a lookup empty, or stay
              drafts. Said here, with what was not written, so the user
              knows what is left to fix. */}
          {leftByStop.length > 0 && (
            <>
              <p className="mt-1">
                {diedWith === undefined
                  ? t('autopilot.control.stoppedLeftTitle')
                  : t('autopilot.control.cutShortLeftTitle')}
              </p>
              <ul className="list-disc pl-4" data-testid="control-stopped-left">
                {leftByStop.flatMap((left) => [
                  ...(left.lookupsLeftEmpty
                    ? [
                        <li key={`${left.objectApiName}-lookups`}>
                          {t('autopilot.control.stoppedLookupsLeftEmpty', {
                            object: left.objectApiName,
                            count: left.lookupsLeftEmpty,
                          })}
                          {left.lookups &&
                            ` ${t('autopilot.control.stoppedLookupsByField', {
                              fields: left.lookups
                                .map(({ field, records }) => `${field} (${formatNumber(records)})`)
                                .join(', '),
                            })}`}
                        </li>,
                      ]
                    : []),
                  ...(left.statusesNotGivenBack
                    ? [
                        <li key={`${left.objectApiName}-statuses`}>
                          {t('autopilot.control.stoppedStatusesNotGivenBack', {
                            object: left.objectApiName,
                            count: left.statusesNotGivenBack,
                          })}
                        </li>,
                      ]
                    : []),
                ])}
              </ul>
            </>
          )}
          {/* Nothing takes a stopped run up, and a second one writes beside it. */}
          {wroteAtTheStop && (
            <p className="mt-1" data-testid="control-stopped-way-on">
              {t('autopilot.control.stoppedWayOn')}
            </p>
          )}
        </div>
      )}

      {/* A run the target took part of ended with every node settled and no
          word of it: the graph alone told it from one that wrote everything,
          and a record left without its lookup not even there. A stopped run
          says how it ended above. */}
      {short && (
        <p
          ref={shortSaid}
          tabIndex={-1}
          className="px-4 py-2 text-xs text-text-primary border-b border-(--sf-border)"
          role="status"
          data-testid="control-run-status"
        >
          {runStatus === 'failure' ? t('autopilot.control.runFailure') : t(partialFor)}
        </p>
      )}

      {/* The run went on without the rest of each: why, and how many stayed
          out, where the sentence above says records were refused one by one. */}
      <ObjectsCutShortPart
        objects={cutShort}
        org={orgDisplayName(target, targetOrgId ?? '')}
        {...(stopped ? { saidOfTheRun: diedWith === undefined ? 'stopped' : 'died' } : {})}
      />

      {/* Written, and left without a lookup, for good: unlike a stop's, no
          run sends what they lack. Each object's detail says what to do. */}
      {lookupsNotFilled.length > 0 && (
        <div className="px-4 py-2 text-xs text-text-primary border-b border-(--sf-border)">
          <p>{t('autopilot.control.lookupsNotFilledTitle')}</p>
          <ul className="list-disc pl-4" data-testid="control-lookups-not-filled">
            {lookupsNotFilled.flatMap((left) =>
              left.refusals.map((refusal) => (
                <li key={`${left.objectApiName}|${refusal.statusCode}|${refusal.fields.join(',')}`}>
                  {t('autopilot.control.lookupNotFilled', {
                    object: left.objectApiName,
                    count: refusal.count,
                    fields: refusal.fields.join(', '),
                    code: refusal.statusCode,
                  })}
                </li>
              )),
            )}
          </ul>
        </div>
      )}

      {/* Written, and left at the status they were born with, for good. */}
      {statusesNotApplied.length > 0 && (
        <div className="px-4 py-2 text-xs text-text-primary border-b border-(--sf-border)">
          <p>{t('autopilot.control.statusesNotAppliedTitle')}</p>
          <ul className="list-disc pl-4" data-testid="control-statuses-not-applied">
            {statusesNotApplied.flatMap((left) =>
              left.refusals.map((refusal) => (
                <li key={`${left.objectApiName}|${refusal.statusCode}`}>
                  {t('autopilot.control.statusNotApplied', {
                    object: left.objectApiName,
                    count: refusal.count,
                    code: refusal.statusCode,
                  })}
                </li>
              )),
            )}
          </ul>
        </div>
      )}

      {/* Linked rather than written, and given what they lacked: what the
          target refused of it is on no node, their records being in. */}
      <RunRelationsPart
        directRelations={directRelations}
        linkedWithout={linkedWithout}
        valuesSetSince={valuesSetSince}
      />
      {/* Written, and activated short of a product the target refused. */}
      {statusesGivenShort.length > 0 && (
        <div className="px-4 py-2 border-b border-(--sf-border)">
          <StatusesGivenShortNote
            entries={statusesGivenShort}
            testId="control-statuses-given-short"
          />
        </div>
      )}

      {/* Written, but at a cost: the calls a limit of the target refused. */}
      <SmallerCallsPart entries={smallerCalls} />

      {/* Written under rules whose reports outlive the records. */}
      {duplicateRules && (
        <div className="px-4 py-2 border-b border-(--sf-border)">
          <DuplicateRules
            rules={duplicateRules}
            target={orgDisplayName(target, targetOrgId ?? '')}
            ofRun
            testId="control-duplicate-rules"
          />
        </div>
      )}

      <OneLineTextsResult
        {...(shortTexts ? { shortTexts } : {})}
        {...(namesInTexts ? { names: namesInTexts } : {})}
      />
      <RunFieldsKeptPart
        {...(heldInKeys ? { heldInKeys } : {})}
        {...(textsCut ? { textsCut } : {})}
        {...(encryptedFieldsLeftOut ? { encryptedLeftOut: encryptedFieldsLeftOut } : {})}
      />

      {/* The plan the run copied was fitted to the target's storage: what it
          kept of the source, and what was held back since. */}
      {fitted && (
        <div className="px-4 py-2 border-b border-(--sf-border)">
          <AutopilotFitResultLine
            report={fitted}
            org={orgDisplayName(target, targetOrgId ?? '')}
            {...(cutSinceFit !== undefined ? { cutSinceFit } : {})}
            testId="control-fit"
          />
        </div>
      )}

      {mutedAutomation && (
        <div className="px-4 py-2 border-b border-(--sf-border)">
          <MutedAutomationResult
            muted={mutedAutomation}
            org={orgDisplayName(target, targetOrgId ?? '')}
            testId="control-muted"
          />
        </div>
      )}

      {/* The way back of a run this page has no removal of, and that it was taken. */}
      {runEnd?.checkpoint && (
        <div className="flex flex-col gap-1 px-4 py-2 border-b border-(--sf-border)">
          <RewindBeforeRun
            checkpoint={runEnd.checkpoint}
            orgId={runEnd.orgId}
            beside="none"
            muted={mutedAutomation !== undefined}
            testId="control-checkpoint"
          />
        </div>
      )}
      <ActNotesPart notices={rewindNotices} testId="control-rewinds" />
      {rewound ? (
        <div className="px-4 py-2 border-b border-(--sf-border)">
          <RewoundMark mark={rewound} testId="control-rewound" />
        </div>
      ) : takeBack !== undefined ? (
        <p className="px-4 py-2 text-xs text-text-secondary border-b border-(--sf-border)">
          {t('autopilot.control.deleteFromTerminal')}{' '}
          <code className="wrap-anywhere select-text" data-testid="control-take-back">
            {takeBack}
          </code>
        </p>
      ) : (
        // With a checkpoint, its rewind above is the way back.
        deleteInOrg &&
        !runEnd?.checkpoint && (
          <p
            className="px-4 py-2 text-xs text-text-secondary border-b border-(--sf-border)"
            data-testid="control-delete-in-org"
          >
            {t('autopilot.control.deleteInOrg', { org: orgDisplayName(target, targetOrgId ?? '') })}
          </p>
        )
      )}

      {/* Tab Content: focusable, a panel that scrolls and may hold no control. */}
      <div
        ref={figures}
        className="flex-1 overflow-y-auto p-4"
        role="tabpanel"
        id={`control-tabpanel-${activeTab}`}
        aria-labelledby={`control-tab-${activeTab}`}
        // eslint-disable-next-line a11y/no-noninteractive-tabindex -- the panel scrolls, and Live stats holds no control to reach it by: it takes the focus itself so the keyboard can scroll it, as the tab pattern gives a panel with no control (axe scrollable-region-focusable).
        tabIndex={0}
      >
        {activeTab === 'stats' && (
          <div className="flex flex-col gap-4">
            <LiveStats stopped={notWritten !== undefined} />
            {/* A line per field: in the tab, which scrolls. */}
            {contactPoints && <ForgeContactPointsResult report={contactPoints} />}
            {complianceFramework !== 'none' && (
              <section className="flex flex-col gap-2">
                <h4 className="text-xs font-semibold text-text-primary">
                  {t('autopilot.control.compliance')}
                </h4>
                <ComplianceStatus />
              </section>
            )}
          </div>
        )}
        {activeTab === 'node' && (
          <div className="flex flex-col gap-4">
            <NodeDetailPart />
            <AnonymizationPreview />
          </div>
        )}
      </div>

      {/* Action Buttons */}
      {isExecuting && (
        <div
          className="flex gap-2 px-4 py-3 border-t border-(--sf-border)"
          data-testid="control-actions"
        >
          <button
            className="flex-1 px-3 py-1.5 text-xs font-medium rounded-sm bg-(--sf-button-bg) text-(--sf-button-fg) hover:bg-(--sf-button-hover) transition-colors"
            onClick={handlePauseResume}
            data-testid="control-pause-resume"
          >
            {isPaused ? t('autopilot.control.resume') : t('autopilot.control.pause')}
          </button>
          <button
            className="px-3 py-1.5 text-xs font-medium rounded-sm bg-(--sf-bg-input) text-text-primary hover:bg-(--sf-bg-hover) transition-colors disabled:opacity-50"
            onClick={handleSkipNode}
            disabled={!selectedNodeName}
            data-testid="control-skip"
          >
            {/* Which node it skips, said on the button: the pick is on the graph. */}
            {selectedNodeName
              ? t('autopilot.control.skipNamed', { object: selectedNodeName })
              : t('autopilot.control.skip')}
          </button>
          {runOperationId && (
            <button
              className="px-3 py-1.5 text-xs font-medium rounded-sm bg-(--sf-bg-input) text-status-error hover:bg-(--sf-bg-hover) transition-colors aria-disabled:opacity-50"
              onClick={handleStop}
              // Not `disabled`, which would take the keyboard from it until the run ends.
              aria-disabled={stopping || undefined}
              data-testid="control-stop"
            >
              {stopping ? t('autopilot.control.stopping') : t('common.stopRun')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
