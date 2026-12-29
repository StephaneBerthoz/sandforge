import { vi } from 'vitest';
import type { MemoryRemovalOrg } from './memoryRemovalOrg.js';

/** The fields of a contact a sweep reads: who created it and when, and the account it hangs from. */
const CONTACT_FIELDS: ReadonlyArray<readonly [string, string, string?]> = [
  ['Id', 'id'],
  ['Name', 'string'],
  ['CreatedById', 'reference', 'User'],
  ['CreatedDate', 'datetime'],
  ['LastModifiedById', 'reference', 'User'],
  ['LastModifiedDate', 'datetime'],
  ['AccountId', 'reference', 'Account'],
];

/**
 * Contacts described as a real org describes them, records that may be read
 * and deleted among them, for a sweep of `org` to look at them.
 *
 * @param texts - Fields of text beside those: what a call sent, read back.
 */
export function describeContacts(org: MemoryRemovalOrg, texts: readonly string[] = []): void {
  const written = texts.map((name): readonly [string, string, string?] => [name, 'string']);
  org.changeSchema(
    'Contact',
    [...CONTACT_FIELDS, ...written].map(([name, type, to]) => ({
      name,
      label: name,
      type,
      ...(name === 'Name' ? { nameField: true } : {}),
      ...(to ? { referenceTo: [to] } : {}),
    })),
  );
  const described = org.describe.bind(org);
  vi.spyOn(org, 'describe').mockImplementation(async (name: string) => ({
    ...((await described(name)) as object),
    queryable: true,
    deletable: true,
  }));
}
