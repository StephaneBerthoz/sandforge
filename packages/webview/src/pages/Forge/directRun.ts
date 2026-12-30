import {
  findForgeAnonymizationPreset,
  forgeTemplateNamesNone,
  forgeTemplateSelection,
} from '@sandforge/shared';
import type {
  BaseMessage,
  ForgeClassificationResult,
  ForgeConfig,
  ForgeDiscoverErrorMessage,
  ForgeGraph,
} from '@sandforge/shared';
import { buildMessage } from '../../bridge/messageHelpers';
import { useForgeStore } from '../../stores/useForgeStore';
import { startForgeRun } from './startForgeRun';
import {
  classificationNotRead,
  classifiedObjectsOf,
  objectsToClassify,
  requestClassification,
} from './useForgeClassification';
import { recordNotThereWords } from './recordNotThereWords';
import { codedErrorWords } from '../../utils/runCheckpoint';
import i18n from '../../i18n';

/**
 * Send the discovery of `config` through `send`, as the one the flow waits on
 * from now on: only its answer and its error are taken, here, page or no
 * page. With `direct`, it is a Clone directly's, and its answer starts the
 * run.
 *
 * A discovery the flow still waited on is stopped first, by its request: the
 * extension no longer stops a discovery for a newer one — that silenced the
 * discovery of another panel — and this one's answer would not be taken.
 */
export function sendDiscovery(
  send: (message: BaseMessage) => void,
  config: ForgeConfig,
  direct = false,
): void {
  const request = buildMessage<{ config: ForgeConfig }>('forge:discover', { config });
  const store = useForgeStore.getState();
  const replaced = store.discoveryId ?? store.directDiscoveryId;
  if (replaced !== null) {
    send(buildMessage<{ requestId: string }>('forge:abort', { requestId: replaced }));
  }
  if (direct) store.awaitDirectRun(request.id);
  else store.awaitDiscovery(request.id);
  send(request);
}

/**
 * What the discovery screen says of a discovery that was stopped, by the code
 * it was answered with: the extension's sentence is English, and the screen
 * speaks the user's language.
 */
const STOPPED_DISCOVERY_KEYS: ReadonlyMap<string, string> = new Map([
  ['DISCOVERY_STOPPED', 'forge.discoveryStopped'],
  ['DISCOVERY_SUPERSEDED', 'forge.discoverySuperseded'],
]);

/**
 * Put the graph a discovery answered with in the store, as the discovery
 * screen shows it and Review sends it.
 *
 * A preset picked in Review — or brought back by a template — applies to the
 * graph it is shown beside. A new graph comes back with every PII field it
 * found selected, and the Review tab would show the preset over fields it
 * never chose. The fields a template kept object by object come after it:
 * they are what Review held once the preset had been changed by hand, and a
 * run that anonymizes everything adds the fields found personal since. The
 * objects the run's config leaves out are left out of the graph as it lands.
 *
 * In the mode `everything`, the preset and the fields of a template saved in
 * another, or in it before 1.96.0, are set aside, as `sandforge clone
 * --template` sets them: chosen among fewer fields, they had the names of
 * accounts copied as they are. So is a preset picked on Review of a run in
 * another mode, which stays with the form for the next run. In either mode, so
 * are the preset and the lists of a template that names no field SandForge
 * recognizes, saved from a run that had selected none: of the graph alone,
 * since the org's classification, which Review adds to it, is what such a list
 * may hold. The name of each is kept for Review to say it (`templateSetAside`,
 * `presetSetAside`, `templateNamedNone`).
 */
export function adoptDiscoveredGraph(graph: ForgeGraph): void {
  useForgeStore.getState().setGraph(graph);
  const {
    anonymizationPresetId,
    anonymizationPresetOf,
    anonymizeFieldChoices,
    anonymizeChoicesOf,
    anonymizeChoicesFrom,
    config,
    applyAnonymizationPreset,
    setAnonymizationPresetId,
  } = useForgeStore.getState();
  if (!config?.anonymizePII) return;
  if (config.anonymizationMode === 'everything' && anonymizeChoicesOf === 'standard') {
    setAnonymizationPresetId('');
    useForgeStore.setState({ templateSetAside: anonymizeChoicesFrom });
    return;
  }
  // A preset beside a template is the template's: one picked since drops it.
  if (forgeTemplateNamesNone(anonymizeFieldChoices, graph.nodes)) {
    setAnonymizationPresetId('');
    useForgeStore.setState({ templateNamedNone: anonymizeChoicesFrom });
    return;
  }
  const preset = findForgeAnonymizationPreset(anonymizationPresetId);
  if (preset && config.anonymizationMode === 'everything' && anonymizationPresetOf === 'standard') {
    setAnonymizationPresetId('');
    useForgeStore.setState({ presetSetAside: preset.id });
  } else if (preset) {
    applyAnonymizationPreset(preset.rules);
  }
  if (!anonymizeFieldChoices) return;
  const found = new Map(graph.nodes.map((node) => [node.objectApiName, node.piiFields]));
  applyAnonymizationPreset(
    anonymizeFieldChoices.map((choice) => ({
      objectApiName: choice.objectApiName,
      fieldNames: forgeTemplateSelection(
        found.get(choice.objectApiName) ?? [],
        choice,
        config.anonymizationMode,
      ),
    })),
  );
}

/** Whether `value` has the one part of a graph nothing can be done without: its nodes. */
function isGraph(value: unknown): value is ForgeGraph {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { nodes?: unknown }).nodes)
  );
}

/**
 * Start the run of a Clone directly on the graph its discovery put in the
 * store: at once when it does not anonymize, or once the source org has said
 * how it classifies the fields of its objects, which Review waits for before
 * its Execute. Without that read, a field an admin put in GDPR under a name
 * that says nothing went to the target as the source holds it, and nothing
 * said so.
 */
function startDirectRun(): void {
  const { graph, config, awaitDirectClassification } = useForgeStore.getState();
  const objects = objectsToClassify(config, graph);
  if (config === null || objects.length === 0) {
    startForgeRun({ reviewSkipped: true });
    return;
  }
  awaitDirectClassification(requestClassification(config.sourceOrgId, objects));
}

/** What an error says, in the interface language when the panel has words for it: `''` for one that says nothing. */
function saidOf(payload: unknown): string {
  const { message } = Object(payload) as { message?: unknown };
  return (
    codedErrorWords(payload, (key, options) => i18n.t(key, options)) ??
    (typeof message === 'string' ? message : '')
  );
}

/**
 * Take what the source org answered a Clone directly of how it classifies
 * its fields, and start the run. A read that failed whole starts it too, as
 * Review lets a run go, each object kept as one the org did not answer for:
 * the run asks about them before it writes, and the execution screen and the
 * results name them.
 */
function takeDirectClassification(type: string, correlationId: unknown, payload: unknown): void {
  const store = useForgeStore.getState();
  if (store.graph === null || !store.takeDirectDiscovery(correlationId)) return;
  const objects = classifiedObjectsOf(store.graph);
  if (type === 'forge:classification:response') {
    store.applyOrgClassification(payload as ForgeClassificationResult, objects);
  } else {
    const read = classificationNotRead(objects, saidOf(payload));
    // Of no object read: Review, should the run come back to it, reads them.
    store.applyOrgClassification(read, []);
  }
  startForgeRun({ reviewSkipped: true });
}

/**
 * The answer to the discovery the flow waits on, and its error, taken here
 * rather than by the discovery screen.
 *
 * The Forge page can be left while its discovery runs — the command palette
 * or a shortcut takes the panel to another page — and a screen's listener
 * goes with the page. Nor does the discovery screen listen before it has come
 * in, once the input screen has gone out, and a discovery the extension
 * answers from its cache answers sooner. Taken there, the answer came to no
 * screen: the page came back to a spinner with nothing behind it, or to the
 * graph of the discovery before, which Review would then have sent. Taken
 * here, the graph lands in the store page or no page, and the screen draws it
 * when it comes back; its error is kept for the screen the same way.
 *
 * A Clone directly's run starts as its discovery answers, or as the source org
 * then says how it classifies the fields when the run anonymizes, page or no
 * page, as a run started from Review goes on while the page is away: its progress, its
 * answer and its error are the store's, and Production Guard asks its
 * confirmation in a VS Code dialog, whatever the panel shows.
 *
 * Only the answer correlated to the discovery the flow waits on counts: every
 * panel receives every panel's messages, and a discovery replaced by a newer
 * one — Back, then Discover again — may still answer.
 */
function takeDiscoveryMessage(event: MessageEvent): void {
  // SECURITY: Validate origin — only accept messages from the VSCode webview host.
  if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
  const data = event.data as
    | { type?: unknown; correlationId?: unknown; payload?: unknown }
    | null
    | undefined;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'forge:classification:response' || data.type === 'forge:classification:error') {
    takeDirectClassification(data.type, data.correlationId, data.payload);
    return;
  }
  if (data.type !== 'forge:discover:response' && data.type !== 'forge:discover:error') return;
  const store = useForgeStore.getState();
  // No discovery waits: no answer is this listener's.
  if (typeof store.discoveryId !== 'string' && typeof store.directDiscoveryId !== 'string') return;
  if (data.type === 'forge:discover:error') {
    const payload = (data.payload ?? {}) as Partial<ForgeDiscoverErrorMessage['payload']>;
    // A discovery that was stopped — from Live Operations, or for a newer one
    // past the number walked at once — answers too: unanswered, its screen
    // waited on it for good.
    const stoppedKey =
      typeof payload.code === 'string' ? STOPPED_DISCOVERY_KEYS.get(payload.code) : undefined;
    const notThere = recordNotThereWords(payload);
    const message = stoppedKey ? i18n.t(stoppedKey) : (notThere ?? saidOf(payload));
    // The graph of an earlier record is none of this one's: kept under the
    // error, it offered a run of a record that is not there.
    if (notThere !== undefined && data.correlationId === store.discoveryId) {
      useForgeStore.setState({ graph: null, statusesBeyondGraph: {} });
    }
    // One discovery is waited on at a time, a Clone directly's or the
    // screen's: each takes only the error of its own request.
    store.failDirectDiscovery(data.correlationId, message);
    store.failDiscovery(data.correlationId, message);
    return;
  }
  // An answer with no graph is not taken: there is nothing to draw, nor any
  // run to start on.
  const graph = (data.payload as { graph?: unknown } | undefined)?.graph;
  if (!isGraph(graph)) return;
  if (store.takeDirectDiscovery(data.correlationId)) {
    adoptDiscoveredGraph(graph);
    startDirectRun();
  } else if (store.takeDiscovery(data.correlationId)) {
    adoptDiscoveredGraph(graph);
  }
}

// HMR-safe listener registration, as the store registers the run's: re-imported
// by a hot replace, the module would otherwise stack a listener per reload.
let discoveryListenerRegistered = false;
function registerDiscoveryListener(): void {
  if (discoveryListenerRegistered || typeof window === 'undefined') return;
  discoveryListenerRegistered = true;
  window.addEventListener('message', takeDiscoveryMessage);
  if (typeof import.meta !== 'undefined' && import.meta.hot) {
    import.meta.hot.dispose(() => {
      window.removeEventListener('message', takeDiscoveryMessage);
      discoveryListenerRegistered = false;
    });
  }
}
registerDiscoveryListener();
