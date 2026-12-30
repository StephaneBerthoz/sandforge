/**
 * The deletes of an org the network broke for good, kept until the pass sends
 * their records once more: the connection had given up, and the second try of
 * a removal comes once the rest has gone. Someone may have worked on a record
 * by then, or the org may have deleted it all the same, its answer lost. What
 * is kept here tells the connection which (`sentSince`): it leaves the first,
 * and counts the second as the pass's own. So are kept those of a job the org
 * never had, and those a lock held through every send: often someone's save.
 */
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import type { EarlierSends } from '../engine/sameSentTwice.js';

/** A record by the characters both lengths of its id share. */
const keyOf = (id: string): string => id.slice(0, 15);

/** What is known of the deletes of one org that go again at a later try. */
export class BrokenDeletes {
  /** The first send of each record no send of which was answered, by its key. */
  private readonly sent = new Map<string, EarlierSends>();
  /** When the first call after one of them went that the org answered. */
  private backAt: number | undefined;

  /** The earlier sends of `ids`, taken together; nothing when each was answered, or never went. */
  before(ids: readonly string[]): EarlierSends | undefined {
    const sends = ids.flatMap((id) => this.sent.get(keyOf(id)) ?? []);
    if (sends.length === 0) return undefined;
    const wentOn = [...sends.map(({ wentOnAt }) => wentOnAt), this.backAt].filter(
      (at) => at !== undefined,
    );
    return {
      firstSentAt: Math.min(...sends.map(({ firstSentAt }) => firstSentAt)),
      answerLost: sends.some(({ answerLost }) => answerLost === true),
      ...(wentOn.length > 0 ? { wentOnAt: Math.min(...wentOn) } : {}),
    };
  }

  /** Whether a send of `id` was broken, and none answered since. */
  has(id: string): boolean {
    return this.sent.has(keyOf(id));
  }

  /**
   * Keep that the delete of `ids` that went at `sentAt` threw `err`, when the
   * network broke it.
   *
   * @param going - Whether the org may still be deleting them, as a job it was
   *   handed: what its user changes from then on may be of the job's making.
   */
  broke(ids: readonly string[], sentAt: number, err: unknown, going = false): void {
    const left = whatTheWriteLeft(err);
    if (left !== 'may-have-written' && left !== 'not-received') return;
    for (const id of ids) {
      const first = this.sent.get(keyOf(id));
      this.sent.set(keyOf(id), {
        firstSentAt: first?.firstSentAt ?? sentAt,
        answerLost: first?.answerLost === true || left === 'may-have-written',
        ...(going || first?.wentOnAt !== undefined ? { wentOnAt: first?.wentOnAt ?? sentAt } : {}),
      });
    }
  }

  /**
   * Keep that the delete of `ids` that went at `sentAt` deleted none of them,
   * and goes again later: the org never had their job, or could not lock them.
   */
  held(ids: readonly string[], sentAt: number): void {
    for (const id of ids) {
      const first = this.sent.get(keyOf(id));
      this.sent.set(keyOf(id), {
        firstSentAt: first?.firstSentAt ?? sentAt,
        answerLost: first?.answerLost === true,
        wentOnAt: first?.wentOnAt ?? sentAt,
      });
    }
  }

  /** Forget the sends of `ids`: the org answered the delete of them that went at `sentAt`. */
  answered(ids: readonly string[], sentAt: number): void {
    if (this.sent.size === 0) return;
    for (const id of ids) this.sent.delete(keyOf(id));
    this.backAt = this.sent.size === 0 ? undefined : (this.backAt ?? sentAt);
  }
}

const ofOrgs = new WeakMap<object, BrokenDeletes>();

/** The deletes the network broke of the pass that deletes through `org`. */
export function brokenDeletesOf(org: object): BrokenDeletes {
  let broken = ofOrgs.get(org);
  if (!broken) ofOrgs.set(org, (broken = new BrokenDeletes()));
  return broken;
}
