import type { Connection } from 'jsforce';

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import type { ClassifiedField } from './fieldClassification.js';
import { classifiedFieldsOf, holdsPersonAccountFields } from './fieldClassification.js';
import type { ObjectFieldDefinitions, ToolingRead } from './fieldDefinitions.js';
import { readFieldDefinitions } from './fieldDefinitions.js';

/** How the org classifies the fields of one object. */
export interface ObjectClassification {
  /** The fields its classification designates as personal, by API name in lower case. */
  fields: Map<string, ClassifiedField>;
  /**
   * The org's answer when it refused the read: nothing may be concluded from the
   * fields' absence. Account, whose people's fields Contact classifies, keeps
   * beside it those classified on Account itself.
   */
  refused?: string;
}

/** The classification of some objects, and the Tooling requests it took. */
export interface OrgClassificationRead {
  /** By object as given. */
  objects: Map<string, ObjectClassification>;
  /** Tooling requests sent: one per object, and one more for Contact behind person accounts. */
  requests: number;
  /**
   * What `FieldDefinition` answered for each object asked, by object as
   * given: another reader of the same fields — what field history tracks —
   * takes it from here rather than ask the org again. Absent from a read
   * that sent no statement.
   */
  definitions?: Map<string, ObjectFieldDefinitions>;
}

/** A read whose every object the org refused with the same answer, said once. */
export function refusedAll(objects: readonly string[], message: string): OrgClassificationRead {
  return {
    objects: new Map(objects.map((o) => [o, { fields: new Map(), refused: message }])),
    requests: 0,
  };
}

/**
 * Reads how the org classifies the fields of each object, through
 * `readFieldDefinitions`: one Tooling request for up to ten objects. When Account holds
 * a person account's fields, whose classification is Contact's, Contact is
 * read too — one request more, counted — unless it was asked for already.
 *
 * A refusal is kept per object, and the others are read all the same. That of
 * Contact is Account's too in an org with person accounts.
 *
 * @param read - The org's Tooling reads; absent, every object stands refused.
 * @param objectApiNames - The objects to read.
 */
export async function readOrgClassification(
  read: ToolingRead | undefined,
  objectApiNames: readonly string[],
): Promise<OrgClassificationRead> {
  const asked = [...new Set(objectApiNames)];
  if (read === undefined) {
    return refusedAll(asked, 'The org connection cannot read the Tooling API.');
  }
  let definitions: Map<string, ObjectFieldDefinitions>;
  let requests: number;
  try {
    ({ objects: definitions, requests } = await readFieldDefinitions(read, asked));
  } catch (err: unknown) {
    return refusedAll(asked, extractErrorMessage(err));
  }
  const accountName = asked.find((o) => o.toLowerCase() === 'account');
  const account = accountName !== undefined ? definitions.get(accountName) : undefined;
  const ofPeople = account !== undefined && holdsPersonAccountFields(account);
  let contact = asked
    .filter((o) => o.toLowerCase() === 'contact')
    .map((o) => definitions.get(o))
    .find((d) => d !== undefined);
  if (ofPeople && contact === undefined) {
    const behind = await readFieldDefinitions(read, ['Contact']);
    requests += behind.requests;
    contact = behind.objects.get('Contact');
  }
  const objects = new Map<string, ObjectClassification>();
  for (const objectApiName of asked) {
    const defs = definitions.get(objectApiName);
    if (defs === undefined || defs.refused !== undefined) {
      objects.set(objectApiName, {
        fields: new Map(),
        refused: defs?.refused ?? 'The org did not answer for this object.',
      });
      continue;
    }
    // The fields of its people are classified on Contact alone: without
    // Contact's answer, what Account says of them is no answer.
    const unsaid = ofPeople && defs === account ? contact?.refused : undefined;
    objects.set(objectApiName, {
      fields: classifiedFieldsOf(
        objectApiName,
        defs,
        contact?.refused === undefined ? contact : undefined,
      ),
      ...(unsaid !== undefined ? { refused: unsaid } : {}),
    });
  }
  return { objects, requests, definitions };
}

/** A connection's Tooling query and its next pages, as `readOrgClassification` reads through. */
export function toolingReadOf(conn: Pick<Connection, 'tooling'>): ToolingRead {
  return {
    query: async (soql) => conn.tooling.query<Record<string, unknown>>(soql),
    more: async (url) => conn.tooling.queryMore<Record<string, unknown>>(url),
  };
}
