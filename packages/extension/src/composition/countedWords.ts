import * as vscode from 'vscode';
import { uiLocaleOf } from '../core/i18n/catalogueText';
import { figure } from './figures';

/**
 * Whether `count` takes the singular, by the plural rule of the language whose
 * bundle VS Code shows: French says "0 enregistrement" where English says
 * "0 records", and an editor in a language SandForge ships no bundle for is
 * shown the English strings, and English's rule.
 */
function takesSingular(count: number): boolean {
  return new Intl.PluralRules(uiLocaleOf(undefined, vscode.env.language)).select(count) === 'one';
}

/**
 * What a dialog counts, number and noun: "1 record", "37 records". A sentence
 * takes the whole phrase, since the bundles have no plural forms of their own
 * and "about to write {0} records" said "1 records" of one.
 */
export function recordsCounted(count: number): string {
  return takesSingular(count)
    ? vscode.l10n.t('{0} record', figure(count))
    : vscode.l10n.t('{0} records', figure(count));
}

/** "1 component", "4 components". */
export function componentsCounted(count: number): string {
  return takesSingular(count)
    ? vscode.l10n.t('{0} component', figure(count))
    : vscode.l10n.t('{0} components', figure(count));
}

/** "1 object", "9 objects". */
export function objectsCounted(count: number): string {
  return takesSingular(count)
    ? vscode.l10n.t('{0} object', figure(count))
    : vscode.l10n.t('{0} objects', figure(count));
}

/** "1 minute", "8 minutes". */
export function minutesCounted(count: number): string {
  return takesSingular(count)
    ? vscode.l10n.t('{0} minute', figure(count))
    : vscode.l10n.t('{0} minutes', figure(count));
}

/** "1 day", "30 days". */
export function daysCounted(count: number): string {
  return takesSingular(count)
    ? vscode.l10n.t('{0} day', figure(count))
    : vscode.l10n.t('{0} days', figure(count));
}
