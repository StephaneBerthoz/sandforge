/**
 * What a run reads, before it writes into a sandbox, of the integrations
 * that still name production: the Named Credentials and active Remote Sites
 * whose URL is a production host, and the outbound messages the target's
 * automation names whose endpoint is one — the endpoints audit
 * (`endpointsAudit.ts`) on what the run's question needs, nothing written.
 *
 * A sandbox copied from production keeps production's endpoints: what a run
 * fires as it writes — a flow, a trigger, a workflow rule's outbound message —
 * calls them until someone points them away, and what leaves the org no
 * rewind takes back. The read says it beside the automation it fires, a line
 * of information: no question more, no flag. The run's question already asks
 * for what sends messages; it now says where an outbound message goes.
 *
 * **Of a sandbox alone.** Production's hosts are deduced from a sandbox's
 * host under enhanced domains (`productionHostsOf`); of any other host, a
 * scratch org's or a Developer Edition's, nothing is deduced, and nothing is
 * read: two queries a run would cost to compare against `login.salesforce.com`
 * alone. Only Salesforce's own hosts are compared: an ERP's or a middleware's
 * host is one a `sandforge.yaml` lists (`audits.endpoints.productionHosts`),
 * which `sandforge env audit` reads. The lines say both.
 *
 * It costs two queries, and a `readMetadata` call for each ten outbound
 * messages the automation names (none, most often), and for each ten Named
 * Credentials Tooling answers no endpoint for.
 */

import type {
  ForgeMessageAction,
  ForgeTargetAutomation,
  ForgeTargetFlow,
  ProductionEndpoints,
} from '@sandforge/shared';
import { TOOLING_REQUEST_WEIGHT } from '../../core/precheck/orgKindLive.js';
import { AuditOrg, METADATA_NAMES_PER_CALL, type AuditTransport } from './auditOrg.js';
import {
  ENDPOINT_SOURCE_WORDS,
  ENDPOINT_WHY_WORDS,
  NAMED_CREDENTIALS_READ_AGAIN_MOST,
  OUTBOUND_MESSAGES_READ_MOST,
  productionHostsOf,
  readEndpoints,
} from './endpointsAudit.js';

/**
 * The most requests a run's read of the integrations sends: the Named
 * Credentials and the Remote Sites, then a `readMetadata` call each ten
 * outbound messages and each ten Named Credentials Tooling answers no
 * endpoint for, within their bounds. The first two are of the Tooling API,
 * which the org counts twice.
 */
export const RUN_ENDPOINTS_READ_MOST =
  2 * TOOLING_REQUEST_WEIGHT +
  Math.ceil(OUTBOUND_MESSAGES_READ_MOST / METADATA_NAMES_PER_CALL) +
  Math.ceil(NAMED_CREDENTIALS_READ_AGAIN_MOST / METADATA_NAMES_PER_CALL);

/** What a run read of the integrations, and the requests it took. */
export interface RunEndpointsRead {
  endpoints: ProductionEndpoints;
  requests: number;
}

/**
 * The integrations of the org that still name production, read as a run's
 * question reads them; undefined, with nothing sent, when its host deduces
 * no production — an org that is no sandbox under enhanced domains.
 *
 * @param input.host - The host the org answered on: its My Domain's.
 * @param input.outboundMessages - The outbound messages the run's automation
 *   names, as `<Object>.<Name>` ({@link outboundRefsOf}).
 */
export async function readRunEndpoints(
  transport: AuditTransport,
  input: { host?: string; outboundMessages: readonly string[] },
): Promise<RunEndpointsRead | undefined> {
  if (productionHostsOf(input.host).notDeduced !== undefined) return undefined;
  const org = new AuditOrg(transport);
  const endpoints = await readEndpoints(org, {
    ...(input.host !== undefined ? { host: input.host } : {}),
    outboundMessages: input.outboundMessages,
  });
  return { endpoints, requests: org.requests };
}

/** What runs on an object, each with the messages it sends. */
function flowsOf(object: ForgeTargetAutomation['objects'][number]): ReadonlyArray<ForgeTargetFlow> {
  return [...object.flows, ...(object.processes ?? []), ...(object.workflowRules ?? [])];
}

/** An outbound message's name as the Metadata API reads it, `<Object>.<Name>`. */
function fullNameOf(objectApiName: string, message: ForgeMessageAction): string | undefined {
  if (message.kind !== 'outbound' || message.ref === undefined || message.ref === '') {
    return undefined;
  }
  return message.ref.includes('.') ? message.ref : `${objectApiName}.${message.ref}`;
}

/** The outbound messages the automation read names, as `<Object>.<Name>`, each once. */
export function outboundRefsOf(automation: ForgeTargetAutomation): string[] {
  const names: string[] = [];
  for (const object of automation.objects) {
    for (const flow of flowsOf(object)) {
      for (const message of flow.messages ?? []) {
        const name = fullNameOf(object.objectApiName, message);
        if (name !== undefined && !names.some((one) => one.toLowerCase() === name.toLowerCase())) {
          names.push(name);
        }
      }
    }
  }
  return names;
}

/**
 * The automation read with what the run read of the integrations: kept
 * whole, each outbound message whose endpoint names production marked with
 * it, and the requests counted with the read's.
 */
export function withProductionEndpoints(
  automation: ForgeTargetAutomation,
  read: RunEndpointsRead,
): ForgeTargetAutomation {
  const outbound = new Map(
    read.endpoints.found
      .filter((one) => one.source === 'outboundMessage')
      .map((one) => [one.name.toLowerCase(), { url: one.url, host: one.host }]),
  );
  const marked = (objectApiName: string, flows: ForgeTargetFlow[] | undefined) =>
    flows?.map((flow) =>
      flow.messages === undefined
        ? flow
        : {
            ...flow,
            messages: flow.messages.map((message) => {
              const production = outbound.get(
                fullNameOf(objectApiName, message)?.toLowerCase() ?? '',
              );
              return production !== undefined ? { ...message, production } : message;
            }),
          },
    );
  return {
    ...automation,
    objects: automation.objects.map((object) => ({
      ...object,
      flows: marked(object.objectApiName, object.flows) ?? [],
      ...(object.processes !== undefined
        ? { processes: marked(object.objectApiName, object.processes) }
        : {}),
      ...(object.workflowRules !== undefined
        ? { workflowRules: marked(object.objectApiName, object.workflowRules) }
        : {}),
    })),
    endpoints: read.endpoints,
    requests: automation.requests + read.requests,
  };
}

/**
 * What a command says, among what the target runs, of its integrations that
 * still name production: each by its scheme, host and path, the hosts looked
 * for, and where the others are found. Nothing when nothing names
 * production; what could not be read, when part could not.
 *
 * @param target - The target, as the command names it.
 */
export function productionEndpointsLines(endpoints: ProductionEndpoints, target: string): string[] {
  const head = `  integrations of ${target} that still name production`;
  if (endpoints.found.length === 0) {
    return endpoints.unread !== undefined ? [`${head}: not read (${endpoints.unread})`] : [];
  }
  return [
    `${head} (${endpoints.found.length}): what runs as the run writes may call them`,
    ...endpoints.found.map(
      (one) =>
        `    ${ENDPOINT_SOURCE_WORDS[one.source]} ${one.name}: ${one.url} (${ENDPOINT_WHY_WORDS[one.why]})`,
    ),
    ...(endpoints.unread !== undefined ? [`    not read: ${endpoints.unread}`] : []),
    `    only ${endpoints.productionHosts.join(', ')} are looked for: an ERP or a middleware is ` +
      'found by sandforge env audit, from the productionHosts a sandforge.yaml lists. ' +
      'SandForge changes none of them.',
  ];
}
