import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DescribeSObjectResult } from 'jsforce';
import type { ForgeGraph } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { GraphDiscoveryService } from '../src/modules/forge/GraphDiscoveryService.js';
import { SampleSourceOrg } from '../src/test/sampleSourceOrg.js';
import { copyOf1951, writtenBy1951 } from '../src/test/writtenBy.js';
import { typedWord } from './invocation.js';
import { main } from './sandforge-clone';
import { loadOrg, makeConn } from './sfSession.js';
import { sourceConn, sourceId, targetConn } from './testing/cloneRootsWorld.js';

/*
 * `--resume` of the journal 1.95.1 itself wrote of a clone asked to anonymize
 * everything, held to the fields of its template and stopped once its account
 * and its contact were written: 200 objects of a real org, whose feeds,
 * comments and files name no relationship. The orgs are in memory; their graph
 * is the journal's, with the fields this version selects.
 */

const ACCOUNT = sourceId('001', 1);
const CONTACT = sourceId('003', 1);
const CASE = sourceId('500', 1);

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** What the journal says the clone began with. */
const BEGUN = (
  JSON.parse(readFileSync(writtenBy1951('stoppedClone'), 'utf8').split('\n')[0] ?? '') as {
    run: { resume: { startedWith: { graph: ForgeGraph } } };
  }
).run.resume.startedWith.graph;

/** The graph of the same record as this version discovers it: every personal field selected. */
function discoveredNow(more: Record<string, string[]> = { EmailMessage: ['Subject'] }): ForgeGraph {
  const { nodes, edges, ...rest } = structuredClone(BEGUN);
  return {
    ...rest,
    edges,
    nodes: nodes.map((node) => {
      const piiFields = [...node.piiFields, ...(more[node.objectApiName] ?? [])];
      return { ...node, piiFields, anonymizeFields: [...piiFields] };
    }),
  };
}

const lookups: Record<string, Array<[string, string]>> = {
  Contact: [['AccountId', 'Account']],
  Case: [
    ['AccountId', 'Account'],
    ['ContactId', 'Contact'],
  ],
};

/** Each object of the graph as the org describes it: its personal fields and a few lookups. */
const DESCRIBED: Record<string, DescribeSObjectResult> = Object.fromEntries(
  BEGUN.nodes.map((node, i) => {
    const { objectApiName: name, piiFields, piiFieldFacts } = node;
    const field = (one: Record<string, unknown>) => ({
      type: 'string',
      createable: true,
      updateable: true,
      nillable: true,
      referenceTo: [],
      relationshipName: null,
      cascadeDelete: false,
      groupable: true,
      sortable: true,
      aggregatable: true,
      ...one,
    });
    const known: Record<string, string> = { Account: '001', Contact: '003', Case: '500' };
    return [
      name,
      {
        name,
        keyPrefix: known[name] ?? `x${i.toString(36).padStart(2, '0')}`,
        createable: true,
        recordTypeInfos: [],
        childRelationships: [],
        fields: [
          { name: 'Id', type: 'id', createable: false, updateable: false, nillable: false },
          { name: 'CreatedDate', type: 'datetime', createable: false, updateable: false },
          { name: 'IsDeleted', type: 'boolean', createable: false, updateable: false },
          ...(name === 'Case' ? [{ name: 'Subject' }] : []),
          ...piiFields.map((pii) => ({
            name: pii,
            type: piiFieldFacts?.[pii]?.type ?? 'string',
          })),
          ...(lookups[name] ?? []).map(([key, to]) => ({
            name: key,
            type: 'reference',
            referenceTo: [to],
            relationshipName: to,
          })),
        ].map(field),
      } as unknown as DescribeSObjectResult,
    ];
  }),
);

/** The source: the account cloned, its contact, its case. */
function source(): SampleSourceOrg {
  const org = new SampleSourceOrg();
  for (const [name, { fields }] of Object.entries(DESCRIBED)) {
    org.columns.set(
      name,
      fields.map((field) => field.name),
    );
  }
  const row = { CreatedDate: '2026-12-30T06:00:00.000Z', IsDeleted: false };
  org.add('Account', { ...row, Id: ACCOUNT, Name: 'Fauvette-Delorme', Phone: '+33 1 40 00 00 00' });
  org.add('Contact', {
    ...row,
    Id: CONTACT,
    FirstName: 'Clementine',
    LastName: 'Hautbourg',
    AccountId: ACCOUNT,
  });
  org.add('Case', {
    ...row,
    Id: CASE,
    Subject: 'A bill',
    Description: 'Clementine Hautbourg asks for her bill',
    AccountId: ACCOUNT,
    ContactId: CONTACT,
  });
  return org;
}

let said: string[];
let printed: string;
let dir: string;

beforeEach(() => {
  said = [];
  printed = '';
  dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-1951-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    printed += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    said.push(String(chunk));
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    said.push(`${String(line)}\n`);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** The journal 1.95.1 left, where the command keeps its own. */
function journalLeft(): string {
  const runs = join(dir, 'forge-runs');
  mkdirSync(runs, { recursive: true });
  copyOf1951('stoppedCloneEnd', runs);
  return copyOf1951('stoppedClone', runs);
}

/** Run the line the journal was begun by, `levels` deep, with `extra`, over a graph discovery gives. */
async function resume(graph: ForgeGraph, levels: string, ...extra: string[]) {
  vi.spyOn(GraphDiscoveryService.prototype, 'discover').mockResolvedValue(graph);
  const org = sourceConn(source(), DESCRIBED);
  const target = targetConn((call) => said.push(`<call ${call.name}>\n`), { describes: DESCRIBED });
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
  vi.mocked(makeConn).mockImplementation((one) => (one.alias === 'SRC' ? org : target.conn));
  const words = ['--record', ACCOUNT, '--source', 'SRC', '--target', 'TGT', '--depth', 'custom'];
  words.push('--custom-depth', levels, '--template', writtenBy1951('template'));
  words.push('--anonymize-everything', '--accept-automation', '--accept-emails', '--json');
  let code: number | undefined;
  try {
    await main(['node', 'sandforge-clone.ts', ...words, '--skip-preflight', ...extra]);
  } catch (err: unknown) {
    if (!(err instanceof ExitCalled)) throw err;
    code = err.code;
  }
  return { code, creates: target.creates, said: said.join('') };
}

describe('clone --resume of a clone 1.95.1 began and stopped', () => {
  it('takes it up, anonymizes what is left, and says before it writes what the records written hold as read', async () => {
    const taken = await resume(discoveredNow(), '3', '--resume', journalLeft());

    expect(taken.said).not.toContain('RESUME_CHANGED');
    expect(taken.code).toBeUndefined();
    const cases = taken.creates.filter(({ name }) => name === 'Case').flatMap(({ rows }) => rows);
    expect(cases).toHaveLength(1);
    expect(JSON.stringify(cases)).not.toContain('Hautbourg');
    expect(taken.creates.map(({ name }) => name)).not.toContain('Account');
    const words =
      'the records this run has already written to TGT hold these personal fields as SRC holds ' +
      'them; it anonymizes them in what it has left to write:\n  Account: ';
    expect(taken.said).toContain(words);
    expect(taken.said.indexOf(words)).toBeLessThan(taken.said.indexOf('<call Case>'));
    const { copiedAsReadBefore } = JSON.parse(printed) as {
      copiedAsReadBefore: { objects: Array<{ objectApiName: string; fields: string[] }> };
    };
    expect(copiedAsReadBefore.objects.map((one) => one.objectApiName)).toEqual([
      'Account',
      'Contact',
    ]);
    expect(copiedAsReadBefore.objects[0]?.fields).toContain('Name');
    expect(copiedAsReadBefore.objects[1]?.fields).toContain('MobilePhone');
  });

  it('names what of its journal does not read, and never says the clone was set up otherwise', async () => {
    const journal = journalLeft();
    const text = readFileSync(journal, 'utf8');
    // As a version to come could write it: its graph, then its run, said otherwise.
    writeFileSync(
      journal,
      text.replace('"startedWith":{"graph":{', '"startedWith":{"graph":7,"was":{'),
    );
    const unread = await resume(discoveredNow(), '2', '--resume', journal);
    expect(unread.code).toBe(1);
    expect(unread.creates).toEqual([]);
    expect(unread.said).toContain(
      'what differs cannot be named, as its journal says what it began with in a way this version ' +
        'cannot read (run.resume.startedWith.graph: ',
    );
    expect(unread.said).toContain(`--remove ${typedWord(journal)}`);

    said = [];
    writeFileSync(journal, text.replace('"sourceOrgId":"SRC"', '"sourceOrgId":7'));
    expect((await resume(discoveredNow(), '3', '--resume', journal)).said).toContain(
      `the journal says how its run was set up in a way this version cannot read (run.resume.sourceOrgId: `,
    );

    said = [];
    writeFileSync(journal, text.replace('"targetOrgId":"', '"targetOrgId":7,"was":"'));
    expect((await resume(discoveredNow(), '3', '--resume', journal)).said).toContain(
      `${journal} is no journal this version can read: run.targetOrgId: `,
    );
  });

  it('refuses it set up otherwise by what its journal says it began with, never by what it might be', async () => {
    const graph = discoveredNow();
    for (const node of graph.nodes) {
      if (node.objectApiName !== 'Contact') continue;
      node.anonymizeFields = node.anonymizeFields.filter((field) => field !== 'Phone');
    }

    const taken = await resume(graph, '2', '--resume', journalLeft());

    expect(taken.code).toBe(1);
    expect(taken.creates).toEqual([]);
    expect(taken.said).toContain('refused (RESUME_CHANGED)');
    expect(taken.said).toContain(
      'than the run to take up: --custom-depth differs; it anonymized Contact.Phone, which this ' +
        'one copies as read. Give the same',
    );
  });
});
