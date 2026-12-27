import { describe, expect, it } from 'vitest';
import type { ForgeTargetFlow } from '@sandforge/shared';
import {
  CALLED_FLOWS_MOST,
  CALLED_FLOWS_ROUNDS,
  CALLED_QUERIES_MOST,
  calledFlowsSoql,
  flowsCalledBy,
  readCalledFlows,
  type CalledFlowOrg,
} from './calledFlows.js';
import { messagesOf } from './TargetAutomationReader.js';
import { readRefusal } from '../../test/realDescribes.js';

/** A flow of the org: its row in the definition view, and the metadata of its version. */
interface OrgFlow {
  apiName: string;
  namespace?: string;
  label?: string;
  /** Its active version, an id unless told. */
  version?: string;
  metadata?: Record<string, unknown>;
}

/** A definition: a start, and what is given. */
const definition = (over: Record<string, unknown> = {}) => ({ start: {}, ...over });
const calling = (...names: string[]) => ({
  subflows: names.map((flowName) => ({ name: `Call_${flowName}`, flowName })),
});
const emailing = (label: string) => ({
  actionCalls: [{ actionType: 'emailSimple', name: label.replace(/ /g, '_'), label }],
});

/** The org's answers: its active flows by name, as the view filters them, and their versions by id. */
function orgOf(flows: readonly OrgFlow[]) {
  const queries: string[] = [];
  const reads: string[][] = [];
  const versionOf = (flow: OrgFlow): string =>
    flow.version ?? `3010000000${String(flows.indexOf(flow)).padStart(5, '0')}AAA`;
  const org: CalledFlowOrg = {
    rows: async (soql) => {
      queries.push(soql);
      const asked = [...soql.matchAll(/'(\w+)'/g)].map(([, name]) => name.toLowerCase());
      return flows
        .filter(({ apiName }) => asked.includes(apiName.toLowerCase()))
        .map((flow) => ({
          ApiName: flow.apiName,
          NamespacePrefix: flow.namespace ?? null,
          Label: flow.label ?? flow.apiName.replace(/_/g, ' '),
          ActiveVersionId: versionOf(flow),
        }));
    },
    metadataOf: async (versionIds) => {
      reads.push([...versionIds]);
      return new Map(
        flows.flatMap((flow) =>
          versionIds.includes(versionOf(flow)) && flow.metadata !== undefined
            ? [[versionOf(flow), flow.metadata] as const]
            : [],
        ),
      );
    },
    messagesOf,
    holdsDefinition: (metadata) => typeof metadata === 'object' && 'start' in (metadata ?? {}),
  };
  return { org, queries, reads };
}

const caller = (over: Partial<ForgeTargetFlow> = {}): ForgeTargetFlow => ({
  apiName: 'On_contact',
  label: 'On contact',
  timing: 'afterSave',
  startsOn: 'create',
  condition: 'read',
  permissions: [],
  messages: [],
  ...over,
});

describe('flowsCalledBy', () => {
  it('names the flows a definition calls, each once: by a subflow, an action of a process, or a step of an orchestration', () => {
    expect(
      flowsCalledBy({
        subflows: [{ flowName: 'Remind' }, { flowName: 'Remind' }, {}],
        actionCalls: [
          { actionType: 'flow', actionName: 'Close_case' },
          { actionType: 'emailSimple', actionName: 'emailSimple' },
        ],
        orchestratedStages: [
          {
            stageSteps: [
              { actionType: 'stepBackground', actionName: 'Archive' },
              { actionType: 'stepInteractive', actionName: 'Review_screen' },
              { actionType: 'externalService', actionName: 'Other' },
            ],
          },
        ],
      }),
    ).toEqual(['Remind', 'Close_case', 'Archive', 'Review_screen']);
    expect(flowsCalledBy({ start: {} })).toEqual([]);
    expect(flowsCalledBy(undefined)).toEqual([]);
  });
});

describe('calledFlowsSoql', () => {
  it('reads and filters by columns the definition view has', () => {
    const [, columns] = /^SELECT (.+) FROM FlowDefinitionView WHERE /.exec(
      calledFlowsSoql(['Remind', 'Close_case']),
    ) ?? ['', ''];

    expect(calledFlowsSoql(['Remind', 'Close_case'])).toContain(
      " WHERE IsActive = true AND ApiName IN ('Remind', 'Close_case')",
    );
    expect(
      readRefusal({
        object: 'FlowDefinitionView',
        select: columns.split(', '),
        where: ['IsActive', 'ApiName'],
      }),
    ).toBeUndefined();
  });
});

describe('readCalledFlows', () => {
  it('asks the org nothing when no one calls another flow', async () => {
    const { org, queries, reads } = orgOf([]);
    const flow = caller();

    await readCalledFlows([{ flow, namespace: '', calls: [] }], org);

    expect(queries).toEqual([]);
    expect(reads).toEqual([]);
    expect(flow).toEqual(caller());
  });

  it('gives the caller the emails and the records of the flows it calls, however deep, each named after the flow that sends it', async () => {
    const { org } = orgOf([
      {
        apiName: 'Remind',
        metadata: definition({
          ...emailing('Email the owner'),
          ...calling('Log_it'),
          recordCreates: [{ object: 'Task' }],
        }),
      },
      {
        apiName: 'Log_it',
        metadata: definition({
          ...emailing('Email the team'),
          // Back to the first: read once, and the read ends.
          ...calling('Remind'),
          recordCreates: [{ object: 'Task' }, { object: 'Log__c' }],
        }),
      },
    ]);
    const flow = caller({
      messages: [{ kind: 'email', name: 'Welcome', limit: 'SingleEmail' }],
      creates: ['task'],
    });

    await readCalledFlows([{ flow, namespace: '', calls: ['remind'] }], org);

    expect(flow.messages).toEqual([
      { kind: 'email', name: 'Welcome', limit: 'SingleEmail' },
      { kind: 'email', name: 'Remind > Email the owner', limit: 'SingleEmail' },
      { kind: 'email', name: 'Log it > Email the team', limit: 'SingleEmail' },
    ]);
    expect(flow.creates).toEqual(['task', 'Log__c']);
    expect(flow).not.toHaveProperty('callsUnread');
  });

  it('names those whose definition a package hides, with it, those the org refused and those it lists no active flow of', async () => {
    const { org } = orgOf([
      {
        apiName: 'Send_the_reminder',
        namespace: 'shelter_kit',
        metadata: { label: 'Send the reminder' },
      },
      { apiName: 'Refused' },
      {
        apiName: 'shelter_kit__By_name',
        label: 'By name',
        version: 'shelter_kit__By_name-1',
      },
    ]);
    const flow = caller();

    await readCalledFlows(
      [
        {
          flow,
          namespace: '',
          calls: ['shelter_kit__Send_the_reminder', 'Refused', 'Gone', 'shelter_kit__By_name'],
        },
      ],
      org,
    );

    expect(flow.callsUnread).toEqual([
      { name: 'Send the reminder', hiddenByPackage: 'shelter_kit' },
      { name: 'Refused' },
      { name: 'Gone' },
      { name: 'By name', hiddenByPackage: 'shelter_kit' },
    ]);
  });

  it('reads the flow a name means: a package’s for a package’s caller, the org’s own for one of the org', async () => {
    const { org } = orgOf([
      { apiName: 'Remind', metadata: definition(emailing('Of the org')) },
      {
        apiName: 'Remind',
        namespace: 'shelter_kit',
        metadata: definition(emailing('Of the package')),
      },
    ]);
    const own = caller();
    const packaged = caller({ apiName: 'On_task' });

    await readCalledFlows(
      [
        { flow: own, namespace: '', calls: ['Remind'] },
        { flow: packaged, namespace: 'shelter_kit', calls: ['Remind'] },
      ],
      org,
    );

    expect(own.messages?.map(({ name }) => name)).toEqual(['Remind > Of the org']);
    expect(packaged.messages?.map(({ name }) => name)).toEqual(['Remind > Of the package']);
  });

  it('puts no name in a query that no flow can have, and says it unread', async () => {
    const { org, queries } = orgOf([]);
    const flow = caller();

    await readCalledFlows([{ flow, namespace: '', calls: ["x' OR ApiName != '"] }], org);

    expect(queries).toEqual([]);
    expect(flow.callsUnread).toEqual([{ name: "x' OR ApiName != '" }]);
  });

  it('stops at its bounds, and says unread what it left', async () => {
    const chain = Array.from({ length: CALLED_FLOWS_ROUNDS + 2 }, (_, i) => ({
      apiName: `Step_${i}`,
      metadata: definition(calling(`Step_${i + 1}`)),
    }));
    const deep = orgOf(chain);
    const flow = caller();
    await readCalledFlows([{ flow, namespace: '', calls: ['Step_0'] }], deep.org);

    expect(deep.reads).toHaveLength(CALLED_FLOWS_ROUNDS);
    expect(flow.callsUnread).toEqual([{ name: `Step_${CALLED_FLOWS_ROUNDS}` }]);

    const many = Array.from({ length: CALLED_FLOWS_MOST + 3 }, (_, i) => `ns__Called_${i}`);
    const wide = orgOf(many.map((apiName) => ({ apiName, metadata: definition() })));
    const calls = caller();
    await readCalledFlows([{ flow: calls, namespace: 'other', calls: many }], wide.org);

    expect(wide.queries.length).toBeLessThanOrEqual(CALLED_QUERIES_MOST);
    expect(calls.callsUnread).toHaveLength(3);
  });
});
