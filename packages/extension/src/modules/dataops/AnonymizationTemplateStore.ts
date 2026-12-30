import * as z from 'zod';
import {
  TEMPLATE_MAX_RULES,
  TEMPLATE_NAME_MAX_LENGTH,
  savedTemplateRuleSchema,
} from '@sandforge/shared';
import type { ListedAnonymizationTemplate } from '@sandforge/shared';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { readKept } from '../../core/storage/unreadKept.js';

/** Key prefix for saved masking templates in the config store. */
const TEMPLATE_PREFIX = 'anonymization:template:';

/** Config store category for saved masking templates. */
const TEMPLATE_CATEGORY = 'anonymizationTemplates';

/**
 * A template as it is stored: read back through this schema, so an entry
 * edited by hand or written by another version is left out of the list rather
 * than handed to the masking run, and said.
 */
const savedTemplateSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(TEMPLATE_NAME_MAX_LENGTH),
  description: z.string().max(500),
  complianceFramework: z.literal('custom'),
  // The rule the save request takes, with the setting a Constant or a
  // Truncate needs, and its description.
  rules: z
    .array(z.intersection(savedTemplateRuleSchema, z.object({ description: z.string().max(500) })))
    .min(1)
    .max(TEMPLATE_MAX_RULES),
  saved: z.literal(true),
  createdAt: z.string(),
});

/** A masking template the user saved, as it is stored. */
export type SavedAnonymizationTemplate = z.infer<typeof savedTemplateSchema>;

/** What a store keeps under `key`, read as a template: undefined, and said, when it is not one. */
function readTemplate(value: unknown, key: string): SavedAnonymizationTemplate | undefined {
  return readKept(savedTemplateSchema, value, `The saved masking template ${key}`);
}

/**
 * A saved template as the panel lists it: its list, its save and its import
 * answer with this one. When it was saved orders the list and stays here,
 * read by no page.
 */
function listedTemplate(template: SavedAnonymizationTemplate): ListedAnonymizationTemplate {
  const { id, name, description, complianceFramework, rules, saved } = template;
  return { id, name, description, complianceFramework, rules, saved };
}

/**
 * Persists the masking templates the user saves to ConfigStore.
 *
 * Thin facade over ConfigStore with a dedicated key prefix
 * (`anonymization:template:`) and category (`anonymizationTemplates`), the
 * pattern SyncConfigStore and SyncScheduleStore follow. The templates that ship
 * are not here: they are code, and cannot be deleted.
 */
export class AnonymizationTemplateStore {
  /** @param configStore - The configuration store backend. */
  constructor(private readonly configStore: ConfigStore) {}

  /**
   * Persist a saved template.
   *
   * @param template - The template to save.
   */
  save(template: SavedAnonymizationTemplate): void {
    this.configStore.set(`${TEMPLATE_PREFIX}${template.id}`, template, TEMPLATE_CATEGORY);
  }

  /**
   * Save rules as a new template of the user's: its own id, no description,
   * dated now. The panel's save and its import both create one here, so the
   * two cannot keep a template differently. The name is taken as given,
   * trimmed: whether another template goes by it is the caller's to settle.
   *
   * @param name - The template's name.
   * @param rules - Each rule's field, method and setting, as the save request holds them.
   * @param now - When it was saved (injected by tests).
   * @returns The template as the panel lists it.
   */
  create(
    name: string,
    rules: ReadonlyArray<z.infer<typeof savedTemplateRuleSchema>>,
    now: () => Date = () => new Date(),
  ): ListedAnonymizationTemplate {
    const template: SavedAnonymizationTemplate = {
      id: `tpl-saved-${crypto.randomUUID()}`,
      name: name.trim(),
      description: '',
      complianceFramework: 'custom',
      rules: rules.map((rule) => ({ ...rule, description: '' })),
      saved: true,
      createdAt: now().toISOString(),
    };
    this.save(template);
    return listedTemplate(template);
  }

  /**
   * Load a saved template by ID.
   *
   * @param id - The template ID.
   * @returns The stored template, or `undefined` if there is none or it does not read as one.
   */
  load(id: string): SavedAnonymizationTemplate | undefined {
    const key = `${TEMPLATE_PREFIX}${id}`;
    return readTemplate(this.configStore.get(key), key);
  }

  /** The saved templates as the panel lists them, in the order of {@link list}. */
  listed(): ListedAnonymizationTemplate[] {
    return this.list().map(listedTemplate);
  }

  /**
   * List the saved templates, oldest first: the order they were saved in.
   *
   * @returns Every stored template that reads as one.
   */
  list(): SavedAnonymizationTemplate[] {
    const kept = Object.entries(this.configStore.getByCategory(TEMPLATE_CATEGORY));
    const templates = kept.flatMap(([key, value]) => readTemplate(value, key) ?? []);
    return templates.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * Delete a saved template by ID.
   *
   * @param id - The template ID to delete.
   * @returns `true` if the entry existed and was removed, `false` otherwise.
   */
  delete(id: string): boolean {
    return this.configStore.delete(`${TEMPLATE_PREFIX}${id}`);
  }
}
