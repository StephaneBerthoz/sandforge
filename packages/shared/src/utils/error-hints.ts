/**
 * The one catalogue of the errors SandForge explains: what a Salesforce status
 * code, or one of SandForge's own, means, and what to do next, as a pair of
 * i18n keys every module resolves in the interface language.
 *
 * There were three. The extension kept a table of 29 codes, in English,
 * behind a VS Code notification; Forge kept its own of other codes, in six
 * languages, under each error; the Seed results a third. They covered
 * different codes and gave conflicting advice for the same one —
 * DUPLICATE_VALUE was "use a unique value" in the notification and "delete
 * the records the earlier run created" under the error — and every module but
 * Forge showed the raw code and the org's English with no next step.
 *
 * A hint is worded for any module unless the module's own work changes what
 * to do: Forge clones source records, so its hints speak of the clone, of
 * Review's tabs and of retrying the failed objects; a seed generates every
 * value, so what it says to do is about the rules it generates them by. Those
 * two modules carry their own wording of the codes they differ on; every
 * other module reads the shared one.
 *
 * Every key is written out whole: the i18n sweep reports a key no source file
 * names, and a key assembled from a slug is one.
 */

import type { ConnectionFacts } from '../types/connectionFacts.types.js';
import { GOVERNOR_LIMIT, NOT_A_BATCH_LIMIT } from './governor-limit.js';
import {
  ACTIVATED_CONTRACT,
  ACTIVATED_ORDER,
  CURRENCY_NOT_ACTIVE,
  PERSON_CONTACT_SENT,
  PRIVATE_CONTACT_RELATED,
} from './refusal-advice.js';
import { tlsRefusalIn } from './tls-refusal.js';

/** How much an error costs the run, which tints its hint. */
export type ErrorHintSeverity = 'info' | 'warning' | 'error';

/** The modules whose work changes what a hint says to do. */
export type ErrorHintModule = 'forge' | 'seed';

/** What the catalogue makes of an error, ready for i18next's `t()`. */
export interface ErrorHint {
  /** The status code read, or a SandForge-specific one. */
  code: string;
  /** What the error means; absent for a code the catalogue does not know. */
  explanationKey?: string;
  /** What to do next; absent for a code the catalogue does not know. */
  actionKey?: string;
  /** The interpolation variables of the keys. */
  vars?: Record<string, string | number>;
  severity: ErrorHintSeverity;
  /** A page that says more: the Forge guide's row, or a search of Salesforce Help. */
  docUrl?: string;
  /** Which of the two `docUrl` is, which names its link. */
  docKind?: 'guide' | 'search';
}

/**
 * The Forge guide, at the address the Marketplace README links it by: the
 * public-links check fetches that address anonymously before every release,
 * as a reader would. The anchor after it is read by the browser alone, and
 * never reaches the server.
 */
export const FORGE_GUIDE_URL =
  'https://github.com/StephaneBerthoz/sandforge/blob/master/docs/forge-quickstart.md';

/**
 * Salesforce Help's search, which reads its query from the part after `#`.
 * A code the catalogue has no entry for is linked here rather than explained
 * by repeating the org's own words, which the page already shows.
 */
export const SALESFORCE_HELP_SEARCH_URL =
  'https://help.salesforce.com/s/search-result?language=en_US';

/** The search of Salesforce Help for one status code. */
export function helpSearchUrlOf(code: string): string {
  return `${SALESFORCE_HELP_SEARCH_URL}#q=${encodeURIComponent(code)}`;
}

/**
 * The codes the guide's table of common errors has a row for, each row under
 * an anchor of its own (`guideAnchorOf`). A Forge hint links its row; a code
 * with no row gets no guide link, never one to a row about something else.
 */
const CODES_IN_THE_GUIDE: ReadonlySet<string> = new Set([
  'DUPLICATE_VALUE',
  'INVALID_CROSS_REFERENCE_KEY',
  'REQUIRED_FIELD_MISSING',
  'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
  'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
  'FIELD_INTEGRITY_EXCEPTION',
  'FIELD_FILTER_VALIDATION_EXCEPTION',
  'DUPLICATES_DETECTED',
  'INACTIVE_OWNER_OR_USER',
  'ENTITY_IS_DELETED',
  'UNABLE_TO_LOCK_ROW',
  'REQUEST_LIMIT_EXCEEDED',
  'INVALID_SESSION_ID',
  'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
  'NUMBER_OUTSIDE_VALID_RANGE',
  'MALFORMED_ID',
  'CANNOT_EXECUTE_FLOW_TRIGGER',
]);

/**
 * The anchor of a code's row in the guide's table: the code in lower case,
 * hyphenated, after `error-` — never a heading's slug, which a renamed
 * heading would change.
 */
export function guideAnchorOf(code: string): string {
  return `error-${code.toLowerCase().replace(/_/g, '-')}`;
}

/** The explanation and action keys of one wording of a hint. */
type HintKeys = readonly [explanationKey: string, actionKey: string];

/** One error the catalogue explains. */
interface Entry {
  severity: ErrorHintSeverity;
  /** The wording any module reads. */
  keys: HintKeys;
  /** Forge's own wording, where cloning a source record changes what to do. */
  forge?: HintKeys;
  /** What a seed does about it, the explanation being the shared one. */
  seedAction?: string;
  /**
   * Whether the code is SandForge's own rather than the platform's: no search
   * of Salesforce Help is linked for it.
   */
  own?: true;
  /**
   * Whether a panel words the error with these keys in place of the host's
   * message (`panelWordingOf`): the hint would then say it a second time.
   */
  wordsTheMessage?: true;
  /**
   * The explanation that names the org or the proxy of a connection that
   * failed, where the host said each of `facts` beside the code: it stands in
   * place of a message that named them.
   */
  named?: { key: string; facts: ReadonlyArray<keyof ConnectionFacts> };
}

/**
 * The errors the catalogue explains, by code. Message-specific wordings of a
 * code — a record type refused under INVALID_CROSS_REFERENCE_KEY, an object
 * that takes no insert under CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY — are in
 * {@link VARIANTS}.
 */
const CATALOGUE: Readonly<Record<string, Entry>> = {
  // Salesforce refuses a price in a custom price book until the product has
  // one in the standard book. Met against a real org, and the code on its own
  // says nothing about what to do next.
  STANDARD_PRICE_NOT_DEFINED: {
    severity: 'warning',
    keys: ['errors.standardPriceMissing.explanation', 'errors.standardPriceMissing.action'],
    forge: [
      'errors.standardPriceMissing.forge.explanation',
      'errors.standardPriceMissing.forge.action',
    ],
    seedAction: 'errors.standardPriceMissing.seed.action',
  },
  DUPLICATE_VALUE: {
    severity: 'warning',
    keys: ['errors.duplicateValue.explanation', 'errors.duplicateValue.action'],
    forge: ['errors.duplicateValue.forge.explanation', 'errors.duplicateValue.forge.action'],
    seedAction: 'errors.duplicateValue.seed.action',
  },
  INVALID_CROSS_REFERENCE_KEY: {
    severity: 'info',
    keys: ['errors.invalidCrossReferenceKey.explanation', 'errors.invalidCrossReferenceKey.action'],
    forge: [
      'errors.invalidCrossReferenceKey.forge.explanation',
      'errors.invalidCrossReferenceKey.forge.action',
    ],
  },
  // Not a platform code: a run's own, for the records it held back before
  // writing because the running user cannot use the record type they carry
  // — Sync and Autopilot those records alone, a clone the whole object. The
  // message names the type and the count; the hint says what holding back
  // cost and what to change.
  RECORD_TYPE_UNAVAILABLE: {
    severity: 'error',
    own: true,
    keys: ['errors.recordTypeHeldBack.explanation', 'errors.recordTypeHeldBack.action'],
    forge: [
      'errors.recordTypeHeldBack.forge.explanation',
      'errors.recordTypeHeldBack.forge.action',
    ],
  },
  REQUIRED_FIELD_MISSING: {
    severity: 'error',
    keys: ['errors.requiredFieldMissing.explanation', 'errors.requiredFieldMissing.action'],
    forge: [
      'errors.requiredFieldMissing.forge.explanation',
      'errors.requiredFieldMissing.forge.action',
    ],
    seedAction: 'errors.requiredFieldMissing.seed.action',
  },
  // A Forge refusal that names a field the row gives a value to has the row
  // written again without it, as a validation rule's does: a record type never
  // given values of a field takes none, which the check before the write
  // cannot read. What is left could not be.
  INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: {
    severity: 'warning',
    keys: ['errors.invalidPicklist.explanation', 'errors.invalidPicklist.action'],
    forge: ['errors.invalidPicklist.forge.explanation', 'errors.invalidPicklist.forge.action'],
    seedAction: 'errors.invalidPicklist.seed.action',
  },
  FIELD_CUSTOM_VALIDATION_EXCEPTION: {
    severity: 'warning',
    keys: ['errors.fieldCustomValidation.explanation', 'errors.fieldCustomValidation.action'],
    forge: [
      'errors.fieldCustomValidation.forge.explanation',
      'errors.fieldCustomValidation.forge.action',
    ],
    seedAction: 'errors.fieldCustomValidation.seed.action',
  },
  INVALID_FIELD_FOR_INSERT_UPDATE: {
    severity: 'error',
    keys: ['errors.invalidFieldForInsert.explanation', 'errors.invalidFieldForInsert.action'],
  },
  FIELD_INTEGRITY_EXCEPTION: {
    severity: 'error',
    keys: ['errors.fieldIntegrity.explanation', 'errors.fieldIntegrity.action'],
  },
  // Every refusal under this code but an object that takes no insert, a
  // limit the call hit and a lock a trigger's update met (variants) is the
  // org's own automation — a trigger, a Flow, a process — failing on the
  // record: told to leave the object out, the reader was sent away from the
  // one thing to fix.
  CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: {
    severity: 'error',
    keys: ['errors.automationRefused.explanation', 'errors.automationRefused.action'],
    forge: ['errors.automationRefused.forge.explanation', 'errors.automationRefused.forge.action'],
  },
  INSUFFICIENT_ACCESS_OR_READONLY: {
    severity: 'error',
    keys: ['errors.insufficientAccess.explanation', 'errors.insufficientAccess.action'],
  },
  INSUFFICIENT_ACCESS: {
    severity: 'error',
    keys: ['errors.insufficientAccess.explanation', 'errors.insufficientAccess.action'],
  },
  STORAGE_LIMIT_EXCEEDED: {
    severity: 'error',
    keys: ['errors.storageLimit.explanation', 'errors.storageLimit.action'],
    seedAction: 'errors.storageLimit.seed.action',
  },
  INVALID_TYPE: {
    severity: 'error',
    keys: ['errors.invalidType.explanation', 'errors.invalidType.action'],
    forge: ['errors.invalidType.forge.explanation', 'errors.invalidType.forge.action'],
  },
  NOT_FOUND: {
    severity: 'warning',
    keys: ['errors.notFound.explanation', 'errors.notFound.action'],
    forge: ['errors.notFound.forge.explanation', 'errors.notFound.forge.action'],
  },
  STRING_TOO_LONG: {
    severity: 'warning',
    keys: ['errors.stringTooLong.explanation', 'errors.stringTooLong.action'],
    forge: ['errors.stringTooLong.forge.explanation', 'errors.stringTooLong.forge.action'],
  },
  // A lookup the target lets be empty is written again by Forge without it,
  // as a validation rule's field is: what fails with it is a lookup the
  // target requires, or a row refused for something else as well.
  FIELD_FILTER_VALIDATION_EXCEPTION: {
    severity: 'warning',
    keys: ['errors.lookupFilter.explanation', 'errors.lookupFilter.action'],
    forge: ['errors.lookupFilter.forge.explanation', 'errors.lookupFilter.forge.action'],
  },
  // Every write sends the header that saves past a rule set to Allow: what
  // still comes back is a rule set to Block.
  DUPLICATES_DETECTED: {
    severity: 'warning',
    keys: ['errors.duplicateRule.explanation', 'errors.duplicateRule.action'],
    forge: ['errors.duplicateRule.forge.explanation', 'errors.duplicateRule.forge.action'],
    seedAction: 'errors.duplicateRule.seed.action',
  },
  // A Forge clone of a record leaves OwnerId out unless an owner mapping sets
  // it, and any clone leaves out an owner the target holds inactive; a
  // mapping to an inactive user stops the run first (OWNER_MAP_INACTIVE). The
  // inactive user comes from the target's own assignment rules and Flows, or
  // from an audit field.
  INACTIVE_OWNER_OR_USER: {
    severity: 'error',
    keys: ['errors.inactiveUser.explanation', 'errors.inactiveUser.action'],
    forge: ['errors.inactiveUser.forge.explanation', 'errors.inactiveUser.forge.action'],
  },
  ENTITY_IS_DELETED: {
    severity: 'warning',
    keys: ['errors.entityDeleted.explanation', 'errors.entityDeleted.action'],
    forge: ['errors.entityDeleted.forge.explanation', 'errors.entityDeleted.forge.action'],
  },
  // Another transaction held the row or its parent: the same write goes
  // through once it lets go.
  UNABLE_TO_LOCK_ROW: {
    severity: 'warning',
    keys: ['errors.rowLocked.explanation', 'errors.rowLocked.action'],
    forge: ['errors.rowLocked.forge.explanation', 'errors.rowLocked.forge.action'],
  },
  // Refused for the whole call, not for a row: every request after it is
  // refused alike until the org's count frees some.
  REQUEST_LIMIT_EXCEEDED: {
    severity: 'error',
    keys: ['errors.requestLimit.explanation', 'errors.requestLimit.action'],
    forge: ['errors.requestLimit.forge.explanation', 'errors.requestLimit.forge.action'],
  },
  // jsforce sends a query in the URL of a GET, and Salesforce refuses one
  // past some 15 000 characters: 414, URI Too Long, or 431, Request Header
  // Fields Too Large, which a scratch org answered. jsforce names the refusal
  // after the status. SandForge's own reads name a wide object's fields in
  // groups that fit, so what is left to meet it is a query or a filter
  // written long.
  ERROR_HTTP_414: {
    severity: 'error',
    keys: ['errors.uriTooLong.explanation', 'errors.uriTooLong.action'],
  },
  ERROR_HTTP_431: {
    severity: 'error',
    keys: ['errors.uriTooLong.explanation', 'errors.uriTooLong.action'],
  },
  // The session the extension holds for the org was refused: nothing the run
  // changes gets past it, and the org has to be connected again — by the
  // Reconnect button its card on Organizations carries.
  INVALID_SESSION_ID: {
    severity: 'error',
    keys: ['errors.sessionExpired.explanation', 'errors.sessionExpired.action'],
  },
  INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: {
    severity: 'error',
    keys: ['errors.crossReferenceAccess.explanation', 'errors.crossReferenceAccess.action'],
    forge: [
      'errors.crossReferenceAccess.forge.explanation',
      'errors.crossReferenceAccess.forge.action',
    ],
  },
  NUMBER_OUTSIDE_VALID_RANGE: {
    severity: 'warning',
    keys: ['errors.numberOutOfRange.explanation', 'errors.numberOutOfRange.action'],
    forge: ['errors.numberOutOfRange.forge.explanation', 'errors.numberOutOfRange.forge.action'],
  },
  MALFORMED_ID: {
    severity: 'error',
    keys: ['errors.malformedId.explanation', 'errors.malformedId.action'],
    forge: ['errors.malformedId.forge.explanation', 'errors.malformedId.forge.action'],
  },
  // A Flow of the org failing on save. The org's deliverability is not a
  // cause, whatever Salesforce Help says of the Send Email action: rehearsed
  // on a Developer Edition switched to System email only and to No access,
  // a contact whose Flow sends with a template saved, its email held back
  // without an error. Past the emails the org has left today, a Flow that
  // sends does fail, and the record with it.
  CANNOT_EXECUTE_FLOW_TRIGGER: {
    severity: 'error',
    keys: ['errors.flowFailed.explanation', 'errors.flowFailed.action'],
    forge: ['errors.flowFailed.forge.explanation', 'errors.flowFailed.forge.action'],
    seedAction: 'errors.flowFailed.seed.action',
  },
  // Every removal meets it: a record other records still point at, or one a
  // before-delete trigger or Flow refuses to let go.
  DELETE_FAILED: {
    severity: 'error',
    keys: ['errors.deleteFailed.explanation', 'errors.deleteFailed.action'],
  },
  INVALID_EMAIL_ADDRESS: {
    severity: 'warning',
    keys: ['errors.invalidEmail.explanation', 'errors.invalidEmail.action'],
  },
  SERVER_UNAVAILABLE: {
    severity: 'warning',
    keys: ['errors.serverUnavailable.explanation', 'errors.serverUnavailable.action'],
  },
  REQUEST_RUNNING_TOO_LONG: {
    severity: 'warning',
    keys: ['errors.requestTooLong.explanation', 'errors.requestTooLong.action'],
  },
  // A read of a large table: a query the org stopped past its time, on a
  // filter no index serves, and one it refused for a user whose sharing it
  // would have had to check row by row. Run again as it was, either meets the
  // same refusal, which the platform's English does not say.
  QUERY_TIMEOUT: {
    severity: 'error',
    keys: ['errors.queryTimeout.explanation', 'errors.queryTimeout.action'],
  },
  OPERATION_TOO_LARGE: {
    severity: 'error',
    keys: ['errors.operationTooLarge.explanation', 'errors.operationTooLarge.action'],
  },
  ALL_OR_NONE_OPERATION_ROLLED_BACK: {
    severity: 'warning',
    keys: ['errors.allOrNoneRolledBack.explanation', 'errors.allOrNoneRolledBack.action'],
  },
  // A record changed in the org before the call that was to write it: read
  // again right before its delete, or while the network held the call back.
  CHANGED_SINCE_SENT: {
    severity: 'warning',
    own: true,
    keys: ['errors.changedSinceSent.explanation', 'errors.changedSinceSent.action'],
  },
  // A delete not sent: the org did not say whether someone had changed the record.
  NOT_LOOKED_AT: {
    severity: 'warning',
    own: true,
    keys: ['errors.notLookedAt.explanation', 'errors.notLookedAt.action'],
  },
  // The same of an update whose first answer was lost: the org may have taken it.
  MAY_BE_WRITTEN_THEN_CHANGED: {
    severity: 'warning',
    own: true,
    keys: ['errors.mayBeWrittenThenChanged.explanation', 'errors.mayBeWrittenThenChanged.action'],
  },
  INVALID_FIELD: {
    severity: 'error',
    keys: ['errors.invalidField.explanation', 'errors.invalidField.action'],
  },
  LIMIT_EXCEEDED: {
    severity: 'error',
    keys: ['errors.limitExceeded.explanation', 'errors.limitExceeded.action'],
  },
  CIRCULAR_DEPENDENCY: {
    severity: 'error',
    keys: ['errors.circularDependency.explanation', 'errors.circularDependency.action'],
  },
  // A record an approval process locked: a Sync or DataOps update of one is
  // refused, whatever the user's permissions on the object.
  ENTITY_IS_LOCKED: {
    severity: 'warning',
    keys: ['errors.entityLocked.explanation', 'errors.entityLocked.action'],
  },
  // An edition without the API (Professional or Essentials without the
  // add-on), or a user without API Enabled: met as soon as an org is
  // connected, and nothing SandForge does gets past it.
  API_DISABLED_FOR_ORG: {
    severity: 'error',
    keys: ['errors.apiDisabledForOrg.explanation', 'errors.apiDisabledForOrg.action'],
  },
  API_CURRENTLY_DISABLED: {
    severity: 'error',
    keys: ['errors.apiDisabledForUser.explanation', 'errors.apiDisabledForUser.action'],
  },
  CANNOT_UPDATE_CONVERTED_LEAD: {
    severity: 'warning',
    keys: ['errors.convertedLead.explanation', 'errors.convertedLead.action'],
  },
  LICENSE_LIMIT_EXCEEDED: {
    severity: 'error',
    keys: ['errors.licenseLimit.explanation', 'errors.licenseLimit.action'],
  },
  DUPLICATE_USERNAME: {
    severity: 'error',
    keys: ['errors.duplicateUsername.explanation', 'errors.duplicateUsername.action'],
  },
  INVALID_OPERATION: {
    severity: 'error',
    keys: ['errors.invalidOperation.explanation', 'errors.invalidOperation.action'],
  },
  TRANSFER_REQUIRES_READ: {
    severity: 'error',
    keys: ['errors.transferRequiresRead.explanation', 'errors.transferRequiresRead.action'],
  },
  // SandForge's own refusal of a write the connected user has no permission
  // for, on the object or on fields it writes — checked before the write.
  CRUD_FLS_DENIED: {
    severity: 'error',
    own: true,
    keys: ['errors.permissionDenied.explanation', 'errors.permissionDenied.action'],
  },
  // A Sync's own refusal of a record whose key names a parent the target
  // lacks: without an entry the panel offered to look the code up in the
  // Salesforce help.
  MATCH_KEY_PARENT_NOT_FOUND: {
    severity: 'warning',
    own: true,
    keys: ['errors.matchKeyParentNotFound.explanation', 'errors.matchKeyParentNotFound.action'],
  },
  // A record Autopilot held back because a record it names was refused in
  // the same run: the parent's refusal is the one to fix.
  PARENT_REFUSED: {
    severity: 'warning',
    own: true,
    keys: ['errors.parentRefused.explanation', 'errors.parentRefused.action'],
  },
  // A record Autopilot held back because a record it names is of an object
  // the run was to write and did not. Why — skipped, or a write that failed —
  // is in its message variants, which say what to do about each.
  PARENT_NOT_WRITTEN: {
    severity: 'warning',
    own: true,
    keys: ['errors.parentNotWritten.explanation', 'errors.parentNotWritten.action'],
  },
  // A lookup Autopilot left empty: the record it names was read, then held
  // back with a record the fit of the plan cut, which it came to name since.
  CUT_WITH_PARENT: {
    severity: 'warning',
    own: true,
    keys: ['errors.cutWithParent.explanation', 'errors.cutWithParent.action'],
  },
  // A lookup Autopilot left empty: the record it names is not among those
  // the run read — past the first records of a table cut short, past the
  // depth the plan read records by id to, or gone from the source. Its
  // message says which, and what takes the record in.
  PARENT_OUTSIDE_RUN: {
    severity: 'warning',
    own: true,
    keys: ['errors.parentOutsideRun.explanation', 'errors.parentOutsideRun.action'],
  },
  // A lookup Autopilot left empty: the record it names reached the target
  // after this one, and the lookup cannot be set on a record that exists —
  // the target lets the user the run writes as set it on a new record only.
  PARENT_WRITTEN_AFTER: {
    severity: 'warning',
    own: true,
    keys: ['errors.parentWrittenAfter.explanation', 'errors.parentWrittenAfter.action'],
  },
  PERSON_ACCOUNT_NOT_WRITTEN: {
    severity: 'warning',
    own: true,
    keys: ['errors.personAccountNotWritten.explanation', 'errors.personAccountNotWritten.action'],
  },
  PERSON_CONTACT_NOT_LOOKED_UP: {
    severity: 'warning',
    own: true,
    keys: ['errors.personContactNotLookedUp.explanation', 'errors.personContactNotLookedUp.action'],
  },
  // The refusals of a Sync that matches an object on fields, SandForge's own:
  // without an entry, the panel offered to look each up in the Salesforce help,
  // which knows none of them, and named no way out.
  MATCH_KEY_EMPTY: {
    severity: 'warning',
    own: true,
    keys: ['errors.matchKeyEmpty.explanation', 'errors.matchKeyEmpty.action'],
  },
  MATCH_KEY_AMBIGUOUS: {
    severity: 'warning',
    own: true,
    keys: ['errors.matchKeyAmbiguous.explanation', 'errors.matchKeyAmbiguous.action'],
  },
  MATCH_KEY_REPEATED: {
    severity: 'warning',
    own: true,
    keys: ['errors.matchKeyRepeated.explanation', 'errors.matchKeyRepeated.action'],
  },
  MATCH_KEY_NOT_FOUND: {
    severity: 'warning',
    own: true,
    keys: ['errors.matchKeyNotFound.explanation', 'errors.matchKeyNotFound.action'],
  },
  // A connection the user can act on, worded by the host in English with a
  // CLI command once: an expired session the CLI could not renew, or an org
  // that failed several times in a row and is left alone for a moment. The
  // panel words them in place of the host's message, and offers Reconnect.
  ORG_AUTH_EXPIRED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.orgAuthExpired.explanation', 'errors.orgAuthExpired.action'],
    named: { key: 'errors.orgAuthExpired.named', facts: ['org'] },
  },
  // A scratch org past its expiration date, which Salesforce deleted: no
  // reconnect brings it back, and the panel offers none.
  SCRATCH_ORG_EXPIRED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.scratchOrgExpired.explanation', 'errors.scratchOrgExpired.action'],
    named: { key: 'errors.scratchOrgExpired.named', facts: ['org', 'why'] },
  },
  ORG_TEMPORARILY_UNREACHABLE: {
    severity: 'warning',
    own: true,
    wordsTheMessage: true,
    keys: [
      'errors.orgTemporarilyUnreachable.explanation',
      'errors.orgTemporarilyUnreachable.action',
    ],
  },
  // The proxy of the machine refused the call: worded by the HTTP code it
  // answered ({@link VARIANTS}), and here where nothing says which it was.
  PROXY_REFUSED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.proxyRefused.explanation', 'errors.proxyRefused.action'],
  },
  // A call that reached no org: what answered in its place did so under a
  // certificate this machine does not take, or nothing answered. The host says
  // each in English, for a terminal too; Node's own words sent the reader of a
  // page to an option of Node nobody can give in VS Code.
  CERTIFICATE_NOT_TRUSTED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.certificateNotTrusted.explanation', 'errors.certificateNotTrusted.action'],
    named: { key: 'errors.certificateNotTrusted.named', facts: ['org'] },
  },
  CERTIFICATE_EXPIRED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.certificateExpired.explanation', 'errors.certificateExpired.action'],
    named: { key: 'errors.certificateExpired.named', facts: ['org'] },
  },
  CERTIFICATE_WRONG_NAME: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.certificateWrongName.explanation', 'errors.certificateWrongName.action'],
    named: { key: 'errors.certificateWrongName.named', facts: ['org'] },
  },
  TLS_FAILED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.tlsFailed.explanation', 'errors.tlsFailed.action'],
    named: { key: 'errors.tlsFailed.named', facts: ['org'] },
  },
  PROXY_NOT_TLS: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.proxyNotTls.explanation', 'errors.proxyNotTls.action'],
    named: { key: 'errors.proxyNotTls.named', facts: ['proxy'] },
  },
  ORG_NOT_REACHED: {
    severity: 'warning',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.orgNotReached.explanation', 'errors.orgNotReached.action'],
    named: { key: 'errors.orgNotReached.named', facts: ['org', 'why'] },
  },
  PROXY_NOT_REACHED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.proxyNotReached.explanation', 'errors.proxyNotReached.action'],
    named: { key: 'errors.proxyNotReached.named', facts: ['proxy', 'why'] },
  },
  PROXY_ADDRESS_UNREADABLE: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.proxyAddressUnreadable.explanation', 'errors.proxyAddressUnreadable.action'],
    named: { key: 'errors.proxyAddressUnreadable.named', facts: ['proxy'] },
  },
  // Salesforce answered, and not with what its API answers: down or under
  // maintenance, no org at the address, or a page someone else wrote.
  ORG_UNAVAILABLE: {
    severity: 'warning',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.orgUnavailable.explanation', 'errors.orgUnavailable.action'],
    named: { key: 'errors.orgUnavailable.named', facts: ['org', 'status'] },
  },
  ORG_ADDRESS_EMPTY: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.orgAddressEmpty.explanation', 'errors.orgAddressEmpty.action'],
    named: { key: 'errors.orgAddressEmpty.named', facts: ['org', 'status'] },
  },
  ORG_ANSWERED_PAGE: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.orgAnsweredPage.explanation', 'errors.orgAnsweredPage.action'],
    named: { key: 'errors.orgAnsweredPage.named', facts: ['org', 'status'] },
  },
  // An import from the Salesforce CLI that found no org: Organizations opens
  // the browser sign-in on it.
  NO_CLI_ORGS: {
    severity: 'info',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.noCliOrgs.explanation', 'errors.noCliOrgs.action'],
  },
  // A Reconnect whose login the CLI can no longer renew: Organizations opens
  // the browser sign-in on that org.
  CLI_LOGIN_ENDED: {
    severity: 'info',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.cliLoginEnded.explanation', 'errors.cliLoginEnded.action'],
  },
  // A Sync run its write gate stopped before its first write, past what the
  // target has left of its data storage or of today's emails, declined by the
  // user or with nobody to ask; and an insert that could not tell what
  // earlier runs of its configuration copied. The host says each in English
  // with its figures; the panel words it in place of that, and the
  // simulation shows the figures.
  SYNC_STORAGE_EXCEEDED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.syncStorageExceeded.explanation', 'errors.syncStorageExceeded.action'],
  },
  SYNC_EMAILS_EXCEEDED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.syncEmailsExceeded.explanation', 'errors.syncEmailsExceeded.action'],
  },
  // A run of any module refused before its first write: it takes more API
  // requests than the target has left today. The message gives the figures.
  API_BUDGET_EXCEEDED: {
    severity: 'error',
    own: true,
    keys: ['errors.apiBudgetExceeded.explanation', 'errors.apiBudgetExceeded.action'],
  },
  // A Sync run stopped before its first write for objects the target takes
  // none of: the message names each, with why, which the panel keeps.
  SYNC_TARGET_UNWRITABLE: {
    severity: 'error',
    own: true,
    keys: ['errors.syncTargetUnwritable.explanation', 'errors.syncTargetUnwritable.action'],
  },
  SYNC_WRITE_DECLINED: {
    severity: 'info',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.syncWriteDeclined.explanation', 'errors.syncWriteDeclined.action'],
  },
  SYNC_CONFIRMATION_UNAVAILABLE: {
    severity: 'warning',
    own: true,
    wordsTheMessage: true,
    keys: [
      'errors.syncConfirmationUnavailable.explanation',
      'errors.syncConfirmationUnavailable.action',
    ],
  },
  SYNC_EARLIER_UNREAD: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.syncEarlierUnread.explanation', 'errors.syncEarlierUnread.action'],
  },
  // A run refused because an earlier run of its saved configuration into the
  // same org stopped part way, and what that run left would be copied a
  // second time: the panel says the run's removal from its History, under the
  // host's message, which names that run's file — worded in place of it, the
  // panel named no file.
  SYNC_EARLIER_RUN_OPEN: {
    severity: 'error',
    own: true,
    keys: ['errors.syncEarlierRunOpen.explanation', 'errors.syncEarlierRunOpen.action'],
  },
  // A run refused because an earlier one anonymized the field an upsert of it
  // matches on: it would write the copies that run made a second time. Under
  // the host's message, which names the object, the field and that run's file.
  SYNC_KEY_ANONYMIZED: {
    severity: 'error',
    own: true,
    keys: ['errors.syncKeyAnonymized.explanation', 'errors.syncKeyAnonymized.action'],
  },
  // A run that anonymizes refused because the source org did not say how it
  // classifies the fields of an object: under the host's message, which names
  // the object and gives the org's answer.
  CLASSIFICATION_UNREAD: {
    severity: 'error',
    own: true,
    keys: ['errors.classificationUnread.explanation', 'errors.classificationUnread.action'],
  },
  // A run refused because another run of its saved configuration into the same
  // org goes on, and both would create the same records: the panel says to wait
  // for it or cancel it, under the host's message, which names since when.
  SYNC_ALREADY_RUNNING: {
    severity: 'warning',
    own: true,
    keys: ['errors.syncAlreadyRunning.explanation', 'errors.syncAlreadyRunning.action'],
  },
  // A Frozen load refused because an earlier load of its sas into the same
  // org stopped during a call nothing settled, whose records the org may hold
  // in no file: the panel says how that call is settled, under the host's
  // message, which names the load, the call and the command that settles it.
  FROZEN_EARLIER_LOAD_OPEN: {
    severity: 'error',
    own: true,
    keys: ['errors.frozenEarlierLoadOpen.explanation', 'errors.frozenEarlierLoadOpen.action'],
  },
  // A run refused for the checkpoint it was to take first, at its scope or at
  // its take: the panel says what refused it between the two, by the take's
  // code, which the error carries beside its own (`checkpointRefusal`).
  CHECKPOINT_REFUSED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.checkpointRefused.explanation', 'errors.checkpointRefused.action'],
  },
  // A seed, a CSV import or a clone with a question to put before its first
  // write, its checkpoint's cost among them, and nobody to answer it.
  SEED_CONFIRMATION_UNAVAILABLE: {
    severity: 'warning',
    own: true,
    wordsTheMessage: true,
    keys: [
      'errors.seedConfirmationUnavailable.explanation',
      'errors.seedConfirmationUnavailable.action',
    ],
  },
  // A run refused before its first write for the emails of what still runs,
  // which nobody accepted. On a page it is the rare one: a lease that does not
  // hold every set it was to assign, or a question that could not be put. The
  // host says it with the command line's flag, which no page has.
  EMAILS_NOT_ACCEPTED: {
    severity: 'error',
    own: true,
    wordsTheMessage: true,
    keys: ['errors.emailsNotAccepted.explanation', 'errors.emailsNotAccepted.action'],
  },
  // A rewind or an undo refused for the same emails. Its message stays, as it
  // names who sends them, which a question never read for an undo does not;
  // the hint says it in the interface language with the way past it.
  EMAILS_DELIVERED: {
    severity: 'error',
    own: true,
    keys: ['errors.emailsDelivered.explanation', 'errors.emailsDelivered.action'],
  },
};

/**
 * A message that names a Salesforce limit of the automation's transaction,
 * from {@link GOVERNOR_LIMIT}, and no trigger's recursion, which Salesforce
 * says as a `System.LimitException` too and which each record runs into on
 * its own: the advice to query once for the whole call would be wrong there.
 */
const LIMIT_OF_A_CALL = new RegExp(
  String.raw`^(?![\s\S]*${NOT_A_BATCH_LIMIT.source})[\s\S]*(?:${GOVERNOR_LIMIT.source})`,
  'i',
);

/** The hint of a limit the target's automation hit, under whichever code it came. */
const GOVERNOR_LIMIT_ENTRY: Entry = {
  severity: 'error',
  keys: ['errors.governorLimit.explanation', 'errors.governorLimit.action'],
  forge: ['errors.governorLimit.forge.explanation', 'errors.governorLimit.forge.action'],
};

/**
 * How a trigger's refusal names the lock its own update met:
 * `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: <trigger>: execution of AfterInsert
 * caused by: System.DmlException: Update failed. First exception on row 0
 * with id …; first error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive
 * access to this record: []`. The trigger threw, so the platform wrote none
 * of the rows it ran for: the same lock, under another code. The writers
 * that send a row refused for a lock again read it by this (`refusedForALock`
 * in the extension), and the hint under the row by this too, so what the
 * page says of a row is what the run did with it.
 */
export const LOCK_MET_BY_A_TRIGGER = /\bfirst error: UNABLE_TO_LOCK_ROW\b/;

/** The codes the org refuses a change of an activated order or contract under. */
const ACTIVATED_CODES = [
  'ENTITY_IS_LOCKED',
  'DELETE_FAILED',
  'FIELD_INTEGRITY_EXCEPTION',
  'FAILED_ACTIVATION',
] as const;

/** An order activated: back in Draft first, whatever the change. */
const ACTIVATED_ORDER_ENTRY: Entry = {
  severity: 'warning',
  keys: ['errors.activatedOrder.explanation', 'errors.activatedOrder.action'],
};

/** A contract activated: never back in Draft, and deleted as it stands. */
const ACTIVATED_CONTRACT_ENTRY: Entry = {
  severity: 'warning',
  keys: ['errors.activatedContract.explanation', 'errors.activatedContract.action'],
};

/**
 * Wordings of a code that hold for one kind of message only, tried before the
 * code's own entry.
 */
const VARIANTS: ReadonlyArray<{
  code: string;
  match: RegExp;
  /** The code the hint is said under. */
  says: string;
  entry: Entry;
}> = [
  // The target's automation hitting a Salesforce limit on the call that
  // carried the record: a trigger or a Flow that queries or writes once per
  // record, rather than once for the call. A trap org said it under
  // CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY for an insert and for a delete
  // alike; the two other codes are read too. The record is not the cause:
  // the whole call was rolled back. Read before the code's own entry, which
  // would speak of an automation failing on this record. Forge, Sync, a CSV
  // import, a Frozen load, the removals and the records a seed generates go
  // again in smaller calls (`sendSplittingOnLimits`), so what reaches their
  // results was refused sent on its own, kept whole, or once the run had spent
  // the smaller calls it allows itself; any other write, Seed's copy from
  // another org and a Realtime session among them, is refused as it was sent.
  ...['CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', 'DELETE_FAILED', 'CANNOT_EXECUTE_FLOW_TRIGGER'].map(
    (code) => ({
      code,
      match: LIMIT_OF_A_CALL,
      says: code,
      entry: GOVERNOR_LIMIT_ENTRY,
    }),
  ),
  // One code, two very different situations. On a record type the mapping
  // is right and the org simply does not let the running user use it —
  // nothing about the data can fix that, and the platform's wording sends
  // people looking in the wrong place.
  {
    code: 'INVALID_CROSS_REFERENCE_KEY',
    match: /ecord ?[Tt]ype/,
    says: 'RECORD_TYPE_UNAVAILABLE',
    entry: {
      severity: 'warning',
      keys: ['errors.recordTypeUnavailable.explanation', 'errors.recordTypeUnavailable.action'],
      forge: [
        'errors.recordTypeUnavailable.forge.explanation',
        'errors.recordTypeUnavailable.forge.action',
      ],
    },
  },
  // Nothing is missing: the account is there, and is a person account, whose
  // contact the platform writes itself. The code's own words sent the reader
  // looking for a lost record, often an owner.
  {
    code: 'INVALID_CROSS_REFERENCE_KEY',
    match: PERSON_CONTACT_SENT,
    says: 'INVALID_CROSS_REFERENCE_KEY',
    entry: {
      severity: 'warning',
      keys: ['errors.personContactSent.explanation', 'errors.personContactSent.action'],
    },
  },
  // Nothing is missing here either: the contact is there, without an account,
  // and the platform relates such a contact to none.
  {
    code: 'INVALID_CROSS_REFERENCE_KEY',
    match: PRIVATE_CONTACT_RELATED,
    says: 'INVALID_CROSS_REFERENCE_KEY',
    entry: {
      severity: 'warning',
      keys: ['errors.privateContactRelated.explanation', 'errors.privateContactRelated.action'],
    },
  },
  // The org says a currency it does not hold active under the code of a
  // restricted picklist: told to add the value to the picklist, the reader
  // found no picklist to add it to.
  {
    code: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
    match: CURRENCY_NOT_ACTIVE,
    says: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
    entry: {
      severity: 'warning',
      keys: ['errors.currencyNotActive.explanation', 'errors.currencyNotActive.action'],
    },
  },
  // An activated order, or an activated contract, refuses its change in the
  // code of a record an approval locks, or another one according to the call.
  // Explained as an approval, the reader was sent to recall one that never was.
  // Said under one code, as it is one situation: the guide's row of another
  // code is about something else.
  ...ACTIVATED_CODES.flatMap((code) => [
    { code, match: ACTIVATED_ORDER, says: 'ENTITY_IS_LOCKED', entry: ACTIVATED_ORDER_ENTRY },
    { code, match: ACTIVATED_CONTRACT, says: 'ENTITY_IS_LOCKED', entry: ACTIVATED_CONTRACT_ENTRY },
  ]),
  // An account whose kind holds no value of its key: nothing to fill in the
  // source, as the code's own entry says, and another key finds it. Told by
  // the filter the message names.
  {
    code: 'MATCH_KEY_EMPTY',
    match: /\bIsPersonAccount = true\b/,
    says: 'MATCH_KEY_EMPTY',
    entry: {
      severity: 'warning',
      own: true,
      keys: ['errors.matchKeyEmpty.person.explanation', 'errors.matchKeyEmpty.person.action'],
    },
  },
  {
    code: 'MATCH_KEY_EMPTY',
    match: /\bIsPersonAccount = false\b/,
    says: 'MATCH_KEY_EMPTY',
    entry: {
      severity: 'warning',
      own: true,
      keys: ['errors.matchKeyEmpty.business.explanation', 'errors.matchKeyEmpty.business.action'],
    },
  },
  // A Sync's own, of a key that holds a lookup at the record's own object: the
  // record it names, copied in the same run, leaves the key empty as written.
  {
    code: 'MATCH_KEY_PARENT_NOT_FOUND',
    match: /out of the key, or match \S+ on an External ID field/,
    says: 'MATCH_KEY_PARENT_NOT_FOUND',
    entry: {
      severity: 'warning',
      own: true,
      keys: [
        'errors.matchKeyParentNotFound.explanation',
        'errors.matchKeyParentNotFound.ofItself.action',
      ],
    },
  },
  // Autopilot's own, on a lookup: the record it names is one the platform
  // writes itself, which no copy writes. Before the one below, which matches
  // the same message and says the object was not written.
  {
    code: 'PARENT_NOT_WRITTEN',
    match: /which the platform writes itself/,
    says: 'PARENT_NOT_WRITTEN',
    entry: {
      severity: 'warning',
      own: true,
      keys: [
        'errors.parentNotWritten.platform.explanation',
        'errors.parentNotWritten.platform.action',
      ],
    },
  },
  // Autopilot's own, on a lookup and not on a record: the record was written
  // before the one it names, which never followed, and keeps the lookup
  // empty. Read as a record held back, the hint denied what the line above it
  // says. Before the two below, which match the same message.
  {
    code: 'PARENT_REFUSED',
    match: /keeps its \S+ empty/,
    says: 'PARENT_REFUSED',
    entry: {
      severity: 'warning',
      own: true,
      keys: ['errors.parentRefused.keptEmpty.explanation', 'errors.parentRefused.keptEmpty.action'],
    },
  },
  {
    code: 'PARENT_NOT_WRITTEN',
    match: /keeps its \S+ empty/,
    says: 'PARENT_NOT_WRITTEN',
    entry: {
      severity: 'warning',
      own: true,
      keys: [
        'errors.parentNotWritten.keptEmpty.explanation',
        'errors.parentNotWritten.keptEmpty.action',
      ],
    },
  },
  // Autopilot's own: a record held back under a parent's object the user
  // skipped, or whose write failed. Its message says which, in English; the
  // hint says it in the panel's language, with what to do about that one.
  {
    code: 'PARENT_NOT_WRITTEN',
    match: /was skipped in this run/,
    says: 'PARENT_NOT_WRITTEN',
    entry: {
      severity: 'warning',
      own: true,
      keys: [
        'errors.parentNotWritten.skipped.explanation',
        'errors.parentNotWritten.skipped.action',
      ],
    },
  },
  {
    code: 'PARENT_NOT_WRITTEN',
    match: /write of \S+ failed/,
    says: 'PARENT_NOT_WRITTEN',
    entry: {
      severity: 'warning',
      own: true,
      keys: ['errors.parentNotWritten.failed.explanation', 'errors.parentNotWritten.failed.action'],
    },
  },
  // An object that takes no insert answers "entity type cannot be inserted":
  // a history, audit or system object.
  {
    code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    match: /entity type cannot be inserted/i,
    says: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    entry: {
      severity: 'info',
      keys: ['errors.cannotInsertEntity.explanation', 'errors.cannotInsertEntity.action'],
      forge: [
        'errors.cannotInsertEntity.forge.explanation',
        'errors.cannotInsertEntity.forge.action',
      ],
    },
  },
  // A trigger whose update met a lock: the trigger is not at fault, and the
  // same write goes through once the other transaction lets go. Explained as
  // the trigger failing, the reader was told to fix it or turn it off. Said
  // under the lock's code, whose guide row and search speak of it, with the
  // lock's next step.
  {
    code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    match: LOCK_MET_BY_A_TRIGGER,
    says: 'UNABLE_TO_LOCK_ROW',
    entry: {
      severity: 'warning',
      keys: ['errors.rowLocked.metByTrigger.explanation', 'errors.rowLocked.action'],
      forge: ['errors.rowLocked.metByTrigger.forge.explanation', 'errors.rowLocked.forge.action'],
    },
  },
  // One code, and as many things to do as a proxy has reasons to refuse: it
  // wants to know who calls, it does not reach Salesforce, or its rules do not
  // let it through.
  {
    code: 'PROXY_REFUSED',
    match: /\(HTTP 407\b/,
    says: 'PROXY_REFUSED',
    entry: {
      severity: 'error',
      own: true,
      wordsTheMessage: true,
      keys: ['errors.proxyRefused.signIn.explanation', 'errors.proxyRefused.signIn.action'],
      named: { key: 'errors.proxyRefused.signIn.named', facts: ['org', 'proxy'] },
    },
  },
  {
    code: 'PROXY_REFUSED',
    match: /\(HTTP 5\d\d\b/,
    says: 'PROXY_REFUSED',
    entry: {
      severity: 'error',
      own: true,
      wordsTheMessage: true,
      keys: ['errors.proxyRefused.beyond.explanation', 'errors.proxyRefused.beyond.action'],
      named: { key: 'errors.proxyRefused.beyond.named', facts: ['org', 'proxy', 'status'] },
    },
  },
  {
    code: 'PROXY_REFUSED',
    match: /\(HTTP \d{3}\b/,
    says: 'PROXY_REFUSED',
    entry: {
      severity: 'error',
      own: true,
      wordsTheMessage: true,
      keys: ['errors.proxyRefused.explanation', 'errors.proxyRefused.notAllowed.action'],
      named: { key: 'errors.proxyRefused.notAllowed.named', facts: ['org', 'proxy', 'status'] },
    },
  },
];

/**
 * The sentences of a connection that failed that name no code, each with the
 * one it is explained under: what the host writes on a record, in a run's
 * file or in a notification of a call that reached no org
 * (`core/common/orgNotReached.ts`, `core/common/webPage.ts`).
 */
const CONNECTION_MESSAGES: ReadonlyArray<readonly [RegExp, string]> = [
  [/ could not be reached \([^)]*\)\. Check the network of this machine/, 'ORG_NOT_REACHED'],
  [/ was lost before the call was sent: /, 'ORG_NOT_REACHED'],
  [/\b[Pp]roxy [^.]*(?:\.[^.\s][^.]*)* did not answer \([^)]*\)\./, 'PROXY_NOT_REACHED'],
  [/ hung up without an answer\./, 'PROXY_NOT_REACHED'],
  [/ was not called: the user or the password in its address /, 'PROXY_ADDRESS_UNREADABLE'],
  [/\bHTTP 4(?:04|20)\b[^,()]*, with (?:a web page|nothing) /, 'ORG_ADDRESS_EMPTY'],
  [/\bHTTP 5\d\d\b[^,()]*, with (?:a web page|nothing) /, 'ORG_UNAVAILABLE'],
  [/\bHTTP \d{3}\b[^,()]*, with a web page /, 'ORG_ANSWERED_PAGE'],
];

/** The code a message of a connection that failed is explained under, when it names none. */
function connectionCodeIn(message: string): string | undefined {
  return (
    tlsRefusalIn(message)?.code ?? CONNECTION_MESSAGES.find(([words]) => words.test(message))?.[1]
  );
}

/** The message variant of `code` that `raw` takes, if any. */
function variantOf(code: string, raw: string): (typeof VARIANTS)[number] | undefined {
  return VARIANTS.find((v) => v.code === code && v.match.test(raw));
}

/**
 * Which wording of its code a refusal takes, as an id: that of the message
 * variant it matches — a limit the call hit, a lock a trigger's update met —
 * or `undefined` for the code's own. Two refusals under one code that differ
 * here are explained apart, and grouped apart.
 */
export function hintVariantOf(code: string, raw: string): string | undefined {
  const variant = variantOf(code, raw);
  return variant && `${variant.says}:${variant.entry.keys[0]}`;
}

/**
 * Forge's own notes and refusals of objects, worded by the run with no code
 * in front: only Forge writes these messages.
 */
const FORGE_MESSAGES: ReadonlyArray<{
  match: RegExp;
  build: (captures: RegExpMatchArray) => ErrorHint;
}> = [
  // A lookup the second pass reports points at a record the run did not
  // write — it failed, or its object failed, was skipped or cannot be written
  // to the target — which a retry writes and links. Raising the depth, as the
  // hint once said, reaches no record already in the clone.
  {
    match:
      /(?:Cycle FK|Lookup) '([^']+)' (?:could not be resolved|left empty: the \w+ it points at).*?source ([0-9A-Za-z]+)/,
    build: (m) => ({
      code: 'CYCLE_FK_UNRESOLVED',
      explanationKey: 'errors.cycleFkUnresolved.explanation',
      actionKey: 'errors.cycleFkUnresolved.action',
      vars: { fieldName: m[1], sourceRefId: m[2] },
      severity: 'warning',
    }),
  },
  {
    match: /Cycle FK '([^']+)' could not be resolved/,
    build: (m) => ({
      code: 'CYCLE_FK_UNRESOLVED',
      explanationKey: 'errors.cycleFkUnresolved.explanation',
      actionKey: 'errors.cycleFkUnresolved.action',
      vars: { fieldName: m[1], sourceRefId: '' },
      severity: 'warning',
    }),
  },
  {
    match: /no parent in cache and not the root/,
    build: () => ({
      code: 'OUT_OF_SCOPE',
      explanationKey: 'errors.outOfScope.explanation',
      actionKey: 'errors.outOfScope.action',
      severity: 'info',
    }),
  },
  // A lookup a row may leave empty, at a record no read of the run took.
  // Owed to the second pass, such a lookup was reported as a cycle's that
  // could not be resolved, and counted as failed, in a run that lost no
  // record.
  {
    match: /^Written with the lookup empty: the (?:\w+ )?record it points at is not in the clone/,
    build: () => ({
      code: 'LOOKUP_OUTSIDE_THE_CLONE',
      explanationKey: 'errors.lookupOutsideClone.explanation',
      actionKey: 'errors.lookupOutsideClone.action',
      severity: 'info',
    }),
  },
  // An object whose describe of the target answered NOT_FOUND, as it does for
  // one the user the run writes as cannot see, skipped whole before anything
  // of it was read.
  {
    match: /^Object is not in the target org, or the user the run writes as cannot see it/,
    build: () => ({
      code: 'NOT_IN_TARGET_ORG',
      explanationKey: 'errors.notInTarget.explanation',
      actionKey: 'errors.notInTarget.action',
      severity: 'error',
    }),
  },
  // An object the target describes but takes no insert of, skipped whole by
  // the check before the node loop.
  {
    match: /^Object is not createable on target org/,
    build: () => ({
      code: 'NOT_CREATEABLE_ON_TARGET',
      explanationKey: 'errors.notCreateable.explanation',
      actionKey: 'errors.notCreateable.action',
      severity: 'warning',
    }),
  },
  // An object whose records the user a Sync run writes as may not edit in
  // the target: every record of an update or an upsert refused, none sent.
  {
    match: /^Object is not updateable on target org/,
    build: () => ({
      code: 'NOT_UPDATEABLE_ON_TARGET',
      explanationKey: 'errors.notUpdateable.explanation',
      actionKey: 'errors.notUpdateable.action',
      severity: 'warning',
    }),
  },
];

/** One of {@link FORGE_REFUSALS}. */
interface ForgeRefusal {
  keys: HintKeys;
  /**
   * The next step of a retry or a resume, where the run's own is on Review:
   * run again from there, the clone writes a second time what the run it went
   * on from had written.
   */
  goingOnAction?: string;
  severity: ErrorHintSeverity;
}

/** What two refusals say alike, one of a retry and one of a resume. */
const RECORDS_DELETED_SINCE: HintKeys = [
  'errors.retryUnavailable.explanation',
  'errors.retryUnavailable.action',
];
const WENT_ON_SINCE: HintKeys = [
  'errors.runWentOnSince.explanation',
  'errors.runWentOnSince.action',
];
const WENT_ON_AND_DELETED: HintKeys = [
  'errors.retriedSinceDeleted.explanation',
  'errors.retriedSinceDeleted.action',
];
const TARGET_REPLACED: HintKeys = [
  'errors.resumeTargetChanged.explanation',
  'errors.resumeTargetChanged.action',
];
const SOURCE_REPLACED: HintKeys = [
  'errors.resumeSourceChanged.explanation',
  'errors.resumeSourceChanged.action',
];

/**
 * The refusals whose own message says all there is to say: the call or the
 * run they wait for, and from when to ask again. No hint goes under it.
 */
const FORGE_WAITS: ReadonlySet<string> = new Set(['RETRY_TOO_SOON', 'RUN_WRITING']);

/**
 * Forge's refusals of a run before it wrote anything, by the code the
 * extension sends beside the message. Their messages are English sentences
 * with no code in front — "Operation blocked by Production Guard: …",
 * "Another Forge run is still under way…" — and their next step is on
 * Forge's Review. The other modules' panels word the guard's refusals in
 * place of the message (`useMessageResponse`).
 *
 * The run gate's own codes are not here: an error that carries one takes
 * Forge back to Review, whose notice says each by its code.
 */
const FORGE_REFUSALS: Readonly<Record<string, ForgeRefusal>> = {
  GUARD_BLOCKED: {
    keys: ['errors.guardBlocked.explanation', 'errors.guardBlocked.action'],
    goingOnAction: 'errors.guardBlocked.goingOnAction',
    severity: 'error',
  },
  GUARD_DECLINED: {
    keys: ['errors.guardDeclined.explanation', 'errors.guardDeclined.action'],
    goingOnAction: 'errors.guardDeclined.goingOnAction',
    severity: 'info',
  },
  NOT_INITIALIZED: {
    keys: ['errors.notInitialized.explanation', 'errors.notInitialized.action'],
    severity: 'error',
  },
  FORGE_RUNNING: {
    keys: ['errors.forgeRunning.explanation', 'errors.forgeRunning.action'],
    severity: 'warning',
  },
  DUPLICATE: {
    keys: ['errors.duplicateRun.explanation', 'errors.duplicateRun.action'],
    severity: 'warning',
  },
  // A retry or a resume that wrote nothing, by what lifts it. One code said
  // them all: a retry asked ten minutes too soon was told that what the run
  // wrote was not known and to clone again, which wrote it a second time.
  // Its records deleted since, there is nothing to go on from.
  RETRY_UNAVAILABLE: { keys: RECORDS_DELETED_SINCE, severity: 'warning' },
  RESUME_REMOVED: { keys: RECORDS_DELETED_SINCE, severity: 'warning' },
  // Gone on with since by a later run, or at its end: that one is to go on from.
  RETRIED_SINCE: { keys: WENT_ON_SINCE, severity: 'info' },
  RESUME_ENDED: { keys: WENT_ON_SINCE, severity: 'info' },
  // Gone on with since by one deleted or rewound in part: what is left of it goes first.
  RETRIED_SINCE_DELETED: { keys: WENT_ON_AND_DELETED, severity: 'warning' },
  // An org of it refreshed or replaced since: the one it wrote to holds
  // nothing of it, and the one it read is not the one the rest is in.
  RETRY_TARGET_CHANGED: { keys: TARGET_REPLACED, severity: 'warning' },
  RESUME_TARGET_CHANGED: { keys: TARGET_REPLACED, severity: 'warning' },
  RETRY_SOURCE_CHANGED: { keys: SOURCE_REPLACED, severity: 'warning' },
  RESUME_SOURCE_CHANGED: { keys: SOURCE_REPLACED, severity: 'warning' },
  RETRY_OTHER_ORG: {
    keys: ['errors.retryOtherOrg.explanation', 'errors.retryOtherOrg.action'],
    severity: 'warning',
  },
  // The target unread for the calls the run never had an answer of, whose
  // rows would be written twice. A session that expired is the common cause.
  RETRY_TARGET_UNREAD: {
    keys: ['errors.retryTargetUnread.explanation', 'errors.retryTargetUnread.action'],
    severity: 'warning',
  },
  // A clone from the records a query chose, which ones being kept nowhere.
  RETRY_ROOTS_GONE: {
    keys: ['errors.retryRootsGone.explanation', 'errors.retryRootsGone.action'],
    severity: 'warning',
  },
  // No journal, or one that does not say how the run was set up: retried
  // instead, which reads the clone again and links to what it wrote.
  RESUME_UNAVAILABLE: {
    keys: ['errors.resumeUnavailable.explanation', 'errors.resumeUnavailable.action'],
    severity: 'warning',
  },
  // The read ceiling is a setting: put back, the run is taken up.
  RESUME_CHANGED: {
    keys: ['errors.resumeChanged.explanation', 'errors.resumeChanged.action'],
    severity: 'warning',
  },
  RESUME_PAGE_CHANGED: {
    keys: ['errors.resumePageChanged.explanation', 'errors.resumePageChanged.action'],
    severity: 'warning',
  },
  // A resume stopped before it wrote, the target unread for the insert calls
  // the run had under way: taken up without them, it would write their rows
  // twice. A target whose session expired is the common cause.
  RESUME_TARGET_UNREAD: {
    keys: ['errors.resumeTargetUnread.explanation', 'errors.resumeTargetUnread.action'],
    severity: 'warning',
  },
  // A run that keeps its journal on disk, which could not be opened or
  // written: a clone of the whole org, which holds no id in memory, or a
  // resume, which goes on in it. The message names the folder and why.
  JOURNAL_UNAVAILABLE: {
    keys: ['errors.journalUnavailable.explanation', 'errors.journalUnavailable.action'],
    severity: 'error',
  },
  // A run that keeps a file of what it writes, a clone, a seed or a sync,
  // stopped before a call because the disk refused its line.
  RUN_FILE_UNWRITTEN: {
    keys: ['errors.runFileUnwritten.explanation', 'errors.runFileUnwritten.action'],
    severity: 'error',
  },
  // A past run named by the page that its history no longer holds. Refused
  // under NOT_FOUND, it was explained as a record the source org could not
  // find, with its id to check.
  RUN_NOT_IN_HISTORY: {
    keys: ['errors.runNotInHistory.explanation', 'errors.runNotInHistory.action'],
    goingOnAction: 'errors.runNotInHistory.goingOnAction',
    severity: 'warning',
  },
  // A removal or a verification of a run asked while one was under way.
  // Refused under DUPLICATE, it was explained as a clone sent twice.
  REMOVAL_RUNNING: {
    keys: ['errors.removalRunning.explanation', 'errors.removalRunning.action'],
    severity: 'info',
  },
  VERIFY_RUNNING: {
    keys: ['errors.verifyRunning.explanation', 'errors.verifyRunning.action'],
    severity: 'info',
  },
  // What a run created known no longer, or never: its journal is gone, or it
  // was recorded before runs kept it. Nothing takes its records back from
  // the history; a checkpoint taken before it does, or an emptying of its
  // objects, whole.
  JOURNAL_GONE: {
    keys: ['errors.journalGone.explanation', 'errors.journalGone.action'],
    goingOnAction: 'errors.journalGone.goingOnAction',
    severity: 'warning',
  },
  NOT_RECORDED: {
    keys: ['errors.notRecorded.explanation', 'errors.journalGone.action'],
    goingOnAction: 'errors.journalGone.goingOnAction',
    severity: 'warning',
  },
  // The same of a verification, which takes nothing back: under the codes
  // above, someone checking a clone was told how to empty the org.
  VERIFY_JOURNAL_GONE: {
    keys: ['errors.journalGone.explanation', 'errors.verifyImpossible.action'],
    severity: 'warning',
  },
  VERIFY_NOT_RECORDED: {
    keys: ['errors.notRecorded.explanation', 'errors.verifyImpossible.action'],
    severity: 'warning',
  },
  VERIFY_NOT_IN_HISTORY: {
    keys: ['errors.runNotInHistory.explanation', 'errors.verifyImpossible.action'],
    severity: 'warning',
  },
  // A removal that could not look in the target for the calls the run had
  // under way when it stopped: removed without them, their rows would stay.
  IN_FLIGHT_UNREAD: {
    keys: ['errors.inFlightUnread.explanation', 'errors.inFlightUnread.action'],
    severity: 'warning',
  },
  // A removal asked while a Bulk API job of the run is still writing: what it
  // writes after the removal would stay.
  JOB_UNDERWAY: {
    keys: ['errors.jobUnderway.explanation', 'errors.jobUnderway.action'],
    severity: 'warning',
  },
  // A removal while the target may still be running a call the run sent and
  // never had the answer of: what it writes after the removal would stay.
  CALL_UNDERWAY: {
    keys: ['errors.callUnderway.explanation', 'errors.callUnderway.action'],
    severity: 'warning',
  },
  // A restore while the org may still be running a call it gave no answer to, of
  // any run of this machine on an object the backup holds — a Sync, a Seed run, a
  // clone, a masking, a rewind, another restore: it would write over what the
  // restore gives back.
  RESTORE_CALL_UNDERWAY: {
    keys: ['errors.restoreCallUnderway.explanation', 'errors.restoreCallUnderway.action'],
    severity: 'warning',
  },
  // The org a past run wrote to, no longer registered. The same org added
  // again is registered under the same id, its Salesforce org id; a sandbox
  // refreshed since is another org.
  ORG_NOT_FOUND: {
    keys: ['errors.runOrgUnregistered.explanation', 'errors.runOrgUnregistered.action'],
    severity: 'warning',
  },
  FILES_NOT_ACCEPTED: {
    keys: ['errors.filesNotAccepted.explanation', 'errors.filesNotAccepted.action'],
    severity: 'warning',
  },
  // A clone whose owner mapping gives records to a user the target holds
  // inactive, where the user it writes as may not: refused before it read
  // anything, the message naming the user.
  OWNER_MAP_INACTIVE: {
    keys: ['errors.ownerMapInactive.explanation', 'errors.ownerMapInactive.action'],
    goingOnAction: 'errors.ownerMapInactive.goingOnAction',
    severity: 'warning',
  },
  // The same, to a user the target holds no user of: another user is the
  // cure, not one reactivated.
  OWNER_MAP_UNKNOWN: {
    keys: ['errors.ownerMapUnknown.explanation', 'errors.ownerMapUnknown.action'],
    severity: 'warning',
  },
  // A clone of the whole org refused before it read anything: started by
  // Clone directly, which skips the Review that lists what it leaves out and
  // the personal fields it copies as they are; rehearsed, which would hold
  // every row in memory; or run from the graph its history entry keeps,
  // without the relations a run orders its writes by.
  WHOLE_ORG_DIRECT: {
    keys: ['errors.wholeOrgDirect.explanation', 'errors.wholeOrgDirect.action'],
    severity: 'warning',
  },
  WHOLE_ORG_REHEARSAL: {
    keys: ['errors.wholeOrgRehearsal.explanation', 'errors.wholeOrgRehearsal.action'],
    severity: 'warning',
  },
  GRAPH_WITHOUT_EDGES: {
    keys: ['errors.graphWithoutEdges.explanation', 'errors.graphWithoutEdges.action'],
    severity: 'warning',
  },
  // A clone of the whole org with every object left out: nothing to write.
  NOTHING_TO_CLONE: {
    keys: ['errors.nothingToClone.explanation', 'errors.nothingToClone.action'],
    severity: 'warning',
  },
  // One of a source that holds no record its target can take: none to tick.
  NOTHING_HELD_TO_CLONE: {
    keys: ['errors.nothingHeldToClone.explanation', 'errors.nothingHeldToClone.action'],
    severity: 'warning',
  },
  // Not a failure: the user's own Abort, which came before the run started.
  ABORTED_BEFORE_START: {
    keys: ['errors.abortedBeforeStart.explanation', 'errors.abortedBeforeStart.action'],
    goingOnAction: 'errors.abortedBeforeStart.goingOnAction',
    severity: 'info',
  },
};

/**
 * Codes that name no reason at all — a record the platform gave no result
 * for, a handler's fallback — which a search of Salesforce Help cannot answer.
 */
const NO_REASON_CODES: ReadonlySet<string> = new Set(['UNKNOWN', 'UNKNOWN_ERROR']);

/** A status code: SCREAMING_SNAKE with at least one underscore. */
const STATUS_CODE = '[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+';

/**
 * `CODE: detail` at the start of a message, the detail up to its first full
 * stop or line break: an Apex refusal may run over several lines ("execution
 * of BeforeDelete", then "caused by: …") with no full stop on its first, and
 * was read as no code at all.
 */
const LEADING_CODE = new RegExp(`^(${STATUS_CODE}):\\s*(.*?)(?:\\.|[\\r\\n]|$)`);

/**
 * A code after a sentence of SandForge's own: `Connection failed for "Dev":
 * API_DISABLED_FOR_ORG: API is not enabled…`. Read for a code the catalogue
 * knows only, so a word in capitals inside a message is not taken for one.
 */
const INNER_CODE = new RegExp(`: (${STATUS_CODE}):\\s*(.*?)(?:\\.|[\\r\\n]|$)`);

/** The entry of a code, read as an own property: `constructor` is not a code. */
function entryOf(code: string): Entry | undefined {
  return Object.prototype.hasOwnProperty.call(CATALOGUE, code) ? CATALOGUE[code] : undefined;
}

/** Whether the catalogue explains `code`. */
export function isCataloguedErrorCode(code: string): boolean {
  return entryOf(code) !== undefined;
}

/**
 * Whether `code` refuses a Forge run before it writes anything. Not a run
 * stopped part way by the disk its file is on: it wrote until then.
 */
export function isForgeRefusal(code: string | null | undefined): boolean {
  if (!code || code === 'RUN_FILE_UNWRITTEN') return false;
  return FORGE_WAITS.has(code) || Object.prototype.hasOwnProperty.call(FORGE_REFUSALS, code);
}

/** Every code the catalogue explains, message variants aside. */
export function cataloguedErrorCodes(): string[] {
  return Object.keys(CATALOGUE);
}

/**
 * The hint of one entry, in the module's wording. No wording repeats what
 * the message said after the code: the org's line is shown right above the
 * hint, and Forge's wordings that said it again put the same line twice.
 *
 * @param code - The code the hint is said under.
 */
function hintOf(code: string, entry: Entry, module: ErrorHintModule | undefined): ErrorHint {
  const forgeWording = module === 'forge' && entry.forge !== undefined;
  const [explanationKey, actionKey] =
    forgeWording && entry.forge
      ? entry.forge
      : module === 'seed' && entry.seedAction
        ? [entry.keys[0], entry.seedAction]
        : entry.keys;
  return {
    code,
    explanationKey,
    actionKey,
    severity: entry.severity,
    ...docOf(code, entry, module),
  };
}

/** Where a hint links: Forge's guide row, a search of Salesforce Help, or nowhere. */
function docOf(
  code: string,
  entry: Entry | undefined,
  module: ErrorHintModule | undefined,
): Pick<ErrorHint, 'docUrl' | 'docKind'> {
  if (module === 'forge' && CODES_IN_THE_GUIDE.has(code)) {
    return { docUrl: `${FORGE_GUIDE_URL}#${guideAnchorOf(code)}`, docKind: 'guide' };
  }
  if (entry?.own || NO_REASON_CODES.has(code)) return {};
  return { docUrl: helpSearchUrlOf(code), docKind: 'search' };
}

/** The hint of a code read in a message, its message variants tried first. */
function hintOfCodeIn(
  code: string,
  raw: string,
  module: ErrorHintModule | undefined,
): ErrorHint | null {
  const variant = variantOf(code, raw);
  if (variant) return hintOf(variant.says, variant.entry, module);
  const entry = entryOf(code);
  return entry ? hintOf(code, entry, module) : null;
}

/**
 * What to say under the reasons a removal gives for what it left, once each:
 * for a record activated, whose refusal reads as a lock of an approval. The
 * others stand in the org's words and the removal's own.
 */
export function activatedRecordHints(reasons: readonly string[]): ErrorHint[] {
  return [
    { match: ACTIVATED_ORDER, entry: ACTIVATED_ORDER_ENTRY },
    { match: ACTIVATED_CONTRACT, entry: ACTIVATED_CONTRACT_ENTRY },
  ].flatMap(({ match, entry }) =>
    reasons.some((reason) => match.test(reason))
      ? [hintOf('ENTITY_IS_LOCKED', entry, undefined)]
      : [],
  );
}

/** What {@link translateError} is told beside the message. */
export interface TranslateErrorOptions {
  /**
   * The code the host sent beside the message, when it sent one: a code the
   * catalogue knows is explained whatever the message says. A code of
   * SandForge's own it does not know falls back to the message.
   */
  code?: string | null;
  /** The module the error is shown in, whose wording a hint takes. */
  module?: ErrorHintModule;
  /** Whether it is of a retry or a resume of a run, shown over that run's results. */
  goingOn?: boolean;
}

/**
 * What an error means and what to do next, or `null` when nothing in it is
 * known. Read in order: the code the host sent beside it; Forge's own
 * refusals and notes; a status code in front of the message; a code the
 * catalogue knows after a sentence of SandForge's own. A status code in front
 * that the catalogue does not know is linked to a search of Salesforce Help,
 * with nothing said that the message does not already say.
 *
 * @param raw - The message as the page shows it.
 */
export function translateError(raw: string, options: TranslateErrorOptions = {}): ErrorHint | null {
  const { code, module, goingOn } = options;
  const trimmed = raw.trim();
  if (code) {
    if (module === 'forge' && FORGE_WAITS.has(code)) return null;
    if (module === 'forge' && Object.prototype.hasOwnProperty.call(FORGE_REFUSALS, code)) {
      const refusal = FORGE_REFUSALS[code];
      const [explanationKey, action] = refusal.keys;
      const actionKey = (goingOn && refusal.goingOnAction) || action;
      return { code, explanationKey, actionKey, severity: refusal.severity };
    }
    const sent = hintOfCodeIn(code, trimmed, module);
    if (sent) return sent;
  }
  if (!trimmed) return null;
  for (const rule of FORGE_MESSAGES) {
    const m = trimmed.match(rule.match);
    if (m) return rule.build(m);
  }
  const leading = LEADING_CODE.exec(trimmed);
  if (leading) {
    const [, found] = leading;
    const known = hintOfCodeIn(found, trimmed, module);
    if (known) return known;
    if (NO_REASON_CODES.has(found)) return null;
    return { code: found, severity: 'error', ...docOf(found, undefined, module) };
  }
  const inner = INNER_CODE.exec(trimmed);
  if (inner) return hintOfCodeIn(inner[1], trimmed, module);
  const unnamed = connectionCodeIn(trimmed);
  return unnamed === undefined ? null : hintOfCodeIn(unnamed, trimmed, module);
}

/** The keys of a panel's words of an error, and what the first one says of this one. */
export interface PanelWording {
  explanationKey: string;
  actionKey: string;
  vars?: ConnectionFacts;
}

/**
 * The keys a panel words an error with in place of the host's message, for
 * the codes whose host message is English with a command line in it, or
 * `undefined`. The panel shows the explanation and the action as one text,
 * and a banner then says no hint under it.
 *
 * @param facts - What the host said of a connection that failed, beside its code.
 */
export function panelWordingOf(
  code: string | null | undefined,
  facts: ConnectionFacts = {},
): PanelWording | undefined {
  if (!code) return undefined;
  const status = facts.status === undefined ? '' : `(HTTP ${facts.status})`;
  const entry = variantOf(code, status)?.entry ?? entryOf(code);
  if (!entry?.wordsTheMessage) return undefined;
  const [explanationKey, actionKey] = entry.keys;
  const { named } = entry;
  return named?.facts.every((fact) => facts[fact] !== undefined)
    ? { explanationKey: named.key, actionKey, vars: facts }
    : { explanationKey, actionKey };
}

/**
 * The hint a banner shows under a message, or `null`: none for an error the
 * panel already words by its code (`panelWordingOf`), which would say it twice.
 */
export function bannerHintOf(
  message: string,
  code: string | null | undefined,
  module?: ErrorHintModule,
): ErrorHint | null {
  if (panelWordingOf(code)) return null;
  return translateError(message, { code, module });
}
