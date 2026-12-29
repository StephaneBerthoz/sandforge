import type { CompositeReader } from './compositeQueries.js';

/** A reader, and the describes it was answered in full. */
export interface KeptDescribes {
  reader: CompositeReader;
  /** By object: one answered unchanged since the date asked is not among them. */
  bodies: Map<string, unknown>;
  /** An object's describe as kept, or read now: undefined when the org gives none. */
  describeOf: (objectApiName: string) => Promise<unknown>;
}

/**
 * A reader that keeps every describe it is answered in full, by object: the
 * relationships a pass reads the children that come back with a record
 * through, and the estimate counts.
 */
export function keepingDescribes(reader: CompositeReader): KeptDescribes {
  const bodies = new Map<string, unknown>();
  const kept: KeptDescribes = {
    bodies,
    reader: {
      lane: (options) => reader.lane(options),
      tooling: (soql) => reader.tooling(soql),
      calls: () => reader.calls(),
      describe: async (objectApiName, modifiedSince) => {
        const answer = await reader.describe(objectApiName, modifiedSince);
        if ('body' in answer) bodies.set(objectApiName, answer.body);
        return answer;
      },
    },
    describeOf: async (objectApiName) => {
      // Described once, however often its records come back.
      if (!bodies.has(objectApiName)) await kept.reader.describe(objectApiName);
      return bodies.get(objectApiName);
    },
  };
  return kept;
}
