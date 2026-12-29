import { countedEmpty } from '@sandforge/shared';
import type {
  ForgeConfig,
  ForgeDiscoverErrorMessage,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';
import { recordNotThereStop } from './stages/RootsRead.js';

/** The code of a record the source does not hold, as the preview of one answers it. */
const RECORD_NOT_FOUND = 'RECORD_NOT_FOUND';

/** Whether a walk counts its root by the id of the record it starts from: a clone from a record. */
export function isCountedById(config: ForgeConfig): boolean {
  return (
    config.inputMode === 'record' && typeof config.recordId === 'string' && config.recordId !== ''
  );
}

/**
 * The root of a clone from a record, when the source counted none of its id:
 * gone, never of that org, out of sight of its user, or left out by the
 * filter on its object. Nothing when it is there, or when nobody could count.
 */
export function recordNotThere(
  config: ForgeConfig,
  graph: Pick<ForgeGraph, 'nodes'>,
): ForgeGraphNode | undefined {
  if (!isCountedById(config)) return undefined;
  const root = graph.nodes.find((node) => node.level === 0);
  return root && countedEmpty(root) ? root : undefined;
}

/** A discovery from a record the source does not hold: there is no graph to answer with. */
class RecordNotThereError extends Error {
  constructor(
    message: string,
    readonly objectApiName: string,
    readonly filtered: boolean,
  ) {
    super(message);
    this.name = 'RecordNotThereError';
  }
}

/**
 * Refuse a discovery whose record is not in the source, in the words its run
 * is refused in on the command line. Drawn as an empty table, the record left
 * Review with "Nothing left to decide" and Execute on.
 *
 * @throws RecordNotThereError
 */
export function assertRecordThere(config: ForgeConfig, graph: Pick<ForgeGraph, 'nodes'>): void {
  const root = recordNotThere(config, graph);
  const filters = config.objectSoqlFilters ?? {};
  const stop = recordNotThereStop(root, filters);
  if (!root || !stop) return;
  const filtered = Object.keys(filters).some(
    (name) => name.toLowerCase() === root.objectApiName.toLowerCase(),
  );
  throw new RecordNotThereError(stop.message, root.objectApiName, filtered);
}

/**
 * What the page is answered of a discovery that failed, beside its message:
 * the record that is not there under a code of its own, with its object.
 */
export function discoveryErrorAnswer(error: unknown): {
  code: string;
  retryable: boolean;
  extraPayload?: Pick<ForgeDiscoverErrorMessage['payload'], 'objectApiName' | 'filtered'>;
} {
  if (!(error instanceof RecordNotThereError)) return { code: 'DISCOVER_ERROR', retryable: true };
  const { objectApiName, filtered } = error;
  return { code: RECORD_NOT_FOUND, retryable: true, extraPayload: { objectApiName, filtered } };
}
