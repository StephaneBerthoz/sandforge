import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SubjectTextLeft, SubjectTexts } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { SubjectTextsNotice, SubjectTextsResult, withTheirTexts } from './SubjectTexts';

/** What the page says of the texts that name the person of an erasure. */

const text = (fieldLabel: string, records = 1) => ({
  objectApiName: 'Task',
  objectLabel: 'Task',
  fieldApiName: fieldLabel,
  fieldLabel,
  records,
});

const texts = (more: Partial<SubjectTexts> = {}): SubjectTexts => ({
  asked: true,
  replaced: [],
  left: [],
  unread: [],
  writes: [],
  ...more,
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

describe('SubjectTextsNotice', () => {
  it('parts the texts it lists as French does, a space before the semicolon', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(
      <SubjectTextsNotice
        mode="delete"
        texts={texts({
          replaced: [text('Subject', 2), text('Description')],
          unread: [
            { objectApiName: 'Task', objectLabel: 'Task', why: 'refused' },
            { objectApiName: 'Event', objectLabel: 'Event', why: 'refused' },
          ],
        })}
        testId="texts"
      />,
    );
    expect(screen.getByTestId('texts-replaced').textContent).toContain(
      'Task, Subject (2 enregistrements)\u202f; Task, Description (1 enregistrement)',
    );
    expect(screen.getByTestId('texts-unread').textContent).toContain('Task\u202f; Event');
  });

  it('says nothing when no text names the person', () => {
    const { container } = render(
      <SubjectTextsNotice mode="delete" texts={undefined} testId="texts" />,
    );
    expect(container.textContent).toBe('');
  });

  it('says each text it leaves under why, with what to do about it', () => {
    const said: Record<SubjectTextLeft, string> = {
      readOnly: 'you may not edit them',
      sentEmail: 'no one change an email sent or received',
      key: 'records are found by these values',
      anotherPerson: 'these fields say who another record is',
      refused: 'the org refused the new text',
      notReached: 'Not reached before the erasure stopped',
      unsure: "one of the person's names and may mean something else",
      mayBeTheirs: 'an address or a number that none of the erased records holds',
    };
    const left = (Object.keys(said) as SubjectTextLeft[]).map((why) => ({ ...text(why), why }));
    render(<SubjectTextsNotice mode="anonymize" texts={texts({ left })} testId="texts" />);
    for (const [why, words] of Object.entries(said)) {
      const line = screen.getByTestId(`texts-left-${why}`).textContent;
      expect(line).toContain(words);
      expect(line).toContain(`Task, ${why} (1 record)`);
    }
  });

  it('offers to replace them only where a delete leaves some it can', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <SubjectTextsNotice
        mode="delete"
        texts={texts({ asked: false, replaced: [text('Subject', 2)] })}
        onReplacesChange={onChange}
        testId="texts"
      />,
    );
    fireEvent.click(screen.getByTestId('texts-replace'));
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(
      <SubjectTextsNotice
        mode="delete"
        texts={texts({ asked: false, left: [{ ...text('TextBody'), why: 'sentEmail' }] })}
        onReplacesChange={onChange}
        testId="texts"
      />,
    );
    expect(screen.queryByTestId('texts-replace')).toBeNull();
  });
});

describe('SubjectTextsResult', () => {
  it('says the texts a delete was not asked to replace still name the person', () => {
    render(
      <SubjectTextsResult
        texts={texts({ asked: false, replaced: [text('Subject', 2)] })}
        testId="texts"
      />,
    );
    expect(screen.getByTestId('texts-replaced').textContent).toBe(
      'The texts of these records, which stay in the org, still say who the person is: Task, Subject (2 records).',
    );
    expect(screen.queryByTestId('texts-wrote')).toBeNull();
    expect(screen.queryByTestId('texts-cut')).toBeNull();
  });

  it('names the texts cut to the length of their field, their end left out', () => {
    const replaced = [text('Subject', 2), text('Description')];
    render(
      <SubjectTextsResult texts={texts({ replaced, cut: [text('Subject', 2)] })} testId="texts" />,
    );
    expect(screen.getByTestId('texts-cut').textContent).toBe(
      'Cut to the length of their field, their end left out, as the org refuses a longer text: Task, Subject (2 records).',
    );
  });
});

describe('withTheirTexts', () => {
  it('adds the records whose texts are written over once asked', () => {
    const written = [{ objectApiName: 'Contact', records: 1 }];
    const some = texts({ writes: [{ objectApiName: 'Task', records: 2 }] });
    expect(withTheirTexts(written, some, false)).toEqual(written);
    expect(withTheirTexts(written, undefined, true)).toEqual(written);
    expect(withTheirTexts(written, some, true)).toEqual([
      ...written,
      { objectApiName: 'Task', records: 2, writesOver: true },
    ]);
  });
});
