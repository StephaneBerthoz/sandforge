/**
 * The emails of what still runs in the target as a clone writes, and whether
 * the target delivers them.
 *
 * In a module of its own so that the clone only calls it: it judges them
 * before a row is read, and again when its rows write past its graph.
 */
import type { Connection } from 'jsforce';
import type { JudgedBeforeTheRows } from '../../src/modules/forge/firingPastTheGraph.js';
import {
  emailsJudgeOf,
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
} from '../../src/modules/forge/targetDeliverability.js';
import { relayTakes } from '../relayWords.js';
import type { CliArgs } from './args.js';
import { productionRefusal, typeOrg, type TypedOrg } from './remove.js';

/**
 * How a clone judges its emails, from what was read of the target's
 * automation, its mute's plan and the writes it makes.
 *
 * Read once a run, as the user it writes as, and only when something may send
 * one. A rehearsal judges none: its emails never leave the call that fails on
 * purpose. No Apex runs in a production org, which a dry run reads: it is
 * typed for it here, the one read a run with nothing to send does not pay for.
 */
export function emailsOfTheClone(
  args: Pick<
    CliArgs,
    'target' | 'rehearse' | 'applyAssignmentRules' | 'acceptEmails' | 'keepContactPoints'
  >,
  target: { org: Connection; typed?: TypedOrg; muted: boolean },
): JudgedBeforeTheRows['emails'] {
  if (args.rehearse) return async () => undefined;
  return emailsJudgeOf({
    applyAssignmentRules: args.applyAssignmentRules,
    readDeliverability: async () => {
      const typed = target.typed ?? (await typeOrg(target.org));
      return productionRefusal(args.target, typed, 'clone') !== undefined
        ? NO_APEX_IN_PRODUCTION
        : readEmailDeliverability(target.org);
    },
    accepted: args.acceptEmails,
    target: args.target,
    run: 'clone',
    keepsAddresses: args.keepContactPoints,
    mayMute: !target.muted && relayTakes('--mute-automation'),
  });
}
