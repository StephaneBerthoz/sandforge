import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeGraph,
  ForgeTextsLikeNames,
  ForgeTextsLikeNamesResponse,
} from '@sandforge/shared';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { useMessageListener } from '../../hooks/useMessageBus';
import { useForgeStore } from '../../stores/useForgeStore';
import { useRefusalText } from '../../hooks/useRefusalText';
import { codedErrorWords } from '../../utils/runCheckpoint';

/** What was read of one object: its counts, the org's refusal, or that a read took no more objects. */
type ReadOfAnObject =
  | ForgeTextsLikeNames['objects'][number]
  | { refused: string }
  | { notRead: true };

/**
 * What this window has read, by org then by object: the tab is left and come
 * back to, and an object is read once whatever else joins the run.
 */
const READ = new Map<string, Map<string, ReadOfAnObject>>();

/** Forget the objects an org refused: whoever opens Review again may have been given them since. */
function forgetRefusals(): void {
  for (const known of READ.values()) {
    for (const [name, answer] of known) if ('refused' in answer) known.delete(name);
  }
}

/** No object left out. */
const NO_OBJECTS: readonly string[] = [];

/** What an org's objects were read of so far. */
const readOf = (orgId: string): Map<string, ReadOfAnObject> => READ.get(orgId) ?? new Map();

/** A field of a run's object that no rule replaces, and how many of the rows read hold a full name in it. */
export interface TextLikeNames {
  objectApiName: string;
  fieldApiName: string;
  count: number;
  rows: number;
}

/** Review's read of the texts of the run's objects that read as someone's full name. */
export interface ForgeTextsLikeNamesState {
  /** The read is under way. */
  pending: boolean;
  /** Why it could not run at all, from `forge:texts-like-names:error`. */
  error: string | null;
  /** The fields that hold such values and that no rule replaces, the most first. */
  fields: TextLikeNames[];
  /** The rows read, of all the objects. */
  rows: number;
  /** The objects the org refused, with its answer. */
  refused: Array<{ objectApiName: string; message: string }>;
  /** The objects not read: a read takes the largest first, and no more than its bounds. */
  notRead: string[];
}

/** The objects a run writes records of, the largest first: a read takes the first of them. */
export function objectsByRecords(graph: Pick<ForgeGraph, 'nodes'>): string[] {
  return graph.nodes
    .filter((node) => node.included && node.recordCount > 0)
    .sort((a, b) => b.recordCount - a.recordCount)
    .map((node) => node.objectApiName);
}

/**
 * What of the objects read is said of the run: the fields no rule replaces and
 * the run writes. A field that becomes personal, classified in Setup or named
 * by a preset, or that the run leaves out, is no longer among them.
 */
export function textsLikeNamesOf(
  graph: Pick<ForgeGraph, 'nodes'>,
  exclusions: ForgeConfig['fieldExclusions'],
  read: ReadonlyMap<string, ReadOfAnObject>,
): Omit<ForgeTextsLikeNamesState, 'pending' | 'error'> {
  const said: Omit<ForgeTextsLikeNamesState, 'pending' | 'error'> = {
    fields: [],
    rows: 0,
    refused: [],
    notRead: [],
  };
  const nodes = new Map(graph.nodes.map((node) => [node.objectApiName, node]));
  for (const objectApiName of objectsByRecords(graph)) {
    const answer = read.get(objectApiName);
    if (answer === undefined) continue;
    if ('refused' in answer) said.refused.push({ objectApiName, message: answer.refused });
    else if ('notRead' in answer) said.notRead.push(objectApiName);
    else {
      const covered = new Set([
        ...(nodes.get(objectApiName)?.piiFields ?? []),
        ...(exclusions?.[objectApiName] ?? []),
      ]);
      said.rows += answer.rows;
      for (const { fieldApiName, count } of answer.fields) {
        if (covered.has(fieldApiName)) continue;
        said.fields.push({ objectApiName, fieldApiName, count, rows: answer.rows });
      }
    }
  }
  said.fields.sort((a, b) => b.count - a.count);
  return said;
}

/**
 * Asks which texts of the run's objects hold values that read as someone's
 * full name, once the anonymization tab shows and the run anonymizes: a query
 * an object, each object once for the life of the window, but one the org
 * refused, asked for again each time Review opens.
 *
 * @param wait - Asks nothing yet: another read of the same org is under way.
 * @param unread - Objects whose personal fields could not be read, left out:
 *   a name in a field the run anonymizes would be said of one no rule replaces.
 */
export function useForgeTextsLikeNames(
  wait: boolean,
  unread: readonly string[] = NO_OBJECTS,
): ForgeTextsLikeNamesState {
  const { t } = useTranslation();
  const sourceOrgId = useForgeStore((s) => s.config?.sourceOrgId ?? '');
  const anonymizes = useForgeStore((s) => s.config?.anonymizePII === true);
  const exclusions = useForgeStore((s) => s.config?.fieldExclusions);
  const whole = useForgeStore((s) => s.graph);
  const graph = useMemo(
    () => ({
      nodes: (whole?.nodes ?? []).filter((node) => !unread.includes(node.objectApiName)),
    }),
    [whole, unread],
  );
  const asked = useRef<{ id: string; orgId: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** How many answers `READ` was given: a new one draws what it now holds. */
  const [answers, setAnswers] = useState(0);

  // Before the first ask: Review is opened again.
  useEffect(forgetRefusals, []);

  useEffect(() => {
    if (wait || !anonymizes || sourceOrgId === '') return;
    if (asked.current !== null || error !== null) return;
    const known = readOf(sourceOrgId);
    const objects = objectsByRecords(graph).filter((name) => !known.has(name));
    if (objects.length === 0) return;
    const id = sendBridgeMessage<{ sourceOrgId: string; objects: string[] }>(
      'forge:texts-like-names:request',
      { sourceOrgId, objects },
    );
    asked.current = { id, orgId: sourceOrgId };
    setPending(true);
  }, [wait, anonymizes, sourceOrgId, graph, error, answers]);

  useMessageListener<ForgeTextsLikeNamesResponse>(
    'forge:texts-like-names:response',
    useCallback((msg) => {
      if (asked.current === null || msg.correlationId !== asked.current.id) return;
      const { orgId } = asked.current;
      const known = new Map(readOf(orgId));
      for (const object of msg.payload.objects) known.set(object.objectApiName, object);
      for (const { objectApiName, message } of msg.payload.refused) {
        known.set(objectApiName, { refused: message });
      }
      for (const objectApiName of msg.payload.notRead) known.set(objectApiName, { notRead: true });
      READ.set(orgId, known);
      asked.current = null;
      setPending(false);
      setAnswers((count) => count + 1);
    }, []),
  );

  useMessageListener<BaseMessage & { payload: { message: string } }>(
    'forge:texts-like-names:error',
    useCallback(
      (msg) => {
        if (asked.current === null || msg.correlationId !== asked.current.id) return;
        asked.current = null;
        setError(codedErrorWords(msg.payload, t) ?? msg.payload.message);
        setPending(false);
      },
      [t],
    ),
  );

  const said = useRefusalText(error);
  return {
    pending,
    error: said,
    ...textsLikeNamesOf(graph, exclusions, readOf(sourceOrgId)),
  };
}
