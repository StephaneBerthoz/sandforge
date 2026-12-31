import * as vscode from 'vscode';
import { uiLocaleOf } from '../core/i18n/catalogueText';

/**
 * A figure of a question or a notification, as the language of its sentence
 * writes it: French reads "31 919" and "0,05", where the figure went in as
 * code writes it, "31919" and "0.05".
 */
export function figure(value: number): string {
  return value.toLocaleString(uiLocaleOf(undefined, vscode.env.language), {
    maximumFractionDigits: 6,
  });
}

/** A date with its time of day, as the editor's language writes them; as given when it reads as no date. */
export function dayAndTime(at: Date | string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return String(at);
  return date.toLocaleString(vscode.env.language, { dateStyle: 'medium', timeStyle: 'short' });
}

/** What fills the holes of a text, its counts written as {@link figure} writes them. */
export function figuresOf(args: Readonly<Record<string, string | number>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name,
      typeof value === 'number' ? figure(value) : value,
    ]),
  );
}
