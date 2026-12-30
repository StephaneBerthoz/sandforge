import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import * as z from 'zod';
import { ALIAS_PLACEHOLDER, aliasWordOf, orgDisplayName } from '@sandforge/shared';
import type { ForgeRecordAsApexResponse } from '@sandforge/shared';
import { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { SaveRefusedError, saveRefusalOf } from '../../adapters/fs/saveRefusal.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { ForgeExecutorDeps } from '../../modules/forge/ForgeExecutor.js';
import type { GraphDiscoveryService } from '../../modules/forge/GraphDiscoveryService.js';
import type { ApexTestClass } from '../../modules/forge/apexFixture/apexTestClass.js';
import { validatePayload } from '../validatePayload.js';
import type { UnreadClassification } from '../../core/precheck/unreadClassification.js';
import {
  unreadClassificationStop,
  type UnreadClassificationStop,
} from './unreadClassificationStop.js';
import {
  buildResponse,
  GUARD_REFUSAL,
  sendHandlerError,
  sendOperationCompleted,
  sendOperationStarted,
  type DomainHandler,
  type HandlerDeps,
  type InboundRequest,
} from './HandlerTypes.js';

/** Message types handled by ForgeAsApexHandler. */
const AS_APEX_TYPES = new Set(['forge:record-as-apex:request']);

const DESCRIPTION = 'Writing the Apex test class of a record';

/** The code a class is ended under once the user said no to one of its objects. */
const DECLINED = 'WRITE_DECLINED';

const payloadSchema = z
  .object({
    sourceOrgId: z.string().min(1).max(200),
    recordId: z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/),
    depth: z.enum(['direct', 'full', 'custom']),
    customDepth: z.number().int().positive().max(10).optional(),
    maxRecordsPerObject: z.number().int().positive().optional(),
  })
  .strict();

type Asked = z.infer<typeof payloadSchema>;

/** What the class of a record is read with: a run's own reads, whose writes are never called. */
export interface RecordAsApexReads {
  reads: ForgeExecutorDeps;
  discovery: GraphDiscoveryService;
  /** The API version of an org: the class's own. */
  apiVersion: (orgId: string) => Promise<string>;
}

/** What the handler is built with beside the shared deps: what a test names. */
export interface ForgeAsApexOptions {
  /** Whether a run or a rehearsal is under way: its count of requests would take these reads in. */
  forgeIsRunning: () => boolean;
  saveDialog?: SaveDialogAdapter;
  openInEditor?: (filePath: string) => Promise<void>;
}

/** The window's own editor, the VS Code API fetched on first use. */
async function openInVsCodeEditor(filePath: string): Promise<void> {
  const vscode = await import('vscode');
  await vscode.window.showTextDocument(vscode.Uri.file(filePath), { preview: false });
}

/** A class not written, and why: what the page says, under a code. */
class Refused extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

/** The modules the class is made with, loaded on the first request, off the activation path. */
async function loadModules() {
  const [record, apex, files, project] = await Promise.all([
    import('../../modules/forge/apexFixture/recordAsApex.js'),
    import('../../modules/forge/apexFixture/apexTestClass.js'),
    import('../../modules/forge/apexFixture/apexFiles.js'),
    import('../../modules/seed/scenario/scenarioTestFile.js'),
  ]);
  return { ...record, ...apex, ...files, projectOf: project.scenarioProjectOf };
}

type Modules = Awaited<ReturnType<typeof loadModules>>;

/** What `write` made of the file at `path`; what the disk refuses of it is thrown as such. */
function writtenAt<T>(path: string, write: () => T): T {
  try {
    return write();
  } catch (err: unknown) {
    throw new SaveRefusedError(saveRefusalOf(err, path));
  }
}

/** Where the class goes, and whether the user chose to write over the one there. */
interface Place {
  dir: string;
  className: string;
  replace: boolean;
}

/**
 * Forge's Save as an Apex test class (`forge:record-as-apex:request`): the
 * test class of a clone of one record, read from the org that holds it, every
 * personal field anonymized, and saved where the user picks, by default where
 * the Salesforce DX project open in the window keeps its classes. The same
 * class as the command line's `clone --as-apex`, by the same module.
 *
 * No target org is asked for and none is written to. The page is answered
 * names and counts, never a value of a record.
 */
export class ForgeAsApexHandler implements DomainHandler {
  private org?: RecordAsApexReads;
  private underWay = false;
  private readonly saveDialog: SaveDialogAdapter;
  private readonly openInEditor: (filePath: string) => Promise<void>;

  constructor(
    private readonly deps: HandlerDeps,
    private readonly options: ForgeAsApexOptions,
  ) {
    this.saveDialog = options.saveDialog ?? new SaveDialogAdapter();
    this.openInEditor = options.openInEditor ?? openInVsCodeEditor;
  }

  /** Inject what an org is read with, once Forge is composed. */
  setReads(org: RecordAsApexReads): void {
    this.org = org;
  }

  async handle(msg: InboundRequest): Promise<boolean> {
    if (!AS_APEX_TYPES.has(msg.type)) return false;
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const asked = validatePayload(payloadSchema, msg, 'forge:record-as-apex:error', this.deps);
    if (!asked) return true;
    const refusal = this.notNow();
    if (refusal) {
      this.refuse(msg, refusal);
      return true;
    }
    this.underWay = true;
    try {
      await this.run(msg, asked);
    } finally {
      this.underWay = false;
    }
    return true;
  }

  /** Why no class is written now, said before anything is read. */
  private notNow(): Refused | undefined {
    if (!this.org) {
      return new Refused(
        'NOT_INITIALIZED',
        'Forge is not loaded in this window yet: ask again in a few seconds. No class was written.',
        true,
      );
    }
    if (this.underWay) {
      return new Refused(
        'AS_APEX_RUNNING',
        'An Apex test class is already being written in this window: ask again once it has ' +
          'ended, its save dialog answered. No other was started.',
        true,
      );
    }
    if (this.options.forgeIsRunning()) {
      return new Refused(
        'FORGE_RUNNING',
        'A Forge run is under way in this window: ask again once it has ended. No class was ' +
          'written.',
        true,
      );
    }
    return undefined;
  }

  private refuse(msg: InboundRequest, error: unknown): void {
    sendHandlerError(
      this.deps,
      'forge:record-as-apex',
      'forge:record-as-apex:error',
      msg,
      error,
      error instanceof Refused
        ? { code: error.code, retryable: error.retryable }
        : { code: 'AS_APEX_ERROR', retryable: true },
    );
  }

  /**
   * Under the id of the request, which the page's Cancel names, as Live
   * Operations' does: a stop is read between two reads, and once more before
   * the file is written.
   */
  private async run(msg: InboundRequest, asked: Asked): Promise<void> {
    const operationId = msg.id;
    const registry = this.deps.infraServices?.backgroundRegistry;
    const stop = new AbortController();
    let settle: (error?: Error) => void = () => {};
    registry?.register(
      operationId,
      'forge',
      DESCRIPTION,
      new Promise<void>((resolve, reject) => {
        settle = (error) => (error ? reject(error) : resolve());
      }),
      stop,
    );
    sendOperationStarted(this.deps, operationId, 'forge', DESCRIPTION);
    try {
      const saved = await this.write(asked, stop.signal).catch((error: unknown) => {
        // What a stop cut short throws in words of its own: the user cancelled.
        if (stop.signal.aborted) return undefined;
        throw error;
      });
      const answer = saved ?? { status: 'cancelled' as const };
      // A dialog dismissed ends as a cancel does: nothing was written.
      if (!saved) registry?.abort(operationId);
      const response = buildResponse(this.deps, msg, 'forge:record-as-apex:response', answer);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} status=${answer.status}`);
      sendOperationCompleted(
        this.deps,
        operationId,
        saved ? { file: saved.path } : { aborted: true },
      );
      settle();
    } catch (error: unknown) {
      // One error shown, the page's own; the operation ends as a completion
      // that says it failed.
      this.refuse(msg, error);
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
      settle(error instanceof Error ? error : new Error(extractErrorMessage(error)));
    }
  }

  /** The class written and where, or undefined when the user stopped before. */
  private async write(
    asked: Asked,
    signal: AbortSignal,
  ): Promise<Extract<ForgeRecordAsApexResponse['payload'], { status: 'saved' }> | undefined> {
    const org = this.org;
    if (!org) return undefined;
    const modules = await loadModules();
    const { reads, discovery } = org;
    const plan = await modules.planRecordAsApex(
      { discovery, signal },
      {
        orgId: asked.sourceOrgId,
        recordId: asked.recordId,
        depth: asked.depth,
        ...(asked.customDepth !== undefined ? { customDepth: asked.customDepth } : {}),
        ...(asked.maxRecordsPerObject !== undefined
          ? { maxRecordsPerObject: asked.maxRecordsPerObject }
          : {}),
      },
    );
    if (signal.aborted) return undefined;
    const { unread, ...read } = plan;
    const { sourceOrgId } = asked;
    const named = orgDisplayName(this.deps.orgManager.getOrg(sourceOrgId), sourceOrgId);
    const stopOf = async (
      objects: UnreadClassification[],
    ): Promise<UnreadClassificationStop | undefined> => {
      const question = { act: 'apexClass', org: named, unread: objects } as const;
      return unreadClassificationStop(question, undefined, this.deps.infraServices);
    };
    if (unread) {
      const stop = await stopOf(unread);
      if (stop?.code === GUARD_REFUSAL.declined || signal.aborted) return undefined;
      if (stop) throw new Refused(stop.code, stop.message);
    }
    // Asked before the records are read: the class bears the name of its file.
    const place = await this.askWhere(modules, read.defaultClassName);
    if (!place || signal.aborted) return undefined;
    const made: ApexTestClass = await modules.recordAsApexClass(
      {
        reads,
        discovery,
        signal,
        apiVersion: await org.apiVersion(sourceOrgId),
        // Of an object met as the records are read, the products of an opportunity.
        askUnread: async (objects) => {
          const stop = await stopOf(objects);
          if (!stop) return undefined;
          const { code, message } = stop;
          return { ok: false, code: code === GUARD_REFUSAL.declined ? DECLINED : code, message };
        },
      },
      read,
      place.className,
    );
    if (signal.aborted || (!made.ok && made.code === DECLINED)) return undefined;
    if (!made.ok) throw new Refused(made.code, made.message);
    const { cls } = writtenAt(join(place.dir, `${place.className}.cls`), () =>
      modules.writeApexFiles(place.dir, made, place.replace),
    );
    await this.openInEditor(cls).catch((err: unknown) => {
      this.deps.log(`The class was written and not opened: ${extractErrorMessage(err)}`);
    });
    const ofSetup = made.notCreated.filter((o) => o.why === 'setupRecord');
    return {
      status: 'saved',
      className: made.className,
      path: cls,
      records: made.objects.reduce((sum, o) => sum + o.records, 0),
      objects: made.objects.length,
      leftOut: made.leftOut.length,
      notCreated: [
        ...new Set(
          made.notCreated.filter((o) => o.why !== 'setupRecord').map((o) => o.objectApiName),
        ),
      ],
      ...(ofSetup.length > 0
        ? {
            setupRecords: ofSetup.map(({ objectApiName, names = '' }) => ({
              objectApiName,
              names,
            })),
          }
        : {}),
      ...(made.moreObjects ? { moreObjects: true as const } : {}),
      judgedByName: made.judgedByName,
      textsAsRead: made.textsAsRead,
      valuesAsRead: made.valuesAsRead,
      check: modules.apexCheckLine(made.className, this.aliasOf(asked.sourceOrgId)),
    };
  }

  /** The org as a line of the Salesforce CLI names it. */
  private aliasOf(orgId: string): string {
    const org = this.deps.orgManager.getOrg(orgId);
    return org ? aliasWordOf(org) : ALIAS_PLACEHOLDER;
  }

  /**
   * Ask where the class goes; undefined when the dialog is dismissed. It opens
   * on the classes of the Salesforce DX project of the window, on its first
   * folder when none is one, and asks before it takes the name of a file that
   * is there.
   */
  private async askWhere(modules: Modules, defaultName: string): Promise<Place | undefined> {
    const project = await modules.projectOf(this.deps.services?.getWorkspaceFolders?.() ?? []);
    const file = `${defaultName}.cls`;
    const suggested =
      project.kind === 'none'
        ? file
        : join(
            project.kind === 'dx' ? modules.apexClassesFolderOf(project.dir) : project.dir,
            file,
          );
    const picked = await this.saveDialog.pick(suggested, ['cls']);
    if (picked.status === 'cancelled') return undefined;
    if (picked.status === 'error') throw new SaveRefusedError(picked);
    const className = basename(picked.path).replace(/\.cls$/i, '');
    if (!modules.isApexClassName(className)) {
      throw new Refused(
        'APEX_CLASS_NAME',
        `${basename(picked.path)} names no Apex class: a letter first, then letters, digits ` +
          'and single underscores, 40 at most, no underscore last. Save it under such a name. ' +
          'No class was written.',
        true,
      );
    }
    const dir = dirname(picked.path);
    const paths = modules.apexPathsIn(dir, className);
    // Only the very file picked was put to the user by the dialog.
    const replace = picked.path === paths.cls && existsSync(paths.cls);
    const there = replace ? undefined : modules.apexFileThere(paths);
    if (there !== undefined) {
      throw new Refused(
        'APEX_FILE_THERE',
        `${there} is there already: save the class under another name. No class was written.`,
        true,
      );
    }
    return { dir, className, replace };
  }
}
