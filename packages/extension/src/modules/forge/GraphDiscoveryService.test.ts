import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphDiscoveryService } from './GraphDiscoveryService.js';
import type { GraphDiscoveryDeps, ObjectDescribe } from './GraphDiscoveryService.js';
import type { ForgeConfig } from '@sandforge/shared';
import { buildSyntheticForgeGraph, leftOutCosts } from '@sandforge/shared';
import { TimeoutError } from '../../core/engine/TimeoutManager.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';

function createMockDeps(): GraphDiscoveryDeps {
  return {
    describeObject: vi.fn<GraphDiscoveryDeps['describeObject']>().mockResolvedValue({
      name: 'Account',
      fields: [
        {
          name: 'Id',
          type: 'id',
          referenceTo: [],
          relationshipName: null,
          isMasterDetail: false,
        },
        {
          name: 'Name',
          type: 'string',
          referenceTo: [],
          relationshipName: null,
          isMasterDetail: false,
        },
      ],
      childRelationships: [],
    }),
    queryCount: vi.fn<GraphDiscoveryDeps['queryCount']>().mockResolvedValue(10),
    detectPII: vi.fn<GraphDiscoveryDeps['detectPII']>().mockReturnValue([]),
    describeGlobal: vi.fn<GraphDiscoveryDeps['describeGlobal']>().mockResolvedValue([
      { name: 'Account', keyPrefix: '001' },
      { name: 'Contact', keyPrefix: '003' },
      { name: 'Opportunity', keyPrefix: '006' },
      { name: 'Lead', keyPrefix: '00Q' },
      { name: 'Case', keyPrefix: '500' },
      { name: 'CustomObj__c', keyPrefix: 'a0B' },
    ]),
  };
}

function createConfig(overrides?: Partial<ForgeConfig>): ForgeConfig {
  return {
    inputMode: 'record',
    recordId: '001XXXXXXXXXXXX',
    depth: 'direct',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
    ...overrides,
  };
}

function makeAccountDescribe(children: ObjectDescribe['childRelationships'] = []): ObjectDescribe {
  return {
    name: 'Account',
    fields: [
      { name: 'Id', type: 'id', referenceTo: [], relationshipName: null, isMasterDetail: false },
      {
        name: 'Name',
        type: 'string',
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
      },
    ],
    childRelationships: children,
  };
}

function makeContactDescribe(): ObjectDescribe {
  return {
    name: 'Contact',
    fields: [
      { name: 'Id', type: 'id', referenceTo: [], relationshipName: null, isMasterDetail: false },
      {
        name: 'AccountId',
        type: 'reference',
        referenceTo: ['Account'],
        relationshipName: 'Account',
        isMasterDetail: false,
      },
      {
        name: 'Email',
        type: 'email',
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
      },
    ],
    childRelationships: [],
  };
}

describe('GraphDiscoveryService', () => {
  let deps: GraphDiscoveryDeps;
  let service: GraphDiscoveryService;

  beforeEach(() => {
    deps = createMockDeps();
    service = new GraphDiscoveryService(deps);
  });

  describe('discover from a query', () => {
    it('names its root as the org spells it, described once, whatever the case it is typed in', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName.toLowerCase() === 'account'
          ? makeAccountDescribe([
              {
                childSObject: 'Contact',
                field: 'AccountId',
                relationshipName: 'Contacts',
                isCascadeDelete: false,
              },
            ])
          : makeContactDescribe(),
      );
      const graph = await service.discover(
        createConfig({
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: 'select Id from account',
          depth: 'full',
          objectSoqlFilters: { account: "Industry = 'Energy'" },
        }),
      );
      expect(graph.nodes.map((n) => [n.objectApiName, n.level])).toEqual([
        ['Account', 0],
        ['Contact', 1],
      ]);
      expect(graph.edges.map((e) => `${e.sourceObject}>${e.targetObject}`)).toEqual([
        'Account>Contact',
      ]);
      expect(vi.mocked(deps.describeObject).mock.calls.map(([, name]) => name)).toEqual([
        'account',
        'Contact',
      ]);
      expect(vi.mocked(deps.queryCount).mock.calls[0]?.[1]).toBe(
        "SELECT COUNT() FROM Account WHERE (Industry = 'Energy')",
      );
    });

    it('says once that its object could not be described, under the name typed', async () => {
      vi.mocked(deps.describeObject).mockRejectedValue(new Error('NOT_FOUND'));
      const graph = await service.discover(
        createConfig({ inputMode: 'soql', soqlQuery: 'SELECT Id FROM Acount' }),
      );
      expect(graph.nodes.map((n) => [n.objectApiName, n.errors])).toEqual([
        ['Acount', ['Describe unavailable: NOT_FOUND']],
      ]);
      expect(deps.describeObject).toHaveBeenCalledTimes(1);
    });
  });

  describe('discover from record ID', () => {
    it('should resolve root object from record ID prefix via describeGlobal', async () => {
      const config = createConfig({ recordId: '001XXXXXXXXXXXX' });
      const graph = await service.discover(config);
      expect(graph.nodes).toHaveLength(1);
      expect(graph.nodes[0].objectApiName).toBe('Account');
      expect(deps.describeGlobal).toHaveBeenCalledWith('src-org', undefined);
    });

    it('should resolve custom object prefix via describeGlobal', async () => {
      const config = createConfig({ recordId: 'a0BXXXXXXXXXX' });
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'CustomObj__c',
        fields: [
          {
            name: 'Id',
            type: 'id',
            referenceTo: [],
            relationshipName: null,
            isMasterDetail: false,
          },
        ],
        childRelationships: [],
      });

      const graph = await service.discover(config);
      expect(graph.nodes[0].objectApiName).toBe('CustomObj__c');
    });

    it('should throw when record ID prefix is not found in describeGlobal', async () => {
      const config = createConfig({ recordId: 'ZZZXXXXXXXXXX' });
      await expect(service.discover(config)).rejects.toThrow(
        'No object found for record ID prefix "ZZZ"',
      );
    });

    it('refuses to walk from a record or a query of an object no clone writes, before it describes or counts anything', async () => {
      // The panel's query and a Discover sent before the record's preview
      // answered walked from a profile, and its run would insert one.
      vi.mocked(deps.describeGlobal).mockResolvedValue([
        { name: 'Account', keyPrefix: '001' },
        { name: 'Profile', keyPrefix: '00e' },
      ]);

      await expect(service.discover(createConfig({ recordId: '00eXXXXXXXXXXXX' }))).rejects.toThrow(
        'Discovery starts from Profile, and no clone writes Profile records: users and their ' +
          'access are not data a copy carries. Start from a record of data; sandforge users ' +
          "gives the target's users a profile, permission sets, groups and queues.",
      );
      await expect(
        service.discover(
          createConfig({ inputMode: 'soql', soqlQuery: 'SELECT Id FROM PermissionSet' }),
        ),
      ).rejects.toThrow('Discovery starts from PermissionSet, and no clone writes PermissionSet');
      expect(deps.describeObject).not.toHaveBeenCalled();
      expect(deps.queryCount).not.toHaveBeenCalled();
    });

    it('should query record count for the root object', async () => {
      const config = createConfig({ recordId: '003XXXXXXXXXX' });
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'Contact',
        fields: [
          {
            name: 'Id',
            type: 'id',
            referenceTo: [],
            relationshipName: null,
            isMasterDetail: false,
          },
        ],
        childRelationships: [],
      });
      vi.mocked(deps.queryCount).mockResolvedValue(42);

      const graph = await service.discover(config);
      expect(graph.nodes[0].recordCount).toBe(42);
      expect(deps.queryCount).toHaveBeenCalledWith(
        'src-org',
        "SELECT COUNT() FROM Contact WHERE Id = '003XXXXXXXXXX'",
        undefined,
      );
    });

    it('keeps the label its describe gave each object, for the sentences that name a record of it', async () => {
      // Results said "Open the Invoice__c cloned": the graph held no label.
      vi.mocked(deps.describeObject).mockResolvedValue({
        ...makeAccountDescribe(),
        label: 'Compte',
      });

      const graph = await service.discover(createConfig());

      expect(graph.nodes[0]).toMatchObject({ objectApiName: 'Account', label: 'Compte' });
    });

    it('gives no label to an object its describe gave none', async () => {
      const graph = await service.discover(createConfig());

      expect(graph.nodes[0]).not.toHaveProperty('label');
    });
  });

  describe('per-object filters', () => {
    it('counts an object with its filter, and the others without one', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Account'
          ? makeAccountDescribe([
              {
                childSObject: 'Contact',
                field: 'AccountId',
                relationshipName: 'Contacts',
                isCascadeDelete: false,
              },
            ])
          : makeContactDescribe(),
      );
      const config = createConfig({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: "SELECT Id FROM Account WHERE Industry = 'X'",
        objectSoqlFilters: { Account: "Industry = 'X'" },
      });

      await service.discover(config);

      // The graph sizes the run it will clone: the root's count is the rows
      // the filter matches, not the whole table.
      expect(deps.queryCount).toHaveBeenCalledWith(
        'src-org',
        "SELECT COUNT() FROM Account WHERE (Industry = 'X')",
        undefined,
      );
      expect(deps.queryCount).toHaveBeenCalledWith(
        'src-org',
        'SELECT COUNT() FROM Contact',
        undefined,
      );
    });

    it('counts the tasks and events the org archived with the others, and none deleted', async () => {
      // As a run reads them: counted without, an account whose tasks are all
      // archived was drawn with no task, and its clone took them.
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Account'
          ? makeAccountDescribe([
              {
                childSObject: 'Task',
                field: 'WhatId',
                relationshipName: 'Tasks',
                isCascadeDelete: false,
              },
            ])
          : { ...makeContactDescribe(), name: objectName },
      );

      await service.discover(createConfig({ objectSoqlFilters: { Task: "Status = 'Completed'" } }));

      expect(deps.queryCount).toHaveBeenCalledWith(
        'src-org',
        "SELECT COUNT() FROM Task WHERE (Status = 'Completed') AND IsDeleted = false",
        undefined,
        { all: true },
      );
    });

    it('counts the records a query chooses to clone by its WHERE, no more than its LIMIT, and keeps the root when it chooses none', async () => {
      // Sent with no filter, as the panel sends a query read as records, its
      // root was counted as every record of the object.
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Account' ? makeAccountDescribe() : makeContactDescribe(),
      );
      vi.mocked(deps.queryCount).mockResolvedValue(120);
      const config = createConfig({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: "SELECT Id FROM Account a WHERE a.Industry = 'X' LIMIT 50",
        queryScope: 'records',
        objectSoqlFilters: { Account: "Name != 'Y'" },
        skipEmpty: true,
      });

      const graph = await service.discover(config);

      expect(deps.queryCount).toHaveBeenCalledWith(
        'src-org',
        "SELECT COUNT() FROM Account WHERE (Industry = 'X') AND (Name != 'Y')",
        undefined,
      );
      expect(graph.nodes[0]).toMatchObject({ objectApiName: 'Account', recordCount: 50 });

      vi.mocked(deps.queryCount).mockResolvedValue(0);
      const none = await new GraphDiscoveryService(deps).discover({
        ...config,
        soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Z'",
      });
      expect(none.nodes[0]).toMatchObject({ recordCount: 0, included: true });
    });
  });

  describe('discover from SOQL', () => {
    it('should parse object name from SOQL query', async () => {
      const config = createConfig({
        inputMode: 'soql',
        soqlQuery: 'SELECT Id, Name FROM Opportunity WHERE Amount > 1000',
        recordId: undefined,
      });
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'Opportunity',
        fields: [
          {
            name: 'Id',
            type: 'id',
            referenceTo: [],
            relationshipName: null,
            isMasterDetail: false,
          },
        ],
        childRelationships: [],
      });

      const graph = await service.discover(config);
      expect(graph.nodes[0].objectApiName).toBe('Opportunity');
    });

    it('should handle lowercase FROM keyword', async () => {
      const config = createConfig({
        inputMode: 'soql',
        soqlQuery: 'select Id from Lead',
        recordId: undefined,
      });
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'Lead',
        fields: [
          {
            name: 'Id',
            type: 'id',
            referenceTo: [],
            relationshipName: null,
            isMasterDetail: false,
          },
        ],
        childRelationships: [],
      });

      const graph = await service.discover(config);
      expect(graph.nodes[0].objectApiName).toBe('Lead');
    });
  });

  describe('a clone of the whole org', () => {
    it('lists both orgs instead of walking from a root, whatever node cap is given', async () => {
      // Every object the target can take and the source holds records of is
      // a node: the cap of a walk from a root does not apply.
      vi.mocked(deps.describeGlobal).mockResolvedValue(
        ['Account', 'Contact', 'Opportunity'].map((name) => ({
          name,
          keyPrefix: null,
          queryable: true,
          createable: true,
          updateable: true,
          deletable: true,
          layoutable: true,
        })),
      );
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectApiName) => ({
        ...makeAccountDescribe(),
        name: objectApiName,
      }));
      const config = createConfig({ inputMode: 'org', depth: 'all', recordId: undefined });

      const graph = await service.discover(config, { maxNodes: 1 });

      expect(graph.nodes.map((n) => n.objectApiName)).toEqual([
        'Account',
        'Contact',
        'Opportunity',
      ]);
      expect(graph.nodes.every((n) => n.level >= 1)).toBe(true);
      expect(graph.leftOut).toEqual([]);
      expect(deps.describeGlobal).toHaveBeenCalledWith('src-org', undefined);
      expect(deps.describeGlobal).toHaveBeenCalledWith('tgt-org', undefined);
      expect(deps.queryCount).toHaveBeenCalledWith(
        'src-org',
        'SELECT COUNT() FROM Account',
        undefined,
        undefined,
      );
    });

    // A walk from a root given the whole org's depth, or the whole org given
    // a walk's, is neither: refused in words, before any call.
    it('refuses the depth all from a root, and the whole org with a walk, before any call', async () => {
      await expect(service.discover(createConfig({ depth: 'all' }))).rejects.toThrow(
        "The depth 'all' clones the whole org and goes with inputMode 'org' only, not 'record'",
      );
      await expect(
        service.discover(createConfig({ inputMode: 'org', recordId: undefined })),
      ).rejects.toThrow("takes the depth 'all' and no other");
      expect(deps.describeGlobal).not.toHaveBeenCalled();
      expect(deps.queryCount).not.toHaveBeenCalled();
    });
  });

  describe('depth traversal', () => {
    it('should traverse child relationships with depth=direct (1 level)', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
          ]);
        }
        return makeContactDescribe();
      });

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config);

      expect(graph.nodes).toHaveLength(2);
      expect(graph.nodes.map((n) => n.objectApiName)).toContain('Account');
      expect(graph.nodes.map((n) => n.objectApiName)).toContain('Contact');
    });

    it('should not traverse beyond depth limit with depth=direct', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
          ]);
        }
        // Contact has a child Task, but we are at depth 1 — should not go deeper
        return {
          name: 'Contact',
          fields: [
            {
              name: 'Id',
              type: 'id',
              referenceTo: [],
              relationshipName: null,
              isMasterDetail: false,
            },
          ],
          childRelationships: [
            {
              childSObject: 'Task',
              field: 'WhoId',
              relationshipName: 'Tasks',
              isCascadeDelete: false,
            },
          ],
        };
      });

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config);

      const objectNames = graph.nodes.map((n) => n.objectApiName);
      expect(objectNames).toContain('Account');
      expect(objectNames).toContain('Contact');
      expect(objectNames).not.toContain('Task');
    });

    describe('the relations between the objects it reaches last', () => {
      const lookup = (name: string, parent: string, nillable = true, isMasterDetail = false) => ({
        name,
        type: 'reference',
        referenceTo: [parent],
        relationshipName: name.replace(/Id$/, ''),
        isMasterDetail,
        nillable,
        createable: true,
        updateable: true,
      });
      const CONTACT_CHILDREN: ObjectDescribe['childRelationships'] = ['Case', 'Task'].map(
        (childSObject) => ({
          childSObject,
          field: 'ContactId',
          relationshipName: `${childSObject}s`,
          isCascadeDelete: false,
        }),
      );
      /** A case names its contact, as its account's relation does, which cannot go without it. */
      const describing = (objectName: string): ObjectDescribe => ({
        name: objectName,
        fields: [
          {
            name: 'Id',
            type: 'id',
            referenceTo: [],
            relationshipName: null,
            isMasterDetail: false,
          },
          ...({
            Account: [],
            Contact: [lookup('AccountId', 'Account'), lookup('OwnerId', 'User')],
            Case: [
              lookup('AccountId', 'Account'),
              lookup('ContactId', 'Contact'),
              lookup('AssetId', 'Asset'),
            ],
            AccountContactRelation: [
              lookup('AccountId', 'Account', false),
              lookup('ContactId', 'Contact', false),
            ],
          }[objectName] ?? []),
        ],
        childRelationships:
          objectName === 'Account'
            ? ['Contact', 'Case', 'AccountContactRelation'].map((childSObject) => ({
                childSObject,
                field: 'AccountId',
                relationshipName: `${childSObject}s`,
                isCascadeDelete: false,
              }))
            : objectName === 'Contact'
              ? CONTACT_CHILDREN
              : [],
      });

      beforeEach(() => {
        vi.mocked(deps.describeObject).mockImplementation(async (_orgId, name) => describing(name));
      });

      it('are in the graph, marked as followed by no read, and bring no object with them', async () => {
        const graph = await service.discover(createConfig({ depth: 'direct' }));

        expect(graph.nodes.map((n) => n.objectApiName)).toEqual([
          'Account',
          'Contact',
          'Case',
          'AccountContactRelation',
        ]);
        expect(vi.mocked(deps.describeObject)).toHaveBeenCalledTimes(4);
        expect(graph.edges.filter((e) => e.sourceObject === 'Contact')).toEqual([
          {
            sourceObject: 'Contact',
            targetObject: 'Case',
            relationshipName: 'Contact',
            type: 'lookup',
            required: false,
            followed: false,
          },
          {
            sourceObject: 'Contact',
            targetObject: 'AccountContactRelation',
            relationshipName: 'Contact',
            type: 'lookup',
            required: true,
            followed: false,
          },
        ]);
        // Those discovery followed from the account stay as they were, and
        // say now what the child's own field says of them.
        expect(graph.edges.filter((e) => e.sourceObject === 'Account')).toEqual([
          expect.not.objectContaining({ followed: false }),
          expect.not.objectContaining({ followed: false }),
          expect.objectContaining({
            targetObject: 'AccountContactRelation',
            relationshipName: 'AccountContactRelations',
            required: true,
          }),
        ]);
        expect(graph.edges.map((e) => e.sourceObject)).not.toContain('Asset');
      });

      it('say what leaving one of them out costs the others', async () => {
        const graph = await service.discover(createConfig({ depth: 'direct' }));
        const nodes = graph.nodes.map((node) =>
          node.objectApiName === 'Contact'
            ? { ...node, included: false, leftOutByUser: true }
            : node,
        );

        expect(leftOutCosts({ ...graph, nodes })).toEqual([
          { leftOut: 'Contact', object: 'AccountContactRelation', kind: 'lookup' },
          { leftOut: 'Contact', object: 'Case', kind: 'optional' },
        ]);
      });

      it('are followed as any other a level deeper, and of an empty table are not looked for', async () => {
        const deeper = await service.discover(createConfig({ depth: 'custom', customDepth: 2 }));
        expect(
          deeper.edges.filter((e) => e.sourceObject === 'Contact').map((e) => e.followed),
        ).toEqual([undefined, undefined, undefined]);

        vi.mocked(deps.queryCount).mockImplementation(async (_orgId, soql) =>
          String(soql).includes('Case') ? 0 : 10,
        );
        const graph = await service.discover(createConfig({ depth: 'direct' }));
        expect(
          graph.edges.filter((e) => e.sourceObject === 'Contact').map((e) => e.targetObject),
        ).toEqual(['AccountContactRelation']);
      });
    });

    it('should traverse deeper with depth=full (max 5)', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
          ]);
        }
        if (objectName === 'Contact') {
          return {
            name: 'Contact',
            fields: [
              {
                name: 'Id',
                type: 'id',
                referenceTo: [],
                relationshipName: null,
                isMasterDetail: false,
              },
            ],
            childRelationships: [
              {
                childSObject: 'Task',
                field: 'WhoId',
                relationshipName: 'Tasks',
                isCascadeDelete: false,
              },
            ],
          };
        }
        return {
          name: objectName,
          fields: [
            {
              name: 'Id',
              type: 'id',
              referenceTo: [],
              relationshipName: null,
              isMasterDetail: false,
            },
          ],
          childRelationships: [],
        };
      });

      const config = createConfig({ depth: 'full' });
      const graph = await service.discover(config);

      const objectNames = graph.nodes.map((n) => n.objectApiName);
      expect(objectNames).toContain('Account');
      expect(objectNames).toContain('Contact');
      expect(objectNames).toContain('Task');
    });

    it('should use customDepth when depth=custom', async () => {
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'Account',
        fields: [],
        childRelationships: [],
      });

      const config = createConfig({ depth: 'custom', customDepth: 2 });
      const graph = await service.discover(config);

      // Only root, no children to discover
      expect(graph.nodes).toHaveLength(1);
    });
  });

  describe('PII detection', () => {
    it('should detect PII fields via deps.detectPII', async () => {
      vi.mocked(deps.detectPII).mockReturnValue(['Email', 'Phone']);

      const config = createConfig();
      const graph = await service.discover(config);

      expect(graph.nodes[0].piiFields).toEqual(['Email', 'Phone']);
      expect(deps.detectPII).toHaveBeenCalledTimes(1);
    });

    it('should populate anonymizeFields when anonymizePII is true', async () => {
      vi.mocked(deps.detectPII).mockReturnValue(['Email']);

      const config = createConfig({ anonymizePII: true });
      const graph = await service.discover(config);

      expect(graph.nodes[0].anonymizeFields).toEqual(['Email']);
    });

    it('names, in the mode everything, the names, the address parts and the long text the detector leaves', async () => {
      const text = (name: string, type = 'string') => ({
        name,
        type,
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
        createable: true,
      });
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'Account',
        fields: [
          text('Id', 'id'),
          text('Name'),
          text('BillingCity'),
          text('Description', 'textarea'),
          text('AnnualRevenue', 'currency'),
          text('ParentId', 'reference'),
        ],
        childRelationships: [],
      });
      vi.mocked(deps.detectPII).mockReturnValue([]);

      const standard = await service.discover(createConfig({ anonymizePII: true }));
      const everything = await service.discover(
        createConfig({ anonymizePII: true, anonymizationMode: 'everything' }),
      );

      expect(standard.nodes[0].piiFields).toEqual([]);
      expect(everything.nodes[0].piiFields).toEqual(['Name', 'BillingCity', 'Description']);
      expect(everything.nodes[0].anonymizeFields).toEqual(['Name', 'BillingCity', 'Description']);
      // What the compliance report says the run writes each with.
      expect(standard.nodes[0]).not.toHaveProperty('piiFieldFacts');
      expect(everything.nodes[0].piiFieldFacts).toEqual({
        Name: { type: 'string' },
        BillingCity: { type: 'string' },
        Description: { type: 'textarea' },
      });
    });

    it('takes, in the mode everything, the Name of an object whose own fields say its records are people, and keeps why', async () => {
      const field = (name: string, type: string) => ({
        name,
        type,
        label: name,
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
        createable: true,
      });
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'Patient__c',
        fields: [field('Name', 'string'), field('DOB__c', 'date')],
        childRelationships: [],
      });
      vi.mocked(deps.detectPII).mockReturnValue([]);

      const everything = await service.discover(
        createConfig({
          inputMode: 'soql',
          soqlQuery: 'SELECT Id FROM Patient__c',
          anonymizePII: true,
          anonymizationMode: 'everything',
        }),
      );

      expect(everything.nodes[0].anonymizeFields).toEqual(['Name', 'DOB__c']);
      expect(everything.nodes[0].piiFieldFacts).toEqual({
        Name: { type: 'string', ofItsPeople: true },
        DOB__c: { type: 'date' },
      });
    });

    it('names, in the mode everything, a checkbox that says something of a person by its name or its label, and one the org classifies, and no opt-out', async () => {
      const box = (name: string, label = name) => ({
        name,
        type: 'boolean',
        label,
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
        createable: true,
      });
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'Contact',
        fields: [
          box('Flag_3__c', 'Declared disability'),
          box('Flag_4__c', 'Religion opt-out'),
          box('Flag_9__c'),
          box('Active__c'),
        ],
        childRelationships: [],
      });
      vi.mocked(deps.detectPII).mockReturnValue([]);
      const gdpr = { complianceGroups: ['GDPR'], classification: 'PII' as const };
      const reading = new GraphDiscoveryService({
        ...deps,
        readFieldClassification: async () => ({
          requests: 1,
          objects: new Map([
            [
              'Contact',
              { fields: new Map([['flag_9__c', { name: 'Flag_9__c', classification: gdpr }]]) },
            ],
          ]),
        }),
      });

      const everything = await reading.discover(
        createConfig({ anonymizePII: true, anonymizationMode: 'everything' }),
      );
      expect(everything.nodes[0].anonymizeFields).toEqual(['Flag_3__c']);
      const standard = await reading.discover(createConfig({ anonymizePII: true }));
      expect(standard.nodes[0].anonymizeFields).toEqual([]);
      // Copied as the source holds it in either mode, and named on the node.
      expect([everything, standard].map((graph) => graph.nodes[0].optOuts)).toEqual([
        ['Flag_4__c'],
        ['Flag_4__c'],
      ]);

      expect(await reading.readClassification('src', ['Contact'], 'everything')).toEqual({
        objects: [{ objectApiName: 'Contact', fields: { Flag_9__c: gdpr } }],
        requests: 1,
        refused: [],
      });
      const copied = [
        {
          objectApiName: 'Contact',
          fieldApiName: 'Flag_9__c',
          classification: gdpr,
          kind: 'checkbox',
        },
      ];
      for (const mode of ['standard', undefined] as const) {
        expect(await reading.readClassification('src', ['Contact'], mode)).toMatchObject({
          objects: [],
          copied,
        });
      }
    });

    it('tells the detector which fields are keys, and names those it sets aside all the same', async () => {
      const keyed = (name: string, key: { externalId?: true; unique?: true }) => ({
        name,
        type: 'string',
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
        createable: true,
        ...key,
      });
      vi.mocked(deps.describeObject).mockResolvedValue({
        name: 'Account',
        fields: [
          keyed('Customer_SSN__c', { unique: true }),
          keyed('NIR__c', { externalId: true }),
          keyed('Order_Key__c', { externalId: true, unique: true }),
        ],
        childRelationships: [],
      });
      const detector = new PIIDetector();
      vi.mocked(deps.detectPII).mockImplementation((fields) =>
        personalFieldsByApiName(detector, fields),
      );

      const graph = await service.discover(createConfig({ anonymizePII: true }));

      // Told, the detector names neither: a run writes the first a pseudonym
      // of its own per value, and an upsert's key as read.
      expect(vi.mocked(deps.detectPII).mock.calls[0]?.[0]).toEqual([
        expect.objectContaining({ name: 'Customer_SSN__c', unique: true }),
        expect.objectContaining({ name: 'NIR__c', externalId: true }),
        expect.objectContaining({ name: 'Order_Key__c', externalId: true, unique: true }),
      ]);
      expect(graph.nodes[0].piiFields).toEqual(['Customer_SSN__c', 'NIR__c']);
      expect(graph.nodes[0].anonymizeFields).toEqual(['Customer_SSN__c', 'NIR__c']);
      expect(
        service.personalFields([{ name: 'NIR__c', type: 'string', externalId: true }]),
      ).toEqual(['NIR__c']);
    });

    it('should leave anonymizeFields empty when anonymizePII is false', async () => {
      vi.mocked(deps.detectPII).mockReturnValue(['Email']);

      const config = createConfig({ anonymizePII: false });
      const graph = await service.discover(config);

      expect(graph.nodes[0].anonymizeFields).toEqual([]);
    });
  });

  describe('readPersonalFields', () => {
    /** The graph a starter template builds: no node was ever described. */
    const starterGraph = buildSyntheticForgeGraph(['Account', 'Contact']);

    beforeEach(() => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectApiName) =>
        objectApiName === 'Contact' ? makeContactDescribe() : makeAccountDescribe(),
      );
      vi.mocked(deps.detectPII).mockImplementation((fields) =>
        fields.filter((f) => f.type === 'email').map((f) => f.name),
      );
    });

    it('names the personal fields of a starter template’s nodes and selects them to anonymize', async () => {
      const graph = await service.readPersonalFields(
        starterGraph,
        createConfig({ anonymizePII: true }),
      );

      const contact = graph.nodes.find((n) => n.objectApiName === 'Contact');
      expect(contact?.piiFields).toEqual(['Email']);
      expect(contact?.anonymizeFields).toEqual(['Email']);
      expect(contact?.piiFieldFacts).toEqual({ Email: { type: 'email' } });
      // Not measured: the card keeps saying so rather than "0 records".
      expect(contact?.fieldCount).toBe(0);
      expect(contact?.recordCount).toBe(0);
      expect(deps.describeObject).toHaveBeenCalledWith('src-org', 'Contact', undefined);
      expect(deps.queryCount).not.toHaveBeenCalled();
    });

    it('reads those of a node that names what the org classifies and nothing else', async () => {
      const classified = {
        ...starterGraph,
        nodes: starterGraph.nodes.map((node) =>
          node.objectApiName === 'Contact'
            ? {
                ...node,
                piiFields: ['Reference__c', 'Note__c'],
                anonymizeFields: ['Reference__c'],
                orgClassified: {
                  Reference__c: { complianceGroups: ['GDPR'], classification: 'PII' as const },
                  Note__c: { complianceGroups: ['GDPR'], classification: 'PII' as const },
                },
              }
            : node,
        ),
      };

      const graph = await service.readPersonalFields(
        classified,
        createConfig({ anonymizePII: true }),
      );

      const contact = graph.nodes.find((n) => n.objectApiName === 'Contact');
      expect(contact?.piiFields).toEqual(['Reference__c', 'Note__c', 'Email']);
      // Note__c was taken out of the selection meanwhile, and stays out.
      expect(contact?.anonymizeFields).toEqual(['Reference__c', 'Email']);
    });

    it('says again how many fields an object holds that a discovery measured', async () => {
      const measured = {
        ...starterGraph,
        nodes: starterGraph.nodes.map((node) => ({ ...node, createableFieldCount: 3 })),
      };

      const graph = await service.readPersonalFields(measured, createConfig());

      const { fields } = makeAccountDescribe();
      expect(graph.nodes[0]).toMatchObject({ fieldCount: fields.length, piiFields: [] });
    });

    it('selects nothing to anonymize when the run does not anonymize', async () => {
      const graph = await service.readPersonalFields(
        starterGraph,
        createConfig({ anonymizePII: false }),
      );

      const contact = graph.nodes.find((n) => n.objectApiName === 'Contact');
      expect(contact?.piiFields).toEqual(['Email']);
      expect(contact?.anonymizeFields).toEqual([]);
    });

    it('reads nothing for a graph discovery built, and hands it back as it came', async () => {
      vi.mocked(deps.detectPII).mockReturnValue(['Email']);
      const discovered = await service.discover(createConfig({ anonymizePII: true }));
      vi.mocked(deps.describeObject).mockClear();

      const graph = await service.readPersonalFields(discovered, createConfig());

      expect(graph).toBe(discovered);
      expect(deps.describeObject).not.toHaveBeenCalled();
    });

    it('keeps a node whose describe fails as it was, and reads the others', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectApiName) => {
        if (objectApiName === 'Account') throw new Error('INVALID_SESSION_ID');
        return makeContactDescribe();
      });

      const notRead: string[] = [];
      const graph = await service.readPersonalFields(
        starterGraph,
        createConfig({ anonymizePII: true }),
        undefined,
        (objectApiName) => notRead.push(objectApiName),
      );

      // Named, for Review never to say that they hold no personal field.
      expect(notRead).toEqual(['Account']);
      expect(graph.nodes.find((n) => n.objectApiName === 'Account')).toEqual(starterGraph.nodes[0]);
      expect(graph.nodes.find((n) => n.objectApiName === 'Contact')?.piiFields).toEqual(['Email']);
    });

    it('names the checkboxes that say what a person chose, of an object with no other personal field too', async () => {
      vi.mocked(deps.detectPII).mockReturnValue([]);
      const contact = makeContactDescribe();
      vi.mocked(deps.describeObject).mockResolvedValue({
        ...contact,
        fields: [
          ...contact.fields,
          { ...contact.fields[0], name: 'Refus_Religion__c', type: 'boolean' },
        ],
      });

      const graph = await service.readPersonalFields(starterGraph, createConfig());

      expect(graph.nodes.map((n) => n.optOuts)).toEqual(
        starterGraph.nodes.map(() => ['Refus_Religion__c']),
      );
    });

    it('hands the graph back as it came when no object holds a personal field', async () => {
      vi.mocked(deps.detectPII).mockReturnValue([]);

      const graph = await service.readPersonalFields(starterGraph, createConfig());

      expect(graph).toBe(starterGraph);
    });
  });

  describe('edges', () => {
    it('should create edges for lookup fields', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
          ]);
        }
        return makeContactDescribe();
      });

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config);

      expect(graph.edges.length).toBeGreaterThan(0);
      const childEdge = graph.edges.find(
        (e) => e.sourceObject === 'Account' && e.targetObject === 'Contact',
      );
      expect(childEdge).toBeDefined();
      expect(childEdge?.relationshipName).toBe('Contacts');
      expect(childEdge?.type).toBe('lookup');
    });

    it('types a lookup the parent’s delete cascades to as a lookup when the child may leave it empty', async () => {
      // As a Developer Edition org describes them: the account's list of its
      // children says its delete takes its contacts, and a contact's
      // AccountId may be left empty. Typed master-detail on the cascade alone,
      // a run that lost its accounts skipped every contact.
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: true,
            },
          ]);
        }
        const contact = makeContactDescribe();
        return {
          ...contact,
          fields: contact.fields.map((f) =>
            f.name === 'AccountId' ? { ...f, nillable: true } : f,
          ),
        };
      });

      const graph = await service.discover(createConfig({ depth: 'full' }));

      const edge = graph.edges.find(
        (e) => e.sourceObject === 'Account' && e.targetObject === 'Contact',
      );
      expect(edge?.type).toBe('lookup');
    });

    it('types it master-detail when the child’s field names one object and may not be left empty', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: true,
            },
          ]);
        }
        const contact = makeContactDescribe();
        return {
          ...contact,
          fields: contact.fields.map((f) =>
            f.name === 'AccountId' ? { ...f, nillable: false } : f,
          ),
        };
      });

      // At the edge of the walk too: the child is described, its lookups not walked.
      const graph = await service.discover(createConfig({ depth: 'direct' }));

      const edge = graph.edges.find(
        (e) => e.sourceObject === 'Account' && e.targetObject === 'Contact',
      );
      expect(edge?.type).toBe('master-detail');
    });

    it('keeps the required flag of the child’s own field when the parent’s list of its children came first', async () => {
      // As a real org describes them: the opportunity is described first and
      // lists its line items, which says nothing of whether a line may leave
      // its opportunity empty. The line's own field says it may not, and it
      // came second: the edge read as optional.
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        const idField = {
          name: 'Id',
          type: 'id',
          referenceTo: [],
          relationshipName: null,
          isMasterDetail: false,
        };
        if (objectName === 'Opportunity') {
          return {
            name: objectName,
            fields: [idField],
            childRelationships: [
              {
                childSObject: 'OpportunityLineItem',
                field: 'OpportunityId',
                relationshipName: 'OpportunityLineItems',
                isCascadeDelete: true,
              },
            ],
          };
        }
        return {
          name: objectName,
          fields: [
            idField,
            {
              name: 'OpportunityId',
              type: 'reference',
              referenceTo: ['Opportunity'],
              relationshipName: 'Opportunity',
              isMasterDetail: true,
              nillable: false,
            },
          ],
          childRelationships: [],
        };
      });

      const graph = await service.discover(
        createConfig({ recordId: '006XXXXXXXXXXXX', depth: 'full' }),
      );

      // Still one edge for the pair, named and typed as it was first met: the
      // graph's other readers see what they saw before, and one more flag.
      expect(
        graph.edges.filter(
          (e) => e.sourceObject === 'Opportunity' && e.targetObject === 'OpportunityLineItem',
        ),
      ).toEqual([
        {
          sourceObject: 'Opportunity',
          targetObject: 'OpportunityLineItem',
          relationshipName: 'OpportunityLineItems',
          type: 'master-detail',
          required: true,
        },
      ]);
    });

    it('keeps the required flag when a master-detail sighting takes the place of a lookup', async () => {
      // The child is described first here, its lookup required; the parent's
      // list then marks the relationship as cascading. The stronger kind wins,
      // as before, and no longer takes the flag away.
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Line__c'
          ? {
              name: objectName,
              fields: [
                {
                  name: 'Header__c',
                  type: 'reference',
                  referenceTo: ['Header__c'],
                  relationshipName: 'Header__r',
                  isMasterDetail: false,
                  nillable: false,
                },
              ],
              childRelationships: [],
            }
          : {
              name: objectName,
              fields: [],
              childRelationships: [
                {
                  childSObject: 'Line__c',
                  field: 'Header__c',
                  relationshipName: 'Lines__r',
                  isCascadeDelete: true,
                },
              ],
            },
      );

      const graph = await service.discover(
        createConfig({
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: 'SELECT Id FROM Line__c',
          depth: 'full',
        }),
      );

      expect(graph.edges).toEqual([
        {
          sourceObject: 'Header__c',
          targetObject: 'Line__c',
          relationshipName: 'Lines__r',
          type: 'master-detail',
          required: true,
        },
      ]);
    });

    describe('a lookup no write can set', () => {
      const idField = {
        name: 'Id',
        type: 'id',
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
      };
      /** A person account's lookup at the contact the platform writes with it. */
      const personContactId = {
        name: 'PersonContactId',
        type: 'reference',
        referenceTo: ['Contact'],
        relationshipName: 'PersonContact',
        isMasterDetail: false,
        nillable: true,
        createable: false,
        updateable: false,
      };
      const contactAccountId = {
        name: 'AccountId',
        type: 'reference',
        referenceTo: ['Account'],
        relationshipName: 'Account',
        isMasterDetail: false,
        nillable: true,
        createable: true,
        updateable: true,
      };
      /** An org with person accounts: each object lists the other's lookup among its children. */
      const personAccountOrg = (accountFields: ObjectDescribe['fields']) =>
        vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
          objectName === 'Account'
            ? {
                name: 'Account',
                fields: [idField, ...accountFields],
                childRelationships: [
                  {
                    childSObject: 'Contact',
                    field: 'AccountId',
                    relationshipName: 'Contacts',
                    isCascadeDelete: false,
                  },
                ],
              }
            : {
                name: 'Contact',
                fields: [idField, contactAccountId],
                childRelationships: [
                  {
                    childSObject: 'Account',
                    field: 'PersonContactId',
                    relationshipName: 'PersonContactId',
                    isCascadeDelete: false,
                  },
                ],
              },
        );
      const edgeOf = (
        graph: { edges: Array<{ sourceObject: string; targetObject: string }> },
        parent: string,
        child: string,
      ) => graph.edges.find((e) => e.sourceObject === parent && e.targetObject === child);

      it('marks its edge as one that orders nothing, met from both sides, and keeps it', async () => {
        // Run for real in an org with person accounts, the account's lookup at
        // its contact made the contact a parent of the account, and the run
        // inserted the contacts first. The contact's own lookup at its
        // account still orders the two.
        personAccountOrg([personContactId]);

        const graph = await service.discover(createConfig({ depth: 'full' }));

        expect(edgeOf(graph, 'Contact', 'Account')).toEqual({
          sourceObject: 'Contact',
          targetObject: 'Account',
          relationshipName: 'PersonContact',
          type: 'lookup',
          required: false,
          settable: false,
        });
        expect(edgeOf(graph, 'Account', 'Contact')).toEqual({
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'Contacts',
          type: 'lookup',
        });

        // Rooted at the contact, its list of children comes first and cannot
        // say; the account's own field, met after, does.
        const fromTheContact = await service.discover(
          createConfig({ recordId: '003XXXXXXXXXXXX', depth: 'full' }),
        );
        expect(edgeOf(fromTheContact, 'Contact', 'Account')).toMatchObject({ settable: false });
      });

      it('lets the pair order the write when another field of the child naming the parent can be set', async () => {
        personAccountOrg([
          personContactId,
          {
            name: 'Key_Contact__c',
            type: 'reference',
            referenceTo: ['Contact'],
            relationshipName: 'Key_Contact__r',
            isMasterDetail: false,
            nillable: true,
            createable: true,
            updateable: true,
          },
        ]);

        const graph = await service.discover(createConfig({ depth: 'full' }));

        expect(edgeOf(graph, 'Contact', 'Account')).not.toHaveProperty('settable');
      });

      it('says it of an object reached last, whose lookups are read and not walked', async () => {
        // Rooted at the contact one level deep, the account's own field says
        // no write sets it: the contact's list of its children could not.
        personAccountOrg([personContactId]);

        const graph = await service.discover(
          createConfig({ recordId: '003XXXXXXXXXXXX', depth: 'direct' }),
        );

        expect(edgeOf(graph, 'Contact', 'Account')).toMatchObject({ settable: false });
        expect(edgeOf(graph, 'Contact', 'Account')).not.toHaveProperty('followed');
      });

      it('lets the pair order the write when only the parent’s list of its children names it', async () => {
        // The account's describe failed: nothing says whether its field can be set.
        personAccountOrg([personContactId]);
        const described = vi.mocked(deps.describeObject).getMockImplementation()!;
        vi.mocked(deps.describeObject).mockImplementation(async (orgId, objectName) => {
          if (objectName === 'Account') throw new Error('INSUFFICIENT_ACCESS');
          return described(orgId, objectName);
        });

        const graph = await service.discover(
          createConfig({ recordId: '003XXXXXXXXXXXX', depth: 'direct' }),
        );

        expect(edgeOf(graph, 'Contact', 'Account')).toBeDefined();
        expect(edgeOf(graph, 'Contact', 'Account')).not.toHaveProperty('settable');
      });

      it('never takes it for a lookup the record cannot be written without', async () => {
        // Not nillable, and filled by the platform alone, as a record's
        // creator is: the record never carries it, so its parent is nothing
        // the record waits for.
        vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => ({
          name: objectName,
          fields:
            objectName === 'Line__c'
              ? [
                  idField,
                  {
                    name: 'Stamped_By__c',
                    type: 'reference',
                    referenceTo: ['Header__c'],
                    relationshipName: 'Stamped_By__r',
                    isMasterDetail: false,
                    nillable: false,
                    createable: false,
                    updateable: false,
                  },
                ]
              : [idField],
          childRelationships: [],
        }));

        const graph = await service.discover(
          createConfig({
            inputMode: 'soql',
            recordId: undefined,
            soqlQuery: 'SELECT Id FROM Line__c',
            depth: 'full',
          }),
        );

        expect(graph.edges).toEqual([
          {
            sourceObject: 'Header__c',
            targetObject: 'Line__c',
            relationshipName: 'Stamped_By__r',
            type: 'lookup',
            required: false,
            settable: false,
          },
        ]);
      });
    });

    it('marks the edge of a lookup only an insert sets, met from both sides, and no other', async () => {
      // An email's case: the second pass cannot fill it in, so the write order
      // puts the case first wherever it can. The case's own lookup at the
      // email it came from is one an update sets.
      const idField = {
        name: 'Id',
        type: 'id',
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
      };
      const reference = (name: string, target: string, updateable: boolean) => ({
        name,
        type: 'reference',
        referenceTo: [target],
        relationshipName: name.replace(/Id$/, ''),
        isMasterDetail: false,
        nillable: true,
        createable: true,
        updateable,
      });
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Case'
          ? {
              name: 'Case',
              fields: [idField, reference('SourceId', 'EmailMessage', true)],
              childRelationships: [
                {
                  childSObject: 'EmailMessage',
                  field: 'ParentId',
                  relationshipName: 'EmailMessages',
                  isCascadeDelete: false,
                },
              ],
            }
          : {
              name: 'EmailMessage',
              fields: [idField, reference('ParentId', 'Case', false)],
              childRelationships: [
                {
                  childSObject: 'Case',
                  field: 'SourceId',
                  relationshipName: 'Cases',
                  isCascadeDelete: false,
                },
              ],
            },
      );

      const graph = await service.discover(
        createConfig({ recordId: '500XXXXXXXXXXXX', depth: 'full' }),
      );

      expect(
        graph.edges.find((e) => e.sourceObject === 'Case' && e.targetObject === 'EmailMessage'),
      ).toMatchObject({ insertOnly: true });
      expect(
        graph.edges.find((e) => e.sourceObject === 'EmailMessage' && e.targetObject === 'Case'),
      ).not.toHaveProperty('insertOnly');
    });
  });

  describe('estimates', () => {
    it('should calculate total records across all nodes', async () => {
      vi.mocked(deps.describeObject).mockResolvedValue(makeAccountDescribe());
      vi.mocked(deps.queryCount).mockResolvedValue(100);

      const config = createConfig();
      const graph = await service.discover(config);

      expect(graph.totalRecords).toBe(100);
    });

    it('should estimate size and duration from record counts', async () => {
      vi.mocked(deps.queryCount).mockResolvedValue(1000);

      const config = createConfig();
      const graph = await service.discover(config);

      expect(graph.estimatedSizeMB).toBeCloseTo(1.0);
      expect(graph.estimatedDurationSeconds).toBeCloseTo(10.0);
    });
  });

  describe('skipEmpty', () => {
    it('should mark nodes with zero records as excluded when skipEmpty is true', async () => {
      vi.mocked(deps.queryCount).mockResolvedValue(0);

      // From a query: the record a clone from a record starts from stays in it.
      const config = createConfig({
        skipEmpty: true,
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Account',
      });
      const graph = await service.discover(config);

      expect(graph.nodes[0].included).toBe(false);
    });

    it('should include nodes with zero records when skipEmpty is false', async () => {
      vi.mocked(deps.queryCount).mockResolvedValue(0);

      const config = createConfig({ skipEmpty: false });
      const graph = await service.discover(config);

      expect(graph.nodes[0].included).toBe(true);
    });
  });

  describe('error handling', () => {
    it('should throw for unsupported input mode without recordId or soqlQuery', async () => {
      const config = createConfig({ inputMode: 'template', recordId: undefined });
      await expect(service.discover(config)).rejects.toThrow('Cannot resolve root object');
    });

    it('should emit an error node when describeObject rejects', async () => {
      vi.mocked(deps.describeObject).mockRejectedValue(new Error('INSUFFICIENT_ACCESS'));

      const config = createConfig();
      const graph = await service.discover(config);

      expect(graph.nodes).toHaveLength(1);
      const node = graph.nodes[0];
      expect(node.objectApiName).toBe('Account');
      expect(node.status).toBe('error');
      expect(node.included).toBe(false);
      expect(node.fieldCount).toBe(0);
      expect(node.recordCount).toBe(0);
      expect(node.errors[0]).toContain('INSUFFICIENT_ACCESS');
    });

    it('should keep discovering siblings when one describe rejects', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
            {
              childSObject: 'Opportunity',
              field: 'AccountId',
              relationshipName: 'Opportunities',
              isCascadeDelete: false,
            },
          ]);
        }
        if (objectName === 'Contact') {
          throw new Error('Describe timed out');
        }
        return { name: objectName, fields: [], childRelationships: [] };
      });

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config);

      const byName = new Map(graph.nodes.map((n) => [n.objectApiName, n]));
      expect([...byName.keys()]).toEqual(['Account', 'Contact', 'Opportunity']);
      expect(byName.get('Contact')?.status).toBe('error');
      expect(byName.get('Contact')?.errors[0]).toContain('Describe timed out');
      expect(byName.get('Opportunity')?.status).toBe('idle');
    });

    it('should report the node in error when the org refuses the record count', async () => {
      vi.mocked(deps.describeObject).mockResolvedValue(makeAccountDescribe());
      vi.mocked(deps.queryCount).mockRejectedValue(
        Object.assign(new Error('non-queryable entity'), {
          errorCode: 'INVALID_TYPE_FOR_OPERATION',
          name: 'INVALID_TYPE_FOR_OPERATION',
        }),
      );

      const config = createConfig();
      const graph = await service.discover(config);

      const node = graph.nodes[0];
      expect(node.status).toBe('error');
      expect(node.included).toBe(false);
      expect(node.recordCount).toBe(0);
      expect(node.fieldCount).toBe(2);
      expect(node.errors).toEqual([
        'Record count unavailable: INVALID_TYPE_FOR_OPERATION: non-queryable entity',
      ]);
      expect(graph.totalRecords).toBe(0);
      expect(graph.estimatedSizeMB).toBe(0);
    });

    it('should still walk relations when only the record count fails', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
          ]);
        }
        return makeContactDescribe();
      });
      vi.mocked(deps.queryCount).mockRejectedValue(new Error('QUERY_TIMEOUT'));

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config);

      expect(graph.nodes.map((n) => n.objectApiName)).toEqual(['Account', 'Contact']);
      expect(graph.edges.length).toBeGreaterThan(0);
    });

    // ScopeResolver (and every other consumer that has to explain
    // a missing object) reads the node to tell an object that is genuinely
    // empty from one whose size could not be established. Both carry
    // `recordCount === 0`, so the count alone cannot carry the difference —
    // this locks what can: the unmeasured one stays in, its count unknown.
    it('should keep an unmeasurable object distinguishable from a genuinely empty one', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
          ]);
        }
        return makeContactDescribe();
      });
      vi.mocked(deps.queryCount).mockImplementation(async (_orgId, soql) => {
        if (soql.includes('FROM Contact')) {
          throw new Error('QUERY_TIMEOUT');
        }
        return 0;
      });

      const config = createConfig({
        depth: 'direct',
        skipEmpty: true,
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Account',
      });
      const graph = await service.discover(config);

      const byName = new Map(graph.nodes.map((n) => [n.objectApiName, n]));
      const empty = byName.get('Account');
      const unmeasured = byName.get('Contact');

      expect(empty?.included).toBe(false);
      expect(unmeasured?.included).toBe(true);
      expect(empty?.recordCount).toBe(0);
      expect(unmeasured?.recordCount).toBe(0);

      expect(empty?.recordCountUnknown).toBeUndefined();
      expect(unmeasured?.recordCountUnknown).toBe(true);
      expect(empty?.errors).toEqual([]);
      expect(unmeasured?.errors).toEqual([]);
    });

    describe('a count the org did not answer, or refused', () => {
      /** Account lists its contacts, a contact its cases: what a walk goes on to from the contacts. */
      const describeChain = async (_orgId: string, objectName: string): Promise<ObjectDescribe> => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
          ]);
        }
        if (objectName === 'Contact') {
          return {
            ...makeContactDescribe(),
            childRelationships: [
              {
                childSObject: 'Case',
                field: 'ContactId',
                relationshipName: 'Cases',
                isCascadeDelete: false,
              },
            ],
          };
        }
        return { name: objectName, fields: [], childRelationships: [] };
      };

      it('keeps in the run a table whose count got no answer in time, its count unknown, and walks on from it', async () => {
        // The panel gives a count 15 s. A table of a large org past it was left
        // out of a record's clone, every row under the record with it, and
        // discovery again met the same wait.
        vi.mocked(deps.describeObject).mockImplementation(describeChain);
        vi.mocked(deps.queryCount).mockImplementation(async (_orgId, soql) => {
          if (soql.includes('FROM Contact')) throw new TimeoutError('queryCount', 15_000);
          return 3;
        });

        const graph = await service.discover(createConfig({ depth: 'full', skipEmpty: true }));

        const contact = graph.nodes.find((n) => n.objectApiName === 'Contact');
        expect(contact).toMatchObject({
          included: true,
          status: 'idle',
          recordCount: 0,
          recordCountUnknown: true,
          errors: [],
        });
        expect(graph.nodes.map((n) => n.objectApiName)).toContain('Case');
      });

      it('keeps one the org answered with no answer of its own, a query timeout', async () => {
        vi.mocked(deps.describeObject).mockImplementation(describeChain);
        vi.mocked(deps.queryCount).mockImplementation(async (_orgId, soql) => {
          if (soql.includes('FROM Contact')) {
            throw Object.assign(new Error('Your query request was running for too long.'), {
              errorCode: 'QUERY_TIMEOUT',
              name: 'QUERY_TIMEOUT',
            });
          }
          return 3;
        });

        const graph = await service.discover(createConfig({ depth: 'direct' }));

        expect(graph.nodes.find((n) => n.objectApiName === 'Contact')).toMatchObject({
          included: true,
          recordCountUnknown: true,
        });
      });

      it('leaves out a table whose count the org refused, in its own words', async () => {
        vi.mocked(deps.describeObject).mockImplementation(describeChain);
        vi.mocked(deps.queryCount).mockImplementation(async (_orgId, soql) => {
          if (soql.includes('FROM Contact')) {
            throw Object.assign(new Error('entity type Contact does not support query'), {
              errorCode: 'INVALID_TYPE_FOR_OPERATION',
              name: 'INVALID_TYPE_FOR_OPERATION',
            });
          }
          return 3;
        });

        const graph = await service.discover(createConfig({ depth: 'direct' }));

        const contact = graph.nodes.find((n) => n.objectApiName === 'Contact');
        expect(contact).toMatchObject({ included: false, status: 'error' });
        expect(contact?.recordCountUnknown).toBeUndefined();
        expect(contact?.errors).toEqual([
          'Record count unavailable: INVALID_TYPE_FOR_OPERATION: entity type Contact does not support query',
        ]);
      });
    });

    describe('the root of a clone from a record', () => {
      it('is counted by its id, never as its whole table', async () => {
        // A count of every account of a large org ran past the panel's wait
        // each time, and the run then refused the record for a root it could
        // not measure, asking for discovery again.
        const graph = await service.discover(
          createConfig({ recordId: '001000000000001AAA', depth: 'direct' }),
        );

        expect(deps.queryCount).toHaveBeenCalledWith(
          'src-org',
          "SELECT COUNT() FROM Account WHERE Id = '001000000000001AAA'",
          undefined,
        );
        expect(deps.queryCount).not.toHaveBeenCalledWith(
          'src-org',
          'SELECT COUNT() FROM Account',
          undefined,
        );
        expect(graph.nodes[0]).toMatchObject({ objectApiName: 'Account', included: true });
      });

      it('is counted under its filter too, and stays in the run when it is the only row', async () => {
        vi.mocked(deps.queryCount).mockResolvedValue(0);

        const graph = await service.discover(
          createConfig({
            recordId: '001000000000001AAA',
            skipEmpty: true,
            objectSoqlFilters: { Account: "Industry = 'X'" },
          }),
        );

        expect(deps.queryCount).toHaveBeenCalledWith(
          'src-org',
          "SELECT COUNT() FROM Account WHERE Id = '001000000000001AAA' AND (Industry = 'X')",
          undefined,
        );
        // A root left out is a run refused: what it reads of the record says
        // whether there is one, as it did when the whole table was counted.
        expect(graph.nodes[0]).toMatchObject({ objectApiName: 'Account', included: true });
      });

      describe('the source does not hold', () => {
        const gone = createConfig({ recordId: '001000000000001AAA', depth: 'full' });

        beforeEach(() => {
          const contacts = {
            childSObject: 'Contact',
            field: 'AccountId',
            relationshipName: 'Contacts',
            isCascadeDelete: false,
          };
          vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
            objectName === 'Account' ? makeAccountDescribe([contacts]) : makeContactDescribe(),
          );
          vi.mocked(deps.queryCount).mockImplementation(async (_orgId, soql) =>
            soql.includes("Id = '001000000000001AAA'") ? 0 : 3,
          );
        });

        it('is walked from all the same: other roots, or a run taken up, go by its graph', async () => {
          const graph = await service.discover(gone);

          expect(graph.nodes.map((n) => [n.objectApiName, n.recordCount])).toEqual([
            ['Account', 0],
            ['Contact', 3],
          ]);
        });

        it('is walked from no further for a caller that takes no graph without it', async () => {
          // Every table around it was described and counted, 85 requests on a
          // small org, for a clone with nothing to read.
          const graph = await service.discover(gone, { stopWithoutRecord: true });

          expect(graph.nodes.map((n) => [n.objectApiName, n.recordCount])).toEqual([
            ['Account', 0],
          ]);
          expect(deps.queryCount).toHaveBeenCalledTimes(1);
        });
      });
    });

    it('should emit progress for nodes that failed to describe', async () => {
      vi.mocked(deps.describeObject).mockRejectedValue(new Error('boom'));

      const onProgress = vi.fn();
      const config = createConfig();
      await service.discover(config, { onProgress });

      expect(onProgress).toHaveBeenCalledWith({
        phase: 'object',
        objectApiName: 'Account',
        discoveredCount: 1,
        queueRemaining: 0,
      });
    });
  });

  describe('guardrails', () => {
    it('should visit each object once when two objects reference each other', async () => {
      // Account.PrimaryContact__c -> Contact and Contact.AccountId -> Account:
      // each is both parent and child of the other.
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return {
            ...makeAccountDescribe([
              {
                childSObject: 'Contact',
                field: 'AccountId',
                relationshipName: 'Contacts',
                isCascadeDelete: false,
              },
            ]),
            fields: [
              ...makeAccountDescribe().fields,
              {
                name: 'PrimaryContact__c',
                type: 'reference',
                referenceTo: ['Contact'],
                relationshipName: 'PrimaryContact__r',
                isMasterDetail: false,
              },
            ],
          };
        }
        return {
          ...makeContactDescribe(),
          childRelationships: [
            {
              childSObject: 'Account',
              field: 'PrimaryContact__c',
              relationshipName: 'PrimaryAccounts__r',
              isCascadeDelete: false,
            },
          ],
        };
      });

      const graph = await service.discover(createConfig({ depth: 'full' }));

      expect(graph.nodes.map((n) => n.objectApiName).sort()).toEqual(['Account', 'Contact']);
      expect(deps.describeObject).toHaveBeenCalledTimes(2);
      const edgeKeys = graph.edges.map((e) => `${e.sourceObject}->${e.targetObject}`).sort();
      expect(edgeKeys).toEqual(['Account->Contact', 'Contact->Account']);
    });

    it('should leave Vlocity package objects out of the graph', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
            {
              childSObject: 'vlocity_ins__Party__c',
              field: 'vlocity_ins__AccountId__c',
              relationshipName: 'vlocity_ins__Parties__r',
              isCascadeDelete: false,
            },
          ]);
        }
        return makeContactDescribe();
      });

      const graph = await service.discover(createConfig({ depth: 'direct' }));

      const objectNames = graph.nodes.map((n) => n.objectApiName);
      expect(objectNames).toContain('Contact');
      expect(objectNames).not.toContain('vlocity_ins__Party__c');
      expect(graph.edges.some((e) => e.targetObject.startsWith('vlocity_'))).toBe(false);
    });

    it('should exclude system suffix objects from traversal', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
            {
              childSObject: 'AccountHistory',
              field: 'AccountId',
              relationshipName: 'Histories',
              isCascadeDelete: false,
            },
            {
              childSObject: 'AccountFeed',
              field: 'ParentId',
              relationshipName: 'Feeds',
              isCascadeDelete: false,
            },
            {
              childSObject: 'AccountShare',
              field: 'AccountId',
              relationshipName: 'Shares',
              isCascadeDelete: false,
            },
          ]);
        }
        return makeContactDescribe();
      });

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config);

      const objectNames = graph.nodes.map((n) => n.objectApiName);
      expect(objectNames).toContain('Account');
      expect(objectNames).toContain('Contact');
      expect(objectNames).not.toContain('AccountHistory');
      expect(objectNames).not.toContain('AccountFeed');
      expect(objectNames).not.toContain('AccountShare');
    });

    it('should exclude hub objects like User and RecordType from traversal', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return {
            name: 'Account',
            fields: [
              {
                name: 'Id',
                type: 'id',
                referenceTo: [],
                relationshipName: null,
                isMasterDetail: false,
              },
              {
                name: 'OwnerId',
                type: 'reference',
                referenceTo: ['User'],
                relationshipName: 'Owner',
                isMasterDetail: false,
              },
              {
                name: 'RecordTypeId',
                type: 'reference',
                referenceTo: ['RecordType'],
                relationshipName: 'RecordType',
                isMasterDetail: false,
              },
            ],
            childRelationships: [],
          };
        }
        return { name: objectName, fields: [], childRelationships: [] };
      });

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config);

      const objectNames = graph.nodes.map((n) => n.objectApiName);
      expect(objectNames).toContain('Account');
      expect(objectNames).not.toContain('User');
      expect(objectNames).not.toContain('RecordType');
    });

    it('should NOT create edges to excluded objects (prevents Tarjan SCC pollution)', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return {
            name: 'Account',
            fields: [
              {
                name: 'Id',
                type: 'id',
                referenceTo: [],
                relationshipName: null,
                isMasterDetail: false,
              },
              {
                name: 'OwnerId',
                type: 'reference',
                referenceTo: ['User'],
                relationshipName: 'Owner',
                isMasterDetail: false,
              },
            ],
            childRelationships: [],
          };
        }
        return { name: objectName, fields: [], childRelationships: [] };
      });

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config);

      const userEdge = graph.edges.find(
        (e) => e.sourceObject === 'User' || e.targetObject === 'User',
      );
      expect(userEdge).toBeUndefined();
      expect(graph.nodes.find((n) => n.objectApiName === 'User')).toBeUndefined();
    });

    it("leaves out of an opportunity's graph the delete logs the platform alone writes, whatever they hold", async () => {
      // A split deleted from the source opportunity left four delete logs on
      // it. Reached, they were a node the target refuses inserts on, and the
      // clone ended partial on "Object is not createable on target org".
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Opportunity'
          ? {
              name: 'Opportunity',
              fields: [
                {
                  name: 'Id',
                  type: 'id',
                  referenceTo: [],
                  relationshipName: null,
                  isMasterDetail: false,
                },
              ],
              childRelationships: [
                {
                  childSObject: 'OpportunityRelatedDeleteLog',
                  field: 'OpportunityId',
                  relationshipName: 'OpportunityRelatedDeleteLogs',
                  isCascadeDelete: true,
                },
                {
                  childSObject: 'OpportunityContactRole',
                  field: 'OpportunityId',
                  relationshipName: 'OpportunityContactRoles',
                  isCascadeDelete: true,
                },
              ],
            }
          : { name: objectName, fields: [], childRelationships: [] },
      );
      vi.mocked(deps.queryCount).mockImplementation(async (_orgId, soql) =>
        soql.includes('FROM OpportunityRelatedDeleteLog') ? 4 : 1,
      );

      const graph = await service.discover(
        createConfig({ recordId: '006XXXXXXXXXXXX', depth: 'direct' }),
      );

      expect(graph.nodes.map((n) => n.objectApiName).sort()).toEqual([
        'Opportunity',
        'OpportunityContactRole',
      ]);
      expect(graph.edges.some((e) => e.targetObject === 'OpportunityRelatedDeleteLog')).toBe(false);
    });

    it("leaves out of a case's graph the calendars, entitlement processes and approvals no user creates, whatever they hold", async () => {
      // A deep clone reached a calendar and an entitlement process, both of
      // them holding rows, and its dry run said each BLOCKING: no user can
      // be granted Create on them.
      const lookup = (name: string, target: string) => ({
        name,
        type: 'reference',
        referenceTo: [target],
        relationshipName: name.replace(/Id$/, ''),
        isMasterDetail: false,
      });
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Case'
          ? {
              name: 'Case',
              fields: [
                {
                  name: 'Id',
                  type: 'id',
                  referenceTo: [],
                  relationshipName: null,
                  isMasterDetail: false,
                },
                lookup('EntitlementId', 'Entitlement'),
                lookup('SlaProcessId', 'SlaProcess'),
                lookup('CalendarId', 'Calendar'),
              ],
              childRelationships: [
                {
                  childSObject: 'ApprovalSubmission',
                  field: 'RelatedRecordId',
                  relationshipName: 'ApprovalSubmissions',
                  isCascadeDelete: true,
                },
                {
                  childSObject: 'AIRecordInsight',
                  field: 'TargetId',
                  relationshipName: 'RecordInsights',
                  isCascadeDelete: true,
                },
              ],
            }
          : { name: objectName, fields: [], childRelationships: [] },
      );
      vi.mocked(deps.queryCount).mockResolvedValue(3);

      const graph = await service.discover(
        createConfig({ recordId: '500XXXXXXXXXXXX', depth: 'direct' }),
      );

      expect(graph.nodes.map((n) => n.objectApiName).sort()).toEqual(['Case', 'Entitlement']);
      expect(graph.edges.map((e) => [e.sourceObject, e.targetObject])).toEqual([
        ['Entitlement', 'Case'],
      ]);
    });

    it("leaves out of a graph the reports, dashboards, apps, tabs, delete events and content setup a feed item's parent may name, whatever they hold", async () => {
      // The clone of an opportunity reached its feed item, and through the
      // item's parent the source's six reports; a deep clone of an account
      // reached apps, tabs, delete events and content spaces the same way.
      // The target's administrator may create none of them, the dry run said
      // each BLOCKING, and asked to tick Create on a report.
      const setup = [
        'AppDefinition',
        'BackgroundOperation',
        'ContentTaxonomyTermRelationshipType',
        'Dashboard',
        'DashboardComponent',
        'DeleteEvent',
        'ManagedContentChannel',
        'ManagedContentSpace',
        'ManagedContentVariant',
        'Report',
        'ServiceSetupProvisioning',
        'TabDefinition',
      ];
      const idField = {
        name: 'Id',
        type: 'id',
        referenceTo: [],
        relationshipName: null,
        isMasterDetail: false,
      };
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Opportunity') {
          return {
            name: 'Opportunity',
            fields: [idField],
            childRelationships: [
              {
                childSObject: 'FeedItem',
                field: 'ParentId',
                relationshipName: 'Feeds',
                isCascadeDelete: true,
              },
            ],
          };
        }
        if (objectName === 'FeedItem') {
          return {
            name: 'FeedItem',
            fields: [
              idField,
              {
                name: 'ParentId',
                type: 'reference',
                referenceTo: ['Opportunity', ...setup],
                relationshipName: 'Parent',
                isMasterDetail: false,
              },
            ],
            childRelationships: [],
          };
        }
        return { name: objectName, fields: [idField], childRelationships: [] };
      });
      vi.mocked(deps.queryCount).mockResolvedValue(6);

      const graph = await service.discover(
        createConfig({ recordId: '006XXXXXXXXXXXX', depth: 'custom', customDepth: 2 }),
      );

      expect(graph.nodes.map((n) => n.objectApiName).sort()).toEqual(['FeedItem', 'Opportunity']);
      for (const name of setup) {
        expect(
          graph.edges.some((e) => e.sourceObject === name || e.targetObject === name),
          name,
        ).toBe(false);
      }
    });

    it('leaves the files of a record and their links out of the graph', async () => {
      // Walked into as records, a file's body was read as its address and an
      // insert would have written that address: a run that copies files does
      // so in a stage of its own.
      const files = ['ContentVersion', 'Attachment', 'ContentDocumentLink', 'Document'];
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Account'
          ? makeAccountDescribe([
              ...files.map((childSObject) => ({
                childSObject,
                field: 'ParentId',
                relationshipName: `${childSObject}s`,
                isCascadeDelete: false,
              })),
              {
                childSObject: 'Contact',
                field: 'AccountId',
                relationshipName: 'Contacts',
                isCascadeDelete: false,
              },
            ])
          : { name: objectName, fields: [], childRelationships: [] },
      );

      const graph = await service.discover(createConfig({ depth: 'direct' }));

      expect(graph.nodes.map((n) => n.objectApiName).sort()).toEqual(['Account', 'Contact']);
      expect(graph.edges.some((e) => files.includes(e.targetObject))).toBe(false);
    });

    it('should stop discovering when max nodes cap is reached', async () => {
      // Create a wide graph: each object has 10 children so depth limit isn't the bottleneck
      let objCounter = 0;
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        const children = [];
        for (let i = 0; i < 10; i++) {
          objCounter++;
          children.push({
            childSObject: `Obj${objCounter}`,
            field: 'ParentId',
            relationshipName: `Children${i}`,
            isCascadeDelete: false,
          });
        }
        return {
          name: objectName,
          fields: [
            {
              name: 'Id',
              type: 'id',
              referenceTo: [],
              relationshipName: null,
              isMasterDetail: false,
            },
          ],
          childRelationships: children,
        };
      });

      const config = createConfig({ depth: 'full' });
      const graph = await service.discover(config);

      // DEFAULT_MAX_NODES is 50 — the cap should be the actual limiter, not depth
      expect(graph.nodes.length).toBe(50);
    });

    it('reaches a required parent that optional children would have crowded out', async () => {
      // The shape that failed against a live org: the root carries more
      // children than the cap holds, and the object the write actually needs
      // sits behind a required lookup on one of them.
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          const children = [
            {
              childSObject: 'LineItem',
              field: 'AccountId',
              relationshipName: 'LineItems',
              isCascadeDelete: false,
            },
          ];
          for (let i = 0; i < 60; i++) {
            children.push({
              childSObject: `Filler${i}`,
              field: 'AccountId',
              relationshipName: `Fillers${i}`,
              isCascadeDelete: false,
            });
          }
          return { name: objectName, fields: [], childRelationships: children };
        }
        if (objectName === 'LineItem') {
          return {
            name: objectName,
            fields: [
              {
                name: 'EntryId',
                type: 'reference',
                referenceTo: ['Entry'],
                relationshipName: 'Entry',
                isMasterDetail: false,
                nillable: false,
              },
            ],
            childRelationships: [],
          };
        }
        return { name: objectName, fields: [], childRelationships: [] };
      });

      const graph = await service.discover(createConfig({ depth: 'full' }));
      const names = graph.nodes.map((n) => n.objectApiName);

      expect(names).toContain('LineItem');
      // By the time LineItem is described the sixty fillers have taken the
      // cap. Its required parent is admitted past them anyway, because a
      // line item without one cannot be written at all.
      expect(names).toContain('Entry');
    });

    it('does not let required parents lift the budget without bound', async () => {
      // Two hundred required lookups on the root alone. Each one may raise
      // the budget by one; the ceiling is what stops the graph anyway.
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          const fields = [];
          for (let i = 0; i < 200; i++) {
            fields.push({
              name: `Required${i}Id`,
              type: 'reference',
              referenceTo: [`Required${i}`],
              relationshipName: `Required${i}`,
              isMasterDetail: false,
              nillable: false,
            });
          }
          return { name: objectName, fields, childRelationships: [] };
        }
        return { name: objectName, fields: [], childRelationships: [] };
      });

      const graph = await service.discover(createConfig({ depth: 'full' }));

      // maxNodes 50, ceiling factor 2: the budget rises to 100 and no further.
      expect(graph.nodes.length).toBeLessThanOrEqual(100);
      expect(graph.nodes.length).toBeGreaterThan(50);
      // And the user is told the graph is incomplete.
      expect(graph.truncated).toBe(true);
    });
  });

  describe('abort signal', () => {
    it('should stop discovery when signal is aborted', async () => {
      const controller = new AbortController();
      let describeCallCount = 0;

      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        describeCallCount++;
        return {
          name: objectName,
          fields: [
            {
              name: 'Id',
              type: 'id',
              referenceTo: [],
              relationshipName: null,
              isMasterDetail: false,
            },
          ],
          childRelationships: [
            {
              childSObject: `Child${describeCallCount}`,
              field: 'ParentId',
              relationshipName: 'Children',
              isCascadeDelete: false,
            },
          ],
        };
      });

      const config = createConfig({ depth: 'full' });
      // Cancel once the root is in the graph: the walk must not open another wave.
      const graph = await service.discover(config, {
        signal: controller.signal,
        onProgress: (event) => {
          if (event.phase === 'object') controller.abort();
        },
      });

      expect(graph.nodes.length).toBe(1);
      expect(describeCallCount).toBe(1);
    });

    it('settles with the partial graph when a describe never answers', async () => {
      const controller = new AbortController();

      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Opportunity') {
          // Cancel while this call hangs. Before, the wave waited on it forever.
          setTimeout(() => controller.abort(), 0);
          return new Promise<ObjectDescribe>(() => {});
        }
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
            {
              childSObject: 'Opportunity',
              field: 'AccountId',
              relationshipName: 'Opportunities',
              isCascadeDelete: false,
            },
          ]);
        }
        return {
          name: objectName,
          fields: [
            {
              name: 'Id',
              type: 'id',
              referenceTo: [],
              relationshipName: null,
              isMasterDetail: false,
            },
          ],
          childRelationships: [],
        };
      });

      const config = createConfig({ depth: 'direct' });
      const graph = await service.discover(config, { signal: controller.signal });

      // Account and Contact answered; Opportunity was still pending at cancel.
      expect(graph.nodes.map((n) => n.objectApiName)).toEqual(['Account', 'Contact']);
      expect(graph.totalRecords).toBe(20);
    });

    it('settles with the partial graph when a count never answers', async () => {
      const controller = new AbortController();
      vi.mocked(deps.queryCount).mockImplementation(() => {
        setTimeout(() => controller.abort(), 0);
        return new Promise<number>(() => {});
      });

      const graph = await service.discover(createConfig(), { signal: controller.signal });

      // The root's count was pending: an object with no count is not added as
      // if it had one, and nothing is left waiting.
      expect(graph.nodes).toEqual([]);
    });

    it('settles with an empty graph when the root lookup never answers', async () => {
      const controller = new AbortController();
      vi.mocked(deps.describeGlobal).mockImplementation(() => {
        setTimeout(() => controller.abort(), 0);
        return new Promise(() => {});
      });

      const graph = await service.discover(createConfig(), { signal: controller.signal });

      expect(graph.nodes).toEqual([]);
      expect(deps.describeObject).not.toHaveBeenCalled();
    });

    it('hands the signal to every org call', async () => {
      const controller = new AbortController();

      await service.discover(createConfig(), { signal: controller.signal });

      expect(deps.describeGlobal).toHaveBeenCalledWith('src-org', controller.signal);
      expect(deps.describeObject).toHaveBeenCalledWith('src-org', 'Account', controller.signal);
      expect(deps.queryCount).toHaveBeenCalledWith(
        'src-org',
        "SELECT COUNT() FROM Account WHERE Id = '001XXXXXXXXXXXX'",
        controller.signal,
      );
    });

    it('makes no org call once the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();

      const graph = await service.discover(createConfig(), { signal: controller.signal });

      expect(graph.nodes).toEqual([]);
      expect(deps.describeGlobal).not.toHaveBeenCalled();
      expect(deps.describeObject).not.toHaveBeenCalled();
    });
  });

  describe('progress callback', () => {
    it('should call onProgress for each discovered node', async () => {
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return makeAccountDescribe([
            {
              childSObject: 'Contact',
              field: 'AccountId',
              relationshipName: 'Contacts',
              isCascadeDelete: false,
            },
          ]);
        }
        return makeContactDescribe();
      });

      const onProgress = vi.fn();
      const config = createConfig({ depth: 'direct' });
      await service.discover(config, { onProgress });

      // 1 "resolving root" event + 1 per discovered node
      expect(onProgress).toHaveBeenCalledTimes(3);
      expect(onProgress).toHaveBeenNthCalledWith(1, {
        phase: 'resolving-root',
        discoveredCount: 0,
        queueRemaining: 1,
      });
      expect(onProgress).toHaveBeenCalledWith({
        phase: 'object',
        objectApiName: 'Account',
        discoveredCount: 1,
        queueRemaining: 1,
      });
      expect(onProgress).toHaveBeenCalledWith({
        phase: 'object',
        objectApiName: 'Contact',
        discoveredCount: 2,
        queueRemaining: 0,
      });
      // No object is named after a placeholder any more: the phase says what the
      // event is, and only an object event carries an object name.
      for (const [event] of onProgress.mock.calls) {
        expect(String((event as { objectApiName?: string }).objectApiName)).not.toMatch(/^__/);
      }
    });

    it('should work without onProgress callback', async () => {
      const config = createConfig();
      const graph = await service.discover(config, {});
      expect(graph.nodes).toHaveLength(1);
    });
  });

  describe('maxNodes override', () => {
    it('should respect custom maxNodes option', async () => {
      let objCounter = 0;
      vi.mocked(deps.describeObject).mockImplementation(async (_orgId, objectName) => {
        const children = [];
        for (let i = 0; i < 5; i++) {
          objCounter++;
          children.push({
            childSObject: `Obj${objCounter}`,
            field: 'ParentId',
            relationshipName: `Children${i}`,
            isCascadeDelete: false,
          });
        }
        return {
          name: objectName,
          fields: [
            {
              name: 'Id',
              type: 'id',
              referenceTo: [],
              relationshipName: null,
              isMasterDetail: false,
            },
          ],
          childRelationships: children,
        };
      });

      const config = createConfig({ depth: 'full' });
      const graph = await service.discover(config, { maxNodes: 10 });

      expect(graph.nodes.length).toBe(10);
    });
  });

  describe('empty tables and the cap', () => {
    /** An object with the given children, and no lookup of its own. */
    const describing =
      (childrenOf: Record<string, string[]>) =>
      async (_orgId: string, objectName: string): Promise<ObjectDescribe> => ({
        name: objectName,
        fields: [
          {
            name: 'Id',
            type: 'id',
            referenceTo: [],
            relationshipName: null,
            isMasterDetail: false,
          },
        ],
        childRelationships: (childrenOf[objectName] ?? []).map((child, i) => ({
          childSObject: child,
          field: 'ParentId__c',
          relationshipName: `Children${i}`,
          isCascadeDelete: false,
        })),
      });
    /** The rows of each object, by the FROM of its count. */
    const counting =
      (rows: Record<string, number>) =>
      async (_orgId: string, soql: string): Promise<number> =>
        rows[/FROM (\w+)/.exec(soql)![1]] ?? 0;
    const empties = Array.from({ length: 8 }, (_, i) => `Empty${i}`);

    it('reaches a child holding rows past empty ones that would have filled the cap', async () => {
      // Live: a root's empty standard children filled the cap of fifty, and
      // the custom child holding forty rows under the record was cut.
      vi.mocked(deps.describeObject).mockImplementation(
        describing({ Account: [...empties, 'Item__c'] }),
      );
      vi.mocked(deps.queryCount).mockImplementation(counting({ Account: 1, Item__c: 40 }));

      const graph = await service.discover(createConfig({ skipEmpty: true }), { maxNodes: 3 });

      expect(graph.nodes.map((n) => n.objectApiName)).toContain('Item__c');
      expect(graph.nodes.find((n) => n.objectApiName === 'Item__c')?.included).toBe(true);
      expect(graph.truncated).toBe(false);
    });

    it('walks nothing on from an empty table', async () => {
      vi.mocked(deps.describeObject).mockImplementation(
        describing({ Account: ['Empty0'], Empty0: ['Grandchild__c'] }),
      );
      vi.mocked(deps.queryCount).mockImplementation(counting({ Account: 1, Grandchild__c: 5 }));

      const graph = await service.discover(createConfig({ depth: 'full' }));

      expect(graph.nodes.map((n) => n.objectApiName)).toEqual(['Account', 'Empty0']);
      const described = vi.mocked(deps.describeObject).mock.calls.map(([, name]) => name);
      expect(described).not.toContain('Grandchild__c');
    });

    it('describes four objects per place at most, and says the graph stopped short', async () => {
      const many = Array.from({ length: 30 }, (_, i) => `Empty${i}`);
      vi.mocked(deps.describeObject).mockImplementation(describing({ Account: many }));
      vi.mocked(deps.queryCount).mockImplementation(counting({ Account: 1 }));

      const graph = await service.discover(createConfig(), { maxNodes: 2 });

      expect(graph.nodes).toHaveLength(8);
      expect(graph.truncated).toBe(true);
      // The limit it met is this one, not the cap: one object holds rows.
      expect(graph.examined).toBe(8);
    });

    it('says the cap of a graph that meets it with the last object it may examine', async () => {
      const children = [...empties.slice(0, 6), 'Item0__c', 'Item1__c'];
      vi.mocked(deps.describeObject).mockImplementation(describing({ Account: children }));
      vi.mocked(deps.queryCount).mockImplementation(
        counting({ Account: 1, Item0__c: 5, Item1__c: 5 }),
      );

      const graph = await service.discover(createConfig(), { maxNodes: 2 });

      // Eight looked at, four per place, two of them holding rows: both limits at once.
      expect(graph.nodes).toHaveLength(8);
      expect(graph.truncated).toBe(true);
      expect(graph).not.toHaveProperty('examined');
    });

    it('names no other limit when the cap is the one it met, empty tables beside it', async () => {
      const full = Array.from({ length: 6 }, (_, i) => `Item${i}__c`);
      vi.mocked(deps.describeObject).mockImplementation(
        describing({ Account: ['Empty0', ...full] }),
      );
      vi.mocked(deps.queryCount).mockImplementation(
        counting({ Account: 1, ...Object.fromEntries(full.map((name) => [name, 5])) }),
      );

      const graph = await service.discover(createConfig(), { maxNodes: 3 });

      expect(graph.truncated).toBe(true);
      expect(graph).not.toHaveProperty('examined');
    });
  });
});
