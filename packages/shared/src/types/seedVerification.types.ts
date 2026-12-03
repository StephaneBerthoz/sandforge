import type { ForgeRunVerification } from './forge.types.js';
import type { SyncContactPointsVerified } from './syncVerification.types.js';

/**
 * What a Seed run's Knowledge articles came to, read back once the target
 * has settled: its article versions, those online, and the links of its
 * cases to an article (`CaseArticle`), each against what the run said it
 * did (`SeedKnowledgeOutcome`) when that is known. Counts alone.
 */
export interface SeedKnowledgeVerified {
  /** The run's article versions the target holds. */
  articles: number;
  /** Of them, those online: published. */
  published: number;
  /** What the run said it published, when its result is known. */
  publishedSaid?: number;
  /** The links of the run's cases to an article the target holds. */
  linked: number;
  /** What the run said it linked, when its result is known. */
  linkedSaid?: number;
  /** Why they could not be read, when they could not. */
  unchecked?: string;
}

/**
 * What the verification of a Seed run found (`SeedRunVerifier`): Forge's
 * verification of what a run wrote — presence, recycle bin included; the
 * records changed since the run; what the run's user created besides in its
 * window; read until two readings agree — with the lookups of a sample
 * checked by what each points at, there being no source to read them from;
 * the email addresses and phone numbers someone can be reached at; and the
 * Knowledge articles it published and linked. Its values are not compared:
 * they would have to be drawn again.
 */
export interface SeedRunVerification extends ForgeRunVerification {
  /**
   * What the records alone come to — there, their lookups, read until two
   * readings agree —: `verdict` is partial too when a contact point someone
   * can be reached at is one the run drew unreachable, or when the contact
   * points or the articles could not be read, or fall short of what the run
   * said.
   */
  recordsVerdict: ForgeRunVerification['verdict'];
  /**
   * How the lookups were checked: as the run declared them at its start
   * (`declared`, its relations and reference rules), or, a run kept before
   * runs declared them, from the target's describe (`described`): a lookup
   * to an object of the run then points at a record of the run or one the
   * org held before it, and an empty one is not counted.
   */
  linksBy: 'declared' | 'described';
  /** The contact points of the run's records someone can be reached at. */
  contactPoints: SyncContactPointsVerified;
  /** Its Knowledge articles, when it wrote any. */
  knowledge?: SeedKnowledgeVerified;
}
