/**
 * The records someone changed while a call of a run waited to go again
 * (`core/connection/sentAgain.ts`), told to what keeps the run.
 *
 * The connection tells such an edit from the run's own write as it happens,
 * and leaves the record as it is. Nothing tells it afterwards when the hand is
 * the run's own user, in another window or in an integration: the org dates
 * both within the run, by one user. A removal then gave back the values from
 * before over what someone had just emptied, and deleted a record of the run
 * they had worked on. So what keeps a run listens as it writes
 * ({@link listensForChanges}), keeps these ids with it, and the act that takes
 * the run back holds them as changed since.
 *
 * The connection knows no run: it says the change within the calls it is made
 * from, and what listens there hears it. A run of the panel is listened to
 * within the message that started it, a step of a pipeline within its step
 * and the pipeline's, a command everywhere in its process, which it is.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** Told of the records of an object someone changed as the run wrote, by their ids. */
export type TellingChanged = (objectApiName: string, ids: readonly string[]) => void;

/** What listens within a run, and the run it is made within. */
interface Listening {
  readonly here: Set<TellingChanged>;
  readonly around?: Listening;
}

const within = new AsyncLocalStorage<Listening>();

/** What listens outside of any run of the process: to all of it. */
const everywhere = new Set<TellingChanged>();

/**
 * Do `work`, a run of its own or a part of one: what listens from within hears
 * of its calls alone, and `tell` too when there is one.
 */
export function listenedTo<T>(work: () => T, tell?: TellingChanged): T {
  const around = within.getStore();
  return within.run({ here: new Set(tell ? [tell] : []), ...(around ? { around } : {}) }, work);
}

/**
 * Hear of each record someone changes as the run this is called within
 * writes, wherever in it the call is made; outside of a run, as the process does.
 *
 * @returns What stops listening.
 */
export function listensForChanges(tell: TellingChanged): () => void {
  const listeners = within.getStore()?.here ?? everywhere;
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

/** Say that someone changed `ids` as the run this is called within wrote. */
export function changedAsItWrote(objectApiName: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const told = new Set(everywhere);
  for (let at = within.getStore(); at; at = at.around) for (const tell of at.here) told.add(tell);
  for (const tell of told) tell(objectApiName, ids);
}

/** Those records of a run, each once, in the order they were told. */
export class ChangedAsItWrote {
  private readonly byKey = new Map<string, string>();
  private stopListening: () => void = () => undefined;

  /** @param onNew - Handed the records not told before, as they are. */
  constructor(private readonly onNew: TellingChanged = () => undefined) {}

  /** Those of the run this is called within, from now on: see {@link listensForChanges}. */
  static heard(onNew?: TellingChanged): ChangedAsItWrote {
    const theirs = new ChangedAsItWrote(onNew);
    theirs.stopListening = listensForChanges(theirs.tell);
    return theirs;
  }

  /** Hear no more: the run writes nothing more. */
  readonly stop = (): void => this.stopListening();

  /** Keep `ids`, and hand on those not kept yet. */
  readonly tell: TellingChanged = (objectApiName, ids) => {
    const fresh = [...new Map(ids.map((id) => [id.slice(0, 15), id]))].filter(
      ([key]) => !this.byKey.has(key),
    );
    for (const [key, id] of fresh) this.byKey.set(key, id);
    if (fresh.length > 0) {
      this.onNew(
        objectApiName,
        fresh.map(([, id]) => id),
      );
    }
  };

  /** Keep `ids` no more: the run wrote over them since, on the word of who it asked. */
  forget(ids: readonly string[]): void {
    for (const id of ids) this.byKey.delete(id.slice(0, 15));
  }

  /** Their ids. */
  get ids(): string[] {
    return [...this.byKey.values()];
  }

  /** What a run says of them, in its result or its file: nothing when there is none. */
  get kept(): { changedAsItWrote?: string[] } {
    return this.byKey.size > 0 ? { changedAsItWrote: this.ids } : {};
  }
}
