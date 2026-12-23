import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  partFloors,
  PROBE,
  productionFiles,
  run,
  TREE_PARTS,
  treeParts,
  unique,
} from '../test/correlationGate.js';

/*
 * The correlation gate, proven red on probes. The gate and what it holds are
 * in `src/test/correlationGate.ts`; `handlerErrorChannels.part*.test.ts` walk
 * the real tree with it.
 */

// ── Probes ─────────────────────────────────────────────────────────────────

const HEADER = `import type { BaseMessage } from '@sandforge/shared';
import { validatePayload, monitorOrgPayloadSchema } from '../validatePayload.js';
import {
  buildResponse,
  sendHandlerError,
  syntheticRequest,
  uncorrelated,
  uncorrelated as orphan,
  type DomainHandler,
  type HandlerDeps,
  type InboundRequest,
  type RequestId,
} from './HandlerTypes.js';

type D = Pick<HandlerDeps, 'log' | 'broker' | 'nextId'>;
type Alias = InboundRequest;
interface Loose {
  handle(msg: BaseMessage): Promise<boolean>;
}
`;

/** One bypass per line; the tag after `//` names the rule expected on that line. */
const BYPASSES = `${HEADER}
declare function forged(raw: unknown): InboundRequest; // R7-bodiless
function launder<T>(raw: unknown): T {
  return raw as T;
}
function relay(deps: D, msg: InboundRequest, channel: string): void {
  deps.broker.postToWebview({ ...buildResponse(deps, msg, 'x:response', {}), type: channel });
}
export function bypasses(deps: D, msg: InboundRequest, err: unknown, raw: string, handler: DomainHandler): void {
  sendHandlerError(deps, 'p', 'sync:error', {} as InboundRequest, err); // R1-cast-mint
  sendHandlerError(deps, 'p', 'sync:error', { id: '', type: 'x', timestamp: 0 } as unknown as Alias, err); // R1-cast-mint
  sendHandlerError(deps, 'p', 'sync:error', { ...msg, id: '' as RequestId }, err); // R1-cast-mint
  sendHandlerError(deps, 'p', 'sync:error', JSON.parse(raw), err); // R2-any-or-never
  sendHandlerError(deps, 'p', 'sync:error', raw as never, err); // R2-any-or-never
  sendHandlerError(deps, 'p', 'sync:error', launder<InboundRequest>(raw), err); // R5-generic-mint
  sendHandlerError(deps, 'p', 'sync:error', Object.assign({}, msg, { id: '' }), err); // R5-object-assign
  sendHandlerError(deps, 'p', 'sync:error', forged(raw), err);
  sendHandlerError(deps, 'p', 'sync:error', uncorrelated(\`tick\` as never), err); // R3-uncorrelated-site
  sendHandlerError(deps, 'p', 'sync:error', orphan(raw as never), err); // R3-uncorrelated-site
  sendHandlerError(deps, 'p', 'sync:error', syntheticRequest('offline-replay', raw, 'x'), err); // R3-synthetic-site
  const mint = syntheticRequest; // R3-pinned-reference
  deps.broker.postToWebview({ id: 'x', type: 'sync:error', timestamp: 0, payload: { message: 'boom' } } as BaseMessage); // R9-error-channel
  deps.broker.postToWebview({ id: 'x', type: \`\${raw}:error\`, timestamp: 0 } as BaseMessage); // R9-error-channel
  deps.broker.postToWebview({ ...buildResponse(deps, msg, 'x:response', {}), correlationId: '' }); // R8-correlation-write
  relay(deps, msg, 'sync:error'); // R9-error-channel
  void mint;
  const loose: Loose = handler; // R6-brand-widening
  void loose.handle({ id: '', type: 'x', timestamp: 0 });
  void (handler as Loose).handle({ id: '', type: 'x', timestamp: 0 }); // R6-brand-widening
  const requests: InboundRequest[] = [msg];
  const view: BaseMessage[] = requests; // R6-brand-widening
  view.push({ id: '', type: 'x', timestamp: 0 });
  const copy = { ...msg };
  const alias: BaseMessage = copy;
  alias.id = ''; // R10-id-rewrite
  sendHandlerError(deps, 'p', 'sync:error', copy, err);
  // @ts-expect-error — a directive hides the forgery from tsc
  sendHandlerError(deps, 'p', 'sync:error', { id: '', type: 'x', timestamp: 0 }, err); // R4-suppressed
  deps.broker.postToWebview({ id: 'x', type: 'org:list:response', timestamp: 0 } as BaseMessage); // R11-hand-built-response
  const sidebarPost = (message: Record<string, unknown>): void => void message;
  sidebarPost({ type: 'settings:response', payload: { settings: {} } }); // R11-hand-built-response
  const answer: Record<string, unknown> = { payload: {} };
  answer.type = \`\${raw}:response\`; // R11-hand-built-response
  const listType = 'org:list:response';
  deps.broker.postToWebview({ id: 'x', type: listType, timestamp: 0 } as BaseMessage); // R11-hand-built-response
  answer.type = listType; // R11-hand-built-response
  {
    const type = 'org:list:response';
    deps.broker.postToWebview({ id: 'x', type, timestamp: 0 } as BaseMessage); // R11-hand-built-response
  }
  answer['type'] = 'settings:response'; // R11-hand-built-response
  answer['type'] = listType; // R11-hand-built-response
  deps.broker.postToWebview({ id: 'x', type: Date.now() > 0 ? 'org:list:response' : 'settings:response', timestamp: 0 } as BaseMessage); // R11-hand-built-response
  {
    const type = Date.now() > 0 ? 'org:list:response' : 'settings:response';
    sidebarPost({ type }); // R11-hand-built-response
  }
  answer.type ??= 'org:list:response'; // R11-hand-built-response
  answer.type ||= listType; // R11-hand-built-response
  sidebarPost({ ['type']: 'settings:response' }); // R11-hand-built-response
  sidebarPost({ ['type']: listType }); // R11-hand-built-response
}
`;

/** Legitimate handler code: must stay green, or the gate is merely noisy. */
const LEGITIMATE = `${HEADER}
export async function legitimate(deps: D, msg: InboundRequest & { payload?: unknown }, err: unknown): Promise<void> {
  const withPayload = { ...msg, payload: { orgId: 'o' } };
  sendHandlerError(deps, 'c', 'sync:error', withPayload, err);
  sendHandlerError(deps, 'c', 'sync:error', msg, err, { code: 'X', retryable: true });
  deps.broker.postToWebview(buildResponse(deps, msg, 'ai:error', { message: 'not configured' }));
  validatePayload(monitorOrgPayloadSchema, msg, 'org:error', deps);
  const queue: InboundRequest[] = [msg];
  sendHandlerError(deps, 'c', 'sync:error', queue[0], err);
  sendHandlerError(deps, 'c', 'sync:error', structuredClone(msg), err);
  const handlers: DomainHandler[] = [];
  const strict: { handle(request: InboundRequest): Promise<boolean> } | undefined = handlers[0];
  void strict?.handle(msg);
  const pending: InboundRequest[] = [msg];
  const frozenView: readonly InboundRequest[] = pending;
  const ids: string[] = pending.map((p) => p.id);
  void [frozenView, ids];
  deps.broker.postToWebview({ id: deps.nextId(), type: 'operation:failed', timestamp: Date.now() } as BaseMessage);
  // A comment naming sendHandlerError(deps, 'c', 'sync:error', {} as InboundRequest, err) is not code.
  deps.log('a string naming x:error is not an emission either, unless it ends with the channel');
  deps.broker.postToWebview(buildResponse(deps, msg, 'org:list:response', { orgs: [] }));
  const expected: { type: 'org:list:response' } | undefined = undefined;
  const channels: Record<string, string> = { list: 'org:list:response' };
  deps.log('a log line about org:list:response builds nothing');
  void [expected, channels];
}
`;

/** Line number → expected rule, read from the probe's own tags (test side, not gate side). */
function expectedRules(source: string): string[] {
  return source
    .split('\n')
    .map((line, i) => ({ line: i + 1, tag: /\/\/ (R\d+-[a-z-]+)$/.exec(line)?.[1] }))
    .filter((x): x is { line: number; tag: string } => !!x.tag)
    .map((x) => `${x.tag} bridge/handlers/__correlationProbe.ts:${x.line}`);
}

const located = (findings: string[]): string[] =>
  unique(findings.map((f) => f.split(' ').slice(0, 2).join(' ')));
// ── Tests ──────────────────────────────────────────────────────────────────

describe('the correlation gate itself', () => {
  it('flags every bypass of the probe, each on its own line and rule', () => {
    const { findings } = run({ [PROBE]: BYPASSES });
    expect(located(findings)).toEqual(unique(expectedRules(BYPASSES)));
  }, 60_000);

  it('stays green on legitimate handler code, comments and log strings included', () => {
    const { findings } = run({ [PROBE]: LEGITIMATE });
    expect(findings).toEqual([]);
  }, 60_000);

  it('gives every production file to exactly one part, and each part to a test file', () => {
    const parts = treeParts();
    expect(parts.flat().sort()).toEqual(productionFiles().sort());
    const partFiles = readdirSync(__dirname).filter((name) =>
      /^handlerErrorChannels\.part\d+\.test\.ts$/.test(name),
    );
    const walked = partFiles.map((name) =>
      Number(/describeTreePart\((\d+)\)/.exec(readFileSync(join(__dirname, name), 'utf8'))?.[1]),
    );
    expect(walked.sort()).toEqual(Array.from({ length: TREE_PARTS }, (_, i) => i + 1));
  }, 60_000);

  it('holds each part to what its own files name, together to more than the whole tree was held to', () => {
    // A floor fixed per part failed a part once a few files changed size and
    // the dealing by size gave one of its handlers to another part.
    const parts = treeParts();
    const floors = parts.map((files) => partFloors(files));
    const whole = partFloors(parts.flat());
    for (const floor of floors) {
      expect(floor.sinkChannels).toBeGreaterThan(0);
      expect(floor.handlerErrors).toBeGreaterThan(0);
    }
    const sum = (key: 'sinkChannels' | 'handlerErrors'): number =>
      floors.reduce((total, floor) => total + floor[key], 0);
    expect(sum('sinkChannels')).toBeGreaterThan(200);
    expect(sum('handlerErrors')).toBeGreaterThan(100);
    // Dealt otherwise, the same files are held to the same: only rounding moves.
    expect(whole.sinkChannels - sum('sinkChannels')).toBeLessThan(TREE_PARTS);
    expect(whole.handlerErrors - sum('handlerErrors')).toBeLessThan(TREE_PARTS);
  }, 60_000);
});
