import * as vscode from 'vscode';

import { retryTime, type AIMessageKind } from '../adapters/ai/errorMessages.js';

/**
 * What a failed AI call says, in the editor's language. The chat, Forge's query
 * draft, pipeline drafts, scenario packs and Seed personas show it as it is. The
 * AI handlers' own notices are said here too.
 *
 * @param kind - What the classifier found, or the notice.
 * @param retryAt - When to ask again, for the kinds that waiting ends.
 */
export function aiErrorMessage(kind: AIMessageKind, retryAt = new Date()): string {
  const when = retryTime(retryAt, vscode.env.language);
  switch (kind) {
    case 'overloaded':
      return vscode.l10n.t(
        'The AI service is overloaded and did not answer. Try again after {0}.',
        when,
      );
    case 'rate-limit':
      return vscode.l10n.t(
        'The AI service refused this request: your key sent too many in a short time. Try again after {0}.',
        when,
      );
    case 'no-credit':
      return vscode.l10n.t(
        'The Anthropic account of your API key has no credit left, or reached its spend limit. Add credit or raise the limit in the Claude Console, then try again.',
      );
    case 'auth':
      return vscode.l10n.t(
        'The AI service refused your API key. Check the key, or save another one, in SandForge Settings > AI > API key.',
      );
    case 'no-key':
      return vscode.l10n.t(
        'No Anthropic API key is stored. Save yours in SandForge Settings > AI > API key.',
      );
    case 'model-not-found':
      return vscode.l10n.t(
        'The AI service does not know the model set in sandforge.ai.model, or your key may not use it. Set another model there.',
      );
    case 'cancelled':
      return vscode.l10n.t(
        'The request to the AI service was stopped before its answer came. Try again.',
      );
    case 'network':
      return vscode.l10n.t(
        'SandForge got no answer from the AI service: the connection failed. Check your internet connection, VPN or proxy, then try again.',
      );
    case 'transient':
      return vscode.l10n.t(
        'The AI service had a problem of its own and did not answer. Try again in a moment.',
      );
    case 'invalid-request':
      return vscode.l10n.t(
        'The AI service refused this request as it was sent. Ask for less in one request, or choose another model in sandforge.ai.model. The SandForge output channel says why.',
      );
    case 'paused':
      return vscode.l10n.t(
        'The AI service failed several times in a row, so SandForge stopped asking it. Try again after {0}.',
        when,
      );
    case 'unknown':
      return vscode.l10n.t(
        'The request to the AI service failed. Try again; if it keeps happening, look in the SandForge output channel.',
      );
    case 'refused':
      return vscode.l10n.t(
        'The model declined to answer this request. Rephrase it, or choose another model in sandforge.ai.model.',
      );
    case 'truncated':
      return vscode.l10n.t(
        'The model stopped at its length limit before the answer was complete, so SandForge did not use it. Ask for less in one request.',
      );
    case 'empty':
      return vscode.l10n.t('The model returned an empty answer. Try again.');
    case 'off':
      return vscode.l10n.t('AI is off. Turn it on in SandForge Settings > AI.');
    case 'conversation-gone':
      return vscode.l10n.t(
        'This conversation is no longer on this machine. Open another one, or start a new one.',
      );
    case 'setting-not-written':
      return vscode.l10n.t(
        'SandForge could not write this setting. The SandForge output channel says why.',
      );
    case 'empty-pipeline':
      return vscode.l10n.t(
        'The AI returned a pipeline with no steps, so there is nothing to load. Name the operations it should run, for example: back up Account daily, then compare dev with uat.',
      );
    case 'unreadable':
      return vscode.l10n.t(
        'The AI did not answer in the form SandForge asked for, so there is nothing to use. Try again, or word your request differently.',
      );
    case 'persona-not-described':
      return vscode.l10n.t(
        'Describe the persona first: its industry, its country and what its records hold.',
      );
  }
}
