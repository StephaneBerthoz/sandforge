import type { RealTimeApplyObject, SyncConfig } from '@sandforge/shared';
import { fieldlessTransformRules, syncMatchKeyOf, unreadablePatternRules } from '@sandforge/shared';
import { inEnglish, type Say } from '../../core/common/say.js';
import type { ApplyPlan } from './RealtimeApplier.js';
import { RULE_TEXTS, SESSION_TEXTS } from './sessionTexts.js';

/** Mapping types that copy the source value as it is — the only ones a key can come through. */
const VERBATIM_TYPES = new Set(['direct', 'rename']);

/**
 * How the changes of an applied object are written, from what the user picked.
 *
 * The emails and phone numbers of an object found by its Id or an external id
 * follow the session's choice (`session.keepContactPoints`), and those of one
 * found by the mapping of a saved configuration that configuration's, which
 * its own runs follow. An object found by Id had no way to keep them: every
 * session neutralized it, whatever the user wanted of the copy.
 *
 * @param apply - The object, how its target record is found, and whether deletes apply.
 * @param loadConfig - Reads a saved Sync configuration by id.
 * @param orgs - The pair the session runs between.
 * @param session - What the session was asked beside its objects.
 * @param say - The language a refusal is said in; English when absent.
 * @throws {Error} When the saved configuration picked is gone, runs between
 *   other orgs, does not carry the object, or carries a transform rule on it
 *   that names no field or a Regex replace whose pattern is no regular
 *   expression, which a run of it refuses as well; or when it anonymizes what
 *   it copies, or filters the records of the object or copies the related ones
 *   alone, which a session cannot do.
 */
export function applyPlanFor(
  apply: RealTimeApplyObject,
  loadConfig: (configId: string) => SyncConfig | undefined,
  orgs: { sourceOrgId: string; targetOrgId: string },
  session: { keepContactPoints?: boolean } = {},
  say: Say = inEnglish,
): ApplyPlan {
  const base = {
    objectApiName: apply.objectApiName,
    fieldMappings: [],
    addOnFields: [],
    transformRules: [],
    applyDeletes: apply.applyDeletes,
  };
  const kept = session.keepContactPoints === true ? { keepContactPoints: true } : {};
  switch (apply.match.kind) {
    case 'id':
      return { ...base, keyField: 'Id', keySource: 'Id', ...kept };
    case 'externalId':
      return { ...base, keyField: apply.match.field, keySource: apply.match.field, ...kept };
    case 'syncConfig': {
      const config = loadConfig(apply.match.configId);
      if (!config) {
        throw new Error(say(SESSION_TEXTS.configGone, { object: apply.objectApiName }));
      }
      const named = { object: apply.objectApiName, name: config.name };
      if (config.sourceOrgId !== orgs.sourceOrgId || config.targetOrgId !== orgs.targetOrgId) {
        throw new Error(say(SESSION_TEXTS.configOtherOrgs, named));
      }
      const entry = config.objects.find((o) => o.objectApiName === apply.objectApiName);
      if (!entry) {
        throw new Error(say(SESSION_TEXTS.configWithoutObject, named));
      }
      // A session writes each change as the source holds it, whatever the
      // configuration's choice: its personal data went in clear over the
      // pseudonyms its runs had written.
      if (config.anonymize === true) {
        throw new Error(say(SESSION_TEXTS.configAnonymizes, named));
      }
      // A session writes every change of the object it watches: the records
      // the configuration's filter leaves out would be written too.
      if (entry.where?.trim()) {
        throw new Error(say(SESSION_TEXTS.configFilters, named));
      }
      // Nor can it tell which of them are related to the other objects'.
      if (entry.relatedOnly) {
        throw new Error(
          `${apply.objectApiName}: the saved Sync configuration "${config.name}" copies only the ` +
            `${apply.objectApiName} records related to those of its other objects, and a ` +
            'Real-Time session writes every change of the object. Run the configuration from ' +
            `the Sync page, or match ${apply.objectApiName} by an external id to write all its ` +
            'changes.',
        );
      }
      // Applied, such a rule would change every field of every change written.
      const fieldless = fieldlessTransformRules([entry]);
      if (fieldless.length > 0) {
        throw new Error(
          say(
            fieldless.length === 1
              ? SESSION_TEXTS.configRuleNoField
              : SESSION_TEXTS.configRulesNoField,
            { ...named, rules: fieldless.map(({ type }) => say(RULE_TEXTS[type])).join(', ') },
          ),
        );
      }
      // Applied, such a rule would fail every change written with a bare SyntaxError.
      const unreadable = unreadablePatternRules([entry]);
      if (unreadable.length > 0) {
        throw new Error(
          say(
            unreadable.length === 1
              ? SESSION_TEXTS.configBadPattern
              : SESSION_TEXTS.configBadPatterns,
            {
              ...named,
              rules: unreadable
                .map(({ objectApiName, field, pattern, reason }) =>
                  say(SESSION_TEXTS.rulePattern, {
                    rule: say(RULE_TEXTS.regex_replace),
                    field: field ? `${objectApiName}.${field}` : objectApiName,
                    pattern,
                    reason,
                  }),
                )
                .join('; '),
            },
          ),
        );
      }
      const keyField = entry.externalIdField?.trim() || 'Id';
      const matchedOnFields = keyField === 'Id' ? syncMatchKeyOf(entry) : undefined;
      const keyMapping = entry.fieldMappings.find(
        (m) => m.targetField === keyField && VERBATIM_TYPES.has(m.type),
      );
      return {
        ...base,
        keyField,
        keySource: keyField === 'Id' ? 'Id' : (keyMapping?.sourceField ?? keyField),
        fieldMappings: entry.fieldMappings,
        // A mapping renames its field and the others go as read: the fields
        // the configuration leaves out stay out, as its runs leave them.
        ...(entry.excludedFields?.length ? { excludedFields: entry.excludedFields } : {}),
        addOnFields: entry.addOnFields,
        transformRules: entry.transformRules,
        ...(matchedOnFields ? { matchedOnFields } : {}),
        // The configuration's choice of the emails and phone numbers, which
        // its own runs neutralize unless it keeps them.
        ...(config.keepContactPoints === true ? { keepContactPoints: true } : {}),
      };
    }
  }
}
