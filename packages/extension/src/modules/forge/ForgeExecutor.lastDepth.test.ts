import { describe, expect, it, vi } from 'vitest';
import { followedEdges, type ForgeConfig, type ForgeGraph } from '@sandforge/shared';
import { energyOrg, fakeId, type QueryRootsOrg } from '../../test/queryRootsOrg.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import { ForgePlanGenerator } from './ForgePlanGenerator.js';
import { GraphDiscoveryService } from './GraphDiscoveryService.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone of one account one level deep. Its contacts and its cases are the
 * last objects discovery reaches: their describes read, their lookups at each
 * other are in the graph, and followed by no read.
 */

const ACCOUNT = fakeId('Account', 'S', 1);
const CONTACT = fakeId('Contact', 'S', 1);

const config: ForgeConfig = {
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  inputMode: 'record',
  recordId: ACCOUNT,
  depth: 'direct',
  anonymizePII: false,
  skipEmpty: true,
  batchSize: 'auto',
};

/**
 * The org of the clone: the account holds a case naming its first contact,
 * whom a case of the third account names too.
 */
function orgOfTheCase(): QueryRootsOrg {
  const org = energyOrg();
  org.add('Case', {
    Id: fakeId('Case', 'S', 2),
    Subject: 'K1',
    AccountId: ACCOUNT,
    ContactId: CONTACT,
  });
  return org;
}

/** Discover the clone, then run it over the graph `as` makes of the one discovered. */
async function clone(as: (graph: ForgeGraph) => ForgeGraph = (graph) => graph) {
  const org = orgOfTheCase();
  const graph = as(await new GraphDiscoveryService(org.discoveryDeps()).discover(config));
  const deps = org.deps();
  const update = deps.updateRecords!;
  const written: string[] = [];
  const read = org.statements.length;
  const summary = await new ForgeExecutor({
    ...deps,
    insertRecords: async (target, object, rows, ...rest) => {
      for (const row of rows) {
        const name = String(row['Name'] ?? row['LastName'] ?? row['Subject']);
        written.push(`${object} ${name}${row['ContactId'] ? ' with its contact' : ''}`);
      }
      return deps.insertRecords(target, object, rows, ...rest);
    },
    updateRecords: async (target, object, rows, ...rest) => {
      written.push(`${object} filled in`);
      return update(target, object, rows, ...rest);
    },
  }).execute(graph, 'src', 'tgt', () => {}, {
    rootRecordId: ACCOUNT,
    rootObjectApiName: 'Account',
  });
  return { graph, summary, written, statements: org.statements.slice(read) };
}

/** The graph without what discovery knows and no read follows. */
const followedAlone = (graph: ForgeGraph): ForgeGraph => ({
  ...graph,
  edges: followedEdges(graph),
});

describe('a clone one level deep', () => {
  it('reads and writes what it did before the graph held the lookups of the objects reached last', async () => {
    const now = await clone();
    const before = await clone(followedAlone);

    expect(now.graph.edges).toContainEqual(
      expect.objectContaining({
        sourceObject: 'Contact',
        targetObject: 'Case',
        followed: false,
      }),
    );
    expect(before.graph.edges.length).toBeLessThan(now.graph.edges.length);
    expect(now.statements).toEqual(before.statements);
    // The case of the third account names a contact of the clone, and is not of it.
    const names = (written: readonly string[]) =>
      written.filter((line) => !line.endsWith('filled in')).map((line) => line.split(' ', 2));
    expect(names(now.written).sort()).toEqual(names(before.written).sort());
    expect(names(now.written).sort()).toEqual([
      ['Account', 'A1'],
      ['Case', 'K1'],
      ['Contact', 'C1a'],
      ['Contact', 'C1b'],
      ['Opportunity', 'O1'],
    ]);
    expect(now.summary.errors).toEqual(before.summary.errors);
  });

  it('writes the contacts before the cases that name them, as its plan says', async () => {
    const { graph, written } = await clone();

    expect(written).toContain('Case K1 with its contact');
    expect(written).not.toContain('Case filled in');
    const { waves } = new ForgePlanGenerator().generate(graph);
    const waveOf = (object: string): number =>
      waves.findIndex((wave) => wave.objectApiNames.includes(object));
    expect(waveOf('Contact')).toBeGreaterThan(-1);
    expect(waveOf('Contact')).toBeLessThan(waveOf('Case'));
  });
});
