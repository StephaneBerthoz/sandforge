import type { TFunction } from 'i18next';
import type { ErrorHint } from '@sandforge/shared';

/** What an error means, what to do next and where to read more, as `ErrorExplanation` shows them. */
export interface HintText {
  explanation: string | undefined;
  action: string | undefined;
  link: string | undefined;
}

/** A hint in the interface language: each part it has, and none it has not. */
export function hintText(t: TFunction, hint: ErrorHint): HintText {
  const { code, explanationKey, actionKey, docUrl, docKind, vars = {} } = hint;
  return {
    explanation: explanationKey && t(explanationKey, vars),
    action: actionKey && t(actionKey, vars),
    link:
      docUrl &&
      (docKind === 'guide' ? t('errors.guideLink', { code }) : t('errors.searchLink', { code })),
  };
}
