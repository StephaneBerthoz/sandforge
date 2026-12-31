import { describe, expect, it } from 'vitest';
import type { ForgeTargetAutomation, ProductionEndpoints } from '@sandforge/shared';
import { fakeAuditOrg, type FakeAuditOrgInit } from './auditFakeOrg.js';
import {
  outboundRefsOf,
  productionEndpointsLines,
  readRunEndpoints,
  withProductionEndpoints,
} from './runEndpoints.js';

const SANDBOX = 'acme--uat.sandbox.my.salesforce.com';

/** A sandbox copied from production: its integrations still point there. */
function copied(over: Partial<FakeAuditOrgInit> = {}): FakeAuditOrgInit {
  return {
    tooling: {
      NamedCredential: {
        columns: ['DeveloperName', 'Endpoint'],
        rows: [
          { DeveloperName: 'Prod_Org', Endpoint: 'https://acme.my.salesforce.com/services?sid=x1' },
          { DeveloperName: 'ERP', Endpoint: 'https://erp.acme.com/api' },
        ],
      },
      RemoteProxy: {
        columns: ['SiteName', 'EndpointUrl', 'IsActive'],
        rows: [{ SiteName: 'Login', EndpointUrl: 'https://login.salesforce.com', IsActive: true }],
      },
      WorkflowOutboundMessage: {
        columns: ['Id', 'Name', 'EntityDefinitionId'],
        rows: [{ Id: '04kxx0000000001', Name: 'Every_Message', EntityDefinitionId: 'Account' }],
      },
    },
    metadata: {
      WorkflowOutboundMessage: [
        {
          fullName: 'Contact.Notify_Prod',
          endpointUrl: 'https://acme.my.salesforce.com/services/ws?key=abc',
        },
        { fullName: 'Every_Message', endpointUrl: 'https://acme.my.salesforce.com/all' },
      ],
    },
    ...over,
  };
}

/** What a run's read of the automation found: a rule that sends an outbound message on Contact. */
function automation(): ForgeTargetAutomation {
  const rule = {
    apiName: 'Notify',
    label: 'Notify',
    timing: 'afterSave' as const,
    startsOn: 'create' as const,
    condition: 'read' as const,
    permissions: [],
    messages: [
      { kind: 'outbound' as const, name: 'Notify_Prod', ref: 'Notify_Prod' },
      { kind: 'outbound' as const, name: 'Label of a flow action', ref: 'Contact.Notify_Mock' },
      { kind: 'email' as const, name: 'Welcome' },
    ],
  };
  return {
    objectsRead: ['Contact'],
    objects: [{ objectApiName: 'Contact', flows: [], triggers: [], workflowRules: [rule] }],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 6,
  };
}

describe('what a run reads of the integrations that still name production', () => {
  it('reads, of a sandbox, its Named Credentials and Remote Sites, and the outbound messages the run names alone', async () => {
    const { transport, requests } = fakeAuditOrg(copied());
    const read = await readRunEndpoints(transport, {
      host: SANDBOX,
      outboundMessages: ['Contact.Notify_Prod'],
    });
    expect(read?.endpoints.found.map((one) => `${one.source} ${one.name} ${one.url}`)).toEqual([
      'namedCredential Prod_Org https://acme.my.salesforce.com/services',
      'remoteSite Login https://login.salesforce.com/',
      'outboundMessage Contact.Notify_Prod https://acme.my.salesforce.com/services/ws',
    ]);
    // Two queries of the Tooling API, which the org counts twice, and one readMetadata.
    expect(read?.requests).toBe(2 * 2 + 1);
    expect(requests.some((one) => one.includes('FROM%20WorkflowOutboundMessage'))).toBe(false);
    expect(JSON.stringify(read)).not.toMatch(/abc|x1/);
  });

  it('reads nothing of an org whose host deduces no production: a scratch org, a Developer Edition', async () => {
    for (const host of [
      'power-ruby-1234-dev-ed.scratch.my.salesforce.com',
      'acme-dev-ed.develop.my.salesforce.com',
      undefined,
    ]) {
      const { transport, requests } = fakeAuditOrg(copied());
      expect(await readRunEndpoints(transport, { host, outboundMessages: [] })).toBeUndefined();
      expect(requests).toEqual([]);
    }
  });

  it('lists the outbound messages a read names as the Metadata API reads them', () => {
    expect(outboundRefsOf(automation())).toEqual(['Contact.Notify_Prod', 'Contact.Notify_Mock']);
  });

  it('marks an outbound message whose endpoint names production, and keeps what was read beside', async () => {
    const { transport } = fakeAuditOrg(copied());
    const read = await readRunEndpoints(transport, {
      host: SANDBOX,
      outboundMessages: outboundRefsOf(automation()),
    });
    if (read === undefined) throw new Error('a sandbox is read');
    const marked = withProductionEndpoints(automation(), read);
    const messages = marked.objects[0]?.workflowRules?.[0]?.messages ?? [];
    expect(messages[0]).toEqual({
      kind: 'outbound',
      name: 'Notify_Prod',
      ref: 'Notify_Prod',
      production: {
        url: 'https://acme.my.salesforce.com/services/ws',
        host: 'acme.my.salesforce.com',
      },
    });
    expect(messages[1]?.production).toBeUndefined();
    expect(marked.endpoints).toBe(read.endpoints);
    expect(marked.requests).toBe(6 + read.requests);
  });
});

describe('the lines a command says of them before it writes', () => {
  const endpoints: ProductionEndpoints = {
    productionHosts: [
      'acme.my.salesforce.com',
      'acme.lightning.force.com',
      'acme.my.site.com',
      'login.salesforce.com',
    ],
    found: [
      {
        source: 'namedCredential',
        name: 'Prod_Org',
        url: 'https://acme.my.salesforce.com/services',
        host: 'acme.my.salesforce.com',
        why: 'myDomain',
      },
      {
        source: 'outboundMessage',
        name: 'Contact.Notify_Prod',
        url: 'https://acme.my.salesforce.com/ws',
        host: 'acme.my.salesforce.com',
        why: 'myDomain',
      },
    ],
  };

  it('name each place by its scheme, host and path, the hosts looked for, and env audit for the others', () => {
    expect(productionEndpointsLines(endpoints, 'uat')).toEqual([
      '  integrations of uat that still name production (2): what runs as the run writes may call them',
      "    Named Credential Prod_Org: https://acme.my.salesforce.com/services (production's My Domain)",
      "    Outbound message Contact.Notify_Prod: https://acme.my.salesforce.com/ws (production's My Domain)",
      '    only acme.my.salesforce.com, acme.lightning.force.com, acme.my.site.com, ' +
        'login.salesforce.com are looked for: an ERP or a middleware is found by sandforge env ' +
        'audit, from the productionHosts a sandforge.yaml lists. SandForge changes none of them.',
    ]);
  });

  it('say nothing when nothing names production, and what was not read when part was not', () => {
    expect(productionEndpointsLines({ ...endpoints, found: [] }, 'uat')).toEqual([]);
    expect(
      productionEndpointsLines({ ...endpoints, found: [], unread: 'Remote Sites: refused' }, 'uat'),
    ).toEqual([
      '  integrations of uat that still name production: not read (Remote Sites: refused)',
    ]);
  });
});
