import i18n from 'i18next';

/**
 * Whether the interface is in another language than English, which the
 * extension writes its sentences in: they are then to be said again. False
 * until the interface has a language.
 */
export const notInEnglish = (): boolean =>
  i18n.isInitialized && (i18n.resolvedLanguage ?? i18n.language) !== 'en';
