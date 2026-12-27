/**
 * `text` in at most `max` characters: up to its last whole sentence where
 * that keeps half of them, else up to its last whole word and an ellipsis. A
 * sentence cut at a number of characters ended in the middle of a word, on
 * what may be read as another one.
 */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const kept = text.slice(0, max);
  const sentences = /^[\s\S]*[.!?](?=\s)/.exec(text.slice(0, max + 1))?.[0] ?? '';
  if (sentences.length >= max / 2) return sentences;
  const words = /^([\s\S]*\S)\s/.exec(kept)?.[1] ?? kept.slice(0, -1);
  return `${words.replace(/[\s.,;:!?]+$/, '')}…`;
}
