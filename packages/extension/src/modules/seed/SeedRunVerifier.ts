/**
 * The verification of what a Seed run wrote, from what its file keeps:
 * Forge's verification of a run (`RunVerifier`) over the records it created,
 * less what its removals took, and two checks of Seed's own. READ-ONLY: it
 * never writes to the org, and it keeps no value.
 *
 * A seed has no source: its records are drawn, and what a lookup of one was
 * to hold is no record of another org. Read against a source it does not
 * have, its lookups were never checked, and its verdict was partial whatever
 * the target held. They are checked by what they point at instead
 * (`RunToVerify.linksByMembership`), as the run's first line declares them
 * (`SeedRunStart.links`): a record the run created of the parent object, one
 * the org held before the run, or one of the records named by id. A run kept
 * before runs declared them is read from the target's describe: a lookup to
 * an object of the run points at a record of the run, or at one the org held
 * before it, and an empty one is not counted.
 *
 *   - **what the run wrote**: each record read back, recycle bin included;
 *     the lookups of a sample by what they point at; the records changed
 *     since the run; what the run's user created besides in its window, the
 *     contact roles the platform wrote with the run's opportunities, and the
 *     relations it made of its contacts with their accounts, counted with
 *     them; read until two readings agree;
 *   - **contact points**: in every record of the run, the email addresses and
 *     phone numbers someone can be reached at — none expected, a seed drawing
 *     each on a reserved domain or in a range kept for fiction, unless an
 *     import or a clone was told to keep them as read;
 *   - **Knowledge**: the run's article versions online, and the links of its
 *     cases to an article, against what the run said it did when that is
 *     known.
 *
 * Its values are not compared: they would have to be drawn again from the
 * seed, which an AI field does not give back.
 */

import * as z from 'zod';
import type {
  ForgeContactPointKind,
  ForgeRunObjectRecords,
  SeedKnowledgeOutcome,
  SeedKnowledgeVerified,
  SeedRunVerification,
  SyncContactPointsVerified,
  SyncReachableField,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { directRelationsOfContacts } from '../../core/common/directRelations.js';
import {
  ACCOUNT_CONTACT_RELATION,
  OPPORTUNITY_CONTACT_ROLE,
  contactRolesOf,
  madeWithItsOpportunity,
} from '../../core/common/platformRecords.js';
import { contactPointOf } from '../../core/precheck/PIIDetector.js';
import { byIdReadsOf } from '../dataops/archivedActivities.js';
import { idLists, readRecordsById } from '../dataops/RecordRemoval.js';
import {
  RunVerifier,
  verificationTotals,
  type MembershipLink,
  type RunToVerify,
  type RunVerifierDeps,
  type RunVerifyOptions,
  type VerifiedOrg,
} from '../forge/RunVerifier.js';
import { contactPointsInText } from '../forge/stages/ContactPointNeutralizer.js';
import { drawnContactPointOf } from '../forge/stages/contactPointForms.js';
import type { SyncRunKept } from '../sync/SyncRunCreations.js';
import { runAhead, syncRunWrites } from '../sync/SyncRunVerifier.js';
import { ARTICLE_VERSION_OBJECT } from './seedKnowledge.js';
import { OPPORTUNITY } from './seedPlatformRoles.js';

/** The link of a case to an article, and the case it is made from. */
const CASE_ARTICLE = 'CaseArticle';
const CASE = 'Case';

/** An article version online: published. */
const ONLINE = 'Online';

/** The fields of a describe the verification reads: a label is not among them. */
const describedFieldsSchema = z
  .object({
    fields: z.array(
      z
        .object({
          name: z.string(),
          type: z.string(),
          createable: z.boolean().optional(),
          referenceTo: z.array(z.string()).nullish(),
        })
        .loose(),
    ),
  })
  .loose();

/** What a verification of a Seed run is told of it. */
export interface SeedRunToVerify {
  /** The run, as its file or its summary keeps it, with what its removals did. */
  run: SyncRunKept;
  /** What it did with its Knowledge articles, as its result says, when it is known. */
  knowledge?: SeedKnowledgeOutcome;
  /**
   * Whether it kept the emails and phone numbers as read: an import or a
   * clone told so (`SyncRunKept.keepContactPoints`), or a line that says it.
   */
  keepContactPoints?: boolean;
}

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** An API name as Salesforce matches one, whatever its case. */
function nameKey(name: string): string {
  return name.toLowerCase();
}

/**
 * Whether there is anything of a Seed run left to verify: a record it
 * created that no removal took.
 */
export function seedRunLeft(run: Pick<SyncRunKept, 'created' | 'removal'>): boolean {
  return (
    syncRunWrites({ created: run.created, ...(run.removal ? { removal: run.removal } : {}) })
      .length > 0
  );
}

/**
 * The lookups of a run as its first line declares them, each checked by what
 * it points at (`MembershipLink`): a parent of the run, among the records it
 * created of the parent object — none, and an empty lookup holds, there was
 * nothing to point at —; one of the org's own, held before the run or written
 * by it by the time the child was; one of the records named. An object the
 * template gave more than once holds what any of its entries leaves there.
 */
export function declaredMembership(run: Pick<SyncRunKept, 'links' | 'created'>): MembershipLink[] {
  const createdOf = (object: string): string[] =>
    run.created
      .filter((created) => nameKey(created.objectApiName) === nameKey(object))
      .flatMap((created) => created.ids);
  return (run.links ?? []).map((link) => {
    const base = {
      objectApiName: link.objectApiName,
      field: link.field,
      parentObject: link.parentObject,
      parents: link.parents,
    };
    if (link.parents === 'ids') return { ...base, among: link.ids ?? [] };
    const among = [link.parentObject, ...(link.orObjects ?? [])].flatMap(createdOf);
    const emptyHolds = link.mayBeEmpty === true || (link.parents !== 'org' && among.length === 0);
    return {
      ...base,
      among,
      ...(link.parents === 'org' ? { heldBefore: true } : {}),
      ...(emptyHolds ? { emptyHolds: true } : {}),
    };
  });
}

/**
 * Verifies what a Seed run wrote in its target, and says what was found: see
 * the module's comment.
 */
export class SeedRunVerifier {
  constructor(private readonly deps: Pick<RunVerifierDeps, 'target'>) {}

  /** Verify the run and say what was found. */
  async verify(
    input: SeedRunToVerify,
    options: RunVerifyOptions = {},
  ): Promise<SeedRunVerification> {
    const { run } = input;
    const target = this.deps.target;
    const records: ForgeRunObjectRecords[] = syncRunWrites({
      created: run.created,
      ...(run.removal ? { removal: run.removal } : {}),
    }).map(({ objectApiName, created }) => ({ objectApiName, ids: created }));

    // The run's window, from its file's dates on this machine's clock, read
    // on the org's: its first write, and its last.
    const ahead = await runAhead(target, run.clock);
    const firstWrite = Date.parse(run.firstWrittenAt ?? run.startedAt);
    const lastWrite = Date.parse(run.lastWriteAt ?? run.lastWrittenAt ?? run.end?.at ?? '');

    const declared = run.links !== undefined;
    const linksByMembership = declared
      ? declaredMembership(run)
      : await this.describedMembership(records);
    // The contact roles the platform wrote with the run's opportunities, and
    // the relations it made of its contacts with their accounts, as the user
    // the run wrote as: the run's, counted with its records.
    const platformRoles = [
      ...(await this.rolesWithTheirOpportunity(records)),
      ...(await this.relationsWithTheirContact(records)),
    ];

    const toVerify: RunToVerify = {
      records,
      remapTable: Object.fromEntries(platformRoles.map((id) => [id, id])),
      ...(platformRoles.length > 0 ? { withTheirRecord: platformRoles } : {}),
      ...(Number.isFinite(firstWrite)
        ? { runStartedAt: new Date(firstWrite + ahead(firstWrite)) }
        : {}),
      ...(Number.isFinite(lastWrite)
        ? { runRecordedAt: new Date(lastWrite), runRecordedAheadMs: ahead(lastWrite) }
        : {}),
      ...(run.removal?.removalStamps ? { removalStamps: run.removal.removalStamps } : {}),
      ...(run.runUserId ? { runUserId: run.runUserId } : {}),
      linksByMembership,
    };
    const verification = await new RunVerifier({
      target,
      source: {
        unavailable: 'A seed reads no org: its lookups are checked by what they point at.',
      },
    }).verify(toVerify, options);

    // Once the target has settled: the contact points, and the articles.
    const kept = input.keepContactPoints === true || run.keepContactPoints === true;
    const contactPoints = await this.contactPoints(records, kept);
    const knowledge = records.some((r) => r.objectApiName === ARTICLE_VERSION_OBJECT)
      ? await this.knowledge(records, run.removal === undefined ? input.knowledge : undefined)
      : undefined;

    // A value someone can be reached at that the run drew unreachable, a
    // part that could not be read, or fewer articles online or linked than
    // the run said, leaves the run short of what it says.
    const short =
      (!kept && contactPoints.reachable > 0) ||
      contactPoints.unchecked !== undefined ||
      (knowledge !== undefined && knowledgeShort(knowledge));
    return {
      ...verification,
      verdict: verification.verdict === 'verified' && short ? 'partial' : verification.verdict,
      recordsVerdict: verification.verdict,
      linksBy: declared ? 'declared' : 'described',
      contactPoints,
      ...(knowledge ? { knowledge } : {}),
    };
  }

  /**
   * The lookups of a run kept before runs declared them, from the target's
   * describe: each lookup a record may be created with that points at an
   * object of the run. It holds when it points at a record of the run of
   * those objects, or at one the org held before the run; empty, it is not
   * counted, the describe saying nothing of whether the run set it. An object
   * the target will not describe is left to the reading of its records.
   */
  private async describedMembership(
    records: readonly ForgeRunObjectRecords[],
  ): Promise<MembershipLink[]> {
    const objects = new Map(records.map((r) => [nameKey(r.objectApiName), r]));
    const links: MembershipLink[] = [];
    for (const object of records) {
      let fields;
      try {
        fields = describedFieldsSchema.parse(
          await this.deps.target.describe(object.objectApiName),
        ).fields;
      } catch {
        continue;
      }
      for (const field of fields) {
        if (field.type !== 'reference' || field.createable !== true) continue;
        const inRun = (field.referenceTo ?? []).filter((to) => objects.has(nameKey(to)));
        if (inRun.length === 0) continue;
        links.push({
          objectApiName: object.objectApiName,
          field: field.name,
          parentObject: inRun[0],
          parents: 'run-or-org',
          among: inRun.flatMap((to) => objects.get(nameKey(to))?.ids ?? []),
          heldBefore: true,
          emptyHolds: true,
        });
      }
    }
    return links;
  }

  /**
   * The contact roles the platform wrote itself with the run's opportunities
   * (`madeWithItsOpportunity`), each inserted with its contact, that the run
   * did not create: the run's user created them in its window, and they were
   * counted as more than the run wrote. None when they cannot be read.
   */
  private async rolesWithTheirOpportunity(
    records: readonly ForgeRunObjectRecords[],
  ): Promise<string[]> {
    const opportunities = records.find((r) => r.objectApiName === OPPORTUNITY)?.ids ?? [];
    if (opportunities.length === 0) return [];
    const own = new Set(
      records
        .filter((r) => r.objectApiName === OPPORTUNITY_CONTACT_ROLE)
        .flatMap((r) => r.ids.map(recordKey)),
    );
    try {
      const roles = await contactRolesOf(
        async (soql) => (await this.deps.target.query(soql)).records as Record<string, unknown>[],
        opportunities,
      );
      return roles
        .filter((role) => madeWithItsOpportunity(role))
        .flatMap((role) => (typeof role.Id === 'string' ? [role.Id] : []))
        .filter((id) => !own.has(recordKey(id)));
    } catch {
      return [];
    }
  }

  /**
   * The relations the platform made of the run's contacts with their own
   * accounts, of a run that wrote relations of its own: the run's user
   * created them in its window, and they were counted as more than the run
   * wrote. None when they cannot be read.
   */
  private async relationsWithTheirContact(
    records: readonly ForgeRunObjectRecords[],
  ): Promise<string[]> {
    const contacts = records.find((r) => r.objectApiName === 'Contact')?.ids ?? [];
    if (!records.some((r) => r.objectApiName === ACCOUNT_CONTACT_RELATION)) return [];
    try {
      const relations = await directRelationsOfContacts(
        async (soql) => (await this.deps.target.query(soql)).records as Record<string, unknown>[],
        contacts,
        [],
      );
      return relations.flatMap(({ Id }) => (typeof Id === 'string' ? [Id] : []));
    } catch {
      return [];
    }
  }

  /**
   * The email addresses and phone numbers someone can be reached at in the
   * run's records: every record read, two hundred a query, in each field the
   * target lets a record be created with that holds one
   * (`contactPointOf`). An address on a reserved domain, a number in a range
   * kept for fiction, reaches nobody (`drawnContactPointOf`).
   */
  private async contactPoints(
    records: readonly ForgeRunObjectRecords[],
    kept: boolean,
  ): Promise<SyncContactPointsVerified> {
    let read = 0;
    const reachable: SyncReachableField[] = [];
    let unchecked: string | undefined;
    for (const { objectApiName, ids } of records) {
      if (ids.length === 0) continue;
      try {
        const described = describedFieldsSchema.parse(
          await this.deps.target.describe(objectApiName),
        );
        const points = described.fields.flatMap((f) => {
          const kind: ForgeContactPointKind | undefined = contactPointOf(f.name, f.type);
          if (!kind || f.createable !== true) return [];
          const type = f.type.toLowerCase();
          return [{ field: f.name, kind, typed: type === 'email' || type === 'phone' }];
        });
        if (points.length === 0) continue;
        const rows = await readRecordsById(
          byIdReadsOf(this.deps.target, objectApiName),
          objectApiName,
          points.map((point) => point.field),
          ids,
        );
        read += rows.length;
        for (const point of points) {
          let values = 0;
          for (const row of rows) {
            const value = row[point.field];
            if (typeof value !== 'string' || value.trim() === '') continue;
            const found = point.typed ? [value] : contactPointsInText(point.kind, value);
            values += found.filter((one) => drawnContactPointOf(one) === undefined).length;
          }
          if (values > 0) reachable.push({ objectApiName, field: point.field, values });
        }
      } catch (err: unknown) {
        unchecked ??= `${objectApiName}: ${extractErrorMessage(err)}`;
      }
    }
    return {
      ...(kept ? { kept: true } : {}),
      records: read,
      reachable: reachable.reduce((sum, field) => sum + field.values, 0),
      fields: reachable,
      ...(unchecked !== undefined ? { unchecked } : {}),
    };
  }

  /**
   * The run's article versions the target holds, those online, and the links
   * of its cases to an article, against what the run said it published and
   * linked (`said`), when that is known and no removal took records of the
   * run since.
   */
  private async knowledge(
    records: readonly ForgeRunObjectRecords[],
    said: SeedKnowledgeOutcome | undefined,
  ): Promise<SeedKnowledgeVerified> {
    const versions = records.find((r) => r.objectApiName === ARTICLE_VERSION_OBJECT)?.ids ?? [];
    const cases = records.find((r) => r.objectApiName === CASE)?.ids ?? [];
    const expected = {
      ...(said?.publish ? { publishedSaid: said.publish.done } : {}),
      ...(said?.links ? { linkedSaid: said.links.done } : {}),
    };
    try {
      const rows = await readRecordsById(
        this.deps.target,
        ARTICLE_VERSION_OBJECT,
        ['PublishStatus'],
        versions,
      );
      const linked = await countLinks(this.deps.target, cases);
      return {
        articles: rows.length,
        published: rows.filter((row) => row.PublishStatus === ONLINE).length,
        linked,
        ...expected,
      };
    } catch (err: unknown) {
      return {
        articles: 0,
        published: 0,
        linked: 0,
        ...expected,
        unchecked: extractErrorMessage(err),
      };
    }
  }
}

/** The links of `cases` to an article the target holds, counted two hundred cases a query. */
async function countLinks(target: VerifiedOrg, cases: readonly string[]): Promise<number> {
  let linked = 0;
  for (const list of idLists(cases)) {
    linked += (await target.query(`SELECT Id FROM ${CASE_ARTICLE} WHERE CaseId IN (${list})`))
      .totalSize;
  }
  return linked;
}

/** Whether the articles fall short of what the run said, or could not be read. */
function knowledgeShort(knowledge: SeedKnowledgeVerified): boolean {
  return (
    knowledge.unchecked !== undefined ||
    knowledge.published < (knowledge.publishedSaid ?? 0) ||
    knowledge.linked < (knowledge.linkedSaid ?? 0)
  );
}

/**
 * A verification's counts, every object together, as the audit trail keeps
 * them: Forge's (`verificationTotals`), with the contact points someone can be
 * reached at and the articles online and linked. Counts only.
 */
export function seedVerificationTotals(verification: SeedRunVerification): Record<string, number> {
  return {
    ...verificationTotals(verification),
    reachableContactPoints: verification.contactPoints.reachable,
    ...(verification.knowledge
      ? {
          articlesPublished: verification.knowledge.published,
          casesLinked: verification.knowledge.linked,
        }
      : {}),
  };
}
