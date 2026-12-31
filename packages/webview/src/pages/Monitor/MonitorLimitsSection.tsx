import React, { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search } from 'lucide-react';
import type { ApiLimit, StorageObjectEntry } from '@sandforge/shared';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { Select } from '../../components/ui/Select';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useOrgStore } from '../../stores/useOrgStore';
import type { useAnomalyScan } from '../../hooks/useAIFeatures';
import { SectionHeader } from './SectionHeader';
import { PanelOverlay } from './PanelOverlay';
import {
  ANOMALY_CODE_KEYS,
  ANOMALY_SEVERITY_KEYS,
  ANOMALY_TYPE_KEYS,
  usageBadge,
  usageVariant,
} from './monitorUtils';
import { formatNumber, formatPercent } from '../../utils/formatters';
import { limitFigure, limitName } from './limitName';
import { withoutItsStatement } from '../../utils/quotedStatement';

/**
 * Object the scan targets until the user picks another one. Account exists in
 * every org, so the control always has a valid value — including before the
 * object list arrives and on an org whose objects are all empty.
 */
const DEFAULT_SCAN_OBJECT = 'Account';

/**
 * Picker value that opens the name field, for an object the list does not
 * offer. An API name starts with a letter, so no object can take this value.
 */
const OTHER_OBJECT = '__other__';

/**
 * The API name the extension accepts on `ai:anomaly-scan`: a letter, then
 * letters, digits or underscores, 80 characters at most. Checked here so a
 * mistyped name is explained next to the field instead of refused on the wire.
 */
const OBJECT_API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** The slice of `monitor:storage` this section reads: objects that hold records. */
interface ScanTargetsData {
  objects: StorageObjectEntry[];
}

/** Props for the MonitorLimitsSection section. */
export interface MonitorLimitsSectionProps {
  /** Limits sorted by usage percentage descending. */
  sortedLimits: ApiLimit[];
  /** Limits at or above 60% usage (shown as header count). */
  criticalLimits: ApiLimit[];
  /** Whether a background refresh is in progress. */
  isRefreshing: boolean;
  /** AI anomaly scan mutation (trigger + loading state). */
  anomalyScan: ReturnType<typeof useAnomalyScan>;
}

/** The figures of an anomaly's sentence: `count` chooses its plural, the others are only read. */
function figuresOf(params: Record<string, number> = {}): Record<string, number | string> {
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => [
      name,
      name === 'count' ? value : formatNumber(value),
    ]),
  );
}

/**
 * Governor limits panel with collapsible rows and the anomaly scan action.
 * Subscribes to the selected org itself and owns its expanded state, the
 * scanned object and the list of objects offered as targets.
 * Memoized — re-renders only when its own slices change.
 */
export const MonitorLimitsSection: React.FC<MonitorLimitsSectionProps> = React.memo(
  ({ sortedLimits, criticalLimits, isRefreshing, anomalyScan }) => {
    const { t } = useTranslation();
    const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
    const [limitsExpanded, setLimitsExpanded] = useState(false);
    const [scanObject, setScanObject] = useState(DEFAULT_SCAN_OBJECT);
    const [typedObject, setTypedObject] = useState('');
    const nameErrorId = useId();
    const { reset: resetScan } = anomalyScan;

    // Same channel the storage panel reads: the org's objects that hold
    // records, biggest first. Each Monitor panel queries for itself — no store
    // caches bridge responses — so this is a second `monitor:storage` call per
    // page, which is what feeding the picker from live org data costs.
    const { data: scanTargets, loading: scanTargetsLoading } = useBridgeQuery<ScanTargetsData>(
      'monitor:storage',
      selectedOrgId ? { orgId: selectedOrgId } : undefined,
      { responseType: 'monitor:storage:response', skip: !selectedOrgId },
    );

    // The page keeps this section mounted when the org changes, so the target
    // has to be dropped here: a custom object of the org just left does not
    // exist in the one just entered, and scanning it fails. Adjusted during
    // render rather than in an effect, so no click can land on the stale
    // target between the switch and the correction.
    const [targetOrgId, setTargetOrgId] = useState(selectedOrgId);
    if (targetOrgId !== selectedOrgId) {
      setTargetOrgId(selectedOrgId);
      setScanObject(DEFAULT_SCAN_OBJECT);
      setTypedObject('');
    }

    // The report carries no org of its own, so leaving it up would relabel the
    // previous org's findings as the new one's. Clearing it is a state update
    // in the parent, which a render may not do — hence the effect.
    useEffect(() => {
      resetScan();
    }, [selectedOrgId, resetScan]);

    // API names, not labels: the scan reports its findings per field API name,
    // and the button repeats the value this list holds. The default target
    // leads, because it is where every org starts and it is not guaranteed to
    // hold records; the rest follow in the order the org returned them,
    // largest first.
    const objectOptions = useMemo(() => {
      // Until the list for the org just entered arrives, the hook still holds
      // the previous org's answer: offering it would let a scan go out for an
      // object this org does not have.
      const fromOrg = scanTargetsLoading
        ? []
        : (scanTargets?.objects ?? []).map((o) => o.objectName);
      const names = [DEFAULT_SCAN_OBJECT, ...fromOrg];
      // The list holds at most 20 objects, the largest: the last choice lets
      // the user name any other one.
      return [
        ...[...new Set(names)].map((name) => ({ value: name, label: name })),
        {
          value: OTHER_OBJECT,
          label: t('monitor.anomalyScanOtherObject', 'Other object…'),
        },
      ];
    }, [scanTargets?.objects, scanTargetsLoading, t]);

    // The object the scan goes out for: the one picked, or the name typed.
    const typingName = scanObject === OTHER_OBJECT;
    const typedName = typedObject.trim();
    const typedNameValid = OBJECT_API_NAME.test(typedName);
    const target = typingName ? typedName : scanObject;
    const nameRefused = typingName && typedName !== '' && !typedNameValid;
    const canScan = !typingName || typedNameValid;

    // A scan that answers with nothing on screen is a scan the user cannot
    // tell from one that never ran: both failure channels are rendered, and
    // so is a clean run that found nothing.
    const scanFailed = anomalyScan.error !== null || anomalyScan.data?.success === false;
    const scanFailure = !scanFailed
      ? null
      : anomalyScan.data?.errorCode === 'NOT_READY'
        ? t('monitor.anomalyScanNotReady')
        : (anomalyScan.error ??
          anomalyScan.data?.error ??
          t('monitor.anomalyScanFailed', 'Anomaly scan failed'));
    const anomalies = anomalyScan.data?.success === true ? (anomalyScan.data.anomalies ?? []) : [];
    const scanFoundNothing = anomalyScan.data?.success === true && anomalies.length === 0;

    return (
      <PanelOverlay isRefreshing={isRefreshing}>
        <div className="rounded-lg border border-subtle bg-surface-1 p-4">
          <SectionHeader
            title={t('monitor.governorLimits', 'Governor Limits')}
            count={criticalLimits.length > 0 ? criticalLimits.length : undefined}
            collapsed={!limitsExpanded}
            onToggle={() => setLimitsExpanded(!limitsExpanded)}
            actions={
              <div className="flex items-center gap-2">
                <Select
                  options={objectOptions}
                  value={scanObject}
                  onChange={(e) => {
                    // The report below the panel carries no object of its own:
                    // leaving it on screen would relabel an Account scan as
                    // the object just picked. Switching target clears it.
                    setScanObject(e.target.value);
                    anomalyScan.reset();
                  }}
                  aria-label={t('monitor.anomalyScanObject', 'Object to scan for anomalies')}
                  disabled={anomalyScan.loading}
                  className="w-44 py-1 text-xs"
                  data-testid="anomaly-scan-object"
                />
                {typingName && (
                  <Input
                    value={typedObject}
                    onChange={(e) => {
                      // Same reason as a switch in the picker: the report on
                      // screen belongs to the name typed before.
                      setTypedObject(e.target.value);
                      anomalyScan.reset();
                    }}
                    placeholder={t('monitor.anomalyScanObjectName', 'Object API name')}
                    aria-label={t('monitor.anomalyScanObjectName', 'Object API name')}
                    aria-invalid={nameRefused || undefined}
                    aria-describedby={nameRefused ? nameErrorId : undefined}
                    disabled={anomalyScan.loading}
                    spellCheck={false}
                    autoComplete="off"
                    className="w-44 py-1 text-xs"
                    data-testid="anomaly-scan-object-name"
                  />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (!canScan) return;
                    anomalyScan.mutate({ orgId: selectedOrgId, objectName: target });
                  }}
                  disabled={anomalyScan.loading || !selectedOrgId || !canScan}
                  loading={anomalyScan.loading}
                  data-testid="anomaly-scan-btn"
                >
                  <Search className="w-3.5 h-3.5 mr-1" />
                  {t('monitor.scanAnomaliesOn', 'Scan {{object}}', { object: target || '…' })}
                </Button>
              </div>
            }
          />

          {nameRefused && (
            <p
              id={nameErrorId}
              className="text-xs text-status-error mt-2"
              role="alert"
              data-testid="anomaly-scan-object-name-error"
            >
              {t(
                'monitor.anomalyScanObjectNameInvalid',
                'Not an object API name: start with a letter, then use only letters, digits and underscores, 80 characters at most.',
              )}
            </p>
          )}

          {scanFailure !== null && (
            <p
              className="text-xs text-status-error mt-2"
              role="alert"
              data-testid="anomaly-scan-error"
            >
              {withoutItsStatement(scanFailure)}
            </p>
          )}

          {scanFoundNothing && (
            <div
              className="text-xs text-text-secondary mt-2"
              role="status"
              data-testid="anomaly-scan-empty"
            >
              <p>
                {t('monitor.noAnomalies', 'No anomalies found in {{object}}', {
                  object: target,
                })}
              </p>
              {/* Nothing found in a sample is not nothing in the object: the
                  scan reads a bounded number of records, and says how many. */}
              {anomalyScan.data?.sample && (
                <p data-testid="anomaly-scan-sample">
                  {t('monitor.anomalyScanSample', {
                    count: anomalyScan.data.sample.read,
                    limit: formatNumber(anomalyScan.data.sample.limit),
                  })}
                </p>
              )}
            </div>
          )}

          {/* What a scan found, under the button that ran it: listed at the foot
              of the page, it came some 900 pixels below "nothing found". */}
          {anomalies.length > 0 && (
            <div
              className="mt-2 mb-3 rounded-md border border-status-warning/30 p-3"
              data-testid="anomaly-scan-results"
            >
              <SectionHeader
                title={t('monitor.anomaliesFound', 'Anomalies Found')}
                count={anomalies.length}
              />
              {/* The findings are the sample's, not the object's. */}
              {anomalyScan.data?.sample && (
                <p
                  className="text-[11px] text-text-secondary mb-2"
                  data-testid="anomaly-scan-sample"
                >
                  {t('monitor.anomalyScanSample', {
                    count: anomalyScan.data.sample.read,
                    limit: formatNumber(anomalyScan.data.sample.limit),
                  })}
                </p>
              )}
              <div className="flex flex-col gap-2">
                {anomalies.map((anomaly, idx) => (
                  <div
                    key={`${anomaly.field}-${idx}`}
                    className="flex items-start gap-2 p-2 rounded-sm bg-surface-2"
                    data-testid="anomaly"
                  >
                    <Badge
                      variant={
                        anomaly.severity === 'high'
                          ? 'error'
                          : anomaly.severity === 'medium'
                            ? 'warning'
                            : 'info'
                      }
                    >
                      {t(ANOMALY_SEVERITY_KEYS[anomaly.severity])}
                    </Badge>
                    <div className="flex-1 min-w-0">
                      <span className="text-xs font-semibold text-text-primary">
                        {anomaly.field}
                      </span>
                      <span className="text-xs text-text-secondary ml-1">
                        ({t(ANOMALY_TYPE_KEYS[anomaly.type])})
                      </span>
                      <p className="text-xs text-text-secondary mt-0.5">
                        {anomaly.code
                          ? t(ANOMALY_CODE_KEYS[anomaly.code], figuresOf(anomaly.params))
                          : anomaly.description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {limitsExpanded && (
            <div className="flex flex-col gap-1.5">
              {sortedLimits.length === 0 ? (
                <p className="text-xs text-text-secondary text-center py-4">
                  {t('monitor.noLimits', 'No limits data available')}
                </p>
              ) : (
                sortedLimits.map((l) => {
                  const used = l.max - l.remaining;
                  const name = limitName(l.name, t);
                  return (
                    <div
                      key={l.name}
                      className="flex items-center gap-3 px-3 py-1.5 rounded-sm hover:bg-surface-2 transition-colors"
                      data-testid={`limit-${l.name}`}
                    >
                      <span
                        className="text-xs font-medium text-text-primary w-48 truncate shrink-0"
                        title={l.name}
                      >
                        {name}
                      </span>
                      <div className="flex-1">
                        <ProgressBar
                          value={l.usedPercent}
                          variant={usageVariant(l.usedPercent)}
                          size="sm"
                          ariaLabel={name}
                        />
                      </div>
                      <span className="text-xs tabular-nums text-text-secondary w-24 text-right shrink-0">
                        {limitFigure(l.name, used)} / {limitFigure(l.name, l.max)}
                      </span>
                      <span className="w-12 text-right shrink-0">
                        <Badge variant={usageBadge(l.usedPercent)}>
                          {formatPercent(Math.round(l.usedPercent))}
                        </Badge>
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </PanelOverlay>
    );
  },
);

MonitorLimitsSection.displayName = 'MonitorLimitsSection';
