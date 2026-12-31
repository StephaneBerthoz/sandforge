import { describe, it, expect, vi } from 'vitest';
import type { SyncConfig } from '@sandforge/shared';
import { channelMembersOf, publishingObjects } from './publishingObjects';

/** What a sandbox answered, with no object selected in Setup. */
const MEMBER_ROWS = [
  { EventChannel: 'ActivityEngagementVirtualChannel', SelectedEntity: 'TaskChangeEvent' },
  { EventChannel: 'ActivityEngagementVirtualChannel', SelectedEntity: 'LeadChangeEvent' },
  { EventChannel: 'ActivityEngagementVirtualChannel', SelectedEntity: 'ContactChangeEvent' },
  { EventChannel: 'ChangeEvents', SelectedEntity: 'LeadChangeEvent' },
  { EventChannel: 'ChangeEvents', SelectedEntity: 'Invoice__ChangeEvent' },
  { EventChannel: 'ChangeEvents', SelectedEntity: 'NotAnEvent__e' },
];

function savedConfig(overrides: Partial<SyncConfig>): SyncConfig {
  return {
    id: 'cfg-1',
    name: 'Pair',
    description: '',
    sourceOrgId: 'org-source',
    targetOrgId: 'org-target',
    direction: 'source_to_target',
    mode: 'full',
    objects: [],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  } as SyncConfig;
}

describe('channelMembersOf', () => {
  it('lists each object the org publishes once, with the channel it is on', () => {
    expect(channelMembersOf(MEMBER_ROWS)).toEqual([
      { objectApiName: 'Contact', channel: 'ActivityEngagementVirtualChannel' },
      { objectApiName: 'Invoice__c', channel: 'ChangeEvents' },
      { objectApiName: 'Lead', channel: 'ActivityEngagementVirtualChannel' },
      { objectApiName: 'Task', channel: 'ActivityEngagementVirtualChannel' },
    ]);
  });

  it('lists nothing for an org whose selection is empty', () => {
    expect(channelMembersOf([])).toEqual([]);
  });
});

describe('publishingObjects', () => {
  it('offers the external ids of the target and the saved configurations of the pair', async () => {
    const objects = await publishingObjects(
      [
        { objectApiName: 'Lead', channel: 'ChangeEvents' },
        { objectApiName: 'Invoice__c', channel: 'ChangeEvents' },
      ],
      {
        describe: async (objectApiName) => {
          if (objectApiName === 'Invoice__c') throw new Error('NOT_FOUND: Invoice__c');
          return {
            fields: [
              { name: 'Id' },
              { name: 'Legacy_Key__c', externalId: true },
              { name: 'Ext__c', externalId: true },
            ],
          };
        },
      },
      [
        savedConfig({
          id: 'cfg-pair',
          name: 'Leads nightly',
          objects: [{ objectApiName: 'Lead' } as SyncConfig['objects'][number]],
        }),
        savedConfig({
          id: 'cfg-other',
          name: 'Elsewhere',
          targetOrgId: 'org-other',
          objects: [{ objectApiName: 'Lead' } as SyncConfig['objects'][number]],
        }),
      ],
      { sourceOrgId: 'org-source', targetOrgId: 'org-target' },
    );

    expect(objects).toEqual([
      {
        objectApiName: 'Lead',
        channel: 'ChangeEvents',
        inTarget: true,
        externalIdFields: ['Ext__c', 'Legacy_Key__c'],
        syncConfigs: [{ id: 'cfg-pair', name: 'Leads nightly' }],
      },
      {
        objectApiName: 'Invoice__c',
        channel: 'ChangeEvents',
        inTarget: false,
        externalIdFields: [],
        syncConfigs: [],
      },
    ]);
  });

  describe('what the target deletes along with a record', () => {
    const ORGS = { sourceOrgId: 'org-source', targetOrgId: 'org-target' };
    const MEMBERS = ['Account', 'Lead'].map((name) => ({ objectApiName: name, channel: '' }));
    const CHILDREN = [
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Contact', field: 'Second__c', cascadeDelete: true },
      { childSObject: 'AccountHistory', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
      { childSObject: 'Entitlement', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Partner', field: 'AccountToId' },
    ];
    const describeTarget = async (name: string) => ({
      fields: [{ name: 'Id' }],
      childRelationships: name === 'Account' ? CHILDREN : [],
    });

    it('names the objects a person works with there, each once, and none the org refuses the delete for', async () => {
      const workedObjects = vi.fn(
        async () => new Set(['Account', 'Case', 'Contact', 'Entitlement', 'Partner', 'Task']),
      );

      const [account, lead] = await publishingObjects(
        MEMBERS,
        { describe: describeTarget, workedObjects },
        [],
        ORGS,
      );

      expect(account.goesAlong).toEqual(['Contact', 'Task']);
      expect(lead).not.toHaveProperty('goesAlong');
      expect(lead).not.toHaveProperty('goesAlongUnread');
      expect(workedObjects).toHaveBeenCalledTimes(1);
    });

    it('says why the target could not tell, and offers the object all the same', async () => {
      const [account] = await publishingObjects(
        MEMBERS,
        {
          describe: describeTarget,
          workedObjects: async () => Promise.reject(new Error('REQUEST_LIMIT_EXCEEDED')),
        },
        [],
        ORGS,
      );

      expect(account).toMatchObject({
        inTarget: true,
        goesAlongUnread: 'REQUEST_LIMIT_EXCEEDED',
      });
      expect(account).not.toHaveProperty('goesAlong');
    });
  });
});
