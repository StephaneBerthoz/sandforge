import type { HandlerDeps } from '../HandlerTypes.js';
import { englishErrorMessage, type AIMessageKind } from '../../../adapters/ai/errorMessages.js';

/**
 * SecretVault key for the unified Anthropic API key.
 * SecretVault prefixes keys with `sandforge.`, so this lands on
 * `sandforge.ai.anthropic.key` — the key AnthropicAdapter reads.
 */
export const AI_API_KEY_SECRET = 'ai.anthropic.key';

/** What an AI handler says for itself, in the editor's language; in English where no host words it. */
export function aiSentence(deps: Pick<HandlerDeps, 'services'>, kind: AIMessageKind): string {
  return (deps.services?.aiErrorMessage ?? englishErrorMessage)(kind);
}

/**
 * Why a request found no assistant to ask: no key is stored, or AI is off
 * though one is. A person whose key is stored is not told to store it. When
 * the vault does not answer, AI is off all the same.
 */
export async function noAssistantSentence(
  deps: Pick<HandlerDeps, 'services' | 'secretVault'>,
): Promise<string> {
  const hasKey = await deps.secretVault.hasSecret(AI_API_KEY_SECRET).catch(() => true);
  return aiSentence(deps, hasKey ? 'off' : 'no-key');
}
