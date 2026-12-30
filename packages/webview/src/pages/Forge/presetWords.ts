import { FORGE_ANONYMIZATION_PRESETS, findForgeAnonymizationPreset } from '@sandforge/shared';
import type { TFunction } from 'i18next';

/** What the presets that ship are called on the page, by their id. */
const PRESETS = {
  'preset:gdpr-default': 'gdprDefault',
  'preset:gdpr-strict': 'gdprStrict',
  'preset:healthcare': 'healthcare',
  'preset:internal-test': 'internalTest',
} as const;

/** A preset as Review offers it, named and described in the language of the page. */
export interface PresetWords {
  id: string;
  name: string;
  description: string;
}

/** The preset of an id, in the language of the page; nothing when none has it. */
export function presetWords(t: TFunction, id: string): PresetWords | undefined {
  const preset = findForgeAnonymizationPreset(id);
  if (!preset) return undefined;
  const key = Object.keys(PRESETS).includes(id) ? PRESETS[id as keyof typeof PRESETS] : undefined;
  if (key === undefined) return preset;
  return {
    id,
    name: t(`forge.presets.${key}.name`),
    description: t(`forge.presets.${key}.description`),
  };
}

/** Every preset Review offers, in its order. */
export function presetsInPageWords(t: TFunction): PresetWords[] {
  return FORGE_ANONYMIZATION_PRESETS.map((preset) => presetWords(t, preset.id) ?? preset);
}
