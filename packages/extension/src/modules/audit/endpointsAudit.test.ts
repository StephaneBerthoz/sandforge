import { describe, expect, it } from 'vitest';
import { envAuditResultSchema } from '@sandforge/shared';
import { AuditOrg } from './auditOrg.js';
import { fakeAuditOrg, sfError, type FakeAuditOrgInit } from './auditFakeOrg.js';
import {
  auditUrlOf,
  endpointsRequestsOf,
  fieldsByObject,
  productionHostsOf,
  readEndpoints,
} from './endpointsAudit.js';

const SANDBOX = 'acme--uat.sandbox.my.salesforce.com';

/** A copy of production: its endpoints point where production's did. */
function world(over: Partial<FakeAuditOrgInit> = {}): FakeAuditOrgInit {
  return {
    tooling: {
      NamedCredential: {
        columns: ['DeveloperName', 'Endpoint', 'PrincipalType'],
        rows: [
          {
            DeveloperName: 'ERP_API',
            Endpoint: 'https://erp.acme.com/api',
            PrincipalType: 'NamedUser',
          },
          {
            DeveloperName: 'Prod_Login',
            Endpoint: 'https://login.salesforce.com',
            PrincipalType: 'Anonymous',
          },
          {
            DeveloperName: 'Mock',
            Endpoint: 'https://mock.example.org/v1',
            PrincipalType: 'Anonymous',
          },
          { DeveloperName: 'No_Endpoint', Endpoint: null, PrincipalType: 'Anonymous' },
        ],
      },
      WorkflowOutboundMessage: { columns: ['Id', 'Name', 'EntityDefinitionId'], rows: [] },
      RemoteProxy: {
        columns: ['SiteName', 'EndpointUrl', 'IsActive'],
        rows: [
          { SiteName: 'ApexDevNet', EndpointUrl: 'http://www.apexdevnet.com', IsActive: true },
          { SiteName: 'SF_Prod', EndpointUrl: 'https://acme.my.salesforce.com', IsActive: true },
          {
            SiteName: 'Old_Prod',
            EndpointUrl: 'https://acme.lightning.force.com',
            IsActive: false,
          },
        ],
      },
    },
    metadata: {
      // A Named Credential of the newer kind, its endpoint in its parameters:
      // one that points at no production host.
      NamedCredential: [
        {
          fullName: 'No_Endpoint',
          namedCredentialParameters: [
            {
              parameterName: 'Url',
              parameterType: 'Url',
              parameterValue: 'https://mock.example.org/v2',
            },
          ],
        },
      ],
    },
    data: {
      Integration_Setting__mdt: {
        columns: ['DeveloperName', 'Endpoint__c', 'Token_Url__c'],
        rows: [
          {
            DeveloperName: 'ERP',
            Endpoint__c: 'https://svc:s3cret-pass@erp.acme.com:8443/api/v2?key=abc123#frag-token',
            Token_Url__c: 'https://login.salesforce.com/services/oauth2/token?client_secret=xyz789',
          },
          {
            DeveloperName: 'Sandbox',
            Endpoint__c: 'https://erp-test.acme.com/api',
            Token_Url__c: null,
          },
          {
            DeveloperName: 'Bare',
            Endpoint__c: 'erp.acme.com/api?key=bare456',
            Token_Url__c: null,
          },
        ],
      },
    },
    ...over,
  };
}

async function audit(
  init: FakeAuditOrgInit,
  input: Parameters<typeof readEndpoints>[1],
): Promise<{ endpoints: Awaited<ReturnType<typeof readEndpoints>>; requests: number }> {
  const { transport } = fakeAuditOrg(init);
  const org = new AuditOrg(transport);
  const endpoints = await readEndpoints(org, input);
  return { endpoints, requests: org.requests };
}

describe("production's hosts", () => {
  it('are deduced from a sandbox’s host of the form <domain>--<sandbox>.sandbox.my.salesforce.com, then login and the file’s', () => {
    expect(productionHostsOf(SANDBOX, ['erp.acme.com'])).toEqual({
      hosts: [
        { host: 'acme.my.salesforce.com', why: 'myDomain' },
        { host: 'acme.lightning.force.com', why: 'lightning' },
        { host: 'acme.my.site.com', why: 'site' },
        { host: 'login.salesforce.com', why: 'login' },
        { host: 'erp.acme.com', why: 'listed' },
      ],
    });
    expect(productionHostsOf('acme-corp--qa1.sandbox.my.salesforce.com').hosts[0]?.host).toBe(
      'acme-corp.my.salesforce.com',
    );
  });

  it('are not deduced from any other host, and the answer says so', () => {
    for (const host of [
      'power-ruby-1234-dev-ed.scratch.my.salesforce.com',
      'acme-dev-ed.develop.my.salesforce.com',
      'acme--uat.cs42.my.salesforce.com',
      'acme.my.salesforce.com',
      'acme--uat.sandbox.my.salesforce.com.evil.example',
    ]) {
      const deduced = productionHostsOf(host, ['erp.acme.com']);
      expect(deduced.hosts.map((one) => one.why)).toEqual(['login', 'listed']);
      expect(deduced.notDeduced).toBe(
        `${host} is no sandbox's host of the form <domain>--<sandbox>.sandbox.my.salesforce.com: ` +
          "production's own hosts are not deduced",
      );
    }
    expect(productionHostsOf(undefined).notDeduced).toMatch(/^the org's host is not known/);
  });
});

describe('a URL as an audit names it', () => {
  it('is its scheme, its host, its port and its path: never its query, its fragment nor its credentials', () => {
    expect(
      auditUrlOf('https://svc:s3cret-pass@erp.acme.com:8443/api/v2?key=abc123#frag-token'),
    ).toEqual({
      url: 'https://erp.acme.com:8443/api/v2',
      host: 'erp.acme.com',
    });
    expect(auditUrlOf('https://LOGIN.salesforce.com.')).toEqual({
      url: 'https://login.salesforce.com/',
      host: 'login.salesforce.com',
    });
  });

  it('is nothing for a value that does not read as a URL with a host, which is never named', () => {
    expect(auditUrlOf('erp.acme.com/api?key=bare456')).toBeUndefined();
    expect(auditUrlOf('callout:ERP_API/orders')).toBeUndefined();
    expect(auditUrlOf('https://[::1]/x')).toBeUndefined();
  });
});

describe('the endpoints audit', () => {
  it('finds the Named Credentials, Remote Sites and fields that name production, and why', async () => {
    const { endpoints } = await audit(world(), {
      host: SANDBOX,
      productionHosts: ['erp.acme.com'],
      fields: ['Integration_Setting__mdt.Endpoint__c', 'integration_setting__mdt.token_url__c'],
    });
    expect(endpoints.found).toEqual([
      {
        source: 'namedCredential',
        name: 'ERP_API',
        url: 'https://erp.acme.com/api',
        host: 'erp.acme.com',
        why: 'listed',
      },
      {
        source: 'namedCredential',
        name: 'Prod_Login',
        url: 'https://login.salesforce.com/',
        host: 'login.salesforce.com',
        why: 'login',
      },
      {
        source: 'remoteSite',
        name: 'SF_Prod',
        url: 'https://acme.my.salesforce.com/',
        host: 'acme.my.salesforce.com',
        why: 'myDomain',
      },
      {
        source: 'field',
        name: 'Integration_Setting__mdt.ERP.Endpoint__c',
        url: 'https://erp.acme.com:8443/api/v2',
        host: 'erp.acme.com',
        why: 'listed',
      },
      {
        source: 'field',
        name: 'Integration_Setting__mdt.ERP.token_url__c',
        url: 'https://login.salesforce.com/services/oauth2/token',
        host: 'login.salesforce.com',
        why: 'login',
      },
    ]);
    expect(endpoints.unread).toBeUndefined();
    expect(endpoints.notDeduced).toBeUndefined();
  });

  it('never answers a query, a fragment or a credential an endpoint holds', async () => {
    const { endpoints } = await audit(world(), {
      host: SANDBOX,
      productionHosts: ['erp.acme.com'],
      fields: ['Integration_Setting__mdt.Endpoint__c', 'Integration_Setting__mdt.Token_Url__c'],
    });
    const said = JSON.stringify(endpoints);
    for (const secret of [
      'abc123',
      'frag-token',
      's3cret-pass',
      'svc:',
      'xyz789',
      'bare456',
      '?',
      '#',
    ]) {
      expect(said).not.toContain(secret);
    }
  });

  it('names no Remote Site that is not active, nor a host production does not have', async () => {
    const { endpoints } = await audit(world(), { host: SANDBOX });
    expect(endpoints.found.map((one) => one.name)).toEqual(['Prod_Login', 'SF_Prod']);
  });

  it('costs three requests, a readMetadata call a ten names it reads past them, and one an object of the file’s fields', async () => {
    const fields = [
      'Integration_Setting__mdt.Endpoint__c',
      'INTEGRATION_SETTING__MDT.Token_Url__c',
    ];
    expect(endpointsRequestsOf(fields)).toEqual({ fewest: 4, most: 4 + 1 + 10 + 5 });
    expect(endpointsRequestsOf()).toEqual({ fewest: 3, most: 19 });
    expect(fieldsByObject(fields)).toEqual([
      { object: 'Integration_Setting__mdt', fields: ['Endpoint__c', 'Token_Url__c'] },
    ]);
    // The Named Credential that answers no endpoint costs a readMetadata.
    const { requests } = await audit(world(), { host: SANDBOX, fields });
    expect(requests).toBe(5);
  });

  it('reads the other parts when the org refuses one, and says which and why', async () => {
    const { endpoints } = await audit(
      world({
        refuse: {
          NamedCredential: sfError('INSUFFICIENT_ACCESS', 'Customize Application is required.'),
        },
      }),
      { host: SANDBOX, fields: ['Missing__mdt.Url__c', 'Integration_Setting__mdt.Endpoint__c'] },
    );
    expect(endpoints.found.map((one) => one.name)).toEqual(['SF_Prod']);
    expect(endpoints.unread).toBe(
      'Named Credentials: the org refused it: INSUFFICIENT_ACCESS: Customize Application is ' +
        "required.; Missing__mdt: the org refused it: INVALID_TYPE: sObject type 'Missing__mdt' " +
        'is not supported.',
    );
  });

  it('is not read at all when the org refuses everything, and never throws', async () => {
    const { endpoints } = await audit(
      {},
      { host: SANDBOX, fields: ['Integration_Setting__mdt.Endpoint__c'] },
    );
    expect(endpoints.found).toEqual([]);
    expect(endpoints.unread).toMatch(
      /^Named Credentials: .*; Remote Sites: .*; outbound messages: .*; Integration_Setting__mdt: /,
    );
  });

  it('answers what the audit’s answer holds, deduced or not', async () => {
    for (const host of [SANDBOX, 'x-dev-ed.scratch.my.salesforce.com']) {
      const { endpoints } = await audit(world(), { host, productionHosts: ['erp.acme.com'] });
      const result = {
        org: { organizationId: '00Dxx0000002AbCEAU', kind: 'sandbox', host },
        at: '2026-11-20T08:14:49.000Z',
        apiRequests: 2,
        endpoints,
        findings: endpoints.found.length,
      };
      expect(envAuditResultSchema.safeParse(result).success).toBe(true);
    }
  });
});

/** Outbound messages copied from production, and their endpoints as readMetadata answers them. */
function withOutbound(
  rows: Array<{ Id: string; Name: string; EntityDefinitionId: string }>,
  endpoints: Record<string, string>,
  over: Partial<FakeAuditOrgInit> = {},
): FakeAuditOrgInit {
  const base = world();
  return {
    ...base,
    tooling: {
      ...base.tooling,
      WorkflowOutboundMessage: { columns: ['Id', 'Name', 'EntityDefinitionId'], rows },
    },
    data: {
      ...base.data,
      EntityDefinition: {
        columns: ['DurableId', 'QualifiedApiName'],
        rows: [{ DurableId: '01Ixx0000000AbC', QualifiedApiName: 'Invoice__c' }],
      },
    },
    metadata: {
      ...base.metadata,
      WorkflowOutboundMessage: Object.entries(endpoints).map(([fullName, endpointUrl]) => ({
        fullName,
        endpointUrl,
        name: `${fullName} label`,
        protected: false,
      })),
    },
    ...over,
  };
}

/** A row of Tooling `WorkflowOutboundMessage`: a standard object named by its name. */
const message = (
  at: number,
  name: string,
  object = 'Contact',
): { Id: string; Name: string; EntityDefinitionId: string } => ({
  Id: `04kxx0000000${String(at).padStart(3, '0')}`,
  Name: name,
  EntityDefinitionId: object,
});

describe('the outbound messages the endpoints audit reads', () => {
  it('names one whose endpoint is a production host by its scheme, host and path, never its query', async () => {
    const { endpoints, requests } = await audit(
      withOutbound([message(1, 'Notify_ERP'), message(2, 'Notify_Mock')], {
        'Contact.Notify_ERP': 'https://erp.example.com/ws?key=abc',
        'Contact.Notify_Mock': 'https://mock.example.org/ws',
      }),
      { host: SANDBOX, productionHosts: ['erp.example.com'] },
    );
    expect(endpoints.found.filter((one) => one.source === 'outboundMessage')).toEqual([
      {
        source: 'outboundMessage',
        name: 'Contact.Notify_ERP',
        url: 'https://erp.example.com/ws',
        host: 'erp.example.com',
        why: 'listed',
      },
    ]);
    expect(JSON.stringify(endpoints)).not.toContain('abc');
    expect(endpoints.unread).toBeUndefined();
    // Three queries, the Named Credential without an endpoint, then the two
    // messages in one readMetadata.
    expect(requests).toBe(5);
  });

  it('reads ten names a readMetadata call', async () => {
    const rows = Array.from({ length: 12 }, (_, at) => message(at, `M${at}`));
    const { transport, requests } = fakeAuditOrg(
      withOutbound(
        rows,
        Object.fromEntries(
          rows.map((row) => [`Contact.${row.Name}`, 'https://acme.my.salesforce.com/x']),
        ),
      ),
    );
    const endpoints = await readEndpoints(new AuditOrg(transport), { host: SANDBOX });
    expect(endpoints.found.filter((one) => one.source === 'outboundMessage')).toHaveLength(12);
    const names = rows.map((row) => `Contact.${row.Name}`);
    expect(
      requests.filter((one) => one.startsWith('readMetadata WorkflowOutboundMessage')),
    ).toEqual([
      `readMetadata WorkflowOutboundMessage ${names.slice(0, 10).join(',')}`,
      `readMetadata WorkflowOutboundMessage ${names.slice(10).join(',')}`,
    ]);
  });

  it('names the custom object a message is of by its id, in one request', async () => {
    const { endpoints, requests } = await audit(
      withOutbound([message(1, 'Send_Invoice', '01Ixx0000000AbCEAU')], {
        'Invoice__c.Send_Invoice': 'https://acme.my.salesforce.com/services/apexrest/in',
      }),
      { host: SANDBOX },
    );
    expect(endpoints.found.filter((one) => one.source === 'outboundMessage')).toEqual([
      {
        source: 'outboundMessage',
        name: 'Invoice__c.Send_Invoice',
        url: 'https://acme.my.salesforce.com/services/apexrest/in',
        host: 'acme.my.salesforce.com',
        why: 'myDomain',
      },
    ]);
    expect(requests).toBe(6);
  });

  it('says not read a message readMetadata does not return, or whose object is not named', async () => {
    const { endpoints } = await audit(
      withOutbound(
        [message(1, 'Gone'), message(2, 'Orphan', '01Ixx0000000ZzZEAU'), message(3, 'Notify_ERP')],
        { 'Contact.Notify_ERP': 'https://erp.example.com/ws' },
      ),
      { host: SANDBOX, productionHosts: ['erp.example.com'] },
    );
    expect(endpoints.found.map((one) => one.name)).toContain('Contact.Notify_ERP');
    expect(endpoints.unread).toBe(
      'outbound messages: 2 whose endpoint was not read — Orphan: the object it is of could not ' +
        'be named; Contact.Gone: the Metadata API returned none of that name',
    );
  });

  it('reads 100 at most, and says how many it left', async () => {
    const rows = Array.from({ length: 103 }, (_, at) => message(at, `M${at}`));
    const { endpoints, requests } = await audit(
      withOutbound(
        rows,
        Object.fromEntries(rows.map((row) => [`Contact.${row.Name}`, 'https://mock.example.org/'])),
      ),
      { host: SANDBOX },
    );
    expect(endpoints.unread).toBe(
      'outbound messages: 103 were there, the first 100 read: the 3 others were not',
    );
    expect(requests).toBe(3 + 1 + 10);
  });

  it('says the messages not read when the Metadata API is refused, or not reached', async () => {
    const refused = await audit(
      withOutbound(
        [message(1, 'Notify_ERP')],
        {},
        {
          refuseMetadata: {
            WorkflowOutboundMessage: sfError('INSUFFICIENT_ACCESS', 'Modify Metadata is required.'),
          },
        },
      ),
      { host: SANDBOX },
    );
    expect(refused.endpoints.unread).toBe(
      'outbound messages: 1 whose endpoint was not read — Contact.Notify_ERP: the org refused ' +
        'it: INSUFFICIENT_ACCESS: Modify Metadata is required.',
    );
    // A transport that reaches no Metadata API.
    const unreached = await audit(
      { ...withOutbound([message(1, 'Notify_ERP')], {}), metadata: undefined },
      { host: SANDBOX },
    );
    expect(unreached.endpoints.unread).toContain(
      'outbound messages: 1 whose endpoint was not read — Contact.Notify_ERP: the Metadata API ' +
        'is not reached from here',
    );
  });

  it('reads only the messages a run names, by their names, when it names them', async () => {
    const { transport, requests } = fakeAuditOrg(
      withOutbound([message(1, 'Notify_ERP'), message(2, 'Other')], {
        'Contact.Notify_ERP': 'https://acme.my.salesforce.com/ws',
        'Contact.Other': 'https://acme.my.salesforce.com/other',
      }),
    );
    const endpoints = await readEndpoints(new AuditOrg(transport), {
      host: SANDBOX,
      outboundMessages: ['Contact.Notify_ERP'],
    });
    expect(endpoints.found.filter((one) => one.source === 'outboundMessage')).toEqual([
      expect.objectContaining({ name: 'Contact.Notify_ERP', host: 'acme.my.salesforce.com' }),
    ]);
    expect(
      requests.some((one) => one.includes('WorkflowOutboundMessage') && one.includes('query')),
    ).toBe(false);
    const none = await readEndpoints(new AuditOrg(transport), {
      host: SANDBOX,
      outboundMessages: [],
    });
    expect(none.found.some((one) => one.source === 'outboundMessage')).toBe(false);
  });
});

describe('the Named Credentials of the newer kind', () => {
  it('names one whose Tooling row answers no endpoint by the URL its metadata holds', async () => {
    const { endpoints } = await audit(
      {
        ...world(),
        metadata: {
          NamedCredential: [
            {
              fullName: 'No_Endpoint',
              namedCredentialType: 'SecuredEndpoint',
              namedCredentialParameters: [
                {
                  parameterName: 'ExternalCredential',
                  parameterType: 'Authentication',
                  externalCredential: 'ERP',
                },
                {
                  parameterName: 'Url',
                  parameterType: 'Url',
                  parameterValue: 'https://acme.my.salesforce.com/services?token=t0k',
                },
              ],
            },
          ],
        },
      },
      { host: SANDBOX },
    );
    expect(endpoints.found.filter((one) => one.source === 'namedCredential')).toEqual([
      expect.objectContaining({ name: 'Prod_Login' }),
      {
        source: 'namedCredential',
        name: 'No_Endpoint',
        url: 'https://acme.my.salesforce.com/services',
        host: 'acme.my.salesforce.com',
        why: 'myDomain',
      },
    ]);
    expect(JSON.stringify(endpoints)).not.toContain('t0k');
  });

  it('says not read one whose metadata holds no endpoint either', async () => {
    const { endpoints } = await audit(
      { ...world(), metadata: { NamedCredential: [{ fullName: 'No_Endpoint' }] } },
      { host: SANDBOX },
    );
    expect(endpoints.unread).toBe(
      'Named Credentials: 1 whose endpoint was not read — No_Endpoint: neither its Tooling row ' +
        'nor its metadata holds one',
    );
  });
});
