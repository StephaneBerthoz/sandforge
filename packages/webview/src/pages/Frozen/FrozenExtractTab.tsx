import React, { useEffect, useId, useRef, useState } from 'react';
import { formatNumber, localInstant } from '../../utils/formatters';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Play, Plus, Save, Trash2 } from 'lucide-react';
import type { TFunction } from 'i18next';
import type {
  BaseMessage,
  FrozenControlCheck,
  FrozenExtractResponse,
  FrozenProjectConfig,
  FrozenSelectProgress,
  FrozenSelectResponse,
  FrozenSelectionStop,
} from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { useFrozenStore } from '../../stores/useFrozenStore';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useMessageListener } from '../../hooks/useMessageBus';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Card, CardBody } from '../../components/ui/Card';
import { DataTable } from '../../components/ui/DataTable';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { OrgDropdown } from '../../components/ui/OrgDropdown';
import { ReadAsNotice } from '../../components/ui/ReadAsNotice';
import { useFrozenMutation } from './useFrozenBridge';
import { FrozenCoverageNotes } from './FrozenCoverageNotes';
import { FrozenKeptWithoutARule } from './FrozenKeptWithoutARule';
import { CONFIGURATION_KEYS_URL, FrozenRulesFileLine } from './FrozenRulesFileLine';
import { FrozenRulesReview } from './FrozenRulesReview';
import { FrozenConfigFiles } from './FrozenConfigFile';
import { withEnglish } from '../../i18n/englishNamespaces';

/*
 * The dataset as code, under an extraction's result: fetched with its words
 * once an extraction ends, out of the tab's first paint, which the Load tab's
 * chunk was cut from to stay under its budget.
 */
const LoadedFrozenAsCode = lazyPart(() =>
  withEnglish(() => import('./FrozenAsCode'), ['adminCopy', 'asCode'])().then((module) => ({
    default: module.FrozenAsCode,
  })),
);
import { orgDisplayName } from '@sandforge/shared';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { lazyPart, loadOnce, useLoaded } from '../../utils/loadOnce';
import { encryptedLeftOutText } from '../../utils/encryptedLeftOut';
import { orgsToPick } from '../../utils/orgFormatters';

/*
 * What says a finding or a reason in the language of the page. Fetched here by
 * the first of them drawn: `useRunNotes`, which the results pages share, is two
 * files more for the tab to fetch before its first paint.
 */
const loadRunNotes = loadOnce(
  withEnglish(
    () => import('../../utils/runNotes'),
    ['common-rowNote', 'runNotes', 'runResults-written'],
  ),
);

/** A line the control or the selection wrote, as it came until its words are in. */
const LineSaid: React.FC<{ text: string }> = ({ text }) => {
  const { t } = useTranslation();
  const notes = useLoaded(loadRunNotes);
  return <>{notes ? notes.runNoteText(t, text) : text}</>;
};

/** Draft row for one coverage axis. */
interface AxisDraft {
  name: string;
  label: string;
  filterField: string;
  valuesSoql: string;
}

/** Draft row for one edge case. */
interface EdgeCaseDraft {
  name: string;
  label: string;
  whereFragment: string;
}

/** Keys of FrozenProjectConfig edited through the simple form fields. */
const FORM_KEYS = new Set(['rootObject', 'budgetMaxRecords', 'axes', 'edgeCases']);

const EMPTY_AXIS: AxisDraft = { name: '', label: '', filterField: '', valuesSoql: '' };
const EMPTY_EDGE: EdgeCaseDraft = { name: '', label: '', whereFragment: '' };

/*
 * Examples in the placeholders, on the object the root object's own
 * placeholder names: the inputs showed their column's name and nothing of
 * what an axis query looks like, and the name was gone once a value was
 * typed. The SOQL and the API names are the same in every language.
 */
const AXIS_NAME_EXAMPLE = 'priority';
const AXIS_FIELD_EXAMPLE = 'Priority';
const AXIS_SOQL_EXAMPLE = 'SELECT Priority axisValue FROM Case GROUP BY Priority';
const EDGE_NAME_EXAMPLE = 'escalated';
const EDGE_WHERE_EXAMPLE = "Status = 'Escalated'";

/** A column header over the axis and edge-case rows. */
const columnHeaderClass = 'text-[10px] text-text-secondary';

/**
 * On the input background: that is the surface the theme sizes its placeholder
 * colour for. On the card's own surface Light Modern's placeholder read 4.27:1.
 */
const inputClass =
  'w-full bg-surface-3 border border-subtle rounded-sm px-2 py-1 text-xs text-text-primary';

/** Split a saved config into form fields + the advanced JSON remainder. */
function splitConfig(config: FrozenProjectConfig): {
  rootObject: string;
  budget: string;
  axes: AxisDraft[];
  edgeCases: EdgeCaseDraft[];
  advancedJson: string;
} {
  const advanced: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (!FORM_KEYS.has(key) && value !== undefined) advanced[key] = value;
  }
  return {
    rootObject: config.rootObject,
    budget: String(config.budgetMaxRecords ?? 2500),
    axes: config.axes.map((a) => ({ ...a })),
    edgeCases: config.edgeCases.map((e) => ({ ...e })),
    advancedJson: JSON.stringify(advanced, null, 2),
  };
}

/** One step of a running selection, in the interface language. */
function selectStepText(t: TFunction, step: FrozenSelectProgress): string {
  switch (step.phase) {
    case 'discovery':
      return t('frozen.selection.progress.discovery', { objects: step.objects ?? 0 });
    case 'axis':
      return t('frozen.selection.progress.axis', { axis: step.axis ?? '' });
    case 'combination':
      return t('frozen.selection.progress.combination', {
        index: step.index ?? 0,
        of: step.of ?? 0,
        key: step.combinationKey ?? '',
      });
    case 'candidate':
      return t('frozen.selection.progress.candidate', {
        key: step.combinationKey ?? '',
        candidate: step.candidate ?? 0,
        candidates: step.candidates ?? 0,
      });
    case 'measure':
      return t('frozen.selection.progress.measure', { roots: step.roots ?? 0 });
  }
}

/** Where a selection stopped short, and what it never reached, in the interface language. */
function stopSentences(t: TFunction, stop: FrozenSelectionStop): string[] {
  const why =
    stop.reason === 'timeout'
      ? t('frozen.selection.stopped.timeout')
      : t('frozen.selection.stopped.cancelled');
  let where: string;
  if (stop.during === 'axes') where = t('frozen.selection.stopped.axes');
  else if (stop.during === 'measure') where = t('frozen.selection.stopped.measure');
  else if (stop.candidate !== undefined) {
    where = t('frozen.selection.stopped.probingCandidate', {
      key: stop.combinationKey ?? '',
      candidate: stop.candidate,
      candidates: stop.candidates ?? 0,
    });
  } else where = t('frozen.selection.stopped.probing', { key: stop.combinationKey ?? '' });
  return [
    `${why} ${where}`,
    ...(stop.notProbed.length > 0
      ? [t('frozen.selection.stopped.notProbed', { keys: stop.notProbed.join(', ') })]
      : []),
  ];
}

/** Props for the extract tab. */
export interface FrozenExtractTabProps {
  /** Refetch the module status after a mutation completed. */
  onRefetchStatus: () => void;
}

/**
 * Extract tab: coverage-axes/budget configuration, coverage-matrix
 * selection, then extraction + pseudonymization + 4-point gate + manifest.
 */
export const FrozenExtractTab: React.FC<FrozenExtractTabProps> = ({ onRefetchStatus }) => {
  const { t } = useTranslation();
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const orgs = useOrgStore((s) => s.orgs);
  const status = useFrozenStore((s) => s.status);
  const selection = useFrozenStore((s) => s.selection);
  const setSelection = useFrozenStore((s) => s.setSelection);
  const controlReport = useFrozenStore((s) => s.controlReport);
  const setConfig = useFrozenStore((s) => s.setConfig);
  const setExtractSummary = useFrozenStore((s) => s.setExtractSummary);
  const lastError = useFrozenStore((s) => s.lastError);
  const pickedSource = useFrozenStore((s) => s.sourceOrgId);
  const setSourceOrgId = useFrozenStore((s) => s.setSourceOrgId);
  // The org the Load tab loads into, for the line an extraction's result copies.
  const loadTarget = useFrozenStore((s) => s.targetOrgId);
  /** The advanced JSON's fold: shut until opened, or until its JSON does not parse. */
  const advancedRef = useRef<HTMLDetailsElement>(null);

  const [rootObject, setRootObject] = useState('');
  const [budget, setBudget] = useState('2500');
  const [axes, setAxes] = useState<AxisDraft[]>([]);
  const [edgeCases, setEdgeCases] = useState<EdgeCaseDraft[]>([]);
  const [advancedJson, setAdvancedJson] = useState('{}');
  const [jsonError, setJsonError] = useState<string | null>(null);
  /*
   * An edit since the configuration was last saved or read. The runs send the
   * org alone, and the extension reads the saved configuration: an edit not
   * saved was ignored, while "Saved" stayed beside the button as if it were.
   */
  const [dirty, setDirty] = useState(false);
  const ids = {
    rootHint: useId(),
    advancedHint: useId(),
    saveFirst: useId(),
    pickSource: useId(),
    rulesBlocking: useId(),
    axisName: useId(),
    axisLabel: useId(),
    axisField: useId(),
    axisSoql: useId(),
    edgeName: useId(),
    edgeLabel: useId(),
    edgeWhere: useId(),
  };

  const configQuery = useBridgeQuery<{
    config: FrozenProjectConfig | null;
    sasDir: string;
    datasetDir: string;
  }>('frozen:config:get');

  useEffect(() => {
    const config = configQuery.data?.config;
    if (!config) return;
    setConfig(config);
    const draft = splitConfig(config);
    setRootObject(draft.rootObject);
    setBudget(draft.budget);
    setAxes(draft.axes);
    setEdgeCases(draft.edgeCases);
    setAdvancedJson(draft.advancedJson);
    setDirty(false);
  }, [configQuery.data, setConfig]);

  const saveMutation = useFrozenMutation<{ success: boolean }>('frozen:config:save');
  const saved = saveMutation.data?.success === true;
  useEffect(() => {
    if (saved) setDirty(false);
  }, [saved]);
  /*
   * What the runs read: a configuration saved — this session or before. With
   * none, Run selection was offered and failed on an internal message type.
   */
  const configSaved = saved || configQuery.data?.config != null || status?.configured === true;
  const saveFirst = dirty || !configSaved;
  /*
   * The rules file the extraction reads, missing or unreadable: the run is
   * refused for it, so it is not offered. Before the status is read, nothing
   * is said of it.
   */
  const rulesBlock =
    status?.rules !== undefined && (!status.rules.found || status.rules.invalid !== undefined);
  /*
   * The org both runs read: the one picked here, else the selected org, named
   * with its status when its session has ended. Picked here, the side panel's
   * org stays as it is: the load's target is picked on its own tab the same way.
   */
  const sourceOrgId = pickedSource || (orgs.find((org) => org.id === selectedOrgId)?.id ?? '');
  const noSource = sourceOrgId === '';
  const sourceAlias = orgDisplayName(
    orgs.find((org) => org.id === sourceOrgId),
    sourceOrgId,
  );
  /** Why a run is not offered, by the ids of what says so. */
  const heldBy = (...reasons: Array<string | false>): string | undefined =>
    reasons.filter(Boolean).join(' ') || undefined;
  // Past the host's ten minutes: a selection that runs out of time answers
  // with what it kept, and the page waits long enough to hear it.
  const selectMutation = useFrozenMutation<FrozenSelectResponse['payload']>('frozen:select', {
    timeoutMs: 660_000,
  });
  /**
   * The step the running selection is at. A selection of a large org runs
   * for minutes, and the page showed a spinner and nothing else.
   */
  const [selectStep, setSelectStep] = useState<FrozenSelectProgress | null>(null);
  useMessageListener('frozen:select:progress', (msg: BaseMessage) => {
    if (selectMutation.requestId === null || msg.correlationId !== selectMutation.requestId) {
      return;
    }
    const payload = (msg as BaseMessage & { payload?: FrozenSelectProgress }).payload;
    if (payload) setSelectStep(payload);
  });
  const extractMutation = useFrozenMutation<FrozenExtractResponse['payload']>('frozen:extract', {
    timeoutMs: 900_000,
  });

  useEffect(() => {
    if (selectMutation.data?.selection) {
      setSelection(selectMutation.data.selection);
      onRefetchStatus();
    }
  }, [selectMutation.data, setSelection, onRefetchStatus]);

  useEffect(() => {
    const data = extractMutation.data;
    if (!data) return;
    setExtractSummary({
      datasetDir: data.datasetDir,
      recordCount: data.recordCount,
      fileCount: data.files.length,
    });
    // The manifest it wrote comes back with the status the page reads again.
    onRefetchStatus();
  }, [extractMutation.data, setExtractSummary, onRefetchStatus]);

  const handleSaveConfig = (): void => {
    setJsonError(null);
    let advanced: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(advancedJson || '{}');
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        setJsonError(t('frozen.config.invalidJson'));
        if (advancedRef.current) advancedRef.current.open = true;
        return;
      }
      advanced = parsed as Record<string, unknown>;
    } catch {
      setJsonError(t('frozen.config.invalidJson'));
      if (advancedRef.current) advancedRef.current.open = true;
      return;
    }
    const budgetNum = Number.parseInt(budget, 10);
    const config: FrozenProjectConfig = {
      ...advanced,
      rootObject: rootObject.trim(),
      axes: axes.filter((a) => a.name.trim() !== '' && a.valuesSoql.trim() !== ''),
      edgeCases: edgeCases.filter((e) => e.name.trim() !== ''),
      ...(Number.isFinite(budgetNum) && budgetNum > 0 ? { budgetMaxRecords: budgetNum } : {}),
    } as FrozenProjectConfig;
    saveMutation.mutate({ config } as unknown as Record<string, unknown>);
  };

  const updateAxis = (index: number, patch: Partial<AxisDraft>): void => {
    setDirty(true);
    setAxes((prev) => prev.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  };
  const updateEdgeCase = (index: number, patch: Partial<EdgeCaseDraft>): void => {
    setDirty(true);
    setEdgeCases((prev) => prev.map((e, i) => (i === index ? { ...e, ...patch } : e)));
  };
  /** Every other edit of the form: what it changes, and the form no longer saved. */
  const edited =
    <T,>(apply: (value: T) => void) =>
    (value: T): void => {
      setDirty(true);
      apply(value);
    };

  const combinationRows = (selection?.combinations ?? []).map((c) => ({
    combinationKey: c.combinationKey,
    axes: Object.entries(c.axisValues)
      .map(([k, v]) => `${k}=${v ?? '∅'}`)
      .join(' | '),
    edgeCase: c.edgeCase ?? '',
  }));

  const checkColumns = [
    { key: 'name', header: t('frozen.control.check'), sortable: true },
    {
      key: 'passed',
      header: t('frozen.control.result'),
      render: (row: Record<string, unknown>) => (
        <Badge variant={row.passed ? 'success' : 'error'}>
          {row.passed ? t('frozen.control.pass') : t('frozen.control.fail')}
        </Badge>
      ),
    },
    { key: 'violations', header: t('frozen.control.violations'), align: 'right' as const },
  ];

  const checkRows = (controlReport?.checks ?? []).map((c: FrozenControlCheck) => ({
    name: c.name,
    passed: c.passed,
    violations: c.violations.length,
  }));

  // Each count of the extraction's summary with its own plural: it read "9
  // records frozen across 1 files", pluralized on the records alone.
  const extractedRecords = t('frozen.extract.summaryRecords', {
    count: extractMutation.data?.recordCount ?? 0,
  });
  const extractedFiles = t('frozen.extract.summaryFiles', {
    count: extractMutation.data?.files.length ?? 0,
  });

  const failedViolations = (controlReport?.checks ?? []).flatMap((c) =>
    c.violations.slice(0, 5).map((v) => ({
      key: `${c.name}:${v.objectApiName}:${v.referenceId}:${v.field ?? ''}`,
      check: c.name,
      object: v.objectApiName,
      referenceId: v.referenceId,
      field: v.field ?? '',
      detail: v.detail,
    })),
  );

  return (
    <div className="flex flex-col gap-4" data-testid="frozen-extract-tab">
      {lastError && (
        <ErrorBanner message={lastError.message} code={lastError.code} data-testid="frozen-error" />
      )}

      {/* ── 1. Configuration ──────────────────────────────────────────── */}
      {/* Numbered in the order of the work, each named by what it does: the
          three cards read "Project configuration", "Coverage-matrix
          selection" and "Extraction & pseudonymization", in no order said. */}
      <Card className="border border-subtle bg-surface-1">
        <CardBody className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-text-primary">
            {`1. ${t('frozen.config.title')}`}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] text-text-secondary">
                  {t('frozen.config.rootObject')}
                </span>
                <input
                  className={inputClass}
                  value={rootObject}
                  onChange={(e) => edited(setRootObject)(e.target.value)}
                  placeholder="Case"
                  aria-describedby={ids.rootHint}
                  data-testid="frozen-config-root-object"
                />
              </label>
              {/* The unit of the dataset, said once: "business folder" read as
                  nothing a Salesforce consultant knows, and German translated
                  it as the word its users read as Case. */}
              <p
                id={ids.rootHint}
                className="text-[10px] text-text-secondary"
                data-testid="frozen-config-root-object-hint"
              >
                {t('frozen.config.rootObjectHint')}
              </p>
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-text-secondary">{t('frozen.config.budget')}</span>
              <input
                className={inputClass}
                type="number"
                min={1}
                value={budget}
                onChange={(e) => edited(setBudget)(e.target.value)}
                data-testid="frozen-config-budget"
              />
            </label>
          </div>

          {/* Coverage axes */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-text-primary">
                {t('frozen.config.axes')}
              </span>
              <Button
                variant="ghost"
                size="sm"
                icon={<Plus className="w-3 h-3" />}
                onClick={() => edited(setAxes)([...axes, { ...EMPTY_AXIS }])}
                data-testid="frozen-axis-add"
              >
                {t('frozen.config.addAxis')}
              </Button>
            </div>
            {/* Headers over the columns, which name each input: the inputs had
                their name as a placeholder alone, gone once a value was typed. */}
            {axes.length > 0 && (
              <div
                className="grid grid-cols-[1fr_1fr_1fr_2fr_auto] gap-2 items-center"
                data-testid="frozen-axis-headers"
              >
                <span id={ids.axisName} className={columnHeaderClass}>
                  {t('frozen.config.axisName')}
                </span>
                <span id={ids.axisLabel} className={columnHeaderClass}>
                  {t('frozen.config.axisLabel')}
                </span>
                <span id={ids.axisField} className={columnHeaderClass}>
                  {t('frozen.config.axisField')}
                </span>
                <span id={ids.axisSoql} className={columnHeaderClass}>
                  {t('frozen.config.axisSoql')}
                </span>
                {/* The width of the remove button under it. */}
                <span className="w-7" aria-hidden="true" />
              </div>
            )}
            {axes.map((axis, index) => (
              <div
                key={index}
                className="grid grid-cols-[1fr_1fr_1fr_2fr_auto] gap-2 items-center"
                data-testid={`frozen-axis-row-${index}`}
              >
                <input
                  className={inputClass}
                  value={axis.name}
                  placeholder={AXIS_NAME_EXAMPLE}
                  aria-labelledby={ids.axisName}
                  onChange={(e) => updateAxis(index, { name: e.target.value })}
                />
                <input
                  className={inputClass}
                  value={axis.label}
                  placeholder={t('frozen.config.axisLabelExample')}
                  aria-labelledby={ids.axisLabel}
                  onChange={(e) => updateAxis(index, { label: e.target.value })}
                />
                <input
                  className={inputClass}
                  value={axis.filterField}
                  placeholder={AXIS_FIELD_EXAMPLE}
                  aria-labelledby={ids.axisField}
                  onChange={(e) => updateAxis(index, { filterField: e.target.value })}
                />
                <input
                  className={inputClass}
                  value={axis.valuesSoql}
                  placeholder={AXIS_SOQL_EXAMPLE}
                  aria-labelledby={ids.axisSoql}
                  onChange={(e) => updateAxis(index, { valuesSoql: e.target.value })}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 className="w-3 h-3" />}
                  aria-label={t('frozen.config.removeAxis')}
                  onClick={() => edited(setAxes)(axes.filter((_, i) => i !== index))}
                />
              </div>
            ))}
          </div>

          {/* Edge cases */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-text-primary">
                {t('frozen.config.edgeCases')}
              </span>
              <Button
                variant="ghost"
                size="sm"
                icon={<Plus className="w-3 h-3" />}
                onClick={() => edited(setEdgeCases)([...edgeCases, { ...EMPTY_EDGE }])}
                data-testid="frozen-edge-add"
              >
                {t('frozen.config.addEdgeCase')}
              </Button>
            </div>
            {edgeCases.length > 0 && (
              <div
                className="grid grid-cols-[1fr_1fr_2fr_auto] gap-2 items-center"
                data-testid="frozen-edge-headers"
              >
                <span id={ids.edgeName} className={columnHeaderClass}>
                  {t('frozen.config.edgeName')}
                </span>
                <span id={ids.edgeLabel} className={columnHeaderClass}>
                  {t('frozen.config.edgeLabel')}
                </span>
                <span id={ids.edgeWhere} className={columnHeaderClass}>
                  {t('frozen.config.edgeWhere')}
                </span>
                <span className="w-7" aria-hidden="true" />
              </div>
            )}
            {edgeCases.map((edge, index) => (
              <div
                key={index}
                className="grid grid-cols-[1fr_1fr_2fr_auto] gap-2 items-center"
                data-testid={`frozen-edge-row-${index}`}
              >
                <input
                  className={inputClass}
                  value={edge.name}
                  placeholder={EDGE_NAME_EXAMPLE}
                  aria-labelledby={ids.edgeName}
                  onChange={(e) => updateEdgeCase(index, { name: e.target.value })}
                />
                <input
                  className={inputClass}
                  value={edge.label}
                  placeholder={t('frozen.config.edgeLabelExample')}
                  aria-labelledby={ids.edgeLabel}
                  onChange={(e) => updateEdgeCase(index, { label: e.target.value })}
                />
                <input
                  className={inputClass}
                  value={edge.whereFragment}
                  placeholder={EDGE_WHERE_EXAMPLE}
                  aria-labelledby={ids.edgeWhere}
                  onChange={(e) => updateEdgeCase(index, { whereFragment: e.target.value })}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 className="w-3 h-3" />}
                  aria-label={t('frozen.config.removeEdgeCase')}
                  onClick={() => edited(setEdgeCases)(edgeCases.filter((_, i) => i !== index))}
                />
              </div>
            ))}
          </div>

          {/* What the advanced JSON takes, said once and linked to the docs'
              table of keys: the label listed jargon over a bare "{}". Folded
              under its name: it was a tall empty box under the form, which
              most datasets never need; opened when its JSON does not parse. */}
          <details
            ref={advancedRef}
            className="flex flex-col gap-1"
            data-testid="frozen-config-advanced-section"
          >
            <summary className="cursor-pointer text-xs font-medium text-text-primary">
              {t('frozen.config.advanced')}
            </summary>
            <div className="mt-1 flex flex-col gap-1">
              <textarea
                className={`${inputClass} font-mono h-28`}
                value={advancedJson}
                onChange={(e) => edited(setAdvancedJson)(e.target.value)}
                spellCheck={false}
                aria-label={t('frozen.config.advanced')}
                aria-describedby={ids.advancedHint}
                data-testid="frozen-config-advanced"
              />
              <p id={ids.advancedHint} className="text-[10px] text-text-secondary">
                {t('frozen.config.advancedHint')}{' '}
                <a
                  href={CONFIGURATION_KEYS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-text-primary underline"
                  data-testid="frozen-config-keys-link"
                >
                  {t('frozen.config.configKeys')}
                  <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
                </a>
              </p>
            </div>
          </details>
          {jsonError && <p className="text-xs text-status-error">{jsonError}</p>}

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={<Save className="w-3 h-3" />}
              loading={saveMutation.loading}
              onClick={handleSaveConfig}
              data-testid="frozen-config-save"
            >
              {t('frozen.config.save')}
            </Button>
            {dirty ? (
              <span className="text-xs text-status-warning" data-testid="frozen-config-unsaved">
                {t('frozen.config.unsaved')}
              </span>
            ) : (
              saved && (
                <span className="text-xs text-status-success" data-testid="frozen-config-saved">
                  {t('frozen.config.saved')}
                </span>
              )
            )}
          </div>
          {/* Why the runs are not offered: they read the saved configuration. */}
          {saveFirst && (
            <p
              id={ids.saveFirst}
              className="text-[11px] text-text-secondary"
              data-testid="frozen-config-save-first"
            >
              {t('frozen.config.saveFirst')}
            </p>
          )}
          {/* The saved configuration as a file of the project, and a file as
              the configuration: the command line and sandforge.yaml read it. */}
          <FrozenConfigFiles
            disabled={saveFirst}
            heldBy={ids.saveFirst}
            onImported={() => {
              configQuery.refetch();
              onRefetchStatus();
            }}
          />
        </CardBody>
      </Card>

      {/* ── 2. Selection ──────────────────────────────────────────────── */}
      <Card className="border border-subtle bg-surface-1">
        <CardBody className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-text-primary">
              {`2. ${t('frozen.selection.title')}`}
            </h2>
            <Button
              variant="primary"
              size="sm"
              icon={<Play className="w-3 h-3" />}
              loading={selectMutation.loading}
              disabled={noSource || saveFirst}
              focusableWhenDisabled
              aria-describedby={heldBy(saveFirst && ids.saveFirst, noSource && ids.pickSource)}
              onClick={() => {
                setSelectStep(null);
                selectMutation.mutate({ sourceOrgId });
              }}
              data-testid="frozen-select-run"
            >
              {t('frozen.selection.run')}
            </Button>
          </div>
          {/* The org the selection and the extraction read, picked here. It
              was the side panel's, which nothing here offered to change. */}
          <div className="flex flex-col gap-1 sm:max-w-sm">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-text-secondary">
                {t('frozen.extract.sourceOrg')}
              </span>
              <OrgDropdown
                value={sourceOrgId}
                onChange={setSourceOrgId}
                orgs={orgsToPick(orgs, sourceOrgId)}
                ariaLabel={t('frozen.extract.sourceOrg')}
                testId="frozen-source-org"
              />
            </label>
            {noSource && (
              <p
                id={ids.pickSource}
                className="text-[11px] text-text-secondary"
                data-testid="frozen-source-pick"
              >
                {t('frozen.extract.pickSource')}
              </p>
            )}
          </div>
          {selectMutation.loading && selectStep && (
            <p
              role="status"
              className="text-xs text-text-secondary"
              data-testid="frozen-select-progress"
            >
              {selectStepText(t, selectStep)}
            </p>
          )}
          {selectMutation.error && (
            <ErrorBanner message={selectMutation.error} code={selectMutation.errorCode} />
          )}
          {selection && (
            <>
              {selection.stopped && (
                <div
                  role="status"
                  className="flex flex-col gap-0.5 text-xs text-status-warning"
                  data-testid="frozen-selection-stopped"
                >
                  {stopSentences(t, selection.stopped).map((sentence) => (
                    <p key={sentence}>{sentence}</p>
                  ))}
                </div>
              )}
              <p className="text-xs text-text-secondary" data-testid="frozen-selection-volumetry">
                {t('frozen.selection.volumetry', {
                  count: selection.volumetry.total,
                  budget: formatNumber(selection.volumetry.budgetMax),
                })}
              </p>
              {selection.volumetry.summed && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-selection-summed"
                >
                  {t('frozen.selection.summed')}
                </p>
              )}
              <DataTable
                columns={[
                  {
                    key: 'combinationKey',
                    header: t('frozen.selection.combination'),
                    sortable: true,
                  },
                  { key: 'axes', header: t('frozen.selection.axes') },
                  {
                    key: 'edgeCase',
                    header: t('frozen.selection.edgeCase'),
                    render: (row: Record<string, unknown>) =>
                      row.edgeCase ? <Badge variant="info">{String(row.edgeCase)}</Badge> : null,
                  },
                ]}
                data={combinationRows}
                keyExtractor={(row) => row.combinationKey as string}
                emptyMessage={t('frozen.selection.empty')}
              />
              <FrozenCoverageNotes graph={selection.graph} testId="frozen-selection-coverage" />
              {selection.uncovered.length > 0 && (
                <div data-testid="frozen-selection-uncovered">
                  <span className="text-xs font-medium text-status-warning">
                    {t('frozen.selection.uncovered', { count: selection.uncovered.length })}
                  </span>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {selection.uncovered.map((u) => (
                      <li key={u.combinationKey} className="text-[11px] text-text-secondary">
                        {u.combinationKey} — <LineSaid text={u.reason} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </CardBody>
      </Card>

      {/* ── 3. Extraction + control ───────────────────────────────────── */}
      <Card className="border border-subtle bg-surface-1">
        <CardBody className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-text-primary">
              {`3. ${t('frozen.extract.title')}`}
            </h2>
            <Button
              variant="primary"
              size="sm"
              icon={<Play className="w-3 h-3" />}
              loading={extractMutation.loading}
              disabled={noSource || !selection || saveFirst || rulesBlock}
              focusableWhenDisabled
              aria-describedby={heldBy(
                saveFirst && ids.saveFirst,
                noSource && ids.pickSource,
                rulesBlock && ids.rulesBlocking,
              )}
              onClick={() => extractMutation.mutate({ sourceOrgId })}
              data-testid="frozen-extract-run"
            >
              {t('frozen.extract.run')}
            </Button>
          </div>
          {/* The org picked on the card above, said again beside the run that reads it. */}
          {!noSource && (
            <p className="text-xs text-text-secondary" data-testid="frozen-extract-source">
              {t('frozen.selection.source', { org: sourceAlias })}
            </p>
          )}
          <FrozenRulesFileLine
            rules={status?.rules}
            blockingId={ids.rulesBlocking}
            onCreated={onRefetchStatus}
          />
          {/* A rule for each field drawn from the org, reviewed here field by
              field: the file stays the source of truth. */}
          <FrozenRulesReview
            rules={status?.rules}
            sourceOrgId={sourceOrgId}
            selected={selection !== null && selection !== undefined}
            heldBy={heldBy(saveFirst && ids.saveFirst, noSource && ids.pickSource)}
            onChanged={onRefetchStatus}
          />
          {/* Where the salt comes from and how a teammate gets it: it is made
              on the first extraction, and nothing else said so. Said before
              that extraction, it stays out of the fold below. */}
          <p className="text-xs text-text-secondary" data-testid="frozen-salt-hint">
            {t('frozen.extract.saltHint')}
          </p>
          {/* The salt every pseudonym is drawn with, named on its fold with
              its fingerprint, and under it where the one in use is kept. Its
              card led the page's first screen, before anything of what to
              do; a load never needs it. It used to read "Salt missing", in
              warning colours, until an environment variable was set before
              VS Code started: none yet is no fault. */}
          <details data-testid="frozen-salt-details">
            <summary className="cursor-pointer text-xs text-text-primary">
              <span className="font-medium">{t('frozen.status.salt')}</span>
              {status && (
                <>
                  {' '}
                  {status.salt.present ? (
                    <span className="font-mono" data-testid="frozen-salt-fingerprint">
                      {status.salt.fingerprint ?? ''}
                    </span>
                  ) : (
                    <span className="text-text-secondary">{t('frozen.status.saltMissing')}</span>
                  )}
                </>
              )}
            </summary>
            {status && (
              <p className="mt-1 text-xs text-text-secondary" data-testid="frozen-salt-source">
                {status.salt.source === 'environment'
                  ? t('frozen.status.saltFromEnvironment')
                  : status.salt.present
                    ? t('frozen.status.saltKept')
                    : t('frozen.status.saltMadeOnExtraction')}
              </p>
            )}
          </details>
          {extractMutation.error && (
            <ErrorBanner message={extractMutation.error} code={extractMutation.errorCode} />
          )}
          {extractMutation.data && (
            <>
              <p className="text-xs text-text-secondary" data-testid="frozen-extract-summary">
                {t('frozen.extract.summary', {
                  records: extractedRecords,
                  files: extractedFiles,
                })}
              </p>
              {/* Read as a user without View All Data: it holds what that user saw. */}
              <ReadAsNotice
                readAs={extractMutation.data.readAs}
                org={sourceAlias}
                testId="frozen-extract-read-as"
              />
              <FrozenCoverageNotes
                graph={extractMutation.data.manifest.coverage}
                rootsNotRead={extractMutation.data.manifest.coverage?.rootsNotRead}
                unboundedObjects={extractMutation.data.manifest.coverage?.unboundedObjects}
                filesLeftOut={extractMutation.data.manifest.coverage?.filesLeftOut}
                leftToThePlatform={extractMutation.data.manifest.coverage?.leftToThePlatform}
                exclusionCosts={extractMutation.data.manifest.coverage?.exclusionCosts}
                rowsOfDrafts={extractMutation.data.manifest.coverage?.rowsOfDrafts}
                requiredLeftEmpty={extractMutation.data.manifest.coverage?.requiredLeftEmpty}
                valuesNotKept={extractMutation.data.manifest.coverage?.valuesNotKept}
                clearedWithoutARule={extractMutation.data.manifest.coverage?.clearedWithoutARule}
                textsCut={extractMutation.data.manifest.coverage?.textsCut}
                hiddenNames={extractMutation.data.manifest.coverage?.hiddenNames}
                peopleNotRead={extractMutation.data.manifest.coverage?.peopleNotRead}
                archivedActivities={extractMutation.data.manifest.coverage?.archivedActivities}
                testId="frozen-extract-coverage"
              />
              <FrozenKeptWithoutARule
                fields={extractMutation.data.manifest.coverage?.keptWithoutARule ?? []}
              />
              {/* The dataset frozen as the line and the resource that load it again. */}
              <PartSuspense fallback={null}>
                <LoadedFrozenAsCode
                  key={extractMutation.data.manifest.frozenAt}
                  {...(loadTarget ? { targetOrgId: loadTarget } : {})}
                  testId="frozen-extract-as-code"
                />
              </PartSuspense>
              {/* Proposed by a draft and approved by no one: the dataset holds them empty. */}
              {(extractMutation.data.manifest.coverage?.proposedKeepsCleared ?? []).length > 0 && (
                <p
                  className="text-xs text-status-warning"
                  data-testid="frozen-extract-proposed-cleared"
                >
                  {t('frozen.extract.proposedKeepsCleared', {
                    fields: (
                      extractMutation.data.manifest.coverage?.proposedKeepsCleared ?? []
                    ).join(', '),
                  })}
                </p>
              )}
              {/* Read masked, the dataset would have held the masks: not kept. */}
              {(extractMutation.data.manifest.coverage?.encryptedNotKept ?? []).length > 0 && (
                <p className="text-xs text-status-warning" data-testid="frozen-extract-encrypted">
                  {encryptedLeftOutText(
                    t,
                    extractMutation.data.manifest.coverage?.encryptedNotKept ?? [],
                    extractMutation.data.manifest.coverage?.encryptedUnread,
                  )}
                </p>
              )}
            </>
          )}
          {controlReport && (
            <div className="flex flex-col gap-2" data-testid="frozen-control-result">
              <div className="flex items-center gap-2">
                <Badge variant={controlReport.passed ? 'success' : 'error'}>
                  {controlReport.passed ? t('frozen.control.pass') : t('frozen.control.fail')}
                </Badge>
                <span className="text-[10px] text-text-secondary">
                  {localInstant(controlReport.checkedAt)}
                </span>
              </div>
              <DataTable
                columns={checkColumns}
                data={checkRows}
                keyExtractor={(row) => row.name as string}
              />
              {failedViolations.length > 0 && (
                <DataTable
                  columns={[
                    { key: 'check', header: t('frozen.control.check') },
                    { key: 'object', header: t('frozen.control.object'), sortable: true },
                    { key: 'referenceId', header: 'referenceId' },
                    { key: 'field', header: t('frozen.control.field') },
                    {
                      key: 'detail',
                      header: t('frozen.control.detail'),
                      render: (row) => <LineSaid text={String(row.detail)} />,
                    },
                  ]}
                  data={failedViolations}
                  keyExtractor={(row) => row.key as string}
                />
              )}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
};
