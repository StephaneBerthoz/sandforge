import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_PIPELINE_TEMPLATES } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { templateCategoryWords, templateInPageWords } from './pipelineTemplateWords';

const inFrench = async (): Promise<void> => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
  await i18n.changeLanguage('fr');
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

/** Every text of a template a person reads: its own, its steps' names, and what those say. */
const readsOf = (template: (typeof BUILTIN_PIPELINE_TEMPLATES)[number]) => [
  template.name,
  template.description,
  ...template.steps.map((step) => step.name),
  ...template.steps.flatMap((step) =>
    ['message', 'name'].flatMap((setting) => {
      const said = step.config[setting];
      return typeof said === 'string' ? [said] : [];
    }),
  ),
];

describe('the pipeline templates that ship', () => {
  it.each(BUILTIN_PIPELINE_TEMPLATES.map((template) => [template.id, template] as const))(
    '%s reads in English as it ships, word for word',
    (id, template) => {
      expect(readsOf(templateInPageWords(i18n.t, id, template))).toEqual(readsOf(template));
      expect(templateCategoryWords(i18n.t, template.category)).toBe(template.category);
    },
  );

  it.each(BUILTIN_PIPELINE_TEMPLATES.map((template) => [template.id, template] as const))(
    '%s is in French on a French page, all of it',
    async (id, template) => {
      await inFrench();
      const said = readsOf(templateInPageWords(i18n.t, id, template));
      readsOf(template).forEach((english, index) => {
        expect(said[index]).not.toBe(english);
        expect(said[index]).not.toContain('automation.');
      });
    },
  );

  it('keeps what a step is set to do as it ships', async () => {
    await inFrench();
    for (const template of BUILTIN_PIPELINE_TEMPLATES) {
      const said = templateInPageWords(i18n.t, template.id, template);
      expect(said.steps.map(({ type, condition }) => ({ type, condition }))).toEqual(
        template.steps.map(({ type, condition }) => ({ type, condition })),
      );
      expect(said.steps.map(({ config }) => Object.keys(config))).toEqual(
        template.steps.map(({ config }) => Object.keys(config)),
      );
    }
  });

  it('leaves alone a template it does not know', async () => {
    await inFrench();
    const other = { id: 'tpl-later', name: 'Later', description: 'From a later release.' };
    expect(templateInPageWords(i18n.t, other.id, other)).toBe(other);
    expect(templateInPageWords(i18n.t, undefined, other)).toBe(other);
    expect(templateCategoryWords(i18n.t, 'other')).toBe('other');
  });
});
