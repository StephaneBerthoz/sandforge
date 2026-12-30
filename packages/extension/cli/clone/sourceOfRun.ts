/**
 * The source of a clone `--resume` takes up, against the one the line names.
 *
 * A run's journal names its source by the alias its line gave it, and is
 * fingerprinted with that name. Another alias of the same org reads the same
 * records, and was refused as another setup; the same alias, once its sandbox
 * was refreshed, reads another org, and was taken up. So the journal keeps the
 * Organization Id beside the name, and the two are told apart by it.
 */
import type { ForgeRunResumeHead } from '../../src/modules/forge/ForgeRunJournal.js';
import { sameOrg } from '../../src/modules/sync/runOrganization.js';
import { typedWord } from '../invocation.js';

/** The source a line reads: the alias it was given, and its Organization Id once read. */
export interface CloneSource {
  alias: string;
  organizationId: string | undefined;
}

/** What a journal keeps of the source its run read. */
type SourceKept = Pick<ForgeRunResumeHead, 'sourceOrgId' | 'sourceSalesforceOrgId'>;

/** What of a line is compared with a journal, the source by its name in each. */
interface NamingItsSource<Config> {
  setup: unknown;
  sample?: { asked: boolean; setupWith: (planSha256: string) => unknown };
  config?: Config;
}

/**
 * `run` as the run `kept` would have named it: under the name its journal
 * gives the source, when the two are one org by their Organization Ids. As it
 * is otherwise, and of a journal that does not say which org it read.
 */
export function namedAsKept<Config extends object, Run extends NamingItsSource<Config>>(
  run: Run,
  kept: SourceKept,
  source: CloneSource | undefined,
): Run {
  const id = kept.sourceSalesforceOrgId;
  if (source?.organizationId === undefined || id === undefined) return run;
  const { sample, config } = run;
  const named = (setup: unknown): unknown => ({ ...Object(setup), source: kept.sourceOrgId });
  return {
    ...run,
    setup: named(run.setup),
    ...(sample ? { sample: { ...sample, setupWith: (sha) => named(sample.setupWith(sha)) } } : {}),
    ...(config ? { config: { ...config, sourceOrgId: kept.sourceOrgId } } : {}),
  };
}

/**
 * Why a run is not taken up from `source`: its journal says it read another
 * org. Nothing when it read this one, or when either does not say which.
 */
export function otherSourceRefusal(
  kept: SourceKept,
  source: CloneSource | undefined,
  journal: string,
): { code: string; message: string } | undefined {
  const read = kept.sourceSalesforceOrgId;
  if (source?.organizationId === undefined || read === undefined) return undefined;
  const { alias, organizationId } = source;
  if (sameOrg({ name: kept.sourceOrgId, id: read }, { name: alias, id: organizationId })) {
    return undefined;
  }
  return {
    code: 'RESUME_CHANGED',
    message:
      `${alias} is not the org the run to take up read (${read}): it is ${organizationId}, a ` +
      'sandbox refreshed since, or another org signed in under this alias. Give the source the ' +
      `run read, or delete what it wrote with --remove ${typedWord(journal)}, and run the clone ` +
      'again. Nothing was written.',
  };
}
