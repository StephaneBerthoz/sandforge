import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { FrozenCoverageNotes } from './FrozenCoverageNotes';

describe('FrozenCoverageNotes', () => {
  it('names the names of people the source hides, which a text of the dataset may still say', () => {
    render(<FrozenCoverageNotes hiddenNames={['Contact.FirstName']} testId="coverage" />);
    expect(screen.getByTestId('coverage').textContent).toMatch(
      /hidden from the user the source was read as: Contact\.FirstName\. .*may still say them/,
    );
  });

  it('counts the people and the companies its records point at whose name the source did not give', () => {
    render(
      <FrozenCoverageNotes
        peopleNotRead={[{ object: 'Contact', people: 1200 }, { object: 'CaseContactRole' }]}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage').textContent).toMatch(
      /whose name the source did not give: Contact \(1,200\), CaseContactRole\. .*may still say them/,
    );
  });

  it('says that its records point at more people than an extraction reads the names of', () => {
    render(
      <FrozenCoverageNotes
        peopleNotRead={[{ object: 'Contact', past: 200_000 }]}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage').textContent).toBe(
      'Its records point at more people than the 200,000 an extraction reads the names of: Contact. A text of the dataset may still say the others. Extract fewer of the records they are tied to at a time to have them looked for in the texts.',
    );
  });

  it('names the texts cut to the length of their field, with how many of each', () => {
    render(
      <FrozenCoverageNotes
        textsCut={[{ field: 'Case.Subject', values: 1200 }]}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage-cut').textContent).toBe(
      'Cut to the length of their field, their end left out, with how many texts of each: Case.Subject (1,200). A made-up address or number can be longer than the one it replaces, and an org refuses a text longer than its field.',
    );
  });

  it('says nothing about a dataset that holds everything it reached', () => {
    const { container } = render(
      <FrozenCoverageNotes
        graph={{ objects: 12, truncated: false, maxNodes: 50 }}
        testId="coverage"
      />,
    );
    expect(container.textContent).toBe('');
  });

  it('warns that a graph cut at its cap may have left objects out', () => {
    render(
      <FrozenCoverageNotes
        graph={{ objects: 200, truncated: true, maxNodes: 200 }}
        testId="coverage"
      />,
    );
    const text = screen.getByTestId('coverage').textContent ?? '';
    expect(text).toContain('200 objects (cap 200)');
    expect(text).toContain('maxNodes');
  });

  it('says the cap was raised when the graph holds more objects than it', () => {
    // Discovery raises its cap, up to twice it, for the parents a record
    // cannot be written without: "400 objects (cap 200)" read as a cap that
    // did not hold.
    render(
      <FrozenCoverageNotes
        graph={{ objects: 400, truncated: true, maxNodes: 200 }}
        testId="coverage"
      />,
    );
    const text = screen.getByTestId('coverage').textContent ?? '';
    expect(text).toContain(
      'Discovery stopped at 400 objects at a cap of 200 (raised for the parents their records cannot be written without)',
    );
    expect(text).not.toContain('(cap 200)');
    expect(text).toContain('maxNodes');
  });

  it('names the objects examined when they are the limit discovery met, not the cap it was under', () => {
    render(
      <FrozenCoverageNotes
        graph={{ objects: 26, truncated: true, maxNodes: 50, examined: 200 }}
        testId="coverage"
      />,
    );
    const text = screen.getByTestId('coverage').textContent ?? '';
    expect(text).toContain(
      'had examined 200 objects, empty ones included, the most it examines at a cap of 50; it kept 26',
    );
    expect(text).toContain('Raise maxNodes');
    expect(text).not.toContain('stopped at 26 objects');
  });

  it.each(Object.entries({ en, fr, de, es, 'pt-BR': ptBR, ja }))(
    '%s gives the three numbers of a graph cut at the objects examined',
    (_locale, catalogue) => {
      const { truncatedExamined } = catalogue.frozen.coverage;
      for (const number of ['{{examined}}', '{{maxNodes}}', '{{objects}}']) {
        expect(truncatedExamined).toContain(number);
      }
    },
  );

  it.each(Object.entries({ en, fr, de, es, 'pt-BR': ptBR, ja }))(
    '%s says the raised cap in a note of its own, with both numbers',
    (_locale, catalogue) => {
      const { truncated, truncatedRaised } = catalogue.frozen.coverage;
      expect(truncatedRaised).toContain('{{objects}}');
      expect(truncatedRaised).toContain('{{maxNodes}}');
      expect(truncatedRaised).not.toBe(truncated);
    },
  );

  it('counts the root records selected that the dataset goes without', () => {
    render(<FrozenCoverageNotes rootsNotRead={{ missing: 2, of: 12 }} testId="coverage" />);
    expect(screen.getByTestId('coverage').textContent).toContain(
      '2 of the 12 root records selected could not be read',
    );
  });

  it('names what was read unbounded and what was left out for its files', () => {
    render(
      <FrozenCoverageNotes
        unboundedObjects={['DashboardComponent']}
        filesLeftOut={['QuoteDocument', 'ContentVersion']}
        testId="coverage"
      />,
    );
    const text = screen.getByTestId('coverage').textContent ?? '';
    expect(text).toContain('DashboardComponent');
    expect(text).toContain('QuoteDocument, ContentVersion');
  });

  it('names what was left out because the platform writes it, or what it depends on, itself', () => {
    render(
      <FrozenCoverageNotes
        leftToThePlatform={[
          { objectApiName: 'FeedItem', count: 2, note: '2 tracked changes left out' },
          { objectApiName: 'FeedComment', count: 1, note: '1 left out' },
        ]}
        testId="coverage"
      />,
    );
    const text = screen.getByTestId('coverage').textContent ?? '';
    expect(text).toContain('the platform writes these records');
    expect(text).toContain('FeedItem (2), FeedComment (1)');
  });

  it('says apart the copies and the series of a calendar, which the platform would not write by itself', () => {
    render(
      <FrozenCoverageNotes
        leftToThePlatform={[
          { objectApiName: 'FeedItem', count: 2, note: '2 tracked changes left out' },
          { objectApiName: 'Event', count: 3, note: "3 copies in invitees' calendars left out" },
          { objectApiName: 'Task', count: 1, note: '1 series left out' },
        ]}
        testId="coverage"
      />,
    );

    const lines = [...screen.getByTestId('coverage').querySelectorAll('li')].map(
      (line) => line.textContent,
    );
    expect(lines).toEqual([
      'Left out — the platform writes these records, or what they depend on, itself: FeedItem (2)',
      'Left out — copies of events in invitees’ calendars, as a dataset invites no user in the target, and series, whose occurrences are kept one by one: Event (3), Task (1)',
    ]);
  });

  it('says apart the relations of emails tied to nobody, and what they miss', () => {
    // Counted with the platform's own alone, an email that shows on none of
    // its contacts read as one nobody had tied.
    render(
      <FrozenCoverageNotes
        leftToThePlatform={[
          { objectApiName: 'EmailMessageRelation', count: 4, note: '4 left out' },
          {
            objectApiName: 'EmailMessageRelation',
            count: 2,
            note: '2 tied to nobody',
            untied: 'dataset',
          },
        ]}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage-email-relations-untied').textContent).toBe(
      'Of them, email relations tied to nobody, their contact, lead or user not being in the dataset: 2',
    );
  });

  it('names the records that need an object excludedObjects leaves out, and the object each needs', () => {
    render(
      <FrozenCoverageNotes
        exclusionCosts={[
          {
            objectApiName: 'OpportunityLineItem',
            excludedObject: 'PricebookEntry',
            count: 3,
            note: '3 lines',
          },
          { objectApiName: 'Order', excludedObject: 'PricebookEntry', count: 2, note: '2 orders' },
        ]}
        testId="coverage"
      />,
    );
    const text = screen.getByTestId('coverage').textContent ?? '';
    expect(text).toContain('Cannot be loaded as they are');
    expect(text).toContain('OpportunityLineItem (3) → PricebookEntry, Order (2) → PricebookEntry');
  });

  it('counts the rows of the drafts it left, of an object it holds, and says how to take them', () => {
    render(
      <FrozenCoverageNotes
        rowsOfDrafts={[{ objectApiName: 'OrderItem', parent: 'Order', count: 2 }]}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage').textContent).toBe(
      'Left out — records under one in Draft, which discovery stopped before: OrderItem (2) → ' +
        'Order. This dataset holds only those a record past Draft needs for its status. To take ' +
        'them all, raise maxNodes in the advanced configuration, then extract again.',
    );
  });

  it('counts the tasks and events the source archived, and says how to take those left out', () => {
    const { rerender, container } = render(
      <FrozenCoverageNotes
        archivedActivities={[
          { objectApiName: 'Event', count: null, taken: false },
          { objectApiName: 'Task', count: 12, taken: false },
        ]}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage').textContent).toBe(
      'Left out — tasks and events the source archived: Event (not counted by the source), ' +
        'Task (12). To take them, set archivedActivities to true in the advanced configuration, ' +
        'then extract again.',
    );
    rerender(
      <FrozenCoverageNotes
        archivedActivities={[{ objectApiName: 'Task', count: 12, taken: true }]}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage').textContent).toBe(
      'Taken with the others — tasks and events the source archived: Task (12)',
    );
    // None archived: nothing to say.
    rerender(
      <FrozenCoverageNotes
        archivedActivities={[{ objectApiName: 'Task', count: 0, taken: false }]}
        testId="coverage"
      />,
    );
    expect(container.textContent).toBe('');
  });

  it('names the required fields the rules leave empty, as the dataset is frozen', () => {
    render(
      <FrozenCoverageNotes
        requiredLeftEmpty={['BusinessHours.Name', 'OperatingHours.Name']}
        testId="coverage"
      />,
    );
    const text = screen.getByTestId('coverage').textContent ?? '';
    expect(text).toContain('left empty by the rules');
    expect(text).toContain('BusinessHours.Name, OperatingHours.Name');
    // And how to give each one, before a load asks: a dry run of the load
    // after it was the first to name requiredFieldDefaults.
    expect(text).toContain(
      'To choose, give each a rule that pseudonymizes it rather than clearing it and extract ' +
        'again, or declare its value in requiredFieldDefaults of the configuration.',
    );
    // A picklist is asked for by no load: said before the load gives it one.
    expect(text).toContain(
      "a load gives a picklist the value declared for it, else the first of the target's list",
    );
  });
  it('names the fields it emptied values of, and the rule that keeps them', () => {
    const { container, rerender } = render(
      <FrozenCoverageNotes
        valuesNotKept={[
          { field: 'Account.Level__c', values: 4 },
          { field: 'Case.Origin', values: 1 },
        ]}
        testId="coverage"
      />,
    );
    const text = screen.getByTestId('coverage').textContent ?? '';
    expect(text).toContain('Account.Level__c (4), Case.Origin (1)');
    expect(text).toContain('give it an approved keep rule in the rules file, then extract again');

    // An extraction says it even of none, and there is nothing to read then.
    rerender(<FrozenCoverageNotes valuesNotKept={[]} testId="coverage" />);
    expect(container.textContent).toBe('');
  });

  it('names the fields it emptied for want of a rule, as the manifest orders them, and counts those past twelve', () => {
    const { rerender } = render(
      <FrozenCoverageNotes
        clearedWithoutARule={[
          { field: 'EmailMessage.ValidatedFromAddress', values: 5 },
          { field: 'Case.Reason', values: 3 },
        ]}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage-cleared').textContent).toBe(
      'Emptied — fields the rules file has no rule for, with how many values each: ' +
        'EmailMessage.ValidatedFromAddress (5), Case.Reason (3). To have one in the dataset, ' +
        'give it a rule that pseudonymizes it, then extract again.',
    );

    rerender(
      <FrozenCoverageNotes
        clearedWithoutARule={Array.from({ length: 14 }, (_, at) => ({
          field: `Case.F${at}__c`,
          values: 1,
        }))}
        testId="coverage"
      />,
    );
    expect(screen.getByTestId('coverage-cleared').textContent).toContain(
      'Case.F11__c (1) and 2 other fields, which the manifest names',
    );
  });
});
