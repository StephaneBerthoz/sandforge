import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  FORGE_GUIDE_URL,
  cataloguedErrorCodes,
  translateError,
  type ErrorHint,
} from '@sandforge/shared';
import en from './locales/en.json';
import fr from './locales/fr.json';
import de from './locales/de.json';
import es from './locales/es.json';
import ja from './locales/ja.json';
import ptBR from './locales/pt-BR.json';

/*
 * Every page renders `t(explanationKey)` and `t(actionKey)` with no default:
 * a key missing from a locale shows up as the raw `errors.…` path where the
 * hint should be.
 */

const LOCALES: Record<string, unknown> = { en, fr, de, es, ja, 'pt-BR': ptBR };

/** The catalogue's source, whose written keys every sample below must reach. */
function catalogueSource(): string {
  const path = [
    resolve(process.cwd(), '..', 'shared', 'src', 'utils', 'error-hints.ts'),
    resolve(process.cwd(), 'packages', 'shared', 'src', 'utils', 'error-hints.ts'),
  ].find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`error-hints.ts not found from ${process.cwd()}`);
  return readFileSync(path, 'utf8');
}

/** Walk a dotted key through a locale object. */
const lookup = (bundle: unknown, key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node !== null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      bundle,
    );

/** The `{{name}}` placeholders a value interpolates. */
const placeholders = (value: unknown): string[] =>
  typeof value === 'string' ? [...value.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]) : [];

/** Messages that reach the wordings a code alone does not: variants, Forge's notes. */
const MESSAGE_SAMPLES: readonly string[] = [
  "INVALID_CROSS_REFERENCE_KEY: Record Type ID: this ID value isn't valid for the user",
  'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account',
  'ENTITY_IS_LOCKED: Unable to modify activated Order: cannot delete Order, or add or remove Order Products',
  'ENTITY_IS_LOCKED: Unable to modify activated Contract',
  "INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account",
  'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Account Currency: invalid currency code: GBP',
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: entity type cannot be inserted: Case History',
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Item_Trigger: System.LimitException: Too many SOQL queries: 101',
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: ParentRollup: execution of AfterInsert caused by: System.DmlException: Update failed. First exception on row 0 with id 001000000000009AAA; first error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record: []',
  "Cycle FK 'PrimaryContactId' could not be resolved — referenced parent (source 003ABC123) was not cloned",
  "Cycle FK 'ParentId' could not be resolved",
  "Lookup 'WhoId' left empty: the Contact it points at (source 003ABC123) was not written by this run.",
  'no parent in cache and not the root',
  'Written with the lookup empty: the InsurancePolicy record it points at is not in the clone.',
  'Object is not in the target org, or the user the run writes as cannot see it: none of its records can be written there',
  'Object is not createable on target org',
  'Object is not updateable on target org: the user the run writes as may not edit Case records there.',
  'PARENT_NOT_WRITTEN: the Account record its AccountId names was not written: Account was skipped in this run, and written without it this record would stand without its Account.',
  "PARENT_NOT_WRITTEN: the Opportunity record its OpportunityId names was not written: the run's write of Opportunity failed, and written without it this record would stand without its Opportunity.",
  'PARENT_REFUSED: the Account record its ParentId names was refused in this run, and this record, written before it, keeps its ParentId empty.',
  'PARENT_NOT_WRITTEN: the Account record its ParentId names was not written: Account was skipped in this run, and this record, written before it, keeps its ParentId empty.',
  'PARENT_NOT_WRITTEN: the FeedItem record its Post__c names was not written: it is a tracked change, which the platform writes itself, and this record keeps its Post__c empty.',
  'MATCH_KEY_EMPTY: Name is empty as the run writes it, so no Account record of the target can be found by its key (Name). Not written. Match Account on an External ID field, or give the person accounts a configuration of their own, filtered by IsPersonAccount = true.',
  'MATCH_KEY_EMPTY: PersonEmail is empty as the run writes it, so no Account record of the target can be found by its key (PersonEmail). Not written. Match Account on an External ID field, or give the business accounts a configuration of their own, filtered by IsPersonAccount = false.',
  'PROXY_REFUSED: "UAT" was not reached. The proxy HTTPS_PROXY names refused the call to host.example: it asks for a user and a password it knows (HTTP 407 Proxy Authentication Required).',
  'PROXY_REFUSED: "UAT" was not reached. The proxy HTTPS_PROXY names could not reach host.example (HTTP 502 Bad Gateway).',
  'PROXY_REFUSED: "UAT" was not reached. The proxy HTTPS_PROXY names refused the call to host.example (HTTP 403 Forbidden).',
  'MATCH_KEY_PARENT_NOT_FOUND: its key (ParentId, Name) names by ParentId a record of Account the target does not hold. Take ParentId out of the key, or match Account on an External ID field. Not written.',
];

/** Forge's refusals of a run, by their code. */
const FORGE_REFUSAL_CODES: readonly string[] = [
  'GUARD_BLOCKED',
  'GUARD_DECLINED',
  'NOT_INITIALIZED',
  'FORGE_RUNNING',
  'DUPLICATE',
  'RETRY_UNAVAILABLE',
  'RESUME_REMOVED',
  'RETRIED_SINCE',
  'RETRIED_SINCE_DELETED',
  'RESUME_ENDED',
  'RETRY_TARGET_CHANGED',
  'RESUME_TARGET_CHANGED',
  'RETRY_SOURCE_CHANGED',
  'RESUME_SOURCE_CHANGED',
  'RETRY_OTHER_ORG',
  'RETRY_TARGET_UNREAD',
  'RETRY_ROOTS_GONE',
  'RESUME_UNAVAILABLE',
  'RESUME_CHANGED',
  'RESUME_PAGE_CHANGED',
  'RESUME_TARGET_UNREAD',
  'JOURNAL_UNAVAILABLE',
  'RUN_FILE_UNWRITTEN',
  'RUN_NOT_IN_HISTORY',
  'REMOVAL_RUNNING',
  'VERIFY_RUNNING',
  'JOURNAL_GONE',
  'NOT_RECORDED',
  'VERIFY_JOURNAL_GONE',
  'VERIFY_NOT_RECORDED',
  'VERIFY_NOT_IN_HISTORY',
  'IN_FLIGHT_UNREAD',
  'JOB_UNDERWAY',
  'CALL_UNDERWAY',
  'RESTORE_CALL_UNDERWAY',
  'ORG_NOT_FOUND',
  'FILES_NOT_ACCEPTED',
  'OWNER_MAP_INACTIVE',
  'OWNER_MAP_UNKNOWN',
  'WHOLE_ORG_DIRECT',
  'WHOLE_ORG_REHEARSAL',
  'GRAPH_WITHOUT_EDGES',
  'NOTHING_TO_CLONE',
  'NOTHING_HELD_TO_CLONE',
  'ABORTED_BEFORE_START',
];

/** Every hint the catalogue can give, in each module's wording. */
const hints: ErrorHint[] = [];
for (const module of [undefined, 'forge', 'seed'] as const) {
  for (const code of cataloguedErrorCodes()) {
    const hint = translateError(`${code}: some detail`, { module });
    if (!hint) throw new Error(`no hint for ${code}`);
    hints.push(hint);
  }
  for (const raw of MESSAGE_SAMPLES) {
    const hint = translateError(raw, { module });
    if (!hint) throw new Error(`no hint for ${raw}`);
    hints.push(hint);
  }
}
for (const code of FORGE_REFUSAL_CODES) {
  // As a run is refused, then as what goes on from one is, over its results.
  for (const goingOn of [false, true]) {
    const hint = translateError('Nothing was written.', { code, module: 'forge', goingOn });
    if (!hint) throw new Error(`no hint for ${code}`);
    hints.push(hint);
  }
}

const keys = [
  ...new Set(
    hints.flatMap((hint) =>
      [hint.explanationKey, hint.actionKey].filter((key): key is string => key !== undefined),
    ),
  ),
].sort();

describe('the error catalogue’s keys', () => {
  it('tells a lookup set only when a record is created to create the record again, not to set the lookup', () => {
    // Its explanation says the target lets the field be set on a new record
    // only; the action said to set it in the target org, which the org refuses,
    // then to copy it again, which the same plan would do in the same order.
    const action = lookup(en, 'errors.parentWrittenAfter.action');
    expect(action).toMatch(/only when a record is created/);
    expect(action).toMatch(/create it again with the lookup set/);
    expect(action).not.toMatch(/copy it again/);
    expect(action).not.toMatch(/^Set the lookup/);
  });

  it('samples every key the catalogue writes', () => {
    const written = new Set(
      [
        ...catalogueSource().matchAll(/'(errors\.[\w.]+\.(?:explanation|action|goingOnAction))'/g),
      ].map((m) => m[1]),
    );
    // Positive control: the walk reads the catalogue.
    expect(written.size).toBeGreaterThan(100);
    expect(keys).toEqual([...written].sort());
  });

  for (const [locale, bundle] of Object.entries(LOCALES)) {
    it(`resolves every key, and both link labels, to text in ${locale}`, () => {
      const missing = [...keys, 'errors.guideLink', 'errors.searchLink'].filter((key) => {
        const value = lookup(bundle, key);
        return typeof value !== 'string' || value.trim() === '';
      });
      expect(missing).toEqual([]);
    });
  }

  it('interpolates, in every locale, exactly the variables the catalogue passes', () => {
    for (const hint of hints) {
      const expected = Object.keys(hint.vars ?? {}).sort();
      for (const [locale, bundle] of Object.entries(LOCALES)) {
        for (const key of [hint.explanationKey, hint.actionKey]) {
          if (key === undefined) continue;
          const used = placeholders(lookup(bundle, key));
          for (const name of used) {
            expect({ locale, key, name, passed: expected.includes(name) }).toEqual({
              locale,
              key,
              name,
              passed: true,
            });
          }
        }
        const both = [
          ...new Set([
            ...placeholders(lookup(bundle, hint.explanationKey ?? '')),
            ...placeholders(lookup(bundle, hint.actionKey ?? '')),
          ]),
        ].sort();
        expect({ locale, code: hint.code, both }).toEqual({
          locale,
          code: hint.code,
          both: expected,
        });
      }
    }
  });

  /*
   * The org's line is shown right above every hint. Forge's wordings of a
   * missing required field and of a value too long, and the shared wording of
   * an integrity rule, interpolated it and said it a second time under itself.
   */
  it('says the org’s line again in no wording, in no locale', () => {
    expect(
      hints.filter((hint) => hint.vars?.detail !== undefined).map((hint) => hint.code),
    ).toEqual([]);
    for (const [locale, bundle] of Object.entries(LOCALES)) {
      const repeating = keys.filter((key) => placeholders(lookup(bundle, key)).includes('detail'));
      expect({ locale, repeating }).toEqual({ locale, repeating: [] });
    }
  });

  /*
   * A Seed refusal sent a French admin to "le Setup de l'org", a Spanish one
   * to "el Setup de la org": Salesforce's own UI in those languages, and these
   * catalogues elsewhere, say Configuration, Configuración and Configuração.
   * German and Japanese keep their UI's words, Setup and 設定.
   */
  it('sends a French, Spanish or Portuguese admin to Setup by the name their Salesforce gives it', () => {
    const CONFIGURATION: Record<string, RegExp> = {
      fr: /la Configuration de l'org/,
      es: /la Configuración de la org/,
      'pt-BR': /Configuração da org/,
    };
    for (const [locale, setup] of Object.entries(CONFIGURATION)) {
      const values = keys.map((key) => lookup(LOCALES[locale], key) as string);
      expect({ locale, english: values.filter((value) => /\bSetup\b/.test(value)) }).toEqual({
        locale,
        english: [],
      });
      // Positive control: the walk reads the hints that send there.
      expect(values.filter((value) => setup.test(value)).length).toBeGreaterThanOrEqual(9);
    }
  });

  /*
   * A restore waits for the call any run of this machine left without an
   * answer, a clone's, a rewind's or another restore's: the hint still said a
   * Sync run or a masking had stopped, and that it was writing these records,
   * where only the object is known.
   */
  it('says of a restore that waits for a call no more than what holds whatever run left it, in every locale', () => {
    const NAMED: Record<string, RegExp> = {
      en: /\bSync\b|masking|these records/,
      fr: /\bSync\b|masquage|ces enregistrements/,
      de: /\bSync\b|Maskierung|diese Datensätze/,
      es: /\bSync\b|enmascaramiento|estos registros/,
      'pt-BR': /\bSync\b|mascaramento|estes registros/,
      ja: /Sync|マスキング|これらのレコード/,
    };
    for (const [locale, named] of Object.entries(NAMED)) {
      const said = lookup(LOCALES[locale], 'errors.restoreCallUnderway.explanation');
      expect(said).toMatch(/SandForge/);
      expect(said).not.toMatch(named);
    }
  });

  /*
   * The access codes come back from a refused read as from a refused write: a
   * Tooling query of the target's automation, the listing of the objects
   * Real-Time can follow. The explanation said "the access this write needs"
   * in every language, under a banner whose request had written nothing.
   */
  it('says what an access refusal lacks without calling a read a write, in every locale', () => {
    const WRITE: Record<string, RegExp> = {
      en: /\bwrit/i,
      fr: /écri/i,
      de: /schreib/i,
      es: /escri/i,
      'pt-BR': /grava|escri/i,
      ja: /書き込/,
    };
    for (const code of ['INSUFFICIENT_ACCESS', 'INSUFFICIENT_ACCESS_OR_READONLY']) {
      for (const module of [undefined, 'forge', 'seed'] as const) {
        const hint = translateError(`${code}: insufficient access rights on cross-reference id`, {
          module,
        });
        // Positive control: each code has its hint, in each module's wording.
        expect(hint?.explanationKey).toBeDefined();
        for (const [locale, write] of Object.entries(WRITE)) {
          const text = [hint?.explanationKey, hint?.actionKey]
            .map((key) => lookup(LOCALES[locale], key ?? '') as string)
            .join(' ');
          expect({ code, module, locale, write: write.test(text) }).toEqual({
            code,
            module,
            locale,
            write: false,
          });
        }
      }
    }
  });

  it('names the code in both link labels, in every locale', () => {
    for (const [locale, bundle] of Object.entries(LOCALES)) {
      for (const key of ['errors.guideLink', 'errors.searchLink']) {
        expect({ locale, key, used: placeholders(lookup(bundle, key)) }).toEqual({
          locale,
          key,
          used: ['code'],
        });
      }
    }
  });
});

describe('what the hints say, in English', () => {
  const errors = en.errors;

  it('explains a restricted picklist refusal in Forge with what the clone does about it', () => {
    expect(errors.invalidPicklist.forge.explanation).toContain(
      'one never given values of a field takes none of them',
    );
    expect(errors.invalidPicklist.forge.explanation).toContain(
      'the clone writes the record again without that field; a record listed here could not be written that way',
    );
  });

  it('says beside access the key that lifts a refused upsert, in every locale', () => {
    // A page run of accounts upserted on Name is refused under this code: the
    // hint said only to give access, which no access lifts.
    const KEY: Record<string, RegExp> = {
      en: /External ID/,
      fr: /ID externe/,
      de: /externe ID/,
      es: /ID externo/,
      'pt-BR': /ID externo/,
      ja: /外部 ID/,
    };
    const hint = translateError('Refused', { code: 'SYNC_TARGET_UNWRITABLE' });
    expect(hint?.actionKey).toBe('errors.syncTargetUnwritable.action');
    for (const [locale, key] of Object.entries(KEY)) {
      const explanation = lookup(LOCALES[locale], hint?.explanationKey ?? '') as string;
      const action = lookup(LOCALES[locale], hint?.actionKey ?? '') as string;
      expect({ locale, upsert: /upsert/i.test(explanation), key: key.test(action) }).toEqual({
        locale,
        upsert: true,
        key: true,
      });
    }
  });

  it("says the target's automation failed, not that the object should be left out", () => {
    expect(errors.automationRefused.forge.explanation).toContain('a trigger, a Flow or a process');
    expect(errors.automationRefused.forge.action).not.toContain('Leave this object out');
    expect(errors.automationRefused.action).not.toContain('Leave this object out');
  });

  it('says a lookup left empty outside the clone is a note: nothing failed', () => {
    expect(errors.lookupOutsideClone.explanation).toContain('nothing failed');
  });

  it('says a lookup the second pass could not fill in is filled in by a retry, not a deeper clone', () => {
    expect(errors.cycleFkUnresolved.explanation).toContain(
      'points to a record this run did not write',
    );
    expect(errors.cycleFkUnresolved.action).toContain(
      'retry the failed objects: the retry writes it and fills in this link',
    );
    expect(errors.cycleFkUnresolved.action).not.toContain('Raise the depth');
  });

  it('tells a duplicate rule that blocks apart from a unique value the org already holds', () => {
    expect(errors.duplicateRule.forge.explanation).toContain('set to Block');
    expect(errors.duplicateRule.forge.action).not.toContain('--upsert');
    expect(errors.duplicateRule.explanation).toContain('set to Block');
  });

  it('does not give the org’s deliverability as why a Flow failed: rehearsed under both closed levels, a Send Email with a template saved', () => {
    for (const { explanation, action } of [errors.flowFailed, errors.flowFailed.forge]) {
      expect(explanation).toContain('deliverability is not why');
      expect(explanation).toContain('held back without an error and the record saves');
      expect(explanation).toContain('a Flow that sends fails');
      expect(explanation).not.toContain('email template or logs the email');
      expect(action).toContain('a smaller run');
      expect(action).not.toContain('All email');
    }
    expect(errors.flowFailed.forge.action).toContain('Deactivate that Flow');
    expect(errors.flowFailed.seed.action).not.toContain('deliverability');
  });

  it('sends an expired session to the Reconnect button the org card carries, not to a terminal', () => {
    expect(errors.sessionExpired.explanation).toContain('expired');
    expect(errors.sessionExpired.action).toContain(en.nav.orgs);
    expect(errors.sessionExpired.action).toContain(en.common.tryReconnect);
    expect(errors.sessionExpired.action).not.toMatch(/\bsf\b|CLI/);
  });

  it('says a lock is transient, and that retrying is the way through', () => {
    expect(errors.rowLocked.forge.explanation).toContain('transient');
    expect(errors.rowLocked.forge.action).toMatch(/^Retry the failed objects/);
    expect(errors.rowLocked.explanation).toContain('transient');
  });

  /*
   * Forge alone sends again the rows a lock refused. Told to run again in a
   * moment, a Quick Sync inserted every record a second time, and so did an
   * Autopilot run.
   */
  it('says outside Forge that an insert run again whole writes again what it wrote', () => {
    expect(errors.rowLocked.action).not.toMatch(/^Run again in a moment/);
    expect(errors.rowLocked.action).toContain('a second time');
    expect(errors.rowLocked.action).toContain('delete what this run created');
  });

  /*
   * Refused for its journal, a run from the history was sent to Retry "from
   * its results", which neither the history nor Live Operations opens.
   */
  it('sends a run that cannot be taken up to the history’s removal and reuse, not to results it cannot open', () => {
    expect(errors.resumeUnavailable.action).not.toContain('Retry it from its results');
    expect(errors.resumeUnavailable.action).toContain(en.forge.history.title);
    expect(errors.resumeUnavailable.action).toContain(en.forge.history.reuse);
  });

  it('tells an org removed from SandForge apart from one refreshed since', () => {
    // One code said both, with the two ways out to choose from.
    expect(errors.resumeTargetChanged.explanation).toContain('refreshed or replaced since');
    expect(errors.resumeTargetChanged.action).not.toContain(en.nav.orgs);
    expect(errors.runOrgUnregistered.action).toContain('Add the same org again');
  });

  /*
   * A retry refused was told to clone again, which writes a second time what
   * the run wrote: each sends to where the run is gone on with, or has its
   * records deleted first.
   */
  it('never sends a retry or a resume to a clone over the records that are still there', () => {
    for (const refusal of [errors.retryRootsGone, errors.resumeSourceChanged]) {
      expect(refusal.action).toContain('delete the records this run created');
    }
    for (const action of [errors.journalGone.goingOnAction, errors.runNotInHistory.goingOnAction]) {
      expect(action).toContain('a second time');
    }
    expect(errors.resumeUnavailable.action).toContain(en.forge.history.retry);
    expect(errors.resumeUnavailable.action).toContain(en.forge.history.retryRest);
    for (const said of [errors.guardBlocked, errors.guardDeclined, errors.abortedBeforeStart]) {
      expect(said.goingOnAction).toContain('from these results');
      expect(said.goingOnAction).not.toContain('Review');
    }
  });

  it('tells who verifies a run whose ids are gone nothing of emptying the org', () => {
    expect(errors.verifyImpossible.action).not.toMatch(/Checkpoints|Emptying/);
  });

  it('names the checkpoint and the emptying that take back a run whose ids are gone', () => {
    expect(errors.journalGone.action).toContain(
      `${en.nav.checkpoint} → ${en.checkpoint.list.rewind}`,
    );
    expect(errors.journalGone.action).toContain('DataOps → Emptying → Empty objects');
    expect(errors.journalGone.action).toContain("not this run's alone");
    expect(errors.runNotInHistory.action).toContain(en.forge.history.olderTitle);
  });

  it('says a removal or a verification under way is waited for, never that a clone was sent twice', () => {
    expect(errors.removalRunning.action).toContain(en.monitor.liveOps.title);
    expect(errors.verifyRunning.explanation).not.toContain('sent again');
  });

  it('keeps no wording of a refusal the panel never meets', () => {
    expect('resumeUncertain' in errors).toBe(false);
  });

  it('says which clone leaves its records to the user it writes as, and which keeps an owner the target holds active', () => {
    expect(errors.inactiveUser.forge.explanation).toContain(
      'A clone of a record leaves each record it creates to the user it writes as',
    );
    expect(errors.inactiveUser.forge.explanation).toContain(
      'any other clone keeps an owner the target holds active',
    );
    // An owner given in Controls to an inactive user stops the run first.
    expect(errors.inactiveUser.forge.explanation).toContain(
      'stops the run before it reads anything',
    );
  });

  /*
   * Forge's hints told a VS Code user to run the clone again from the command
   * line with --owner-map, --exclude or --map, where Review's Controls tab
   * offers the same decision in a click; and to "exclude the RecordTypeId
   * field" without saying where.
   */
  it('sends a Forge user to Review’s tabs for what the panel can do, never to a command-line flag', () => {
    const gaps = `Review → ${en.forgeRun.review.gapsTab}`;
    expect(errors.inactiveUser.forge.action).toContain(
      `Review → ${en.forgeRun.review.controlsTab}`,
    );
    expect(errors.inactiveUser.forge.action).toContain(en.forgeRun.controls.owners.legend);
    expect(errors.inactiveUser.forge.action).not.toContain('--owner-map');
    expect(errors.inactiveUser.forge.explanation).not.toContain('command line');
    expect(errors.malformedId.forge.action).toContain(`Review → ${en.forgeRun.review.controlsTab}`);
    expect(errors.malformedId.forge.action).not.toMatch(/--exclude|--map/);
    expect(errors.recordTypeHeldBack.forge.action).toContain(gaps);
    expect(errors.recordTypeHeldBack.forge.action).toContain(
      `Review → ${en.forgeRun.review.controlsTab}`,
    );
    expect(errors.recordTypeUnavailable.forge.action).toContain(
      `Review → ${en.forgeRun.review.controlsTab}`,
    );
  });

  it('leads a duplicate value in Forge with removing the earlier run, and keeps --upsert as a command-line line', () => {
    const action = errors.duplicateValue.forge.action;
    expect(action.startsWith('Delete what the earlier run created')).toBe(true);
    expect(action).toContain(en.forge.history.remove);
    expect(action).toContain('From the command line, --upsert');
  });

  it('carries the CLI flags in no locale’s Forge hints but the one --upsert line the panel has no equal of', () => {
    for (const [locale, bundle] of Object.entries(LOCALES)) {
      for (const slug of [
        'inactiveUser',
        'malformedId',
        'recordTypeHeldBack',
        'recordTypeUnavailable',
      ]) {
        const action = lookup(bundle, `errors.${slug}.forge.action`) as string;
        expect({ locale, slug, flag: /--owner-map|--exclude|--map\b/.test(action) }).toEqual({
          locale,
          slug,
          flag: false,
        });
      }
    }
  });
});

/** A file of the repository, read from the package or from the repository root. */
function repositoryFile(...parts: string[]): string {
  const path = [
    resolve(process.cwd(), ...parts),
    resolve(process.cwd(), '..', '..', ...parts),
  ].find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`${parts.join('/')} not found from ${process.cwd()}`);
  return readFileSync(path, 'utf8');
}

describe('the way from a Forge hint to the Forge guide', () => {
  /** One message per code of the guide's table of common errors. */
  const SAMPLES: readonly string[] = [
    'INVALID_SESSION_ID: Session expired or invalid',
    'DUPLICATE_VALUE: duplicate value found: ExternalId__c',
    'INVALID_CROSS_REFERENCE_KEY: Owner ID: cannot be blank',
    'REQUIRED_FIELD_MISSING: Required fields are missing: [AccountId]',
    'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: X',
    'FIELD_CUSTOM_VALIDATION_EXCEPTION: Enter the phone in international format [Phone]',
    'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: entity type cannot be inserted: Case History',
    'FIELD_INTEGRITY_EXCEPTION: Every asset needs an account, a contact, or both.',
    'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist or does not match filter criteria. [AccountId]',
    'DUPLICATES_DETECTED: Use one of these records?',
    'INACTIVE_OWNER_OR_USER: operation performed with inactive user',
    'ENTITY_IS_DELETED: entity is deleted [ParentId]',
    'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record',
    'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
    'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: insufficient access rights on cross-reference id',
    'NUMBER_OUTSIDE_VALID_RANGE: value outside of valid range on numeric field: 123456',
    'MALFORMED_ID: Region: id value of incorrect type: North [Region__c]',
    'CANNOT_EXECUTE_FLOW_TRIGGER: We can’t save this record because the process failed.',
  ];

  /** The anchors of the rows of the guide's table of common errors. */
  const guideAnchors = (): string[] => {
    const guide = repositoryFile('docs', 'forge-quickstart.md');
    const table = guide.split('## Common errors and what they mean')[1]?.split('\n## ')[0] ?? '';
    return [...table.matchAll(/<a name="([^"]+)"><\/a>/g)].map((m) => m[1]);
  };

  it('links each Forge hint whose code the table lists to that row, and every row has one', () => {
    const anchors = guideAnchors();
    // Positive control: the walk reads the table's anchors.
    expect(anchors.length).toBeGreaterThanOrEqual(17);
    const linked = new Set<string>();
    for (const raw of SAMPLES) {
      const hint = translateError(raw, { module: 'forge' });
      expect({ raw, kind: hint?.docKind }).toEqual({ raw, kind: 'guide' });
      const [base, anchor] = (hint?.docUrl as string).split('#');
      expect(base).toBe(FORGE_GUIDE_URL);
      expect(anchors).toContain(anchor);
      linked.add(anchor);
    }
    expect([...linked].sort()).toEqual([...new Set(anchors)].sort());
  });

  it('gives each row an anchor of its own', () => {
    const anchors = guideAnchors();
    expect(anchors).toHaveLength(new Set(anchors).size);
  });

  it('links the guide at the address the Marketplace README gives it, which the public-links check fetches', () => {
    const readme = repositoryFile('packages', 'extension', 'README.md');
    expect(readme).toContain(`](${FORGE_GUIDE_URL})`);
  });
});
