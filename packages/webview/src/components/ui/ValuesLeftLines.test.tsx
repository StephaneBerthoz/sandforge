import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { ValuesLeftLines } from './ValuesLeftLines';

const HISTORY = { objectApiName: 'Contact', historyObject: 'ContactHistory' };
const FEED = { objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true as const };

describe('ValuesLeftLines', () => {
  it('says nothing of a run that left none', () => {
    const { container, rerender } = render(<ValuesLeftLines left={undefined} testId="left" />);
    expect(container.textContent).toBe('');
    rerender(<ValuesLeftLines left={[]} testId="left" />);
    expect(container.textContent).toBe('');
  });

  it('counts the lines and the posts, those people commented on apart, and names the masking that deletes them', () => {
    render(
      <ValuesLeftLines
        left={[
          { ...HISTORY, left: 2000, atLeast: true },
          { ...FEED, left: 1, commented: 1 },
        ]}
        testId="left"
      />,
    );
    const said = screen.getByTestId('left').textContent ?? '';
    expect(said).toMatch(/Contact: at least 2.?000 lines of field history \(ContactHistory\)/);
    expect(said).toContain('Contact: 1 post of the feed (ContactFeed)');
    expect(said).toContain('People commented on 1 of them.');
    expect(said).toContain('mask Contact there in DataOps');
  });

  it('says what was not read by its code, and no masking for what is not known', () => {
    render(
      <ValuesLeftLines
        left={[
          { ...HISTORY, unread: 'INSUFFICIENT_ACCESS' },
          { ...FEED, unread: 'INSUFFICIENT_ACCESS' },
        ]}
        testId="left"
      />,
    );
    const said = screen.getByTestId('left').textContent ?? '';
    expect(said).toContain('field history of the records written over');
    expect(said).toContain('feed of the records written over');
    expect(said.match(/INSUFFICIENT_ACCESS/g)).toHaveLength(2);
    expect(said).not.toContain('mask Contact there');
  });

  it('names the masking as the notice of the same choice does, in each language', () => {
    for (const words of [en, de, es, fr, ja, ptBR]) {
      const template = /DataOps.*?(\p{L}[^.。「]*\((?:automat|automá|automáti|自動)[^)]*\))/u.exec(
        words.anonymizationMode.copiedAsHeld.sync,
      )?.[1];
      const name = template?.replace(/^(?:with|avec|mit|con|com)\s+„?/, '');
      expect(name).toBeDefined();
      expect(words.anonymizationMode.valuesLeft.wayOut).toContain(name);
    }
  });
});
