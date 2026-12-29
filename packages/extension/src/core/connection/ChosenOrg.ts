import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { logger } from '../../logger.js';

/** Where the workspace keeps the org chosen. */
const CHOSEN_ORG_KEY = 'sandforge.chosenOrg';

/** What VS Code keeps for a workspace from one window to the next (`ExtensionContext.workspaceState`). */
export interface WorkspaceKept {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

/**
 * The org chosen in SandForge: the one the status bar names and every page
 * opens on.
 *
 * Kept with the workspace, so that a window reloaded opens on it: held by the
 * window alone, a reload forgot it, and the next page took the first org of
 * the list. Its id stays once the org is removed: a page then asks for one,
 * and the org registered again is the one chosen still.
 */
export class ChosenOrg {
  private orgId: string | undefined;

  constructor(private readonly kept: WorkspaceKept) {
    const id = kept.get<unknown>(CHOSEN_ORG_KEY);
    this.orgId = typeof id === 'string' && id !== '' ? id : undefined;
  }

  /** The id of the org chosen, registered or not; undefined when none was. */
  get id(): string | undefined {
    return this.orgId;
  }

  /** An org was chosen, in the side panel, on a page or by an import. */
  choose(orgId: string): void {
    this.orgId = orgId;
    this.keep(orgId);
  }

  /**
   * Take the org the Salesforce CLI targets by default, for this window: the
   * next one reads the CLI's files again, and follows it to another org.
   */
  follow(orgId: string): void {
    this.orgId = orgId;
  }

  /** No org is left to choose from: the next one registered is a first one. */
  forget(): void {
    this.orgId = undefined;
    this.keep(undefined);
  }

  private keep(orgId: string | undefined): void {
    this.kept.update(CHOSEN_ORG_KEY, orgId).then(undefined, (err: unknown) => {
      logger.warn('The org chosen was not kept for the next window', {
        error: extractErrorMessage(err),
      });
    });
  }
}
