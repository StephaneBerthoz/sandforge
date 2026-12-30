/**
 * The two orgs a clone was planned between, held to by its run.
 *
 * A plan of the whole org kept its orgs by the aliases its line gave them. An
 * alias signed in to another org since, or a sandbox refreshed, and the run
 * of the plan wrote it into an org no dry run had read, or copied another
 * source. `--planned-orgs` names the two by their Organization Ids, as the
 * dry run read them: any other is refused before a record is read.
 */
import { ORGANIZATION_ID } from '../../src/modules/sync/replacedOrgs.js';
import { sameOrg } from '../../src/modules/sync/runOrganization.js';

export const PLANNED_ORGS_FLAG = '--planned-orgs';

/** The Organization Ids of the source and of the target a clone was planned between. */
export interface PlannedOrgs {
  source: string;
  target: string;
}

/** What {@link PLANNED_ORGS_FLAG} is given for `orgs`. */
export function plannedOrgsValue({ source, target }: PlannedOrgs): string {
  return `${source},${target}`;
}

/** The orgs `value` names, or nothing when it does not name two by their Ids. */
export function plannedOrgsOf(value: string): PlannedOrgs | undefined {
  const ids = value.split(',');
  const [source, target] = ids;
  if (ids.length !== 2 || source === undefined || target === undefined) return undefined;
  return ORGANIZATION_ID.test(source) && ORGANIZATION_ID.test(target)
    ? { source, target }
    : undefined;
}

/** An org as a line reaches it: its alias, and the Organization Id it answered with. */
interface Reached {
  alias: string;
  id: string;
}

/** Why a clone is not run between the orgs its line reaches: one is not the org it was planned with. */
export function movedSincePlanned(
  planned: PlannedOrgs,
  reached: { source: Reached; target: Reached },
): { code: 'ORG_MOVED'; message: string } | undefined {
  const moved = (['source', 'target'] as const).flatMap((side) => {
    const { alias, id } = reached[side];
    const was = planned[side];
    return sameOrg({ name: was, id: was }, { name: id, id })
      ? []
      : [`${alias} answers as org ${id}, and the ${side} planned was org ${was}`];
  });
  if (moved.length === 0) return undefined;
  return {
    code: 'ORG_MOVED',
    message:
      `${moved.join('; ')}: a sandbox refreshed since, or an alias signed in to another org. ` +
      'A dry run between the orgs the aliases name now plans it again. Nothing was written.',
  };
}
