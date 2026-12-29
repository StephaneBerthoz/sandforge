/**
 * What an Autopilot run of the panel is told of the last one between the same
 * two orgs, and keeps for the next: the copies that one left in the target,
 * which this one makes again, and the file its own go in as it writes them.
 * In a module of its own so that the handler only calls it.
 */

import type { EarlierCopies } from '@sandforge/shared';
import { countInTargetOver } from '../../core/common/earlierCopies.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  AutopilotRunKeeper,
  autopilotRuns,
  earlierAutopilotCopies,
} from '../../modules/autopilot/autopilotRuns.js';
import type { SchemaScanResult } from '../../modules/autopilot/SchemaScanner.js';
import type { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import type { HandlerDeps } from './HandlerTypes.js';

/** The two orgs of a run, by the ids the panel knows them by. */
interface PanelPair {
  readonly sourceOrgId: string;
  readonly targetOrgId: string;
}

/** What a run writes: its objects with their rows, and the scan that knows which a person chose. */
interface RunWrites {
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>;
  scan: Pick<SchemaScanResult, 'scope'>;
}

/** A word of a command, in quotes where a shell would cut it. */
const quoted = (word: string): string => (/^[\w./:@-]+$/.test(word) ? word : `"${word}"`);

/** See the module's comment. */
export class AutopilotSecondRun {
  private storagePath: string | undefined;
  private store: SyncRunCreations | undefined;

  constructor(private readonly deps: Pick<HandlerDeps, 'log' | 'orgManager' | 'orgRegistry'>) {}

  /** The folder the extension keeps its runs under: without it, none is kept or looked for. */
  setStorage(storagePath: string): void {
    this.storagePath = storagePath;
    this.store = undefined;
  }

  private get runs(): SyncRunCreations | undefined {
    if (this.storagePath === undefined) return undefined;
    this.store ??= autopilotRuns(this.storagePath);
    return this.store;
  }

  /** The Organization Id of an org, or the panel's own id of it. */
  private organizationIdOf(orgId: string): string {
    return this.deps.orgManager.getOrg(orgId)?.orgId || orgId;
  }

  /** The line that deletes what the run of `file` created, by the target's alias. */
  private takeBackLine(file: string, targetOrgId: string): string {
    const org = this.deps.orgManager.getOrg(targetOrgId);
    const name = org?.alias || org?.username || targetOrgId;
    return `npx sandforge sync --remove ${quoted(file)} --target ${quoted(name)} --preview`;
  }

  /** What the last run between the two orgs left of what this one writes; nothing when none did. */
  async copiesOf(pair: PanelPair, writes: RunWrites): Promise<EarlierCopies | undefined> {
    const { runs } = this;
    if (!runs) return undefined;
    return earlierAutopilotCopies(
      runs,
      {
        source: this.organizationIdOf(pair.sourceOrgId),
        target: this.organizationIdOf(pair.targetOrgId),
        takeBack: (runId) => this.takeBackLine(runs.pathOf(runId), pair.targetOrgId),
      },
      writes.objects.flatMap(({ objectApiName, rows }) => (rows > 0 ? [objectApiName] : [])),
      writes.scan.scope.selected,
      countInTargetOver(() =>
        getJsforceConnection(pair.targetOrgId, this.deps.orgRegistry, this.deps.orgManager),
      ),
    );
  }

  /** What keeps what the run creates; nothing without a folder to keep it in. */
  keeperOf(runId: string, pair: PanelPair): AutopilotRunKeeper | undefined {
    const { runs } = this;
    if (!runs) return undefined;
    const org = this.deps.orgManager.getOrg(pair.targetOrgId);
    return new AutopilotRunKeeper(runs, {
      runId,
      sourceOrgId: this.organizationIdOf(pair.sourceOrgId),
      targetOrgId: pair.targetOrgId,
      ...(org?.alias ? { targetAlias: org.alias } : {}),
      ...(org?.orgId ? { targetOrganizationId: org.orgId } : {}),
    });
  }

  /** The end of a run, told its file; one that could not all be kept is said in the log. */
  async end(
    kept: AutopilotRunKeeper | undefined,
    ending: Parameters<AutopilotRunKeeper['end']>[0],
  ): Promise<void> {
    const unkept = await kept?.end(ending);
    if (kept && unkept !== undefined) {
      this.deps.log(
        `[WARN] autopilot:execute: what the run created could not be kept in ${kept.file} (${unkept}): ` +
          'the next run between these orgs will not be told of it',
      );
    }
  }
}
