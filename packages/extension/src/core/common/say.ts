/**
 * Says a text in the reader's language: VS Code's `l10n.t`, in the extension,
 * which looks the English text up in the bundles of `l10n/` and puts `args` at
 * its `{name}`s.
 */
export type Say = (text: string, args?: Record<string, string | number>) => string;

/** The text as it is written, in English: where no one gave a language to say it in. */
export const inEnglish: Say = (text, args = {}) =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(args, name) ? String(args[name]) : whole,
  );
