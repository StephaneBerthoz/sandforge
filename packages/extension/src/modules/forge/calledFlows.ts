/**
 * What the flows a flow or a process calls do: the emails they send and the
 * records they create, read with those of the flow that calls them.
 *
 * A flow started by a save often leaves what it does to flows of their own,
 * run by a Subflow element, by a "Flows" action of a process, or by a step of
 * an orchestration. Its own metadata holds the call and none of the actions:
 * a flow that hands its emails to another was said read, sending nothing, and
 * a run asked about them nowhere.
 *
 * Read from the definition view by the names the calls give, then from the
 * metadata of each active version, and again for what those call in turn, a
 * few rounds within a bound. One not found active, refused, past the bound,
 * or hidden by the package that installed it leaves what the caller does
 * unsaid: it is named on the caller (`ForgeTargetFlow.callsUnread`), which may
 * then send an email as one whose definition was not read may.
 */

import type { ForgeCalledFlowUnread, ForgeMessageAction, ForgeTargetFlow } from '@sandforge/shared';
import { recordCreatesOf } from './flowRecordCreates.js';

/** The flows called a read reads at most, whoever calls them. */
export const CALLED_FLOWS_MOST = 100;

/** How deep a call is followed: a flow called by one the caller calls, and so on. */
export const CALLED_FLOWS_ROUNDS = 5;

/** The names one query of the definition view asks for, whose address holds them all. */
const NAMES_PER_QUERY = 100;

/** The most queries of the definition view a read sends for the flows called: a name takes three forms at most. */
export const CALLED_QUERIES_MOST =
  Math.ceil((CALLED_FLOWS_MOST * 3) / NAMES_PER_QUERY) + CALLED_FLOWS_ROUNDS - 1;

/** A flow's API name, a namespace's before it included: what may go between quotes in a query. */
const FLOW_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,160}$/;

/** A record id, 15 or 18 characters: a version a package hides may be named in no such form. */
const SF_ID_RE = /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/;

/** The steps of an orchestration that run a flow, which `actionName` names. */
const STEP_CALLS: ReadonlySet<string> = new Set(['stepBackground', 'stepInteractive']);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function listOf(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item)
    : [];
}

/** The names of the flows the metadata of a flow's version calls, each once, as it writes them. */
export function flowsCalledBy(metadata: unknown): string[] {
  const steps = listOf(field(metadata, 'orchestratedStages')).flatMap((stage) =>
    listOf(stage.stageSteps),
  );
  const names = [
    ...listOf(field(metadata, 'subflows')).map((subflow) => text(subflow.flowName)),
    ...listOf(field(metadata, 'actionCalls'))
      .filter((call) => text(call.actionType) === 'flow')
      .map((call) => text(call.actionName)),
    ...steps
      .filter((step) => STEP_CALLS.has(text(step.actionType)))
      .map((step) => text(step.actionName)),
  ];
  return [...new Set(names.filter((name) => name !== ''))];
}

/** The active flows of these names, whatever starts them. */
export function calledFlowsSoql(names: readonly string[]): string {
  return (
    'SELECT ApiName, NamespacePrefix, Label, ActiveVersionId FROM FlowDefinitionView ' +
    `WHERE IsActive = true AND ApiName IN (${names.map((name) => `'${name}'`).join(', ')})`
  );
}

/** What the read asks the org, its requests counted by whoever gives it. */
export interface CalledFlowOrg {
  /** The rows of a query over the regular API. */
  rows(soql: string): Promise<ReadonlyArray<Record<string, unknown>>>;
  /** The metadata of flow versions, by their ids: one the org did not give is left out. */
  metadataOf(versionIds: readonly string[]): Promise<ReadonlyMap<string, unknown>>;
  /** The actions of a definition that send something out of the org. */
  messagesOf(metadata: unknown): ForgeMessageAction[];
  /** Whether an answer holds a definition, rather than what is left of one a package hides. */
  holdsDefinition(metadata: unknown): boolean;
}

/** A flow or a process that calls others, and the names its metadata calls them by. */
export interface CallingFlow {
  flow: ForgeTargetFlow;
  /** The namespace of the package that installed it; empty for the org's own. */
  namespace: string;
  calls: readonly string[];
}

/** One name a definition calls, and the namespace of the package it is written in. */
interface Call {
  name: string;
  namespace: string;
}

/** A flow called, as its row and its version gave it. */
interface CalledFlow {
  label: string;
  namespace: string;
  /** Whether its definition was read. */
  read: boolean;
  /** Whether the org gave its definition, emptied of all it does. */
  hidden: boolean;
  messages: ForgeMessageAction[];
  creates: string[];
  calls: Call[];
}

/** The full names a call may mean, in lower case: a package's flow names its own without their namespace. */
function meantBy({ name, namespace }: Call): string[] {
  const own = name.toLowerCase();
  return namespace === '' ? [own] : [`${namespace.toLowerCase()}__${own}`, own];
}

/** The names to ask the view for a call by: with its namespace and without, as either may be the view's. */
function askedFor(call: Call): string[] {
  const { name, namespace } = call;
  const after = name.indexOf('__');
  return [
    name,
    ...(namespace !== '' ? [`${namespace}__${name}`] : []),
    ...(after > 0 ? [name.slice(after + 2)] : []),
  ].filter((asked) => FLOW_NAME_RE.test(asked));
}

/** Lists of `size` items at most. */
function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let at = 0; at < items.length; at += size) chunks.push(items.slice(at, at + size));
  return chunks;
}

/**
 * Read what the flows `callers` call do, and set it on each caller: their
 * messages, named after the flow that sends them, the objects they create,
 * and those that could not be read. Asks nothing when no one calls another.
 */
export async function readCalledFlows(
  callers: readonly CallingFlow[],
  org: CalledFlowOrg,
): Promise<void> {
  /** Each flow of the view's answers, by its full name in lower case. */
  const found = new Map<string, CalledFlow>();
  /** The calls asked already, by all they may mean. */
  const asked = new Set<string>();
  const flowOf = (call: Call): CalledFlow | undefined =>
    meantBy(call).flatMap((name) => found.get(name) ?? [])[0];
  const callsOf = ({ calls, namespace }: Pick<CallingFlow, 'calls' | 'namespace'>): Call[] =>
    calls.map((name) => ({ name, namespace }));

  let next = callers.flatMap(callsOf);
  for (let round = 0; round < CALLED_FLOWS_ROUNDS && next.length > 0; round++) {
    const wanted: Call[] = [];
    for (const call of next) {
      const key = meantBy(call).join('\n');
      if (asked.has(key) || asked.size >= CALLED_FLOWS_MOST) continue;
      asked.add(key);
      wanted.push(call);
    }
    const names = [...new Set(wanted.flatMap(askedFor))];
    const versions = new Map<string, CalledFlow>();
    for (const list of chunksOf(names, NAMES_PER_QUERY)) {
      for (const row of await org.rows(calledFlowsSoql(list))) {
        const apiName = text(row.ApiName);
        const namespace = text(row.NamespacePrefix) || /^([^_]\w*?)__/.exec(apiName)?.[1] || '';
        const prefix = namespace === '' ? '' : `${namespace.toLowerCase()}__`;
        const own = apiName.toLowerCase();
        const full = own.startsWith(prefix) ? own : `${prefix}${own}`;
        if (apiName === '' || found.has(full)) continue;
        const flow: CalledFlow = {
          label: text(row.Label) || apiName,
          namespace,
          read: false,
          hidden: false,
          messages: [],
          creates: [],
          calls: [],
        };
        found.set(full, flow);
        const versionId = text(row.ActiveVersionId);
        // A version named in no form an id takes is one a package hides.
        if (SF_ID_RE.test(versionId)) versions.set(versionId, flow);
        else flow.hidden = true;
      }
    }
    // The view answers every form of a name: only what a call means is read.
    const meant = new Set(wanted.flatMap((call) => flowOf(call) ?? []));
    const toRead = [...versions].filter(([, flow]) => meant.has(flow));
    if (toRead.length > 0) {
      const metadata = await org.metadataOf(toRead.map(([versionId]) => versionId));
      for (const [versionId, flow] of toRead) {
        if (!metadata.has(versionId)) continue;
        const definition = metadata.get(versionId);
        if (!org.holdsDefinition(definition)) {
          flow.hidden = true;
          continue;
        }
        flow.read = true;
        flow.messages = org.messagesOf(definition);
        flow.creates = recordCreatesOf(definition);
        flow.calls = callsOf({ calls: flowsCalledBy(definition), namespace: flow.namespace });
      }
    }
    next = [...meant].flatMap((flow) => flow.calls);
  }

  for (const caller of callers) setCalled(caller.flow, callsOf(caller), flowOf);
}

/** Set on `flow` what the flows it calls do, each once however many ways lead to it. */
function setCalled(
  flow: ForgeTargetFlow,
  calls: readonly Call[],
  flowOf: (call: Call) => CalledFlow | undefined,
): void {
  const seen = new Set<CalledFlow>();
  const unread = new Map<string, ForgeCalledFlowUnread>();
  const messages = [...(flow.messages ?? [])];
  const creates = [...(flow.creates ?? [])];
  const left = [...calls];
  for (let call = left.shift(); call !== undefined; call = left.shift()) {
    const called = flowOf(call);
    if (called !== undefined && seen.has(called)) continue;
    if (called?.read !== true) {
      const name = called?.label ?? call.name;
      unread.set(name, {
        name,
        ...(called?.hidden === true && called.namespace !== ''
          ? { hiddenByPackage: called.namespace }
          : {}),
      });
      continue;
    }
    seen.add(called);
    messages.push(
      ...called.messages.map((message) => ({
        ...message,
        name: `${called.label} > ${message.name}`,
      })),
    );
    for (const object of called.creates) {
      if (!creates.some((name) => name.toLowerCase() === object.toLowerCase())) {
        creates.push(object);
      }
    }
    left.push(...called.calls);
  }
  if (messages.length > 0) flow.messages = messages;
  if (creates.length > 0) flow.creates = creates;
  if (unread.size > 0) flow.callsUnread = [...unread.values()];
}
