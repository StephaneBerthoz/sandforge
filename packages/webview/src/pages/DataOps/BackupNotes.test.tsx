import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { BackupNotes } from './BackupNotes';

describe('BackupNotes', () => {
  it('says how many of the tasks a backup holds the org has archived, and nothing of the other objects', () => {
    const { container } = render(
      <BackupNotes
        id="op-1"
        objects={[{ objectApiName: 'Contact' }, { objectApiName: 'Task', archived: 1_200 }]}
      />,
    );

    expect(screen.getByTestId('backup-archived-op-1-Task').textContent).toBe(
      'Task: archived records held too: 1,200.',
    );
    expect(container.querySelectorAll('p')).toHaveLength(1);
  });

  it("tells a file's content left out from the encrypted fields", () => {
    const { container } = render(
      <BackupNotes
        id="op-1"
        objects={[
          { objectApiName: 'Attachment', notKept: ['Body'], fileContents: ['Body'] },
          { objectApiName: 'Contact', notKept: ['SSN__c'] },
        ]}
      />,
    );

    expect(screen.getByTestId('backup-files-not-kept-op-1-Attachment').textContent).toMatch(
      /^Attachment: Body not kept — the content of its files/,
    );
    expect(screen.getByTestId('backup-not-kept-op-1-Contact').textContent).toMatch(
      /^Contact: SSN__c not kept — encrypted fields/,
    );
    expect(container.querySelectorAll('p')).toHaveLength(2);
  });

  it('gives the org’s words when it would not say whether the user views the encrypted fields', () => {
    render(
      <BackupNotes
        id="op-1"
        objects={[{ objectApiName: 'Contact', notKept: ['SSN__c'], encryptedUnread: 'ECONNRESET' }]}
      />,
    );

    expect(screen.getByTestId('backup-not-kept-op-1-Contact').textContent).toBe(
      'Contact: SSN__c not kept — encrypted fields, and whether the user SandForge connects as ' +
        'has View Encrypted Data could not be read (ECONNRESET). A restore leaves them as the ' +
        'org holds them. Back up again once the org answers to keep them.',
    );
  });

  it('leaves out of those words the statement they quote', () => {
    render(
      <BackupNotes
        id="op-1"
        objects={[
          {
            ...{ objectApiName: 'Contact', notKept: ['SSN__c'] },
            encryptedUnread:
              "INVALID_FIELD: \nSELECT PermissionsViewEncryptedData FROM UserPermissionAccess\n       ^\nERROR at Row:1:Column:8\nNo such column 'PermissionsViewEncryptedData'.",
          },
        ]}
      />,
    );

    expect(screen.getByTestId('backup-not-kept-op-1-Contact').textContent).toContain(
      "could not be read (INVALID_FIELD: No such column 'PermissionsViewEncryptedData'.). A restore",
    );
  });

  it('names the fields it keeps and a restore leaves as the org holds them', () => {
    const { container } = render(
      <BackupNotes id="op-1" objects={[{ objectApiName: 'Case', notWritable: ['ClosedDate'] }]} />,
    );

    expect(screen.getByTestId('backup-not-writable-op-1-Case').textContent).toMatch(
      /^Case: ClosedDate kept, and a restore leaves them as the org holds them/,
    );
    expect(container.querySelectorAll('p')).toHaveLength(1);
  });
});
