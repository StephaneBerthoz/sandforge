import type { TFunction } from 'i18next';
import { refusalText } from '../../utils/refusalWords';
import { checkpointRefusalText } from '../Checkpoint/checkpointRefusal';
import { emptyRefusedWords } from '../DataOps/empty/emptyRefusal';

/**
 * Why a run of any module failed, or what an act of DataOps, an emptying, a
 * checkpoint, a rewind or its undo was refused for, in the interface language:
 * the page it was started from says it so, and Live Operations keeps its
 * sentence with no code. Undefined of what an org answered.
 */
export function liveRefusalText(t: TFunction, message: string): string | undefined {
  const refused =
    emptyRefusedWords({ message }, t) ??
    // Each names its org itself.
    checkpointRefusalText(t, { message }, { orgName: '' });
  if (refused !== undefined) return refused;
  const said = refusalText(t, message);
  return said === message ? undefined : said;
}
