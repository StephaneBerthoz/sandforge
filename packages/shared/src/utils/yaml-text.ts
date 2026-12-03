/**
 * A value written as YAML, without a library: maps and lists in block style,
 * two spaces a level, every text double-quoted as JSON writes a string, which
 * YAML reads back as the same string whatever it holds — a colon, a `#`, a
 * quote or a line break. What it writes is plain data: the spec of an agent's
 * tests, a resource of `sandforge.yaml` a panel's run is copied as. The `yaml`
 * package is a tool of the build alone; the tests read the text back with it.
 */

/**
 * A value as a YAML document: maps and lists in block style, two spaces a
 * level, every text double-quoted. `undefined` is left out, as JSON leaves it.
 */
export function yamlOf(value: Readonly<Record<string, unknown>>): string {
  return `${mapLines(value, 0).join('\n')}\n`;
}

/** The lines of a map's entries at `indent`. */
function mapLines(map: Readonly<Record<string, unknown>>, indent: number): string[] {
  const pad = ' '.repeat(indent);
  const lines: string[] = [];
  for (const [key, value] of Object.entries(map)) {
    if (value === undefined) continue;
    const head = `${pad}${yamlKey(key)}:`;
    if (Array.isArray(value)) {
      if (value.length === 0) lines.push(`${head} []`);
      else lines.push(head, ...listLines(value, indent + 2));
    } else if (isMap(value)) {
      if (Object.values(value).every((v) => v === undefined)) lines.push(`${head} {}`);
      else lines.push(head, ...mapLines(value, indent + 2));
    } else {
      lines.push(`${head} ${yamlScalar(value)}`);
    }
  }
  return lines;
}

/** The lines of a list's items at `indent`, each a `- ` and the item, a map's first entry on its line. */
function listLines(list: readonly unknown[], indent: number): string[] {
  const pad = ' '.repeat(indent);
  const lines: string[] = [];
  for (const item of list) {
    const nested = Array.isArray(item)
      ? item.length === 0
        ? undefined
        : listLines(item, indent + 2)
      : isMap(item) && Object.values(item).some((v) => v !== undefined)
        ? mapLines(item, indent + 2)
        : undefined;
    if (nested === undefined) {
      lines.push(`${pad}- ${Array.isArray(item) ? '[]' : isMap(item) ? '{}' : yamlScalar(item)}`);
      continue;
    }
    lines.push(`${pad}- ${nested[0].slice(indent + 2)}`, ...nested.slice(1));
  }
  return lines;
}

function isMap(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A key as YAML writes it: as it is when it is a word, dashes inside it as a
 * resource of `sandforge.yaml` is named, else double-quoted.
 */
function yamlKey(key: string): string {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) ? key : yamlString(key);
}

/** A scalar: a text double-quoted, a number or a flag as it is, nothing as `null`. */
function yamlScalar(value: unknown): string {
  if (typeof value === 'string') return yamlString(value);
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (value === null) return 'null';
  throw new TypeError(`No YAML scalar for ${typeof value}`);
}

/**
 * A text double-quoted. JSON's escapes are YAML's; what JSON leaves as it is
 * and YAML does not print — DEL, the C1 controls, the line and paragraph
 * separators, the byte-order mark, the two non-characters — is escaped too,
 * so that no reader takes one for a line break or drops it.
 */
function yamlString(text: string): string {
  return JSON.stringify(text).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
