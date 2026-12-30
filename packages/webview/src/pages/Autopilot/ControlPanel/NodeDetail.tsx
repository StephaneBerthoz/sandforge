import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutopilotRefusal } from '@sandforge/shared';
import { translateError } from '@sandforge/shared';
import { ErrorExplanation } from '../../../components/ui/ErrorExplanation';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { ProgressBar } from '../../../components/ui/ProgressBar';
import { uiLocale } from '../../../utils/formatters';
import { rowNoteText } from '../../../utils/rowNote';
import { ForgeCurrenciesResult } from '../../Forge/ForgeCurrenciesResult';
import { PriceCurrenciesResult } from '../../Forge/PriceCurrenciesResult';
import { PicklistsPart } from './PicklistsPart';
import { WithoutFieldsPart } from './WithoutFieldsPart';
import { AutopilotNodeFit } from '../AutopilotWizard/AutopilotFitPanel';
import { RefusedByRule } from '../AutopilotWizard/ValidationRulesReview';
import { EmailRelationsUntied } from '../../shared/EmailRelationsUntied';
import { RecordTypeGivenLine } from '../../shared/RecordTypeGivenLine';
import { ListPricesLeftOutLine } from '../../shared/ListPricesLeftOutLine';
import { SentAgainForALockLine } from '../../shared/SentAgainForALockLine';

/**
 * The objects of utils/calendarRows.ts, whose rows left out are said in words
 * of their own. Named here: imported, that module is one more file this page
 * fetches before it paints.
 */
const CALENDAR_OBJECTS: ReadonlySet<string> = new Set(['Event', 'Task']);

/**
 * What a refusal means and what to do about it, from the error catalogue: the
 * list said the code and the org's words, with no next step, where Forge
 * explained the same code in six languages.
 */
const RefusalHint: React.FC<{ refusal: AutopilotRefusal }> = ({ refusal }) => {
  const hint = useMemo(
    () => translateError(`${refusal.statusCode}: ${refusal.message}`),
    [refusal.statusCode, refusal.message],
  );
  return hint ? <ErrorExplanation hint={hint} /> : null;
};

/**
 * Why the target refused records: one line per status code and fields, with
 * how many records and the message as the target wrote it. The code comes
 * first because it is what names the problem in every language; the message
 * is in the language of the org's running user. Records held back for a
 * record type the running user cannot use take a line per record type, each
 * under the same code and field: the message tells them apart.
 */
const RefusalList: React.FC<{
  title: string;
  refusals: AutopilotRefusal[];
  testId: string;
  /** The object whose inserts were refused: under a validation rule's refusal, the rule Review listed. */
  objectApiName?: string;
}> = ({ title, refusals, testId, objectApiName }) => {
  const { t } = useTranslation();
  const validationRules = useAutopilotStore((s) => s.validationRules);
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <h5 className="text-xs text-text-secondary">{title}</h5>
      <ul className="flex flex-col gap-1.5">
        {refusals.map((refusal) => (
          <li
            key={`${refusal.statusCode}|${refusal.fields.join(',')}|${refusal.message}`}
            className="flex flex-col gap-0.5 text-xs"
          >
            <span className="flex flex-wrap items-baseline gap-x-1.5">
              <code className="font-mono font-semibold text-text-primary">
                {refusal.statusCode}
              </code>
              {refusal.fields.length > 0 && (
                <span className="text-text-primary">{refusal.fields.join(', ')}</span>
              )}
              <span className="text-text-secondary">
                {t('common.recordCount', { count: refusal.count })}
              </span>
            </span>
            <span className="wrap-break-word text-text-secondary">
              {rowNoteText(t, refusal.message)}
            </span>
            {objectApiName !== undefined && (
              <RefusedByRule
                rules={validationRules}
                objectApiName={objectApiName}
                refusal={refusal}
              />
            )}
            <RefusalHint refusal={refusal} />
          </li>
        ))}
      </ul>
    </div>
  );
};

/** Shows details of the selected node in the dependency graph. */
export const NodeDetail: React.FC = () => {
  const { t } = useTranslation();
  const selectedNode = useAutopilotStore((s) => s.selectedNode());
  const fitted = useAutopilotStore((s) => s.plan?.scope?.fitted);

  if (!selectedNode) {
    return (
      <div
        className="flex items-center justify-center py-8 text-sm text-text-secondary"
        data-testid="node-detail-empty"
      >
        {t('autopilot.control.noNodeSelected')}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="node-detail">
      {/* Object Name */}
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-semibold text-text-primary">{selectedNode.objectApiName}</h4>
        <span
          className="px-2 py-0.5 text-[10px] rounded-full font-medium uppercase"
          data-testid="node-status-badge"
        >
          {t(`autopilot.graph.${selectedNode.status}`)}
        </span>
      </div>

      {/* Progress */}
      <div className="flex flex-col gap-1">
        <div className="flex justify-between text-xs text-text-secondary">
          <span>{t('common.progress')}</span>
          <span>{selectedNode.progress}%</span>
        </div>
        <ProgressBar value={selectedNode.progress} ariaLabel={t('common.progress')} />
      </div>

      {/* Record Count */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="flex flex-col gap-0.5">
          <span className="text-text-secondary">{t('autopilot.control.recordsProcessed')}</span>
          <span className="font-medium text-text-primary">
            {selectedNode.successCount?.toLocaleString(uiLocale()) ?? 0} /{' '}
            {selectedNode.recordCount.toLocaleString(uiLocale())}
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="text-text-secondary">{t('autopilot.control.errors')}</span>
          <span className="font-medium text-status-error">{selectedNode.failureCount ?? 0}</span>
        </div>
      </div>

      {/* What the fit kept of it, and what was held back since the fit. */}
      <AutopilotNodeFit
        objectApiName={selectedNode.objectApiName}
        {...(fitted ? { report: fitted } : {})}
        {...(selectedNode.cutSinceFit !== undefined
          ? { cutSinceFit: selectedNode.cutSinceFit }
          : {})}
      />

      <RecordTypeGivenLine
        entry={selectedNode.recordTypeGiven}
        stage="written"
        testId="node-record-type"
        className="text-xs text-text-secondary"
      />

      {(selectedNode.linkedCount ?? 0) > 0 && (
        <div className="flex flex-col gap-0.5 text-xs" data-testid="node-linked">
          <span className="text-text-secondary">{t('autopilot.control.linked')}</span>
          <span className="font-medium text-text-primary">
            {(selectedNode.linkedCount ?? 0).toLocaleString(uiLocale())}
          </span>
        </div>
      )}

      {(selectedNode.leftToThePlatform ?? 0) > 0 && (
        <div className="flex flex-col gap-0.5 text-xs" data-testid="node-left-to-the-platform">
          <span className="text-text-secondary">
            {t(
              CALENDAR_OBJECTS.has(selectedNode.objectApiName)
                ? 'autopilot.control.calendarLeftOut'
                : 'autopilot.control.leftToThePlatform',
            )}
          </span>
          <span className="font-medium text-text-primary">
            {(selectedNode.leftToThePlatform ?? 0).toLocaleString(uiLocale())}
          </span>
          <EmailRelationsUntied
            count={selectedNode.emailRelationsUntied}
            testId="node-email-relations-untied"
          />
        </div>
      )}
      <EmailRelationsUntied
        count={selectedNode.emailRelationsWithoutAddress}
        missing="address"
        testId="node-email-relations-without-address"
      />
      {(selectedNode.namingUsers ?? 0) > 0 && (
        <div className="flex flex-col gap-0.5 text-xs" data-testid="node-naming-users">
          <span className="text-text-secondary">{t('autopilot.control.namingUsers')}</span>
          <span className="font-medium text-text-primary">
            {(selectedNode.namingUsers ?? 0).toLocaleString(uiLocale())}
          </span>
        </div>
      )}

      {/* Sent again for a lock: those the lock still held are among the
          refusals below, which say how many times they went. */}
      <SentAgainForALockLine
        entry={selectedNode.sentAgainForALock}
        testId="node-sent-again-for-a-lock"
        className="text-xs text-text-secondary"
      />

      {/* Written, short of an address the target org takes for none. */}
      <WithoutFieldsPart written={selectedNode.writtenWithoutFields} />

      {selectedNode.refusals && selectedNode.refusals.length > 0 && (
        <RefusalList
          title={t('autopilot.control.refusals')}
          refusals={selectedNode.refusals}
          testId="node-refusals"
          objectApiName={selectedNode.objectApiName}
        />
      )}

      {selectedNode.statusesApplied !== undefined && (
        <div className="flex flex-col gap-0.5 text-xs" data-testid="node-statuses">
          <span className="text-text-secondary">{t('autopilot.control.statusesApplied')}</span>
          <span className="font-medium text-text-primary">
            {selectedNode.statusesApplied.toLocaleString(uiLocale())}
          </span>
        </div>
      )}

      {selectedNode.statusRefusals && selectedNode.statusRefusals.length > 0 && (
        <RefusalList
          title={t('autopilot.control.statusRefusals')}
          refusals={selectedNode.statusRefusals}
          testId="node-status-refusals"
        />
      )}

      {selectedNode.lookupsFilled !== undefined && (
        <div className="flex flex-col gap-0.5 text-xs" data-testid="node-lookups-filled">
          <span className="text-text-secondary">{t('autopilot.control.lookupsFilled')}</span>
          <span className="font-medium text-text-primary">
            {selectedNode.lookupsFilled.toLocaleString(uiLocale())}
          </span>
        </div>
      )}

      {/* Written and left without their link: counted written, and in no failure. */}
      {selectedNode.lookupRefusals && selectedNode.lookupRefusals.length > 0 && (
        <RefusalList
          title={t('autopilot.control.lookupRefusals')}
          refusals={selectedNode.lookupRefusals}
          testId="node-lookup-refusals"
        />
      )}

      {/* The records written in another currency, said as Forge's results say them. */}
      {selectedNode.currenciesReplaced && selectedNode.currenciesReplaced.length > 0 && (
        <ForgeCurrenciesResult entries={selectedNode.currenciesReplaced} />
      )}

      {/* The picklist values the target does not take, and what went in instead. */}
      <PicklistsPart changes={selectedNode.picklistValuesChanged} />

      {/* The prices read in a currency the target lacks, and how each went. */}
      {selectedNode.pricesSettled && selectedNode.pricesSettled.length > 0 && (
        <PriceCurrenciesResult entries={selectedNode.pricesSettled} />
      )}

      {/* The order products that take the list price of the target's price. */}
      <ListPricesLeftOutLine
        lines={selectedNode.listPricesLeftOut}
        testId="node-list-prices-left-out"
        className="text-xs text-text-secondary"
      />
    </div>
  );
};
