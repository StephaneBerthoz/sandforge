import { useCallback, useMemo, useState } from 'react';
import type { ForgeConfig, ForgeExecutionResult } from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import type { ForgeKeptChoices } from '../../stores/useForgeStore';
import { carriedChoices, carriedNarrowing, clonesWholeOrg } from './forgeRunConfig';
import type { CarriedNarrowing, CarriedRunChoices } from './forgeRunConfig';

/** What a run starts from: its record, its query or the whole org, between two orgs. */
export type RunStart = Pick<
  ForgeConfig,
  'inputMode' | 'depth' | 'recordId' | 'soqlQuery' | 'sourceOrgId' | 'targetOrgId'
>;

/** Choices on what is read: they hold for the graph they were made on. */
const READ_KEYS = ['excludedObjects', 'objectSoqlFilters', 'fieldExclusions'] as const;

/** Decisions on what that graph met in its target: for that graph, and that target. */
const DECISION_KEYS = ['skippedRows', 'ignoredGaps', 'applyAssignmentRules'] as const;

/** How the values and the fields of one org are written in another: for the two orgs. */
const MAPPING_KEYS = [
  'picklistValueMappings',
  'recordTypeMappings',
  'defaultValues',
  'truncateFields',
  'fieldMappings',
  'owners',
  'ownerMappings',
] as const;

/** The choices on how rows are written, which name no object to leave out. */
const WRITING_KEYS = ['ignoredGaps', 'applyAssignmentRules', ...MAPPING_KEYS] as const;

/** One of {@link WRITING_KEYS}. */
export type WritingKey = (typeof WRITING_KEYS)[number];

/** One kind of choice the next run takes from before it, for the form to say. */
export interface CarriedLine {
  kind: keyof CarriedNarrowing | 'writing';
  /** The objects it names; none for the choices on how rows are written. */
  objects: string[];
  /** Of the choices on how rows are written, those the line stands for. */
  keys?: readonly WritingKey[];
  /** A template's, a past run's put back in the form, or made on Review of the run before. */
  by: ForgeKeptChoices['by'] | 'review';
  /** The template's name, or ''. */
  name: string;
}

/** The choices of a run, with what they were made on. */
interface ChoicesOfRun {
  root: string | undefined;
  sourceOrgId: string | undefined;
  targetOrgId: string | undefined;
  choices: CarriedRunChoices;
}

/** What names the graph a run starts from; an id reads the same at 15 and 18 characters. */
function rootOf(run: Omit<RunStart, 'sourceOrgId' | 'targetOrgId'>): string | undefined {
  if (clonesWholeOrg(run)) return 'org';
  return run.recordId?.slice(0, 15) || run.soqlQuery?.trim() || undefined;
}

/** `choices` with the keys `keys` as `from` holds them, those it lacks taken off. */
function taking(
  choices: CarriedRunChoices,
  from: CarriedRunChoices,
  keys: readonly (keyof CarriedRunChoices)[],
): CarriedRunChoices {
  const next = { ...choices };
  for (const key of keys) {
    if (from[key] === undefined) delete next[key];
    else Object.assign(next, { [key]: from[key] });
  }
  return next;
}

/**
 * What of the choices `before` made on one graph goes with a run from `now`,
 * over those set on purpose (`kept`), which go with every run.
 *
 * All of them for the same record between the same orgs. From another source,
 * none: the id names nothing there. For another target, those on what is read.
 * For another record, how values and fields are written alone: the contacts
 * unticked on the graph of one case were missing from the clone of the next.
 */
export function choicesFor(
  before: ChoicesOfRun | null,
  kept: CarriedRunChoices,
  now: Omit<ChoicesOfRun, 'choices'>,
): CarriedRunChoices {
  if (!before || before.sourceOrgId !== now.sourceOrgId) return kept;
  const sameGraph = now.root !== undefined && before.root === now.root;
  const sameTarget = before.targetOrgId === now.targetOrgId;
  return taking(kept, before.choices, [
    ...(sameGraph ? READ_KEYS : []),
    ...(sameGraph && sameTarget ? DECISION_KEYS : []),
    ...(sameTarget ? MAPPING_KEYS : []),
  ]);
}

/** `held` without the entries of `objects`, or nothing once none is left. */
function withoutObjects<T>(
  held: Record<string, T> | undefined,
  objects: readonly string[],
): Record<string, T> | undefined {
  const rest = Object.entries(held ?? {}).filter(([object]) => !objects.includes(object));
  return rest.length > 0 ? Object.fromEntries(rest) : undefined;
}

/** `choices` without what `line` says of them. */
function withoutLine(choices: CarriedRunChoices, line: CarriedLine): CarriedRunChoices {
  const left = (objects: string[]): string[] | undefined => {
    const rest = objects.filter((object) => !line.objects.includes(object));
    return rest.length > 0 ? rest : undefined;
  };
  const rows = choices.skippedRows?.filter(({ object }) => !line.objects.includes(object));
  switch (line.kind) {
    case 'excluded':
      return taking(choices, { excludedObjects: left(choices.excludedObjects ?? []) }, [
        'excludedObjects',
      ]);
    case 'filtered':
      return taking(
        choices,
        { objectSoqlFilters: withoutObjects(choices.objectSoqlFilters, line.objects) },
        ['objectSoqlFilters'],
      );
    case 'fields':
      return taking(
        choices,
        { fieldExclusions: withoutObjects(choices.fieldExclusions, line.objects) },
        ['fieldExclusions'],
      );
    case 'heldBack':
      return taking(choices, { skippedRows: rows?.length ? rows : undefined }, ['skippedRows']);
    case 'writing':
      return taking(choices, {}, line.keys ?? []);
  }
}

/** The lines the form says of `carried`, those of `kept` under who set them. */
export function carriedLinesOf(
  carried: CarriedRunChoices,
  kept: ForgeKeptChoices | null,
): CarriedLine[] {
  const setBy = { by: kept?.by ?? ('run' as const), name: kept?.name ?? '' };
  const onReview = { by: 'review' as const, name: '' };
  const keptObjects = carriedNarrowing(kept?.choices ?? {});
  const narrowing = Object.entries(carriedNarrowing(carried) ?? {}) as Array<
    [keyof CarriedNarrowing, string[]]
  >;
  const lines = narrowing.flatMap(([kind, objects]): CarriedLine[] => {
    const ofKept = (object: string): boolean => keptObjects?.[kind].includes(object) === true;
    return [
      { kind, objects: objects.filter(ofKept), ...setBy },
      { kind, objects: objects.filter((object) => !ofKept(object)), ...onReview },
    ].filter((line) => line.objects.length > 0);
  });
  const written = WRITING_KEYS.filter((key) => carried[key] !== undefined);
  const isKept = (key: WritingKey): boolean => kept?.choices[key] !== undefined;
  const ofKept = written.filter(isKept);
  const ofReview = written.filter((key) => !isKept(key));
  if (ofKept.length > 0) lines.push({ kind: 'writing', objects: [], keys: ofKept, ...setBy });
  if (ofReview.length > 0)
    lines.push({ kind: 'writing', objects: [], keys: ofReview, ...onReview });
  return lines;
}

/** What the form knows of the choices made before the run it starts. */
export interface CarriedChoicesState {
  /** What a discovery started now takes of them. */
  carried: CarriedRunChoices;
  /** The same, line by line, for the form to say before the run. */
  carriedLines: CarriedLine[];
  /** Let the choice a line says go, for this run and those after it. */
  takeBack: (line: CarriedLine) => void;
  /** The template's or the past run's choices, less those taken back. */
  kept: ForgeKeptChoices | null;
  /** Take the choices of a template, or of a past run put back in the form, in place of all others. */
  keep: (config: Omit<ForgeConfig, 'sourceOrgId' | 'targetOrgId'>, template?: string) => void;
  /** Let a template's choices go, another one taking its place. */
  dropTemplate: () => void;
  /** What Reuse last graph takes: the choices made on that graph, whatever record the form names. */
  forLastGraph: CarriedRunChoices;
  /** The objects that graph leaves out by choice, for the form to say. */
  leftOutOfLastGraph: string[];
  /** The last run with the objects taken back on the form put back in its graph. */
  lastRunAsLeft: ForgeExecutionResult | undefined;
  /** The choices that leave part of the whole org behind (`carriedNarrowing`), and their way out. */
  carriedNarrowing: CarriedNarrowing | null;
  clearCarried: () => void;
}

/**
 * What the next run takes of the choices made before it, none of which the
 * form has a control for: the decisions taken on the Gaps tab, the objects
 * left out, filters, field exclusions and mappings.
 *
 * Those of a template, or of a past run put back in the form, were asked for:
 * they go with every run until they are taken back. Those made on the graph of
 * the run the store holds go with that graph (see {@link choicesFor}), so that
 * going back to change the depth loses none, and another record starts whole.
 */
export function useCarriedChoices(
  start: RunStart,
  lastRun: ForgeExecutionResult | undefined,
): CarriedChoicesState {
  const [kept, setKept] = useState<ForgeKeptChoices | null>(
    () => useForgeStore.getState().formLeft?.keptChoices ?? null,
  );
  const [before, setBefore] = useState<ChoicesOfRun | null>(() => {
    const { config } = useForgeStore.getState();
    if (!config) return null;
    const { sourceOrgId, targetOrgId } = config;
    return { root: rootOf(config), sourceOrgId, targetOrgId, choices: carriedChoices(config) };
  });
  const [takenBack, setTakenBack] = useState<readonly CarriedLine[]>([]);

  const { inputMode, depth, recordId, soqlQuery, sourceOrgId, targetOrgId } = start;
  const root = rootOf({ inputMode, depth, recordId, soqlQuery });

  const keptNow = useMemo(
    () => (kept ? { ...kept, choices: takenBack.reduce(withoutLine, kept.choices) } : null),
    [kept, takenBack],
  );
  const carried = useMemo(
    () =>
      takenBack.reduce(
        withoutLine,
        choicesFor(before, kept?.choices ?? {}, { root, sourceOrgId, targetOrgId }),
      ),
    [before, kept, takenBack, root, sourceOrgId, targetOrgId],
  );
  const carriedLines = useMemo(() => carriedLinesOf(carried, keptNow), [carried, keptNow]);

  const leftOutOfLastGraph = useMemo(() => {
    const back = takenBack.flatMap((line) => (line.kind === 'excluded' ? line.objects : []));
    return (lastRun?.graph.nodes ?? [])
      .filter((node) => node.leftOutByUser === true && !back.includes(node.objectApiName))
      .map((node) => node.objectApiName);
  }, [lastRun, takenBack]);
  const lastRunAsLeft = useMemo((): ForgeExecutionResult | undefined => {
    if (!lastRun) return undefined;
    const nodes = lastRun.graph.nodes.map((node) => {
      if (node.leftOutByUser !== true || leftOutOfLastGraph.includes(node.objectApiName)) {
        return node;
      }
      const back = { ...node, included: true };
      delete back.leftOutByUser;
      return back;
    });
    return { ...lastRun, graph: { ...lastRun.graph, nodes } };
  }, [lastRun, leftOutOfLastGraph]);
  const forLastGraph = useMemo((): CarriedRunChoices => {
    // The graph is that run's, whatever the form names: one root for both. A
    // template, or a past run, put in the form since replaces its choices.
    const graph = 'last';
    const replaced = before === null && kept !== null;
    const onIt =
      lastRun?.config && !replaced
        ? {
            sourceOrgId: lastRun.sourceOrgId,
            targetOrgId: lastRun.targetOrgId,
            choices: carriedChoices(lastRun.config),
          }
        : before;
    const choices = takenBack.reduce(
      withoutLine,
      choicesFor(onIt && { ...onIt, root: graph }, kept?.choices ?? {}, {
        root: graph,
        sourceOrgId,
        targetOrgId,
      }),
    );
    const excluded = [...new Set([...(choices.excludedObjects ?? []), ...leftOutOfLastGraph])];
    return excluded.length > 0 ? { ...choices, excludedObjects: excluded } : choices;
  }, [lastRun, before, kept, takenBack, sourceOrgId, targetOrgId, leftOutOfLastGraph]);

  const keep = useCallback(
    (config: Omit<ForgeConfig, 'sourceOrgId' | 'targetOrgId'>, template?: string): void => {
      setKept({
        choices: carriedChoices(config),
        by: template === undefined ? 'run' : 'template',
        name: template ?? '',
      });
      setBefore(null);
      setTakenBack([]);
    },
    [],
  );
  const dropTemplate = useCallback((): void => {
    if (kept?.by !== 'template') return;
    // Off the graph it was discovered on too, which took them from it.
    setTakenBack((lines) => [...lines, ...carriedLinesOf(kept.choices, kept)]);
    setKept(null);
  }, [kept]);
  const takeBack = useCallback(
    (line: CarriedLine) => setTakenBack((lines) => [...lines, line]),
    [],
  );
  const clearCarried = useCallback(
    () =>
      setTakenBack((lines) => [...lines, ...carriedLines.filter(({ kind }) => kind !== 'writing')]),
    [carriedLines],
  );
  return {
    carried,
    carriedLines,
    takeBack,
    kept: keptNow,
    keep,
    dropTemplate,
    forLastGraph,
    leftOutOfLastGraph,
    lastRunAsLeft,
    carriedNarrowing: useMemo(() => carriedNarrowing(carried), [carried]),
    clearCarried,
  };
}
