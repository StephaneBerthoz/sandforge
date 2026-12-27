/**
 * The words of an org on one line, as each line a run says holds them: an
 * admin writes a validation message on several, and Apex gives what a trigger
 * was caused by two lines below its name. Printed as they came, the lines
 * after the first read as the run's own, and what leaves an org's words out of
 * a text by its lines (the MCP server's answers) let them through.
 */
export function onOneLine(words: string): string {
  if (!/[\r\n]/.test(words)) return words;
  return words
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');
}
