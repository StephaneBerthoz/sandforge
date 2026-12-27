import type { AIErrorKind } from './errorClassifier.js';

/**
 * What the AI handlers say of a request they answer with no call to the model
 * in cause: AI is off though a key is stored, the conversation asked for is
 * gone, a setting was not written, the pipeline drafted holds no step, the
 * answer is not in the form asked for, a persona was asked for undescribed.
 */
export const AI_NOTICES = [
  'off',
  'conversation-gone',
  'setting-not-written',
  'empty-pipeline',
  'unreadable',
  'persona-not-described',
] as const;

/** What a sentence of the AI features is about: a failed call, or a notice of a handler's own. */
export type AIMessageKind = AIErrorKind | (typeof AI_NOTICES)[number];

/**
 * What a person reads of each kind of failed AI call, and of each notice: what
 * happened, and what to do next. `{0}` is the time to ask again. The page that asked shows the
 * message as it is, so the code and the API's own words stay in the log.
 *
 * In English, for an adapter no host speaks for; the extension writes them in
 * the editor's language (`composition/aiErrorMessage.ts`).
 */
export const AI_ERROR_MESSAGES: Record<AIMessageKind, string> = {
  overloaded: 'The AI service is overloaded and did not answer. Try again after {0}.',
  'rate-limit':
    'The AI service refused this request: your key sent too many in a short time. Try again after {0}.',
  'no-credit':
    'The Anthropic account of your API key has no credit left, or reached its spend limit. Add credit or raise the limit in the Claude Console, then try again.',
  auth: 'The AI service refused your API key. Check the key, or save another one, in SandForge Settings > AI > API key.',
  'no-key': 'No Anthropic API key is stored. Save yours in SandForge Settings > AI > API key.',
  'model-not-found':
    'The AI service does not know the model set in sandforge.ai.model, or your key may not use it. Set another model there.',
  cancelled: 'The request to the AI service was stopped before its answer came. Try again.',
  network:
    'SandForge got no answer from the AI service: the connection failed. Check your internet connection, VPN or proxy, then try again.',
  transient: 'The AI service had a problem of its own and did not answer. Try again in a moment.',
  'invalid-request':
    'The AI service refused this request as it was sent. Ask for less in one request, or choose another model in sandforge.ai.model. The SandForge output channel says why.',
  paused:
    'The AI service failed several times in a row, so SandForge stopped asking it. Try again after {0}.',
  unknown:
    'The request to the AI service failed. Try again; if it keeps happening, look in the SandForge output channel.',
  refused:
    'The model declined to answer this request. Rephrase it, or choose another model in sandforge.ai.model.',
  truncated:
    'The model stopped at its length limit before the answer was complete, so SandForge did not use it. Ask for less in one request.',
  empty: 'The model returned an empty answer. Try again.',
  off: 'AI is off. Turn it on in SandForge Settings > AI.',
  'conversation-gone':
    'This conversation is no longer on this machine. Open another one, or start a new one.',
  'setting-not-written':
    'SandForge could not write this setting. The SandForge output channel says why.',
  'empty-pipeline':
    'The AI returned a pipeline with no steps, so there is nothing to load. Name the operations it should run, for example: back up Account daily, then compare dev with uat.',
  unreadable:
    'The AI did not answer in the form SandForge asked for, so there is nothing to use. Try again, or word your request differently.',
  'persona-not-described':
    'Describe the persona first: its industry, its country and what its records hold.',
};

/**
 * The time to ask again, as a person reads it in `language`: the whole minute
 * after the wait, with the day when it is not today.
 */
export function retryTime(at: Date, language: string, now = new Date()): string {
  const minute = new Date(Math.ceil(at.getTime() / 60_000) * 60_000);
  const time = { hour: '2-digit', minute: '2-digit' } as const;
  return minute.toDateString() === now.toDateString()
    ? minute.toLocaleTimeString(language, time)
    : minute.toLocaleString(language, { day: 'numeric', month: 'long', ...time });
}

/** The English message of a kind, with the time to ask again in it. */
export function englishErrorMessage(kind: AIMessageKind, retryAt = new Date()): string {
  return AI_ERROR_MESSAGES[kind].replace('{0}', retryTime(retryAt, 'en'));
}
