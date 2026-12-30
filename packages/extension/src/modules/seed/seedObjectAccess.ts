/**
 * What an org lets a seed do with each object it names: create its records,
 * or not, and why — the panel and the command line read it the same way.
 *
 * A built-in template wrote a hundred Knowledge articles into orgs without
 * Knowledge, where `Knowledge__kav` does not exist: every insert was refused
 * and the run ended partial on objects nobody could have written. A campaign
 * is the same for a user without the Marketing User box, which a template
 * cannot assume: the org's describe lists the object, its insert refuses the
 * user.
 */

import { seedDependencies, type SeedTemplate } from '@sandforge/shared';
import type { SeedObjectAccess } from './SeedOrchestrator.js';

/** The part of a connection the reader needs. */
export interface ObjectAccessConnection {
  describeGlobal(): Promise<{ sobjects: Array<{ name: string; createable?: boolean }> }>;
  query(soql: string): PromiseLike<{ records: Array<Record<string, unknown>> }>;
  identity(): Promise<{ user_id: string }>;
}

/** An article version of Salesforce Knowledge, `Knowledge__kav` and its kind. */
const ARTICLE_OBJECT = /__kav$/i;

const CAMPAIGN = 'Campaign';

/** What the org lacks when it has no such object, for the objects a feature brings; what to check for any other. */
function whyAbsent(objectApiName: string): string {
  return ARTICLE_OBJECT.test(objectApiName)
    ? KNOWLEDGE_NOT_SHOWN
    : WHAT_TO_CHECK_OF_AN_ABSENT_OBJECT;
}

/**
 * What Knowledge asks before a seed can write an article, said with how to
 * turn it on. An org answers alike for Knowledge turned off and for a user
 * who sees none of it.
 */
export const KNOWLEDGE_NOT_SHOWN =
  'Salesforce Knowledge is not turned on in it, or the user this seed runs as sees none of it: ' +
  'tick Knowledge User on that user (Setup > Users), then enable it in Setup > Knowledge ' +
  'Settings, or, where it is on, give that user Read and Create on Knowledge in a permission set';

/** What an article asks of the user, in an org whose Knowledge the user sees. */
export const ARTICLE_CREATE =
  'an article needs the Knowledge User box ticked on the user, in Setup > Users, and Create on ' +
  'Knowledge in a permission set';

/**
 * What to check of an object the org does not show the user, whose API name
 * may be wrong as the object may be out of reach: the name alone, said to be
 * missing, left a typo and a package to install looking the same.
 */
export const WHAT_TO_CHECK_OF_AN_ABSENT_OBJECT =
  "check its API name (a custom object's ends in __c, its package's prefix first), that the " +
  'package it comes from is installed, and that the user this seed runs as has access to it';

const MARKETING_USER =
  'a campaign needs the Marketing User box ticked on the user, in Setup > Users';

/** A user id as the identity call gives it, before it becomes query text. */
const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/**
 * A reader of what the org lets a seed do with an object, reading the org's
 * object list once, and the running user's Marketing User box once, when a
 * campaign is asked about. A read that fails tells nothing: the object is
 * taken for createable, and the platform answers the insert.
 */
export function seedObjectAccess(
  conn: ObjectAccessConnection,
): (objectApiName: string) => Promise<SeedObjectAccess> {
  let objects: Promise<Map<string, boolean>> | undefined;
  let marketingUser: Promise<boolean> | undefined;
  return async (objectApiName) => {
    objects ??= conn
      .describeGlobal()
      .then(
        (answer) =>
          new Map(answer.sobjects.map((s) => [s.name.toLowerCase(), s.createable === true])),
      );
    const createable = (await objects).get(objectApiName.toLowerCase());
    if (createable === undefined) return { access: 'absent', reason: whyAbsent(objectApiName) };
    if (objectApiName === CAMPAIGN) {
      marketingUser ??= isMarketingUser(conn);
      if (!createable || !(await marketingUser)) {
        return { access: 'readOnly', reason: MARKETING_USER };
      }
    }
    if (createable) return { access: 'createable' };
    // Create on Knowledge alone gives a user no article without the box beside it.
    return ARTICLE_OBJECT.test(objectApiName)
      ? { access: 'readOnly', reason: ARTICLE_CREATE }
      : { access: 'readOnly' };
  };
}

/**
 * The template a seed's storage gate and its fit count: without its optional
 * objects the org takes no record of, nor the objects that hang from them,
 * which the run skips. Counted, an org without Knowledge had the fit cut its
 * other objects to make room for a hundred articles it would never hold, and
 * name them in its table. Reads the org only for a template that has one; a
 * read that fails tells nothing, and the object is counted.
 */
export async function templateTheOrgTakes<T extends Pick<SeedTemplate, 'objects' | 'relations'>>(
  template: T,
  access: (objectApiName: string) => Promise<SeedObjectAccess>,
): Promise<T> {
  const closed = new Set<string>();
  for (const { objectApiName, optional } of template.objects) {
    if (optional !== true) continue;
    try {
      if ((await access(objectApiName)).access !== 'createable') closed.add(objectApiName);
    } catch {
      // Nothing can tell: the run asks the org the same, and goes on the same.
    }
  }
  if (closed.size === 0) return template;
  // What hangs from a closed object is skipped with it, as the run skips an
  // object whose parents wrote nothing (`seedDependencies`), and what hangs
  // from that in turn. Kept, a campaign's members lost only their relation:
  // counted as a root, the gate refused a seed that fit, and the fit cut the
  // other objects for members the run never wrote.
  for (let grew = true; grew;) {
    grew = false;
    for (const object of template.objects) {
      if (closed.has(object.objectApiName)) continue;
      if (seedDependencies(object, template.relations).some((name) => closed.has(name))) {
        closed.add(object.objectApiName);
        grew = true;
      }
    }
  }
  return {
    ...template,
    objects: template.objects.filter((object) => !closed.has(object.objectApiName)),
    ...(template.relations
      ? {
          relations: template.relations.filter(
            ({ childObject, parentObject }) =>
              !closed.has(childObject) && !closed.has(parentObject),
          ),
        }
      : {}),
  };
}

/** Whether the running user may work with campaigns; yes when the org will not say. */
async function isMarketingUser(conn: ObjectAccessConnection): Promise<boolean> {
  try {
    const { user_id: userId } = await conn.identity();
    if (!USER_ID.test(userId)) return true;
    const answer = await conn.query(
      `SELECT UserPermissionsMarketingUser FROM User WHERE Id = '${userId}'`,
    );
    return answer.records[0]?.['UserPermissionsMarketingUser'] !== false;
  } catch {
    return true;
  }
}
