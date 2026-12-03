import { describe, expect, it } from 'vitest';
import type { ForgeChangeEvents } from '@sandforge/shared';
import {
  CHANGE_EVENT_FLOWS_SOQL,
  changeEventsBeside,
  changeEventsLines,
  changeEventsOf,
  readsChangeEventFlows,
  rowsOrRefusal,
} from './changeEventsRead.js';

/** A row of `PlatformEventChannelMember`, as the Tooling API gives it. */
function member(selectedEntity: string, eventChannel = 'ChangeEvents'): Record<string, unknown> {
  return { SelectedEntity: selectedEntity, EventChannel: eventChannel };
}

/** A row of `FlowDefinitionView` for a flow an event starts. */
function eventFlow(event: string, label: string): Record<string, unknown> {
  return {
    ApiName: label.replace(/ /g, '_'),
    Label: label,
    TriggerObjectOrEvent: { QualifiedApiName: event },
  };
}

describe('changeEventsOf', () => {
  it('says the objects of the run selected for Change Data Capture, in its order, a custom one by its event', () => {
    expect(
      changeEventsOf(['Contact', 'Account', 'Invoice__c'], {
        members: [
          member('AccountChangeEvent'),
          member('Invoice__ChangeEvent', 'Billing__chn'),
          // Not an object the run writes.
          member('LeadChangeEvent'),
        ],
        triggers: [],
        flows: [],
      }),
    ).toEqual({ published: ['Account', 'Invoice__c'], subscribers: [] });
  });

  it('matches an object whatever the case the org spells its event in', () => {
    expect(
      changeEventsOf(['Account'], { members: [member('accountchangeevent')], triggers: [] }),
    ).toEqual({ published: ['Account'], subscribers: [] });
  });

  it('is absent when no object of the run is selected and nothing subscribes to their events', () => {
    expect(
      changeEventsOf(['Account'], {
        members: [member('LeadChangeEvent')],
        triggers: [{ objectApiName: 'LeadChangeEvent', name: 'LeadCdc' }],
        flows: [eventFlow('LeadChangeEvent', 'Lead sync')],
      }),
    ).toBeUndefined();
    expect(changeEventsOf(['Account'], { members: [], triggers: [] })).toBeUndefined();
  });

  it('names the triggers and flows on the change events of the run’s objects, triggers first, and never those on the objects themselves or on other events', () => {
    expect(
      changeEventsOf(['Contact', 'Account'], {
        members: [member('AccountChangeEvent'), member('ContactChangeEvent')],
        triggers: [
          { objectApiName: 'AccountChangeEvent', name: 'pkg.AccountCdc' },
          { objectApiName: 'Account', name: 'AccountTrigger' },
          { objectApiName: 'ContactChangeEvent', name: 'ContactCdc' },
        ],
        flows: [
          eventFlow('AccountChangeEvent', 'Account sync'),
          eventFlow('Order_Placed__e', 'Order placed'),
        ],
      }),
    ).toEqual({
      published: ['Contact', 'Account'],
      subscribers: [
        {
          objectApiName: 'Contact',
          kind: 'trigger',
          name: 'ContactCdc',
          event: 'ContactChangeEvent',
        },
        {
          objectApiName: 'Account',
          kind: 'trigger',
          name: 'pkg.AccountCdc',
          event: 'AccountChangeEvent',
        },
        {
          objectApiName: 'Account',
          kind: 'flow',
          name: 'Account sync',
          event: 'AccountChangeEvent',
        },
      ],
    });
  });

  it('counts no object the platform lists on its activity channel alone, but names what subscribes to its events', () => {
    // On a sandbox where nobody had selected an object, the org still listed
    // Contact and Lead on a channel it keeps for its activity features.
    const members = [member('ContactChangeEvent', 'ActivityEngagementVirtualChannel')];
    expect(changeEventsOf(['Contact'], { members, triggers: [], flows: [] })).toBeUndefined();
    expect(
      changeEventsOf(['Contact'], {
        members,
        triggers: [{ objectApiName: 'ContactChangeEvent', name: 'ContactCdc' }],
        flows: [],
      }),
    ).toEqual({
      published: [],
      subscribers: [
        {
          objectApiName: 'Contact',
          kind: 'trigger',
          name: 'ContactCdc',
          event: 'ContactChangeEvent',
        },
      ],
    });
  });

  it('says why what the org publishes could not be read, and keeps the subscribers found', () => {
    expect(
      changeEventsOf(['Account'], {
        members: { refused: "sObject type 'PlatformEventChannelMember' is not supported" },
        triggers: [{ objectApiName: 'AccountChangeEvent', name: 'AccountCdc' }],
        flows: [],
      }),
    ).toEqual({
      published: [],
      subscribers: [
        {
          objectApiName: 'Account',
          kind: 'trigger',
          name: 'AccountCdc',
          event: 'AccountChangeEvent',
        },
      ],
      unread: "sObject type 'PlatformEventChannelMember' is not supported",
    });
  });

  it('says why the flows change events start could not be read', () => {
    expect(
      changeEventsOf(['Account'], {
        members: [member('AccountChangeEvent')],
        triggers: [],
        flows: { refused: 'INVALID_FIELD: No such column' },
      }),
    ).toEqual({
      published: ['Account'],
      subscribers: [],
      flowsUnread: 'INVALID_FIELD: No such column',
    });
  });
});

describe('readsChangeEventFlows', () => {
  it('reads the flows when an object of the run publishes, on any channel, or when nobody could say', () => {
    expect(readsChangeEventFlows([member('AccountChangeEvent')], ['Account'])).toBe(true);
    expect(
      readsChangeEventFlows(
        [member('ContactChangeEvent', 'ActivityEngagementVirtualChannel')],
        ['Contact'],
      ),
    ).toBe(true);
    expect(readsChangeEventFlows({ refused: 'no access' }, ['Account'])).toBe(true);
    expect(readsChangeEventFlows([member('LeadChangeEvent')], ['Account'])).toBe(false);
    expect(readsChangeEventFlows([], ['Account'])).toBe(false);
  });
});

describe('rowsOrRefusal', () => {
  it('gives the rows and counts the requests they took, or the refusal and one request', async () => {
    const counted: number[] = [];
    const count = (requests: number): void => {
      counted.push(requests);
    };
    expect(await rowsOrRefusal(async () => ({ records: [{ a: 1 }], requests: 2 }), count)).toEqual([
      { a: 1 },
    ]);
    expect(
      await rowsOrRefusal(async () => {
        throw new Error('INVALID_TYPE: not supported');
      }, count),
    ).toEqual({ refused: 'INVALID_TYPE: not supported' });
    expect(counted).toEqual([2, 1]);
  });

  it('says an org the network did not reach in the network’s word alone, never the request’s URL', async () => {
    const refused = await rowsOrRefusal(
      async () => {
        throw Object.assign(
          new Error(
            'request to https://acme.example.my.salesforce.com/services/data failed, reason: ' +
              'getaddrinfo EAI_AGAIN acme.example.my.salesforce.com',
          ),
          { code: 'EAI_AGAIN' },
        );
      },
      () => {},
    );
    expect(refused).toEqual({ refused: 'the org could not be reached (EAI_AGAIN)' });
  });
});

describe('CHANGE_EVENT_FLOWS_SOQL', () => {
  it('asks the active flows an event starts, over the regular API’s definition view', () => {
    expect(CHANGE_EVENT_FLOWS_SOQL).toContain(' FROM FlowDefinitionView ');
    expect(CHANGE_EVENT_FLOWS_SOQL).toContain("TriggerType = 'PlatformEvent'");
    expect(CHANGE_EVENT_FLOWS_SOQL).toContain('IsActive = true');
  });
});

describe('changeEventsLines', () => {
  const read: ForgeChangeEvents = {
    published: ['Account', 'Invoice__c'],
    subscribers: [
      {
        objectApiName: 'Account',
        kind: 'trigger',
        name: 'AccountCdc',
        event: 'AccountChangeEvent',
      },
      {
        objectApiName: 'Invoice__c',
        kind: 'flow',
        name: 'Invoice sync',
        event: 'Invoice__ChangeEvent',
      },
    ],
  };

  it('says nothing when nothing applies', () => {
    expect(changeEventsLines(undefined, 'TGT')).toEqual([]);
  });

  it('says what the org publishes, what subscribes to it inside, and that the mute reaches neither', () => {
    expect(changeEventsLines(read, 'TGT')).toEqual([
      '  change data capture: TGT publishes a change event as a record of Account, Invoice__c is ' +
        'created, updated, deleted or undeleted, whoever writes it: what subscribes to them outside ' +
        'TGT may receive this run’s, and no permission set keeps them in',
      '  change data capture: what subscribes to them in TGT: Apex trigger AccountCdc on ' +
        'AccountChangeEvent, flow "Invoice sync" on Invoice__ChangeEvent; each may run once the ' +
        'write is committed, as the Automated Process user, which the mute does not reach',
    ]);
  });

  it('says what could not be read, and nothing of what was not found', () => {
    expect(
      changeEventsLines(
        { published: [], subscribers: [], unread: 'no access', flowsUnread: 'refused' },
        'TGT',
      ),
    ).toEqual([
      '  change data capture: whether TGT publishes change events of these objects could not be ' +
        'read: no access',
      '  change data capture: the flows change events start in TGT could not be read: refused',
    ]);
  });
});

describe('changeEventsBeside', () => {
  it('turns a line that says nothing fires to what the change events start below, and only when something subscribes', () => {
    expect(
      changeEventsBeside({
        published: ['Lead'],
        subscribers: [
          { objectApiName: 'Lead', kind: 'trigger', name: 'LeadCdc', event: 'LeadChangeEvent' },
        ],
      }),
    ).toBe(', but their change events start what is named below');
    expect(changeEventsBeside({ published: ['Lead'], subscribers: [] })).toBe('');
    expect(changeEventsBeside(undefined)).toBe('');
  });
});
