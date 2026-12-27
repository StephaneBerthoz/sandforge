import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeTargetAutomation } from '@sandforge/shared';
import type { RunMute } from './AutomationMuteLease.js';
import type { ForgeWriteBoundary } from './ForgeExecutor.js';
import { writePlanOf } from './ForgeRunGate.js';
import {
  automationPastTheGraph,
  judgedAtTheRows,
  pastTheGraphLines,
  type JudgedBeforeTheRows,
} from './firingPastTheGraph.js';
import type { RunEmails } from './targetDeliverability.js';
import type { RunWrites } from './writesOfTheRows.js';

/** A target with a flow that starts as a record of each object named is created. */
function firingOn(...objects: string[]): ForgeTargetAutomation {
  return {
    objectsRead: objects,
    objects: objects.map((objectApiName) => ({
      objectApiName,
      flows: [
        {
          apiName: `${objectApiName}_Notice`,
          label: `${objectApiName} notice`,
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [],
          messages: [],
        },
      ],
      triggers: [],
    })),
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 3,
  };
}

const node = (objectApiName: string, level: number) =>
  ({ objectApiName, recordCount: 1, level, included: true }) as ForgeGraph['nodes'][number];
const GRAPH: Pick<ForgeGraph, 'nodes' | 'edges'> = {
  nodes: [node('Account', 0), node('Visit__c', 1)],
  edges: [],
};

const object = (objectApiName: string, rows = 1, mayFetch: string[] = []) => ({
  objectApiName,
  rows: Array.from({ length: rows }, () => ({ Name: 'Example' })),
  ...(mayFetch.length > 0 ? { mayFetch } : {}),
});

/** A run of the graph, its rows of `objects`, whose reads of the target are recorded. */
function runOf(over: Partial<JudgedBeforeTheRows> = {}) {
  const updatedNames = new Set<string>();
  const writes: RunWrites = (name, write) =>
    write === 'insert' || (write === 'update' && updatedNames.has(name));
  const read = vi.fn(async (names: string[]) => firingOn(...names));
  const plan = vi.fn(async (automation: ForgeTargetAutomation): Promise<RunMute | undefined> => ({
    automation,
    muted: { assigned: [], silenced: [], leftRunning: [] } as unknown as RunMute['muted'],
  }));
  const emails = vi.fn(async (): Promise<RunEmails | undefined> => undefined);
  const run: JudgedBeforeTheRows = {
    graph: GRAPH,
    known: firingOn('Account'),
    writes,
    updated: [],
    updatedNames,
    read,
    plan,
    emails,
    ...over,
  };
  const judged = (objects: ForgeWriteBoundary['objects']) =>
    judgedAtTheRows(run, { objects }, writePlanOf(objects));
  return { run, read, plan, emails, judged };
}

describe('what the target runs on the objects a run writes past its graph', () => {
  it('reads nothing more when every row is of the graph', async () => {
    const { judged, read, plan, emails } = runOf();
    const at = await judged([object('Account'), object('Visit__c')]);

    expect(at.past).toBeUndefined();
    expect(at.writes('Account', 'insert')).toBe(true);
    for (const made of [read, plan, emails]) expect(made).not.toHaveBeenCalled();
  });

  it('reads an object of a parent the rows brought, with those of the graph, and one a missing parent may be copied of', async () => {
    const { judged, read } = runOf();
    const at = await judged([
      object('Account'),
      object('Contact'),
      object('Visit__c', 1, ['Lead', 'Contact']),
    ]);

    expect(read.mock.calls).toEqual([
      [['Account', 'Visit__c', 'Contact', 'Lead', 'AccountContactRelation']],
    ]);
    expect(at.past?.objects.slice(0, 2)).toEqual(['Contact', 'Lead']);
    // The requests of both reads: the run prices what it sent the target.
    expect(at.past?.automation.requests).toBe(6);
    expect(at.past?.automation.objects.map((o) => o.objectApiName)).toContain('Lead');
    expect(at.writes('Lead', 'insert')).toBe(true);
  });

  it('counts the relation the platform writes with a contact the rows brought, unless the graph holds it', async () => {
    const { judged } = runOf();
    const at = await judged([object('Contact')]);
    expect(at.past?.byThePlatform).toEqual(['AccountContactRelation']);
    expect(at.writes('AccountContactRelation', 'insert')).toBe(true);
    expect(at.writes('AccountContactRelation', 'update')).toBe(false);

    const graph = { ...GRAPH, nodes: [...GRAPH.nodes, node('AccountContactRelation', 1)] };
    const held = await runOf({ graph }).judged([object('Contact')]);
    expect(held.past?.objects).toEqual(['Contact']);
  });

  it('passes over an object past the graph the rows hold none of', async () => {
    const { judged, read } = runOf();
    expect((await judged([object('Account'), object('Contact', 0)])).past).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('reads an object left out by name whose record comes back as a parent', async () => {
    const { judged, read } = runOf({ leftOut: new Set(['Account']) });
    expect((await judged([object('Account'), object('Visit__c')])).past?.objects).toEqual([
      'Account',
    ]);
    expect(read).toHaveBeenCalledWith(['Visit__c', 'Account']);
  });

  it('tells the run which of them it updates after inserting: an order given back its status', async () => {
    const { judged, run } = runOf();
    const at = await judged([object('Account'), object('Order'), object('Visit__c')]);

    expect(at.past?.updated).toEqual([{ objectApiName: 'Order', steps: ['statuses'] }]);
    expect(run.updated.map((o) => o.objectApiName)).toEqual(['Order']);
    expect(at.writes('Order', 'update')).toBe(true);
    expect(at.writes('Visit__c', 'update')).toBe(false);
  });

  it('plans the mute and judges the emails from what it read there', async () => {
    const mute = { automation: firingOn('Account'), muted: {} as RunMute['muted'] };
    const gate = { gate: { verdict: 'asks' } } as unknown as RunEmails;
    const emails = vi.fn(async () => gate);
    const { judged, plan } = runOf({ mute, emails });
    const at = await judged([object('Account'), object('Contact')]);

    expect(plan).toHaveBeenCalledWith(at.past?.automation, at.writes);
    expect(at.mute?.automation).toBe(at.past?.automation);
    expect(emails).toHaveBeenCalledWith(at.past?.automation, undefined, at.writes);
    expect(at.past?.emails).toBe(gate);
  });

  it('plans no mute for a run that does not mute', async () => {
    const { judged, plan } = runOf();
    expect((await judged([object('Contact')])).mute).toBeUndefined();
    expect(plan).not.toHaveBeenCalled();
  });

  it('gives a read that failed as parts not read, never as nothing that runs', async () => {
    const past = await automationPastTheGraph({
      graph: GRAPH,
      known: firingOn('Account'),
      objects: ['Contact'],
      writes: () => true,
      read: async () => {
        throw new Error('QUERY_TIMEOUT');
      },
    });

    expect(past?.automation.unread).toEqual(
      ['flows', 'triggers', 'processes', 'workflowRules'].map((part) => ({
        part,
        reason: 'QUERY_TIMEOUT',
      })),
    );
    expect(past?.automation.objects.map((o) => o.objectApiName)).toEqual(['Account']);
  });

  it('judges nothing past the graph for a run that read no automation', async () => {
    const { judged, read } = runOf({ known: undefined });
    expect((await judged([object('Contact')])).past).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('says why the clone writes them, then what runs on them and not on the objects told before', () => {
    const [why, ...lines] = pastTheGraphLines(
      { objects: ['Contact'], automation: firingOn('Account', 'Contact') },
      'TGT',
      {},
    );

    expect(why).toBe(
      'target automation: what TGT runs on Contact, not among the objects above and written ' +
        'with the records this clone copies',
    );
    expect(lines.join('\n')).toContain('Contact notice');
    expect(lines.join('\n')).not.toContain('Account notice');
  });
});
