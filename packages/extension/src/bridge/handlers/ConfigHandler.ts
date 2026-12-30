import * as fs from 'node:fs/promises';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import {
  validatePayload,
  configExportPayloadSchema,
  configImportPayloadSchema,
  configValidatePayloadSchema,
} from '../validatePayload.js';
import {
  ConfigProfileManager,
  type ForgeTemplateWorkspace,
} from '../../core/config/ConfigProfileManager.js';
import { ForgeTemplateStore } from '../../modules/forge/ForgeTemplateStore.js';

/** Message types handled by ConfigHandler. */
const CONFIG_TYPES = new Set([
  'config:export',
  'config:import',
  'config:categories',
  'config:validate',
  'config:env-files',
]);

/** What Home looks for in the workspace: a `sandforge.yaml` anywhere in it. */
const ENV_FILE_GLOB = '**/sandforge.yaml';

/** Where no project keeps its own: the packages a build installs. */
const ENV_FILE_EXCLUDE = '**/node_modules/**';

/** How many files Home names at most: one is all its line plans. */
const ENV_FILES_LISTED = 5;

/** The file at the root of a workspace folder: the one `sandforge env` reads with no `--file`. */
const ENV_FILE_AT_ROOT = 'sandforge.yaml';

/**
 * The files found, each once, in the order Home names them: the root's first,
 * which `sandforge env` reads with no `--file`, then the shallowest, then by
 * path. Home plans the first. Sorted by path alone, `examples/` or `.github/`
 * came before the root's, and Home planned the example.
 */
function envFilesInOrder(files: readonly string[]): string[] {
  const depth = (file: string): number => file.split(/[\\/]/).length;
  return [...new Set(files)].sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The workspace this window keeps its Forge templates in: its first folder,
 * the one Forge's own template store is built on (see `forgeComposition`).
 * VS Code restarts the extension host when the first folder changes, so it
 * holds for the life of the handler. Undefined with no folder open.
 */
function forgeTemplateWorkspace(deps: HandlerDeps): ForgeTemplateWorkspace | undefined {
  const folder = deps.services?.getWorkspaceFolders?.()[0];
  if (!folder) return undefined;
  const store = new ForgeTemplateStore({
    workspacePath: folder,
    readFile: (file) => fs.readFile(file, 'utf-8'),
    writeFile: (file, content) => fs.writeFile(file, content, 'utf-8'),
    mkdir: (dir) => fs.mkdir(dir, { recursive: true }).then(() => undefined),
  });
  return { folder, readTemplates: () => store.list() };
}

/**
 * Domain handler for configuration profile export/import messages.
 *
 * Manages export, import, validation, and category listing for
 * SandForge configuration profiles.
 */
export class ConfigHandler implements DomainHandler {
  private readonly profileManager: ConfigProfileManager;

  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {
    this.profileManager = new ConfigProfileManager(deps.configStore, forgeTemplateWorkspace(deps));
  }

  /**
   * Handle an incoming bridge message.
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!CONFIG_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'config:export':
        await this.handleExport(msg);
        return true;
      case 'config:import':
        await this.handleImport(msg);
        return true;
      case 'config:categories':
        await this.handleCategories(msg);
        return true;
      case 'config:validate':
        this.handleValidate(msg);
        return true;
      case 'config:env-files':
        await this.handleEnvFiles(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * The workspace's `sandforge.yaml` files, by their paths: Home offers the
   * line that plans one. The extension never reads or writes the file: a
   * team's file is edited by its team, and checked by `sandforge env`.
   */
  private async handleEnvFiles(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const find = this.deps.services?.findWorkspaceFiles;
      // The file at the root is looked for apart: the search of every folder
      // returns its matches in no set order, five at most, and could leave it out.
      const atRoot = find ? await find(ENV_FILE_AT_ROOT, ENV_FILE_EXCLUDE, 1) : [];
      const anywhere = find ? await find(ENV_FILE_GLOB, ENV_FILE_EXCLUDE, ENV_FILES_LISTED) : [];
      const files = envFilesInOrder([...atRoot, ...anywhere]).slice(0, ENV_FILES_LISTED);
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'config:env-files:response', { files }),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'config:env-files', 'config:error', msg, err);
    }
  }

  private async handleExport(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(configExportPayloadSchema, msg, 'config:error', this.deps);
    if (!parsed) return;
    const payload = parsed;

    try {
      const result = await this.profileManager.exportProfile(payload.categories);

      const response = buildResponse(this.deps, msg, 'config:export:response', {
        success: result.success,
        json: result.json,
        categoriesExported: result.categoriesExported,
        entriesExported: result.entriesExported,
        error: result.error,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] config:export:response (${result.entriesExported} entries)`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'config:export', 'config:error', msg, err);
    }
  }

  private async handleImport(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(configImportPayloadSchema, msg, 'config:error', this.deps);
    if (!parsed) return;
    const payload = parsed;

    try {
      const result = await this.profileManager.importProfile(payload.json, payload.overwrite);

      const response = buildResponse(this.deps, msg, 'config:import:response', {
        success: result.success,
        categoriesImported: result.categoriesImported,
        entriesImported: result.entriesImported,
        warnings: result.warnings,
        error: result.error,
        issues: result.issues,
        notJson: result.notJson,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] config:import:response (${result.entriesImported} entries)`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'config:import', 'config:error', msg, err);
    }
  }

  private async handleCategories(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);

    try {
      const categories = await this.profileManager.listCategories();

      const response = buildResponse(this.deps, msg, 'config:categories:response', {
        categories,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] config:categories:response`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'config:categories', 'config:error', msg, err);
    }
  }

  private handleValidate(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(configValidatePayloadSchema, msg, 'config:error', this.deps);
    if (!parsed) return;
    const payload = parsed;

    try {
      const result = this.profileManager.validateProfile(payload.json);

      const response = buildResponse(this.deps, msg, 'config:validate:response', {
        valid: result.valid,
        categories: result.categories,
        error: result.error,
        issues: result.issues,
        notJson: result.notJson,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] config:validate:response`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'config:validate', 'config:error', msg, err);
    }
  }
}
