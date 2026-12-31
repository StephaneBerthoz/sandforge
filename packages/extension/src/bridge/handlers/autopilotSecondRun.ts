/**
 * What an Autopilot run of the panel is told of the last one between the same
 * two orgs, and keeps for the next: the copies that one left in the target,
 * which this one makes again, and the file its own go in as it writes them.
 * In a module of its own so that the handler only calls it.
 */

import { isDevelopmentOrg } from '@sandforge/shared';
import { countInTargetOver } from '../../core/common/earlierCopies.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  AutopilotRunKeeper,
  autopilotRuns,
  earlierAutopilotCopies,
  type EarlierRunsTold,
} from '../../modules/autopilot/autopilotRuns.js';
import {
  autopilotRunDroppedWords,
  type AutopilotRunDropped,
} from '../../modules/autopilot/autopilotRunsDropped.js';
import type { SchemaScanResult } from '../../modules/autopilot/SchemaScanner.js';
import { keepRunUser } from '../../modules/sync/runUser.js';
import type { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { organizationIdNowOf, organizationIdsNowOf } from './organizationIdNow.js';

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
  /** The runs whose file was told how they ended. */
  private readonly ended = new WeakSet<AutopilotRunKeeper>();

  /** Told of a run whose file the bound dropped though the org still holds records of it; the log is, whoever else is. */
  onDropped?: (dropped: AutopilotRunDropped) => void;

  constructor(
    private readonly deps: Pick<
      HandlerDeps,
      'log' | 'orgManager' | 'orgRegistry' | 'sandboxRefreshes'
    >,
  ) {}

  /** The folder the extension keeps its runs under: without it, none is kept or looked for. */
  setStorage(storagePath: string): void {
    this.storagePath = storagePath;
    this.store = undefined;
  }

  private get runs(): SyncRunCreations | undefined {
    if (this.storagePath === undefined) return undefined;
    this.store ??= autopilotRuns(this.storagePath, (dropped) => {
      this.deps.log(`[WARN] ${autopilotRunDroppedWords(dropped, 'npx sandforge cleanup')}`);
      this.onDropped?.(dropped);
    });
    return this.store;
  }

  /** The Organization Id an org answers with now, or the panel's own id of it. */
  private organizationIdOf(orgId: string): string {
    return organizationIdNowOf(this.deps, orgId) ?? orgId;
  }

  /**
   * The line that deletes what the run of `file` created, by the target's
   * alias; none in a production org, where the command refuses to delete.
   *
   * @param sweeps - Whether the run sent records no answer came for: its sweep lists them.
   */
  private takeBackLine(file: string, targetOrgId: string, sweeps: boolean): string | undefined {
    const org = this.deps.orgManager.getOrg(targetOrgId);
    if (!isDevelopmentOrg(org)) return undefined;
    const name = org?.alias || org?.username || targetOrgId;
    return `npx sandforge sync --remove ${quoted(file)} --target ${quoted(name)} ${sweeps ? '--sweep-list' : '--preview'}`;
  }

  /** What the last run between the two orgs left of what this one writes, and what of the runs could not be read. */
  async copiesOf(pair: PanelPair, writes: RunWrites): Promise<EarlierRunsTold> {
    const { runs } = this;
    if (!runs) return {};
    return earlierAutopilotCopies(
      runs,
      {
        source: this.organizationIdOf(pair.sourceOrgId),
        target: this.organizationIdOf(pair.targetOrgId),
        registered: {
          source: this.deps.orgManager.getOrg(pair.sourceOrgId)?.orgId,
          target: this.deps.orgManager.getOrg(pair.targetOrgId)?.orgId,
        },
        takeBack: (runId, sweeps) =>
          this.takeBackLine(runs.pathOf(runId), pair.targetOrgId, sweeps),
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
    const alias = this.deps.orgManager.getOrg(pair.targetOrgId)?.alias;
    const kept = new AutopilotRunKeeper(runs, {
      runId,
      sourceOrgId: this.organizationIdOf(pair.sourceOrgId),
      targetOrgId: pair.targetOrgId,
      ...(alias ? { targetAlias: alias } : {}),
      ...organizationIdsNowOf(this.deps, { targetOrgId: pair.targetOrgId }),
    });
    // Who it writes as, for the sweep of its removal, once the target says.
    keepRunUser(
      kept,
      async () =>
        (
          await getJsforceConnection(pair.targetOrgId, this.deps.orgRegistry, this.deps.orgManager)
        ).identity(),
      `autopilot:execute ${runId}`,
    );
    return kept;
  }

  /**
   * The end of a run, told its file; one that could not all be kept is said
   * in the log. Told once, however many ways the run ends by.
   *
   * @returns The line that deletes what the run created in the org it was
   *   given; none when its file does not hold it, nor in a production org.
   */
  async end(
    kept: AutopilotRunKeeper | undefined,
    ending: Parameters<AutopilotRunKeeper['end']>[0],
    targetOrgId?: string,
  ): Promise<string | undefined> {
    if (!kept || this.ended.has(kept)) return undefined;
    this.ended.add(kept);
    const unkept = await kept.end(ending);
    if (unkept === undefined) {
      return targetOrgId === undefined
        ? undefined
        : this.takeBackLine(kept.file, targetOrgId, false);
    }
    this.deps.log(
      `[WARN] autopilot:execute: what the run created could not be kept in ${kept.file} (${unkept}): ` +
        'the next run between these orgs will not be told of it',
    );
    return undefined;
  }
}
