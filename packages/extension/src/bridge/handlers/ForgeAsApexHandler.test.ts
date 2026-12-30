import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, ForgeClassificationResult, ForgeGraph } from '@sandforge/shared';
import { SaveDialogAdapter, type SaveDialogHost } from '../../adapters/fs/SaveDialogAdapter.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { ForgeExecutorDeps } from '../../modules/forge/ForgeExecutor.js';
import type { GraphDiscoveryService } from '../../modules/forge/GraphDiscoveryService.js';
import {
  CASE,
  CASE_GRAPH,
  CONTACT,
  PERSONAL,
  caseOrg,
  detect,
  field,
  id,
  lookup,
} from '../../test/caseOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ForgeAsApexHandler } from './ForgeAsApexHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const REQUEST = 'forge:record-as-apex:request';
const RESPONSE = 'forge:record-as-apex:response';
const ERROR = 'forge:record-as-apex:error';
const ASKED = { sourceOrgId: 'org-dev', recordId: CASE, depth: 'direct' };

describe('ForgeAsApexHandler', () => {
  let root: string;
  let folders: string[];
  let deps: HandlerDeps;
  let reads: ForgeExecutorDeps;
  let graph: ForgeGraph;
  let classification: ForgeClassificationResult;
  let registry: BackgroundOperationRegistry;
  let running: boolean;
  let handler: ForgeAsApexHandler;
  /** What the save dialog answers, given the path it opened on. */
  let pick: (opened: string) => Promise<string | undefined>;
  const opened: string[] = [];
  const openInEditor = vi.fn(async (_path: string) => undefined);
  const discover = vi.fn(async () => graph);

  const posted = (type: string): Array<Record<string, unknown>> =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type)
      .map((m) => m.payload);

  const ask = (payload: unknown = ASKED, id = 'req-1'): Promise<boolean> =>
    handler.handle(
      inboundRequest({ id, type: REQUEST, timestamp: 0, payload } as BaseMessage) as InboundRequest,
    );

  const project = (): string => {
    writeFileSync(join(root, 'sfdx-project.json'), '{}');
    const classes = join(root, 'force-app', 'main', 'default', 'classes');
    mkdirSync(classes, { recursive: true });
    return classes;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'as-apex-'));
    folders = [root];
    reads = caseOrg();
    graph = CASE_GRAPH;
    classification = { objects: [], requests: 3, refused: [] };
    registry = new BackgroundOperationRegistry();
    running = false;
    pick = async (path) => path;
    opened.length = 0;
    openInEditor.mockClear();
    openInEditor.mockImplementation(async () => undefined);
    discover.mockClear();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      nextId: () => `id-${++n}`,
      orgManager: {
        getOrg: () => ({ id: 'org-dev', alias: 'DEV', username: 'dev@example.invalid' }),
      },
      services: { getWorkspaceFolders: () => folders },
      infraServices: { backgroundRegistry: registry },
    } as unknown as HandlerDeps;
    const host = {
      fileUri: (fsPath: string) => ({ fsPath }),
      showSaveDialog: async (options: { defaultUri: { fsPath: string } }) => {
        opened.push(options.defaultUri.fsPath);
        const fsPath = await pick(options.defaultUri.fsPath);
        return fsPath === undefined ? undefined : { scheme: 'file', fsPath };
      },
    } as unknown as SaveDialogHost;
    handler = new ForgeAsApexHandler(deps, {
      forgeIsRunning: () => running,
      saveDialog: new SaveDialogAdapter(host),
      openInEditor,
    });
    handler.setReads({
      reads,
      discovery: {
        discover,
        readClassification: async () => classification,
        personalFields: detect,
      } as unknown as GraphDiscoveryService,
      apiVersion: async () => '62.0',
    });
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('saves the class where the project keeps its classes, no personal value in it nor in an answer', async () => {
    const classes = project();
    expect(await ask()).toBe(true);

    const path = join(classes, 'CaseTestSetup.cls');
    expect(opened).toEqual([path]);
    const cls = readFileSync(path, 'utf8');
    expect(cls).toContain('global class CaseTestSetup');
    expect(readFileSync(`${path}-meta.xml`, 'utf8')).toContain('<apiVersion>62.0</apiVersion>');
    expect(posted(RESPONSE)).toEqual([
      {
        status: 'saved',
        className: 'CaseTestSetup',
        path,
        records: 3,
        objects: 3,
        leftOut: 7,
        notCreated: [],
        judgedByName: [],
        textsAsRead: ['Account.Site', 'Case.Subject'],
        valuesAsRead: ['Case.Status'],
        check:
          'sf project deploy start --dry-run --metadata ApexClass:CaseTestSetup ' +
          '--test-level RunSpecifiedTests --tests CaseTestSetup --target-org DEV',
      },
    ]);
    expect(posted(ERROR)).toEqual([]);
    expect(openInEditor).toHaveBeenCalledWith(path);
    const said = JSON.stringify([
      vi.mocked(deps.broker.postToWebview).mock.calls,
      vi.mocked(deps.log).mock.calls,
    ]);
    for (const value of PERSONAL) {
      expect(cls).not.toContain(value);
      expect(said).not.toContain(value);
    }
    expect(reads.insertRecords).not.toHaveBeenCalled();
    expect(reads.updateRecords).not.toHaveBeenCalled();
  });

  it('names an object not all read once, and says a clone that stopped before the last object', async () => {
    graph = { ...CASE_GRAPH, truncated: true };
    const { queryRecords } = reads;
    reads.queryRecords = async (org, soql, onTruncated) => {
      if (/\bFROM Contact\b/.test(soql)) onTruncated?.();
      return queryRecords(org, soql, onTruncated);
    };
    await ask();
    expect(posted(RESPONSE)).toEqual([
      expect.objectContaining({ notCreated: ['Contact'], moreObjects: true }),
    ]);
  });

  it('writes the class of a case without the members of its team, and names the role each must name', async () => {
    const team = 'CaseTeamMember';
    graph = {
      ...CASE_GRAPH,
      nodes: [
        ...CASE_GRAPH.nodes,
        { ...CASE_GRAPH.nodes[0], objectApiName: team, piiFields: [], anonymizeFields: [] },
      ],
      edges: [
        ...CASE_GRAPH.edges,
        { sourceObject: 'Case', targetObject: team, relationshipName: 'Team', type: 'lookup' },
      ],
    };
    const { queryRecords, describeFields } = reads;
    reads.describeFields = async (org, object) =>
      object === team
        ? [
            field('Id', { type: 'id' }),
            lookup('ParentId', 'Case', { nillable: false }),
            lookup('MemberId', 'Contact', { nillable: false }),
            lookup('TeamRoleId', 'CaseTeamRole', { nillable: false }),
          ]
        : describeFields(org, object);
    reads.queryRecords = async (org, soql, onTruncated) =>
      /\bFROM CaseTeamMember\b/.test(soql)
        ? [
            {
              Id: id('0B6', 1),
              ParentId: CASE,
              MemberId: CONTACT,
              TeamRoleId: id('0B7', 1),
            },
          ]
        : queryRecords(org, soql, onTruncated);
    await ask();
    expect(posted(ERROR)).toEqual([]);
    expect(posted(RESPONSE)).toEqual([
      expect.objectContaining({
        records: 3,
        notCreated: [],
        setupRecords: [{ objectApiName: team, names: 'CaseTeamRole' }],
      }),
    ]);
  });

  describe('of an org that does not say how it classifies the fields of an object', () => {
    beforeEach(() => {
      classification.refused.push({ objectApiName: 'Case', message: 'INSUFFICIENT_ACCESS' });
    });
    /** Whether the user accepts it, asked before anything of the class is. */
    const answering = (answer: boolean) => {
      const confirmUnreadClassification = vi.fn(async (_question: unknown) => {
        expect(opened).toEqual([]);
        expect(reads.queryRecords).not.toHaveBeenCalled();
        return answer;
      });
      Object.assign(deps.infraServices!, { confirmUnreadClassification });
      return confirmUnreadClassification;
    };

    it('asks on the object, before the save dialog, and says the object once accepted, not the answer of the org', async () => {
      const asks = answering(true);
      await ask();
      expect(asks).toHaveBeenCalledWith({
        act: 'apexClass',
        org: 'DEV',
        unread: [{ objectApiName: 'Case', message: 'INSUFFICIENT_ACCESS' }],
      });
      expect(posted(ERROR)).toEqual([]);
      expect(posted(RESPONSE)).toEqual([expect.objectContaining({ judgedByName: ['Case'] })]);
    });

    it('writes no class and reads no record once told no', async () => {
      answering(false);
      await ask();
      expect(posted(RESPONSE)).toEqual([{ status: 'cancelled' }]);
      expect(opened).toEqual([]);
      expect(reads.queryRecords).not.toHaveBeenCalled();
      expect(existsSync(join(root, 'CaseTestSetup.cls'))).toBe(false);
    });

    it('refuses the class with nobody to ask', async () => {
      await ask();
      expect(posted(RESPONSE)).toEqual([]);
      expect(posted(ERROR)).toEqual([
        expect.objectContaining({
          code: 'CLASSIFICATION_UNREAD',
          message: expect.stringMatching(/^DEV did not say .* No class was written\.$/),
        }),
      ]);
      expect(opened).toEqual([]);
    });
  });

  describe('of a case whose contact is met only as the records are read', () => {
    /** The objects each read of the classification was for. */
    let asked: string[][];
    beforeEach(() => {
      const { describeFields } = reads;
      reads.describeFields = async (org, object) =>
        (await describeFields(org, object)).map((f) =>
          object === 'Case' && f.name === 'ContactId' ? { ...f, nillable: false } : f,
        );
      const nodes = CASE_GRAPH.nodes.filter((node) => node.objectApiName !== 'Contact');
      graph = { ...CASE_GRAPH, nodes, edges: [] };
      asked = [];
      handler.setReads({
        reads,
        discovery: {
          discover,
          readClassification: async (_org: string, objects: readonly string[]) => {
            asked.push([...objects]);
            return {
              objects: [],
              requests: 1,
              refused: objects
                .filter((name) => name === 'Contact')
                .map((objectApiName) => ({ objectApiName, message: 'INSUFFICIENT_ACCESS' })),
            };
          },
          personalFields: detect,
        } as unknown as GraphDiscoveryService,
        apiVersion: async () => '62.0',
      });
    });
    const answering = (answer: boolean) => {
      const confirmUnreadClassification = vi.fn(async (_question: unknown) => answer);
      Object.assign(deps.infraServices!, { confirmUnreadClassification });
      return confirmUnreadClassification;
    };

    it('asks on it then, and names it once accepted', async () => {
      const asks = answering(true);
      await ask();
      expect(asked).toEqual([['Case', 'Account'], ['Contact']]);
      expect(asks.mock.calls).toEqual([
        [
          {
            act: 'apexClass',
            org: 'DEV',
            unread: [{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }],
          },
        ],
      ]);
      expect(posted(ERROR)).toEqual([]);
      expect(posted(RESPONSE)).toEqual([expect.objectContaining({ judgedByName: ['Contact'] })]);
    });

    it('writes no class once told no, and says it cancelled', async () => {
      answering(false);
      await ask();
      expect(posted(ERROR)).toEqual([]);
      expect(posted(RESPONSE)).toEqual([{ status: 'cancelled' }]);
      expect(existsSync(join(root, 'CaseTestSetup.cls'))).toBe(false);
    });

    it('refuses the class with nobody to ask', async () => {
      await ask();
      expect(posted(RESPONSE)).toEqual([]);
      expect(posted(ERROR)).toEqual([
        expect.objectContaining({
          code: 'CLASSIFICATION_UNREAD',
          message: expect.stringMatching(/^DEV did not say .*Contact.* No class was written\.$/),
        }),
      ]);
      expect(existsSync(join(root, 'CaseTestSetup.cls'))).toBe(false);
    });
  });

  it('clones as the page asks, from the one org, every personal field to anonymize', async () => {
    await ask({ ...ASKED, depth: 'custom', customDepth: 2, maxRecordsPerObject: 10 });
    expect(discover).toHaveBeenCalledWith(
      expect.objectContaining({
        inputMode: 'record',
        recordId: CASE,
        depth: 'custom',
        customDepth: 2,
        maxRecordsPerObject: 10,
        sourceOrgId: 'org-dev',
        targetOrgId: 'org-dev',
        anonymizePII: true,
        anonymizationMode: 'everything',
      }),
      expect.anything(),
    );
  });

  it('opens the dialog on the folder of a window with no project, and on the home folder with none', async () => {
    pick = async () => undefined;
    await ask();
    folders = [];
    await ask(ASKED, 'req-2');
    expect(opened).toEqual([join(root, 'CaseTestSetup.cls'), join(homedir(), 'CaseTestSetup.cls')]);
  });

  it('writes nothing when a personal field could not be anonymized, and keeps the class it would replace', async () => {
    graph = {
      ...CASE_GRAPH,
      nodes: CASE_GRAPH.nodes.map((n) =>
        n.objectApiName === 'Contact' ? { ...n, anonymizeFields: [] } : n,
      ),
    };
    const path = join(root, 'CaseTestSetup.cls');
    writeFileSync(path, 'the project’s own');
    await ask();
    expect(posted(RESPONSE)).toEqual([]);
    expect(posted(ERROR)).toEqual([
      expect.objectContaining({
        code: 'APEX_NOT_ANONYMIZED',
        message: expect.stringMatching(/did not anonymize Contact\..*No class was written\.$/),
      }),
    ]);
    expect(readFileSync(path, 'utf8')).toBe('the project’s own');
    expect(existsSync(`${path}-meta.xml`)).toBe(false);
    expect(openInEditor).not.toHaveBeenCalled();
  });

  it('reads no record when the dialog is dismissed, and says cancelled', async () => {
    pick = async () => undefined;
    await ask();
    expect(posted(RESPONSE)).toEqual([{ status: 'cancelled' }]);
    expect(reads.queryRecords).not.toHaveBeenCalled();
    expect(registry.getActiveOperations()).toEqual([
      expect.objectContaining({ operationId: 'req-1', status: 'aborted' }),
    ]);
  });

  it('writes nothing once cancelled under the id of its request', async () => {
    pick = async (path) => {
      registry.abort('req-1');
      return path;
    };
    await ask();
    expect(posted(RESPONSE)).toEqual([{ status: 'cancelled' }]);
    expect(existsSync(join(root, 'CaseTestSetup.cls'))).toBe(false);
  });

  it.each([1, 2, 3])(
    'says a cancel during read %i as a cancel, and writes nothing',
    async (stoppedAt) => {
      const { queryRecords } = reads;
      let read = 0;
      reads.queryRecords = async (...args) => {
        if (++read === stoppedAt) registry.abort('req-1');
        return queryRecords(...args);
      };
      await ask();
      expect(read).toBeGreaterThanOrEqual(stoppedAt);
      expect(posted(ERROR)).toEqual([]);
      expect(posted(RESPONSE)).toEqual([{ status: 'cancelled' }]);
      expect(posted('operation:completed')).toEqual([
        { operationId: 'req-1', result: { aborted: true } },
      ]);
      expect(registry.getActiveOperations()).toEqual([
        expect.objectContaining({ operationId: 'req-1', status: 'aborted' }),
      ]);
      expect(existsSync(join(root, 'CaseTestSetup.cls'))).toBe(false);
    },
  );

  it('writes nothing once cancelled during its last read, which ends as it would', async () => {
    const { describeFields } = reads;
    let calls = 0;
    let stopAt = Infinity;
    reads.describeFields = async (...args) => {
      if (++calls === stopAt) registry.abort('req-2');
      return describeFields(...args);
    };
    await ask();
    stopAt = calls * 2;
    pick = async () => join(root, 'Another.cls');
    await ask(ASKED, 'req-2');
    expect(calls).toBe(stopAt);
    expect(posted(RESPONSE).at(-1)).toEqual({ status: 'cancelled' });
    expect(existsSync(join(root, 'Another.cls'))).toBe(false);
  });

  it('says a cancel during the discovery as a cancel, whatever the discovery throws', async () => {
    discover.mockImplementationOnce(async () => {
      registry.abort('req-1');
      throw new Error('socket hang up');
    });
    await ask();
    expect(posted(ERROR)).toEqual([]);
    expect(posted(RESPONSE)).toEqual([{ status: 'cancelled' }]);
    expect(opened).toEqual([]);
  });

  it('names the class by the file, and writes over the one the dialog was told to replace', async () => {
    const path = join(root, 'Leaking_Heater.cls');
    writeFileSync(path, 'last week’s');
    writeFileSync(`${path}-meta.xml`, 'last week’s');
    pick = async () => path;
    await ask();
    expect(readFileSync(path, 'utf8')).toContain('global class Leaking_Heater');
    expect(readFileSync(`${path}-meta.xml`, 'utf8')).toContain('<ApexClass');
    expect(posted(RESPONSE)).toEqual([expect.objectContaining({ className: 'Leaking_Heater' })]);
  });

  it.each([
    ['a name no class bears', 'my case.cls', 'APEX_CLASS_NAME'],
    ['a name typed without .cls, of a file the dialog did not see', 'Kept', 'APEX_FILE_THERE'],
  ])('refuses %s before it reads a record', async (_what, name, code) => {
    writeFileSync(join(root, 'Kept.cls'), 'the project’s own');
    pick = async () => join(root, name);
    await ask();
    expect(posted(ERROR)).toEqual([
      expect.objectContaining({
        code,
        retryable: true,
        message: expect.stringContaining('No class was written.'),
      }),
    ]);
    expect(reads.queryRecords).not.toHaveBeenCalled();
    expect(readFileSync(join(root, 'Kept.cls'), 'utf8')).toBe('the project’s own');
    // The way out it names: another name.
    pick = async () => join(root, 'Another.cls');
    await ask(ASKED, 'req-2');
    expect(existsSync(join(root, 'Another.cls'))).toBe(true);
  });

  it('refuses during a run of Forge, before it is composed, and while another is being written', async () => {
    running = true;
    await ask();
    running = false;
    const early = new ForgeAsApexHandler(deps, { forgeIsRunning: () => false });
    const message = inboundRequest({
      id: 'req-early',
      type: REQUEST,
      timestamp: 0,
      payload: ASKED,
    } as BaseMessage) as InboundRequest;
    await early.handle(message);
    let answer = (_path: string | undefined): void => {};
    pick = () => new Promise((resolve) => (answer = resolve));
    const first = ask(ASKED, 'req-2');
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    await ask(ASKED, 'req-3');
    answer(undefined);
    await first;
    expect(posted(ERROR).map((e) => e['code'])).toEqual([
      'FORGE_RUNNING',
      'NOT_INITIALIZED',
      'AS_APEX_RUNNING',
    ]);
    // Once it has ended, another is taken.
    pick = async (path) => path;
    await ask(ASKED, 'req-4');
    expect(posted(RESPONSE).at(-1)).toMatchObject({ status: 'saved' });
  });

  it('says a class written and not opened as written', async () => {
    openInEditor.mockRejectedValue(new Error('no window'));
    await ask();
    expect(posted(RESPONSE)).toEqual([expect.objectContaining({ status: 'saved' })]);
  });

  it('says what the org answered when a read fails', async () => {
    discover.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
    await ask();
    expect(posted(ERROR)).toEqual([
      { code: 'AS_APEX_ERROR', message: 'INVALID_SESSION_ID', retryable: true },
    ]);
    expect(posted('operation:completed')).toEqual([
      { operationId: 'req-1', result: { status: 'failure' } },
    ]);
  });

  it.each([
    ['an id that is none', { ...ASKED, recordId: 'my case' }],
    ['the whole org', { ...ASKED, depth: 'all' }],
    ['a target', { ...ASKED, targetOrgId: 'org-uat' }],
  ])('refuses a request that names %s', async (_what, payload) => {
    await ask(payload);
    expect(posted(ERROR)).toEqual([expect.objectContaining({ code: 'INVALID_PAYLOAD' })]);
    expect(discover).not.toHaveBeenCalled();
  });

  it('leaves the other messages of Forge to their handler', async () => {
    const other = inboundRequest({ id: 'x', type: 'forge:discover', timestamp: 0 } as BaseMessage);
    expect(await handler.handle(other as InboundRequest)).toBe(false);
  });
});
