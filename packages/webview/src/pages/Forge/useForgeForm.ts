import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { startInRunMode, templateModeOf } from './forgeRunMode';
import type { KeyboardEvent, MutableRefObject } from 'react';
import {
  BUILTIN_FORGE_TEMPLATES,
  buildSyntheticForgeGraph,
  getBuiltinTemplateObjects,
  soqlRootQueryIssue,
} from '@sandforge/shared';
import type {
  ForgeRemovalPlan,
  ForgeSampleOptions,
  SalesforceOrg,
  SoqlRootIssue,
} from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import { useLatestRef } from '../../hooks/useLatestRef';
import type {
  ForgeConfig,
  ForgeDepth,
  ForgeExecutionResult,
  ForgeFormLeft,
  ForgeInputMode,
  ForgeTemplate,
  ForgeHandedOverTable,
  ForgeWholeOrgAgain,
} from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useSendMessage } from '../../hooks/useMessageBus';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { actStarted } from '../../hooks/useOutcomeFocus';
import { sendDiscovery } from './directRun';
import { requestForgePlan } from './forgePlanRequest';
import { clonesWholeOrg, withCarried } from './forgeRunConfig';
import { useCarriedChoices } from './useCarriedChoices';
import type { CarriedChoicesState } from './useCarriedChoices';
import { useRecordPreview } from './useRecordPreview';
import type { RecordPreviewState } from './useRecordPreview';
import { useForgeAIPlan } from './useForgeAIPlan';
import type { ForgeAIPlanState } from './useForgeAIPlan';
import { extractRecordId } from '../../utils/recordId';
import { extractSalesforceDomain, newestQueryOf } from './forgeUtils';
import { useRootsPreview } from './useRootsPreview';
import type { RootsPreviewState } from './useRootsPreview';

/**
 * Depth option values for the chip selector. ALL comes last: it walks no
 * relationship at all but takes the whole source org.
 */
export const DEPTH_OPTIONS: ForgeDepth[] = ['direct', 'full', 'custom', 'all'];

/** How many levels a custom depth walks until the user says otherwise. */
const DEFAULT_CUSTOM_DEPTH = 3;

/** Map depth value to its i18n key. */
export const DEPTH_KEYS: Record<ForgeDepth, string> = {
  direct: 'forge.depthDirect',
  full: 'forge.depthFull',
  custom: 'forge.depthCustom',
  all: 'forge.depthAll',
};

/** Map depth value to its tooltip i18n key. */
export const DEPTH_TOOLTIP_KEYS: Record<ForgeDepth, string> = {
  direct: 'forge.depthDirectTooltip',
  full: 'forge.depthFullTooltip',
  custom: 'forge.depthCustomTooltip',
  all: 'forge.depthAllTooltip',
};

/** The label of the depth a past run or a template walked, ALL for a clone of the whole org. */
export function depthKeyOf(depth: ForgeDepth): string {
  return DEPTH_KEYS[depth];
}

/**
 * The input modes the form has a tab for. A clone of the whole org (`org`)
 * has none: it starts from no input, and is asked for by the ALL depth chip,
 * whatever tab is showing.
 */
export type ForgeTabMode = Exclude<ForgeInputMode, 'org'>;

/**
 * Whether an org holds real people's data, as the page knows it: a production
 * org, or a sandbox marked Staging (a full copy, UAT). A clone of such an org,
 * of a record, a query or the whole of it, anonymizes its personal fields
 * unless the user unticks it. A clone from the command line reads no Staging
 * mark: it anonymizes by default a source its Organization record says is a
 * production org.
 */
export function holdsRealData(
  org: Pick<SalesforceOrg, 'orgType' | 'staging'> | undefined,
): boolean {
  return org?.orgType === 'Production' || org?.staging === true;
}

/**
 * Whether a run the history lists cloned the whole org: by its config, or,
 * for a run of this session whose result came back without one, by its
 * graph, which lists the objects it left out only for such a run, and is
 * kept without its relations only for such a run.
 */
function clonedWholeOrg(run: ForgeExecutionResult | undefined): boolean {
  return (
    run?.config?.inputMode === 'org' ||
    run?.config?.depth === 'all' ||
    run?.graph?.leftOut !== undefined ||
    run?.graph?.withoutEdges === true
  );
}

/**
 * The stored half of a past run: the config the extension persists alongside
 * every history entry, minus the org pair it deliberately strips.
 */
export type ForgeRunConfig = NonNullable<ForgeExecutionResult['config']>;

/**
 * What applying a template did about its target org: set it, found it not
 * connected here, or had none to set.
 */
export type TemplateTargetOutcome = 'set' | 'missing' | 'none';

/**
 * Numeric caps offered by the records-per-object dropdown, ascending.
 * Mirrors the `<option>` values in ForgeInput — a value outside this set
 * leaves the select with nothing to show.
 */
export const RECORD_LIMIT_PRESETS = [10, 50, 100, 500, 1000] as const;

/**
 * Translate a stored `maxRecordsPerObject` back into a dropdown value.
 *
 * `undefined` means "no cap" — the `all` option. Every cap the form can
 * produce is one of {@link RECORD_LIMIT_PRESETS}, Smart's cap of a SOQL run
 * (100) or a builtin template cap (50/100), so the exact value survives the
 * round trip. The one outlier is the SOQL cap of 200,
 * which has no option: it rounds up to the next preset rather than down, so
 * the replay never quietly clones fewer records than the run it repeats —
 * and in SOQL mode `recordLimitValue` clamps it back to 200 anyway.
 */
export function recordLimitOptionFor(max: number | undefined): string {
  if (max == null) return 'all';
  const preset = RECORD_LIMIT_PRESETS.find((n) => n >= max);
  return preset === undefined ? 'all' : String(preset);
}

/** Return type for the useForgeForm hook. */
export interface ForgeFormState extends Pick<
  CarriedChoicesState,
  'carriedLines' | 'takeBack' | 'leftOutOfLastGraph' | 'carriedNarrowing' | 'clearCarried'
> {
  /* Input modes */
  inputMode: ForgeTabMode;
  setInputMode: (mode: ForgeTabMode) => void;
  recordId: string;
  soqlQuery: string;
  setSoqlQuery: (q: string) => void;
  selectedTemplate: string;
  setSelectedTemplate: (id: string) => void;
  /**
   * Select a starter template. What a saved template applied before it chose
   * of the personal fields goes: one template is the run's at a time.
   */
  selectStarterTemplate: (id: string) => void;

  /* Depth */
  depth: ForgeDepth;
  setDepth: (d: ForgeDepth) => void;
  customDepth: number;
  /** Objects discovery may reach; undefined keeps the default cap. */
  maxNodes: number | undefined;
  /** Raise or clear the object cap. */
  setMaxNodes: (value: number | undefined) => void;
  setCustomDepth: (n: number) => void;
  depthRefs: MutableRefObject<Partial<Record<ForgeDepth, HTMLButtonElement | null>>>;
  handleDepthKeyDown: (e: KeyboardEvent, currentDepth: ForgeDepth) => void;
  /**
   * The ALL chip is picked: the run clones the whole source org, from no
   * input, with no cap on objects or records, whatever tab is showing.
   */
  wholeOrg: boolean;
  /**
   * The source holds real people's data (`holdsRealData`): picked with ALL,
   * Anonymize PII is turned on, and the preview says why.
   */
  sourceHoldsRealData: boolean;
  /** `sandforge.anonymization.mode` is `everything`: a run goes in that mode. */
  everythingByDefault: boolean;

  /* Orgs */
  orgs: SalesforceOrg[];
  sourceOrgId: string;
  setSourceOrgId: (id: string) => void;
  targetOrgId: string;
  setTargetOrgId: (id: string) => void;
  sourceOrg: SalesforceOrg | undefined;
  targetOrg: SalesforceOrg | undefined;
  sameOrgSelected: boolean;
  handleSwapOrgs: () => void;
  handleRecordIdChange: (value: string) => void;

  /* Options */
  anonymize: boolean;
  setAnonymize: (v: boolean) => void;
  skipEmpty: boolean;
  setSkipEmpty: (v: boolean) => void;
  expandOrphanParents: boolean;
  setExpandOrphanParents: (v: boolean) => void;
  /** Write email addresses and phone numbers as the source holds them; off neutralizes them. */
  keepContactPoints: boolean;
  setKeepContactPoints: (v: boolean) => void;
  recordLimit: string;
  setRecordLimit: (v: string) => void;
  recordLimitValue: number | undefined;
  /**
   * Whether the run clones the records a SOQL query chooses — typed, drafted,
   * or saved in a template —, each with what the clone of that record copies:
   * Records per object holds each object as it holds a clone of one record.
   */
  runsSoql: boolean;
  /**
   * Under ALL, the run copies a sample of the whole org that fits the target
   * rather than every record: never unless asked. Its options are set on
   * Review, where the target's room and the cost of the draw are read.
   */
  sampled: boolean;
  /** Ask for a sample that fits the target, or for every record again. */
  setSampled: (on: boolean) => void;

  /* Preview (composed hook) */
  preview: RecordPreviewState['preview'];
  previewLoading: boolean;
  previewError: string | null;
  /**
   * The source org picked holds no record of the id the Record tab, or the
   * template picked, gives, as its preview said: Discover is held back, with
   * the reason.
   */
  recordNotInSource: boolean;
  /**
   * The record the Record tab gives is of an object no clone writes — a
   * profile, a permission set —, as its preview said: Discover is held
   * back, with the reason.
   */
  rootNeverCloned: boolean;
  handlePreview: () => void;
  resetPreview: () => void;
  closePreview: () => void;

  /* Derived / actions */
  canDiscover: boolean;
  /**
   * Why the query this run would send cannot choose the records it clones —
   * a clause that changes the rows it returns, an alias nothing traces, a
   * WHERE, ORDER BY or LIMIT past the rules —, or nothing when it can:
   * Discover is held back, and says why.
   */
  rootQueryIssue: SoqlRootIssue | undefined;
  /** What the query this run would send chooses, read before Discover. */
  roots: RootsPreviewState;
  /**
   * The query chooses more records than a run takes, as the read of what it
   * chooses said before Discover: Discover is held back, and says why. A run
   * of it would be refused for them before it read anything else, once
   * discovery, the target's automation and its gaps had been read.
   */
  rootsPastTheRun: boolean;
  /** The query chooses no record, as that read said: Discover is held back too. */
  rootsNone: boolean;
  /**
   * Put the newest of the records the typed query chooses in its place, as
   * many as a run takes: `ORDER BY CreatedDate DESC, Id DESC LIMIT <n>` written into
   * the query, where the user sees it. Absent where the query cannot be
   * changed here (a template, an AI draft), or has a LIMIT already.
   */
  takeNewest: ((cap: number) => void) | undefined;
  /**
   * The query is a template's, or a past run's, saved before 1.81.0, when a
   * query read each related table whole: it now reads what its records
   * reach, which Review and the input say.
   */
  queryBefore181: boolean;
  /** The SOQL query of the selected template, when it saved one. */
  templateSoqlQuery: string | null;
  handleDiscover: () => void;
  /**
   * Discover, then start the run on the graph discovery answers with, sent
   * as Review sends it by default: no stop on the discovery and Review
   * screens, and no metadata diff. Gated as Discover is.
   */
  handleCloneDirectly: () => void;
  /**
   * Whether Clone directly may start: never for a clone of the whole org,
   * which is run from Review, where what it leaves out and the personal
   * fields it copies as they are are listed.
   */
  canCloneDirectly: boolean;
  canQuickStartTemplate: boolean;
  builtinTplCandidate: (typeof BUILTIN_FORGE_TEMPLATES)[number] | null;
  handleQuickStartTemplate: () => void;
  canReuseLastGraph: boolean;
  handleReuseLastGraph: () => void;

  /* AI tab (composed hook) */
  ai: ForgeAIPlanState;

  /* Saved templates */
  /**
   * Select a saved template and put its depth, caps, toggles, anonymization
   * and target org in the form, and keep for the run it discovers what the
   * form does not show. Returns what became of the target org.
   */
  applyTemplate: (template: ForgeTemplate) => TemplateTargetOutcome;

  /* Run history (persisted by the extension, newest first) */
  /** Past runs the extension kept, newest first. Empty until the reply lands. */
  runHistory: ForgeExecutionResult[];
  /**
   * The runs the history no longer lists whose records can still be removed,
   * by the plans the extension kept of them, newest first.
   */
  olderRuns: ForgeRemovalPlan[];
  /** Message shown when the history request failed; null while it is fine. */
  historyError: string | null;
  /** Refill every form field from a past run's stored configuration. */
  applyHistoryConfig: (config: ForgeRunConfig) => void;
  /** Ask for the history again: a removal marks the entry of the run it removed. */
  refreshHistory: () => void;
}

/** What the form opens on: its own choices, and those the run's config says. */
interface ForgeFormOpening extends Omit<ForgeFormLeft, 'sentCap'> {
  sourceOrgId: string;
  targetOrgId: string;
  anonymize: boolean;
  skipEmpty: boolean;
  keepContactPoints: boolean;
  sample: ForgeSampleOptions | undefined;
}

/**
 * The form of the run the store holds, for the input screen to come back to:
 * from its discovery or its Review, or Forge again from its results. As it was
 * left when it started that run, with what Review changed since; of a run it
 * did not start, one taken up from the history, as that run's config says.
 * None when the store holds no run, or the record Home handed over, whose
 * other choices are a new run's.
 *
 * The form's fields were its own state, gone with the input screen: Back from
 * the graph gave the record back, and lost the target org, Skip empty objects
 * and the record limit.
 */
function formOfTheRun(orgs: readonly SalesforceOrg[]): ForgeFormOpening | null {
  const { config, formLeft } = useForgeStore.getState();
  if (!config || (!formLeft && !config.targetOrgId)) return null;
  const all = clonesWholeOrg(config);
  const held = (id: string): string => (orgs.some((o) => o.id === id) ? id : '');
  const cap = config.maxRecordsPerObject;
  const { sentCap, ...left } = formLeft ?? leftByConfig(config);
  return {
    ...left,
    sourceOrgId: held(config.sourceOrgId),
    targetOrgId: held(config.targetOrgId),
    anonymize: config.anonymizePII,
    skipEmpty: config.skipEmpty,
    expandOrphanParents: all
      ? left.expandOrphanParents
      : (config.expandOrphanParents ?? left.expandOrphanParents),
    keepContactPoints: config.keepContactPoints ?? false,
    recordLimit: all || cap === sentCap ? left.recordLimit : recordLimitOptionFor(cap),
    sample: all && config.sample ? panelSampleOf(config.sample) : undefined,
  };
}

/** The choices of a run the form did not start, as its config says them. */
function leftByConfig(config: ForgeConfig): ForgeFormLeft {
  const all = clonesWholeOrg(config);
  const mode =
    config.inputMode === 'ai' || config.inputMode === 'org' ? 'record' : config.inputMode;
  const soqlQuery = mode === 'soql' ? (config.soqlQuery ?? '') : '';
  return {
    inputMode: mode,
    recordId: mode === 'record' ? (config.recordId ?? '') : '',
    soqlQuery,
    before181Query:
      config.queryScope === undefined && soqlQuery.length > 0 ? soqlQuery.trim() : null,
    selectedTemplate: mode === 'template' ? (config.templateId ?? '') : '',
    depth: all ? 'all' : config.depth,
    customDepth: config.customDepth ?? DEFAULT_CUSTOM_DEPTH,
    maxNodes: all ? undefined : config.maxNodes,
    recordLimit: all ? 'smart' : recordLimitOptionFor(config.maxRecordsPerObject),
    anonymizeChosen: true,
    anonymizeOffByFile: false,
    expandOrphanParents: config.expandOrphanParents ?? false,
    carriedFiles: null,
    ai: { prompt: '', draft: '', verdict: null },
    sentCap: config.maxRecordsPerObject,
  };
}

/**
 * The options of a sample the panel sends: those of `sample` but the plan of
 * a dry run named by its path and the bound on its records, which are the
 * command line's (`--fit-plan`, `--max-total`) and which the extension
 * refuses from the panel.
 */
export function panelSampleOf(sample: ForgeSampleOptions): ForgeSampleOptions {
  const options = { ...sample };
  delete options.plan;
  delete options.maxTotal;
  return options;
}

/**
 * Hook holding all local form state for the Forge input form, along with
 * the derived flags and the discover/quick-start/reuse actions. Composes
 * `useRecordPreview` for the record preview lifecycle.
 */
export function useForgeForm(): ForgeFormState {
  const setConfig = useForgeStore((s) => s.setConfig);
  const setPhase = useForgeStore((s) => s.setPhase);
  const setGraph = useForgeStore((s) => s.setGraph);
  const takeGraphAgain = useForgeStore((s) => s.takeGraphAgain);
  const awaitPersonalFields = useForgeStore((s) => s.awaitPersonalFields);
  const history = useForgeStore((s) => s.history);
  const templates = useForgeStore((s) => s.templates);
  const setAnonymizationRules = useForgeStore((s) => s.setAnonymizationRules);
  const setAnonymizationPresetId = useForgeStore((s) => s.setAnonymizationPresetId);
  const setAnonymizeFieldChoices = useForgeStore((s) => s.setAnonymizeFieldChoices);
  const dropTemplateChoice = useForgeStore((s) => s.dropTemplateChoice);
  const setFileCopy = useForgeStore((s) => s.setFileCopy);
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const sendMessage = useSendMessage();

  /* ---- Local form state ---- */
  const [opened] = useState(() => formOfTheRun(orgs));
  const [inputMode, setInputMode] = useState<ForgeTabMode>(opened?.inputMode ?? 'record');
  const [recordId, setRecordId] = useState(opened?.recordId ?? '');
  const [soqlQuery, setSoqlQuery] = useState(opened?.soqlQuery ?? '');
  /**
   * The query of a past run put back in the form that predates 1.81.0, when
   * a query read each related table whole: said while the query is that one.
   */
  const [before181Query, setBefore181Query] = useState<string | null>(
    opened?.before181Query ?? null,
  );
  const [selectedTemplate, setSelectedTemplate] = useState(opened?.selectedTemplate ?? '');
  const [depth, setDepthState] = useState<ForgeDepth>(opened?.depth ?? 'direct');
  const [customDepth, setCustomDepth] = useState(opened?.customDepth ?? DEFAULT_CUSTOM_DEPTH);
  /**
   * How many objects discovery may reach, when the default is not enough.
   *
   * `undefined` leaves the service's own cap of fifty in place, which is what
   * every run did before: the preview announced a truncated graph and there
   * was nothing here to answer it with.
   */
  const [maxNodes, setMaxNodes] = useState<number | undefined>(opened?.maxNodes);
  const [sourceOrgId, setSourceOrgIdState] = useState(opened?.sourceOrgId ?? '');
  const [targetOrgId, setTargetOrgId] = useState(opened?.targetOrgId ?? '');
  /*
   * On by default in the mode `everything` (`sandforge.anonymization.mode`),
   * off otherwise; the user's own choice, a template's or a past run's stands
   * after that. The setting comes with the extension's first answer, after
   * the form is drawn.
   */
  const everythingByDefault = useAnonymizationModeStore((st) => st.setting === 'everything');
  const [anonymize, setAnonymizeState] = useState(opened?.anonymize ?? everythingByDefault);
  const anonymizeChosen = useRef(opened?.anonymizeChosen ?? false);
  /**
   * A template or a past run put back in the form left the box off: what it
   * holds for a source of no real data, in place of the mode's default, until
   * a choice is made. See `offToTheSource`.
   */
  const anonymizeOffByFile = useRef(opened?.anonymizeOffByFile ?? false);
  const setAnonymize = useCallback((on: boolean): void => {
    anonymizeChosen.current = true;
    anonymizeOffByFile.current = false;
    setAnonymizeState(on);
  }, []);
  useEffect(() => {
    if (everythingByDefault && !anonymizeChosen.current && !anonymizeOffByFile.current) {
      setAnonymizeState(true);
    }
  }, [everythingByDefault]);
  const [skipEmpty, setSkipEmpty] = useState(opened?.skipEmpty ?? false);
  const [expandOrphanParents, setExpandOrphanParents] = useState(
    opened?.expandOrphanParents ?? false,
  );
  /**
   * Off, the default: every email address and phone number the run writes is
   * neutralized, so what the target's automation sends to them reaches no
   * one. On, they go as the source holds them.
   */
  const [keepContactPoints, setKeepContactPoints] = useState(opened?.keepContactPoints ?? false);
  /**
   * Per-object record cap, expressed as a string in the dropdown:
   * 'smart' (set by the run's input, see `recordLimitValue`) | 'all' |
   * '10'..'1000'. Translated into a number (or undefined) before being sent
   * to the executor as `maxRecordsPerObject`.
   */
  const [recordLimit, setRecordLimit] = useState<string>(opened?.recordLimit ?? 'smart');
  /**
   * The options of a sample of the whole org, or undefined for every record:
   * sent with a clone of the whole org alone. A past run's come back with it,
   * to be drawn again with the same seed and draw.
   */
  const [sample, setSample] = useState<ForgeSampleOptions | undefined>(opened?.sample);
  const setSampled = useCallback((on: boolean): void => {
    setSample((kept) => (on ? (kept ?? {}) : undefined));
  }, []);
  /**
   * The file copy a template was saved with, put back once its Discover has
   * started the run's config, which starts with no file copied. Never the
   * acceptance: each run asks for it again.
   */
  const [carriedFiles, setCarriedFiles] = useState<{ maxFileSizeMB: number } | null>(
    opened?.carriedFiles ?? null,
  );

  /*
   * A clone of an org that holds real people's data anonymizes their
   * personal fields unless the user unticks it, whatever it takes of the org:
   * a record or a query as the whole of it. A clone of a record from a
   * production org copied its people's names, addresses and numbers as read
   * unless the box was ticked.
   *
   * Picked with such a source, or such a source picked under it, ALL ticks
   * the box whatever was chosen before. At any other depth, the box follows
   * the source until the user's own choice, a template's or a past run's:
   * ticked for one that holds real data, as it is by default otherwise — and
   * the org the panel selected, which the form takes as it opens, then put
   * aside for the source of a run asked for again or of a table handed over,
   * leaves no tick of its own behind. The choice stands after that, ticked
   * or not.
   */
  const anonymizeFor = useCallback(
    (nextDepth: ForgeDepth, nextSourceId: string): void => {
      const real = holdsRealData(orgs.find((o) => o.id === nextSourceId));
      if (nextDepth === 'all' && real) setAnonymize(true);
      else if (!anonymizeChosen.current) {
        setAnonymizeState(real || (everythingByDefault && !anonymizeOffByFile.current));
      }
    },
    [orgs, setAnonymize, everythingByDefault],
  );
  const setDepth = useCallback(
    (next: ForgeDepth): void => {
      if (next === 'all' && depth !== 'all') anonymizeFor('all', sourceOrgId);
      setDepthState(next);
    },
    [depth, sourceOrgId, anonymizeFor],
  );
  const setSourceOrgId = useCallback(
    (id: string): void => {
      if (id !== sourceOrgId) anonymizeFor(depth, id);
      setSourceOrgIdState(id);
    },
    [depth, sourceOrgId, anonymizeFor],
  );

  /* ---- Auto-select source org from global selectedOrgId on mount ---- */
  const adoptGlobalOrg = useLatestRef(() => {
    if (!sourceOrgId && selectedOrgId) {
      setSourceOrgId(selectedOrgId);
    }
  });
  useEffect(() => {
    adoptGlobalOrg.current();
  }, [adoptGlobalOrg]);

  /**
   * Adopt a record id handed over by another page.
   *
   * The Home hero writes the id the user typed into the store and navigates
   * here. This form keeps its fields in local state, so without this the id
   * was written and never read: the user landed on a blank Record ID and
   * retyped all 18 characters.
   *
   * Mount-only, and only when the field is still empty — the store config is a
   * handoff, not a second source of truth for a field the user is editing.
   */
  const adoptHandedOverRecord = useLatestRef(() => {
    const handedOver = useForgeStore.getState().config?.recordId;
    if (handedOver && !recordId) {
      setInputMode('record');
      setRecordId(handedOver);
    }
  });
  useEffect(() => {
    adoptHandedOverRecord.current();
  }, [adoptHandedOverRecord]);

  /**
   * Open on a clone of the whole org asked for again from its results: the
   * ALL chip, and the orgs it ran between when this machine still holds them.
   * Its defaults are a new run's — no file, Anonymize PII on for a source
   * that holds real people's data — and its org is discovered again, the
   * graph the history keeps of it having no relations to run by. Taken from
   * the store once, and kept for the form's life: the source the panel has
   * selected is taken just before, on every pass of the effects, and the
   * second pass React makes in development gave the run's source back to it.
   */
  const wholeOrgAgain = useRef<ForgeWholeOrgAgain | null>(null);
  const adoptWholeOrgAgain = useLatestRef(() => {
    wholeOrgAgain.current ??= useForgeStore.getState().takeWholeOrgAgain();
    const again = wholeOrgAgain.current;
    if (!again) return;
    const held = (id: string | undefined): id is string =>
      id !== undefined && orgs.some((o) => o.id === id);
    // An org no longer held leaves the source the form takes on any mount.
    const source = held(again.sourceOrgId)
      ? again.sourceOrgId
      : sourceOrgId || (selectedOrgId ?? '');
    if (held(again.sourceOrgId)) setSourceOrgIdState(again.sourceOrgId);
    if (held(again.targetOrgId)) setTargetOrgId(again.targetOrgId);
    setDepthState('all');
    anonymizeFor('all', source);
  });
  useEffect(() => {
    adoptWholeOrgAgain.current();
  }, [adoptWholeOrgAgain]);

  /**
   * Open on a table handed over by another page — Compare's Data section,
   * for an object the source holds records of and the target none: the
   * query of all its records, between the two orgs that page compared, as
   * `sandforge clone --object` runs it. Taken from the store once and kept
   * for the form's life, as a clone of the whole org asked for again is: the
   * selected org is taken as the source on every pass of the effects.
   */
  const handedOverTable = useRef<ForgeHandedOverTable | null | undefined>(undefined);
  const adoptHandedOverTable = useLatestRef(() => {
    if (handedOverTable.current === undefined) {
      handedOverTable.current = useForgeStore.getState().takeHandedOverTable();
    }
    const table = handedOverTable.current;
    if (!table) return;
    setInputMode('soql');
    setSoqlQuery(`SELECT Id FROM ${table.objectApiName}`);
    if (orgs.some((o) => o.id === table.sourceOrgId)) {
      setSourceOrgIdState(table.sourceOrgId);
      anonymizeFor(depth, table.sourceOrgId);
    }
    if (orgs.some((o) => o.id === table.targetOrgId)) setTargetOrgId(table.targetOrgId);
  });
  useEffect(() => {
    adoptHandedOverTable.current();
  }, [adoptHandedOverTable]);

  /* ---- AI tab (composed hook): a checked draft is checked against the source org ---- */
  const ai = useForgeAIPlan(sourceOrgId, opened?.ai);

  /**
   * Past runs, from the extension's own store rather than this session's.
   *
   * The webview store only holds the runs answered while this panel was open:
   * those of an earlier session, or of another panel, are in the entries the
   * extension keeps, and `forge:history:list` is how they are asked for.
   */
  const historyQuery = useBridgeQuery<{
    history: ForgeExecutionResult[];
    olderRuns?: ForgeRemovalPlan[];
  }>('forge:history:list');
  const runHistory = useMemo(() => historyQuery.data?.history ?? [], [historyQuery.data]);
  const olderRuns = useMemo(() => historyQuery.data?.olderRuns ?? [], [historyQuery.data]);

  /*
   * Read again whenever a run ends, this panel's or another's: the extension
   * keeps each in its history before it answers. Read once as the form came,
   * the list missed a run that ended while it was open — the one a cancel had
   * just stopped, kept a moment after the form had asked.
   */
  const runsEnded = useForgeStore((s) => s.runsEnded);
  const refetchHistory = historyQuery.refetch;
  const runsEndedSeen = useRef(runsEnded);
  useEffect(() => {
    if (runsEndedSeen.current === runsEnded) return;
    runsEndedSeen.current = runsEnded;
    refetchHistory();
  }, [runsEnded, refetchHistory]);

  /* ---- Derived state ---- */
  const sourceOrg = useMemo(() => orgs.find((o) => o.id === sourceOrgId), [orgs, sourceOrgId]);
  const targetOrg = useMemo(() => orgs.find((o) => o.id === targetOrgId), [orgs, targetOrgId]);

  /** The ALL chip: a clone of the whole source org, which starts from no input. */
  const wholeOrg = depth === 'all';

  /**
   * The root input a saved user template holds, when it holds one the
   * extension can resolve (a record id or a SOQL query). Templates live in
   * this webview's store, so a bare templateId reaches the extension
   * unresolvable; the run sends this input instead.
   */
  const templateInput = useMemo(() => {
    if (inputMode !== 'template') return undefined;
    const tplConfig = templates.find((t2) => t2.id === selectedTemplate)?.config;
    return tplConfig && (tplConfig.inputMode === 'record' || tplConfig.inputMode === 'soql')
      ? tplConfig
      : undefined;
  }, [inputMode, templates, selectedTemplate]);

  /*
   * ---- Record preview (composed hook) ----
   *
   * Of the record the run would start from: a saved template's own, when it
   * clones one. Gone from the source since it was saved, nothing said so
   * before its run.
   */
  const {
    preview,
    previewLoading,
    previewError,
    previewNotInSource,
    previewRootNeverCloned,
    handlePreview,
    resetPreview,
    closePreview,
  } = useRecordPreview(templateInput ? (templateInput.recordId ?? '') : recordId, sourceOrgId);

  /** Whether the run reads its root from a SOQL query: typed, drafted, or saved in a template. */
  const runsSoql =
    inputMode === 'soql' || inputMode === 'ai' || templateInput?.inputMode === 'soql';

  /**
   * Numeric limit applied to executor (undefined = no cap). On `smart`, a
   * clone of one record's graph has none: it reads only what the record
   * reaches, each object up to the read ceiling, and the gate asks before a
   * large write. Smart used to size a cap from the preview's count of the
   * root object's whole table — 100 above 5 000 rows, 50 above 50 000 — and a
   * clone of an account with 250 cases took 100 of them, in no order, and
   * said "Success".
   *
   * A clone from a query is the clone of each record it chooses, and takes
   * the same: it used to read each related object from its whole table, held
   * to 200 rows of each (100 on Smart), and brought contacts of other
   * accounts while it cut a root's 250 cases short.
   *
   * A clone of the whole org has none, whatever the select says: it copies
   * every record of each object.
   */
  const recordLimitValue = useMemo<number | undefined>(() => {
    if (depth === 'all' || recordLimit === 'smart' || recordLimit === 'all') return undefined;
    const n = Number(recordLimit);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }, [depth, recordLimit]);

  /**
   * Whether the current input has enough data to proceed. A clone of the
   * whole org needs none: what it copies is the source org itself.
   */
  const hasInput = useCallback((): boolean => {
    if (depth === 'all') return true;
    switch (inputMode) {
      case 'record':
        return recordId.trim().length > 0;
      case 'soql':
        return soqlQuery.trim().length > 0;
      case 'template':
        /*
         * A built-in template clones ONE record's graph — "Clone an Account
         * with its Contacts, Opportunities and Cases" — so it needs the root
         * record, exactly as the Record tab does. It used to need only a
         * selection, and the run then went out with no `recordId`: the
         * executor's scoped path is gated on one, so it fell back to cloning
         * whole tables, capped by maxRecordsPerObject, into the target org.
         * A saved template carries its own input and asks for nothing.
         */
        if (selectedTemplate.length === 0) return false;
        if (templateInput) return true;
        return extractRecordId(recordId) !== null;
      case 'ai':
        // A draft is only run once it passed the check against the source org,
        // and only as it reads now: an edit waits for the next check.
        return ai.checked;
    }
  }, [depth, inputMode, recordId, soqlQuery, selectedTemplate, templateInput, ai.checked]);

  /** The template's own query, which the SOQL notices below the picker read. */
  const templateSoqlQuery =
    templateInput?.inputMode === 'soql' ? (templateInput.soqlQuery ?? null) : null;

  /** The query the run would send: typed, drafted by the AI, or saved in the template. */
  const runSoql =
    inputMode === 'soql'
      ? soqlQuery.trim() || undefined
      : inputMode === 'ai'
        ? ai.draft.trim() || undefined
        : (templateSoqlQuery ?? undefined);

  /*
   * The query chooses the records the run clones, read by a statement of the
   * extension's own from its object, WHERE, ORDER BY and LIMIT: a clause that
   * would change the rows it returns, an alias nothing traces, or a part past
   * the rules is refused by the extension as a whole, so Discover stays off
   * until the query is fixed, and the input says why. A saved template's
   * query counts too: a run sends it the same way.
   */
  const rootQueryIssue = useMemo(
    (): SoqlRootIssue | undefined =>
      depth === 'all' || runSoql === undefined ? undefined : soqlRootQueryIssue(runSoql),
    [depth, runSoql],
  );

  /** What the query chooses, read once it reads as one the run takes. */
  const roots = useRootsPreview({
    sourceOrgId,
    query: runSoql,
    enabled: depth !== 'all' && runSoql !== undefined && rootQueryIssue === undefined,
  });

  /** The most roots a run takes, as the read of what the query chooses was told it. */
  const rootsCap = roots.status === 'read' ? roots.preview?.cap : undefined;

  /** The typed query, with the newest of the records it chooses in its place. */
  const takeNewest = useMemo(() => {
    if (inputMode !== 'soql' || newestQueryOf(soqlQuery, 1) === undefined) return undefined;
    return (cap: number): void => {
      const newest = newestQueryOf(soqlQuery, cap);
      if (newest !== undefined) setSoqlQuery(newest);
    };
  }, [inputMode, soqlQuery]);

  /** A template, or a past run, saved before a query cloned the records it chooses. */
  const queryBefore181 =
    (inputMode === 'template' &&
      templateInput?.inputMode === 'soql' &&
      templateInput.queryScope === undefined) ||
    (inputMode === 'soql' && before181Query !== null && soqlQuery.trim() === before181Query);

  /**
   * The root input fields of an outgoing config, shared by Discover and by
   * Reuse last graph so both send the same run. A saved template's root input
   * is expanded in place of its id; the form's depth, toggles and orgs still
   * win. Builtin templates take the quick-start path (synthetic graph) and
   * never reach here with a resolvable root input.
   *
   * A clone of the whole org sends its mode alone: no record id, query, filter
   * of a query's root nor template, whatever the tab showing holds, since the
   * extension refuses a whole-org config that names one.
   */
  const runInput = useMemo((): Pick<
    ForgeConfig,
    'inputMode' | 'recordId' | 'soqlQuery' | 'queryScope' | 'maxRoots' | 'templateId'
  > => {
    if (depth === 'all') return { inputMode: 'org' };
    // A built-in template IS the record mode — that is what its config
    // declares and what its description promises — so discovery runs it as
    // one. Sent as `template`, nothing downstream resolved it: the extension
    // reads `templateId` only as part of a cache key.
    const builtinTemplateRoot =
      inputMode === 'template' && !templateInput ? extractRecordId(recordId) : null;
    // An AI draft is a SOQL query the user confirmed, and discovery reads it
    // as one: it resolves its root from a record id or a query, nothing else.
    return {
      inputMode: templateInput
        ? templateInput.inputMode
        : builtinTemplateRoot
          ? 'record'
          : inputMode === 'ai'
            ? 'soql'
            : inputMode,
      recordId:
        inputMode === 'record'
          ? (extractRecordId(recordId) ?? undefined)
          : (builtinTemplateRoot ?? undefined) ||
            (templateInput?.inputMode === 'record' ? templateInput.recordId : undefined),
      soqlQuery: runSoql,
      // The records the query chooses, each with what the clone of that
      // record copies: its WHERE chooses them, and filters no other read of
      // their object — a parent of that object one of them names is read as
      // a parent. A template or a past run saved before 1.81.0, which read
      // each related table whole, goes the same way, and the input says so.
      // The most it takes is the extension's setting (sandforge.forge.maxRoots),
      // as the read of what it chooses was told it, which Review then names;
      // unread, the extension fills it in.
      ...(runSoql !== undefined ? { queryScope: 'records' as const } : {}),
      ...(runSoql !== undefined && rootsCap !== undefined ? { maxRoots: rootsCap } : {}),
      templateId: inputMode === 'template' && !templateInput ? selectedTemplate : undefined,
    };
  }, [depth, inputMode, recordId, runSoql, rootsCap, selectedTemplate, templateInput]);

  /*
   * What the run carries that the form has no control for — the decisions
   * taken on the Gaps tab, the objects left out, field exclusions and
   * mappings — sent with every config the form builds, and said before it.
   */
  const lastRun = history[0];
  const choices = useCarriedChoices({ ...runInput, depth, sourceOrgId, targetOrgId }, lastRun);
  const {
    carried,
    kept: keptChoices,
    keep: keepChoices,
    dropTemplate,
    forLastGraph,
    lastRunAsLeft,
  } = choices;

  const sameOrgSelected = sourceOrgId.length > 0 && sourceOrgId === targetOrgId;
  // A query refused on a tab ALL greys out is not sent, and holds nothing back.
  // A clone from a record the source does not hold reads nothing of its
  // root: its preview said so, and Discover went on all the same.
  const startsFromRecord =
    !wholeOrg && (inputMode === 'record' || (inputMode === 'template' && !runsSoql));
  const recordNotInSource = startsFromRecord && previewNotInSource;
  // A record no clone starts from — a profile — as the command line refuses
  // it: Discover walked from it, to a run that would insert it.
  const rootNeverCloned = startsFromRecord && previewRootNeverCloned;
  // A query that chooses more records than a run takes, as its read before
  // Discover said: the run is refused for them before it reads anything
  // else, and Discover is held back with the ways through, rather than walk
  // the graph, read the target's automation and its gaps first. Run for real,
  // the refusal came 403 requests to the source and 74 to the target late.
  const rootsPastTheRun = !wholeOrg && roots.status === 'read' && roots.preview?.more === true;
  // One that chooses none is a record that is not there: its run is refused.
  const rootsNone = !wholeOrg && roots.status === 'read' && roots.preview?.chosen === 0;
  // Refused as it starts, a run is offered by no way to start one: those that
  // skip the discovery went on to Review of another record's graph.
  const nothingToStartFrom = recordNotInSource || rootNeverCloned || rootsPastTheRun || rootsNone;
  const canDiscover =
    hasInput() &&
    !nothingToStartFrom &&
    sourceOrgId.length > 0 &&
    targetOrgId.length > 0 &&
    !sameOrgSelected &&
    (wholeOrg || rootQueryIssue === undefined);

  /** Refs to the depth chips so arrow-key nav can move DOM focus. */
  const depthRefs = useRef<Partial<Record<ForgeDepth, HTMLButtonElement | null>>>({});

  /** Arrow-key navigation handler for depth radio chips. */
  const handleDepthKeyDown = useCallback(
    (e: KeyboardEvent, currentDepth: ForgeDepth) => {
      const idx = DEPTH_OPTIONS.findIndex((option) => option === currentDepth);
      let nextIdx = idx;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        nextIdx = (idx + 1) % DEPTH_OPTIONS.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        nextIdx = (idx - 1 + DEPTH_OPTIONS.length) % DEPTH_OPTIONS.length;
      }
      if (nextIdx !== idx) {
        setDepth(DEPTH_OPTIONS[nextIdx]);
        depthRefs.current[DEPTH_OPTIONS[nextIdx]]?.focus();
      }
    },
    [setDepth],
  );

  /** Record input change: reset preview and auto-detect org from URL domain. */
  const handleRecordIdChange = useCallback(
    (value: string) => {
      setRecordId(value);
      resetPreview();
      // Auto-detect org from pasted URL domain
      const domain = extractSalesforceDomain(value);
      if (domain) {
        const matchedOrg = orgs.find((o) => {
          const orgDomain = extractSalesforceDomain(o.instanceUrl);
          return orgDomain && orgDomain === domain;
        });
        if (matchedOrg && !sourceOrgId) {
          setSourceOrgId(matchedOrg.id);
        }
      }
    },
    [orgs, sourceOrgId, resetPreview, setSourceOrgId],
  );

  /** Swap source and target org selections. */
  const handleSwapOrgs = useCallback(() => {
    const tmp = sourceOrgId;
    setSourceOrgId(targetOrgId);
    setTargetOrgId(tmp);
  }, [sourceOrgId, targetOrgId, setSourceOrgId]);

  /** Put the template's file copy on the run whose config was just set. */
  const takeCarriedFiles = useCallback(() => {
    if (carriedFiles) setFileCopy({ enabled: true, maxFileSizeMB: carriedFiles.maxFileSizeMB });
  }, [carriedFiles, setFileCopy]);

  /** Hand the run its config, and keep the form as it stands to come back to. */
  const startRunFrom = useLatestRef((config: ForgeConfig): void => {
    setConfig(config);
    useForgeStore.getState().keepForm({
      inputMode,
      recordId,
      soqlQuery,
      before181Query,
      selectedTemplate,
      depth,
      customDepth,
      maxNodes,
      recordLimit,
      anonymizeChosen: anonymizeChosen.current,
      anonymizeOffByFile: anonymizeOffByFile.current,
      expandOrphanParents,
      carriedFiles,
      keptChoices,
      ai: { prompt: ai.prompt, draft: ai.draft, verdict: ai.verdict },
      sentCap: config.maxRecordsPerObject,
    });
  });

  /**
   * Build the config and start its discovery. With `direct`, the discovery is
   * a Clone directly's: its answer starts the run, with no stop on the
   * discovery and Review screens. Both send the same config, from the same
   * gate: the orgs set and apart, and an input the extension takes.
   *
   * A clone of the whole org sends no object cap, no record cap and no custom
   * depth, and fetches no orphan parent: it reads every table whole, so every
   * parent is already in the run. It copies no file unless Review's option is
   * ticked, as every run, and is never a Clone directly's.
   */
  const startDiscovery = useCallback(
    (direct: boolean) => {
      if (!canDiscover || (direct && wholeOrg)) return;
      // Here, not where the discovery's answer starts the run: whoever typed
      // elsewhere by then lost the keyboard to it, mid-word.
      if (direct) actStarted();
      startInRunMode(anonymize, (anonymization) => {
        const config: ForgeConfig = withCarried(
          {
            ...runInput,
            depth,
            customDepth: depth === 'custom' ? customDepth : undefined,
            maxNodes: wholeOrg ? undefined : maxNodes,
            ...anonymization,
            skipEmpty,
            expandOrphanParents: wholeOrg ? false : expandOrphanParents,
            keepContactPoints,
            maxRecordsPerObject: recordLimitValue,
            sourceOrgId,
            targetOrgId,
            batchSize: 'auto',
            ...(wholeOrg && sample ? { sample } : {}),
          },
          carried,
        );

        startRunFrom.current(config);
        // Copying the files is a choice of the Review screen, which a Clone
        // directly skips: its run copies none, as it always did, and never waits
        // on an acceptance no screen is there to give. A clone of the whole org
        // copies none either until Review's option is ticked for it: a template
        // applied before ALL was picked does not tick it for the whole org.
        if (!direct && !wholeOrg) takeCarriedFiles();
        // By its request: only the answer to this discovery is taken, page or
        // no page, and only a Clone directly's starts the run.
        sendDiscovery(sendMessage, config, direct);
        setPhase('discovery');
      });
    },
    [
      canDiscover,
      wholeOrg,
      runInput,
      depth,
      customDepth,
      maxNodes,
      anonymize,
      skipEmpty,
      expandOrphanParents,
      keepContactPoints,
      recordLimitValue,
      sourceOrgId,
      targetOrgId,
      sample,
      carried,
      takeCarriedFiles,
      startRunFrom,
      setPhase,
      sendMessage,
    ],
  );

  /** Build config and transition to discovery phase. */
  const handleDiscover = useCallback(() => startDiscovery(false), [startDiscovery]);

  /** Discover, then run what discovery answers with, as Review would send it. */
  const handleCloneDirectly = useCallback(() => startDiscovery(true), [startDiscovery]);

  const selectStarterTemplate = useCallback(
    (id: string): void => {
      setSelectedTemplate(id);
      dropTemplateChoice();
      dropTemplate();
    },
    [dropTemplateChoice, dropTemplate],
  );

  /** Quick-start path: starter template selected → synthetic graph, no BFS. */
  const builtinTplCandidate = useMemo(() => {
    if (inputMode !== 'template') return null;
    return BUILTIN_FORGE_TEMPLATES.find((p) => p.id === selectedTemplate) ?? null;
  }, [inputMode, selectedTemplate]);
  // A starter template clones one record's graph, which a clone of the whole org is not.
  const canQuickStartTemplate =
    !wholeOrg &&
    !nothingToStartFrom &&
    !!builtinTplCandidate &&
    !!sourceOrgId &&
    !!targetOrgId &&
    extractRecordId(recordId) !== null;
  const handleQuickStartTemplate = useCallback(() => {
    if (!canQuickStartTemplate || !builtinTplCandidate) return;
    const objects = getBuiltinTemplateObjects(builtinTplCandidate.id);
    if (objects.length === 0) return;
    // The user's UI choices override the builtin defaults — they may want
    // to widen the builtin's record cap, toggle anonymize, etc.
    const tplCap = builtinTplCandidate.config.maxRecordsPerObject;
    const effectiveCap = recordLimit === '100' && tplCap != null ? tplCap : recordLimitValue;
    const rootRecordId = extractRecordId(recordId);
    if (rootRecordId === null) return;
    startInRunMode(anonymize, (anonymization) => {
      const config: ForgeConfig = withCarried(
        {
          ...builtinTplCandidate.config,
          // The template's config says `inputMode: 'record'`; without the record
          // itself the executor cannot scope the run to its graph.
          recordId: rootRecordId,
          sourceOrgId,
          targetOrgId,
          ...anonymization,
          skipEmpty,
          expandOrphanParents,
          keepContactPoints,
          maxRecordsPerObject: effectiveCap,
          batchSize: 'auto',
        },
        carried,
      );
      startRunFrom.current(config);
      takeCarriedFiles();
      setGraph(buildSyntheticForgeGraph(objects));
      awaitPersonalFields();
      // Review names no preset over fields it did not choose.
      setAnonymizationPresetId('');
      requestForgePlan();
      setPhase('review');
    });
  }, [
    canQuickStartTemplate,
    builtinTplCandidate,
    recordId,
    sourceOrgId,
    targetOrgId,
    anonymize,
    skipEmpty,
    expandOrphanParents,
    keepContactPoints,
    recordLimit,
    recordLimitValue,
    carried,
    takeCarriedFiles,
    startRunFrom,
    setGraph,
    awaitPersonalFields,
    setAnonymizationPresetId,
    setPhase,
  ]);

  /**
   * Reuse the most recent execution's graph to skip discovery.
   *
   * On the AI tab the run's filter is the draft's WHERE clause, so the draft
   * has to have passed its check here too: this path skips discovery, not
   * the check.
   *
   * Never for a clone of the whole org, either way round. Its graph is the
   * org as discovery found it a run ago, and the one the history keeps has
   * lost its relations; reused for a clone of one record, it would copy whole
   * tables. And a graph walked from one record is not the whole org.
   */
  const canReuseLastGraph =
    !!lastRun?.graph &&
    !wholeOrg &&
    !nothingToStartFrom &&
    !clonedWholeOrg(lastRun) &&
    !!sourceOrgId &&
    !!targetOrgId &&
    rootQueryIssue === undefined &&
    (inputMode !== 'ai' || ai.checked);
  const handleReuseLastGraph = useCallback(() => {
    if (!canReuseLastGraph || !lastRunAsLeft) return;
    startInRunMode(anonymize, (anonymization) => {
      const config: ForgeConfig = withCarried(
        {
          ...runInput,
          depth,
          customDepth: depth === 'custom' ? customDepth : undefined,
          maxNodes,
          ...anonymization,
          skipEmpty,
          expandOrphanParents,
          keepContactPoints,
          maxRecordsPerObject: recordLimitValue,
          sourceOrgId,
          targetOrgId,
          batchSize: 'auto',
        },
        forLastGraph,
      );
      startRunFrom.current(config);
      takeCarriedFiles();
      takeGraphAgain(lastRunAsLeft);
      // Re-generate the plan from the cached graph; the wizard's Review tab
      // listens for forge:plan:response and updates the store. Skips the
      // 30s+ BFS rediscovery entirely; the personal fields come back with it.
      requestForgePlan();
      setPhase('review');
    });
  }, [
    canReuseLastGraph,
    lastRunAsLeft,
    runInput,
    depth,
    customDepth,
    maxNodes,
    anonymize,
    skipEmpty,
    expandOrphanParents,
    keepContactPoints,
    recordLimitValue,
    sourceOrgId,
    targetOrgId,
    forLastGraph,
    takeCarriedFiles,
    startRunFrom,
    takeGraphAgain,
    setPhase,
  ]);

  /**
   * Put a stored run's depth, caps and toggles back in the form.
   *
   * The object cap is restored too: it was added after History's re-run, and
   * a re-run of a run discovered with room for 350 objects went out on the
   * default cap of fifty, free to stop where the original run had not.
   *
   * A clone of the whole org puts the ALL chip back and leaves the two caps
   * as they were: it had neither, and the form keeps what the user set for
   * the next run that has them.
   */
  const applyRunOptions = useCallback(
    (config: ForgeRunConfig): void => {
      const all = config.inputMode === 'org' || config.depth === 'all';
      setDepthState(all ? 'all' : config.depth);
      if (config.depth === 'custom' && config.customDepth != null) {
        setCustomDepth(config.customDepth);
      }
      if (!all) setMaxNodes(config.maxNodes);
      setAnonymize(config.anonymizePII);
      setSkipEmpty(config.skipEmpty);
      setExpandOrphanParents(config.expandOrphanParents ?? false);
      // A run or a template that predates the choice neutralized nothing, but
      // its replay is a new run, and goes as every new run does.
      setKeepContactPoints(config.keepContactPoints ?? false);
      if (!all) setRecordLimit(recordLimitOptionFor(config.maxRecordsPerObject));
      // A sample comes back to be drawn again with its options: never with the
      // plan or the bound on records of a run of the command line, which the
      // panel does not send.
      setSample(all && config.sample ? panelSampleOf(config.sample) : undefined);
    },
    [setAnonymize],
  );

  /**
   * A template's or a past run's Anonymize PII left off is no choice of the
   * user's: put back in the form, it marked the box chosen, and a production
   * org picked as the source after it left the box off, where the command
   * line anonymizes the same template from such a source. The box follows the
   * source again — ticked for one that holds real people's data, now or once
   * picked — and stays off for any other, as the file left it, until the
   * user's own choice. A template or a run that anonymizes is a choice.
   */
  const offToTheSource = useCallback(
    (config: ForgeRunConfig): void => {
      if (config.anonymizePII) return;
      anonymizeChosen.current = false;
      anonymizeOffByFile.current = true;
      const all = config.inputMode === 'org' || config.depth === 'all';
      anonymizeFor(all ? 'all' : config.depth, sourceOrgId);
    },
    [anonymizeFor, sourceOrgId],
  );

  /**
   * Refill the form from a past run's stored configuration.
   *
   * Forge runs in three steps (discover -> plan -> execute), so a re-run puts
   * the settings back in front of the user instead of firing the clone: the
   * graph is rediscovered against whatever the orgs hold today, and the user
   * confirms before anything is written.
   *
   * Source and target org are *not* restored — the extension strips them from
   * the stored config on purpose, so a replay re-picks its orgs explicitly
   * rather than silently repeating against yesterday's pair.
   *
   * Fields belonging to the other input modes are cleared, so the form shows
   * the run it claims to show rather than a mix of it and what was typed.
   *
   * A stored AI run opens on the record tab: runs from the AI tab are stored
   * as the SOQL runs they are, so one stored as `ai` predates it, and carries
   * a prompt the form would have to send to the model again.
   *
   * The decisions taken on its gaps, the objects it left out, its field
   * exclusions, filters and mappings have no control in the form: they are
   * kept and sent with the replay's Discover. The filter a SOQL run's query
   * gave its root is not: it is rebuilt from the query when the replay is
   * discovered.
   * A past run keeps no file choice and no field-by-field anonymization: a
   * template's are dropped.
   */
  const applyHistoryConfig = useCallback(
    (config: ForgeRunConfig): void => {
      // A clone of the whole org has no tab to go back to: the Record tab is
      // shown, empty, as it is for an AI draft, under the ALL chip.
      const mode: ForgeTabMode =
        config.inputMode === 'ai' || config.inputMode === 'org' ? 'record' : config.inputMode;
      setInputMode(mode);
      setRecordId(mode === 'record' ? (config.recordId ?? '') : '');
      setSoqlQuery(mode === 'soql' ? (config.soqlQuery ?? '') : '');
      setBefore181Query(
        mode === 'soql' && config.queryScope === undefined && config.soqlQuery
          ? config.soqlQuery.trim()
          : null,
      );
      setSelectedTemplate(mode === 'template' ? (config.templateId ?? '') : '');
      applyRunOptions(config);
      offToTheSource(config);
      keepChoices(config);
      setCarriedFiles(null);
      dropTemplateChoice();
      // The preview describes the record id that was in the field a moment
      // ago; keeping it would caption the new one with the old one's counts.
      resetPreview();
    },
    [applyRunOptions, offToTheSource, keepChoices, resetPreview, dropTemplateChoice],
  );

  /**
   * Select a saved template and put what it holds in the form.
   *
   * The template stays the run's input — its record id or query is expanded
   * when discovery starts, as for any saved template — while its depth, caps,
   * toggles and anonymization are set where the user can see and change them
   * before Discover. Its target org is set only when it is connected here: an
   * id from another machine's registry names nothing in this one.
   *
   * What the form does not show goes with the run it discovers: its decisions,
   * the objects it leaves out, its field exclusions and mappings in the config;
   * its anonymized fields on the graph discovery answers with; its file copy
   * on the run, to be accepted again.
   */
  const applyTemplate = useCallback(
    (template: ForgeTemplate): TemplateTargetOutcome => {
      setInputMode('template');
      setSelectedTemplate(template.id);
      applyRunOptions(template.config);
      offToTheSource(template.config);
      keepChoices(template.config, template.name);
      setCarriedFiles(template.files ?? null);
      const { fields, presetId } = template.anonymization ?? {};
      const chooses = Boolean(fields?.length || presetId);
      setAnonymizeFieldChoices(
        fields ?? null,
        chooses ? templateModeOf(template) : null,
        chooses ? template.name : null,
      );
      if (template.anonymization) {
        setAnonymizationRules(template.anonymization.rules);
        setAnonymizationPresetId(template.anonymization.presetId ?? '', templateModeOf(template));
      }
      if (!template.targetOrgId) return 'none';
      if (!orgs.some((o) => o.id === template.targetOrgId)) return 'missing';
      setTargetOrgId(template.targetOrgId);
      return 'set';
    },
    [
      applyRunOptions,
      offToTheSource,
      keepChoices,
      setAnonymizationRules,
      setAnonymizationPresetId,
      setAnonymizeFieldChoices,
      orgs,
    ],
  );

  return {
    inputMode,
    setInputMode,
    recordId,
    soqlQuery,
    setSoqlQuery,
    selectedTemplate,
    setSelectedTemplate,
    selectStarterTemplate,
    depth,
    setDepth,
    customDepth,
    setCustomDepth,
    maxNodes,
    setMaxNodes,
    depthRefs,
    handleDepthKeyDown,
    wholeOrg,
    sourceHoldsRealData: holdsRealData(sourceOrg),
    everythingByDefault,
    orgs,
    sourceOrgId,
    setSourceOrgId,
    targetOrgId,
    setTargetOrgId,
    sourceOrg,
    targetOrg,
    sameOrgSelected,
    handleSwapOrgs,
    handleRecordIdChange,
    anonymize,
    setAnonymize,
    skipEmpty,
    setSkipEmpty,
    expandOrphanParents,
    setExpandOrphanParents,
    keepContactPoints,
    setKeepContactPoints,
    recordLimit,
    setRecordLimit,
    recordLimitValue,
    runsSoql: runsSoql && !wholeOrg,
    sampled: wholeOrg && sample !== undefined,
    setSampled,
    preview,
    previewLoading,
    previewError,
    recordNotInSource,
    rootNeverCloned,
    handlePreview,
    resetPreview,
    closePreview,
    canDiscover,
    rootQueryIssue,
    roots,
    rootsPastTheRun,
    rootsNone,
    takeNewest,
    queryBefore181,
    templateSoqlQuery,
    handleDiscover,
    handleCloneDirectly,
    canCloneDirectly: canDiscover && !wholeOrg,
    canQuickStartTemplate,
    builtinTplCandidate,
    handleQuickStartTemplate,
    canReuseLastGraph,
    handleReuseLastGraph,
    ai,
    applyTemplate,
    runHistory,
    olderRuns,
    historyError: historyQuery.error,
    applyHistoryConfig,
    refreshHistory: historyQuery.refetch,
    carriedLines: choices.carriedLines,
    takeBack: choices.takeBack,
    leftOutOfLastGraph: choices.leftOutOfLastGraph,
    carriedNarrowing: choices.carriedNarrowing,
    clearCarried: choices.clearCarried,
  };
}
