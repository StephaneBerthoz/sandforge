import { describe, expect, it } from 'vitest';

import { feedsNotFollowedSaid, namesElsewhereOf, namesElsewhereSaid } from './namesElsewhere.js';

const work = (objectName: string, fields: string[], masked = 1, person: string[] = []) => ({
  objectName,
  objectRules: fields.map((fieldPattern) => ({ fieldPattern })),
  personRules: person.map((fieldPattern) => ({ fieldPattern })),
  tally: { masked },
});

/** The describes of an org that follows every object but `notFollowed`. */
const orgBut =
  (...notFollowed: string[]) =>
  async (name: string): Promise<unknown> => ({ name, feedEnabled: !notFollowed.includes(name) });

describe('namesElsewhereOf', () => {
  it('names the objects whose names the run masked, a person account’s among them', async () => {
    expect(
      await namesElsewhereOf(
        [
          work('Contact', ['Contact.Email', 'Contact.LastName']),
          work('Account', ['Account.Phone'], 3, ['Contact.FirstName']),
          work('Visit__c', ['*']),
          work('Case', ['Case.SuppliedName', 'Case.Subject']),
          work('Lead', ['Lead.Name'], 0),
        ],
        orgBut(),
      ),
    ).toEqual({ namesElsewhere: ['Contact', 'Account', 'Visit__c'] });
  });

  it('names the objects it masked whose feed the org does not follow now, and how to read their posts', async () => {
    const masked = [
      work('Contact', ['Contact.Email']),
      work('Case', ['Case.SuppliedEmail']),
      work('Lead', ['Lead.Email'], 0),
      work('Visit__c', ['Visit__c.Mail__c']),
    ];
    const said = await namesElsewhereOf(masked, orgBut('Case', 'Lead', 'Visit__c'));
    expect(said).toEqual({ feedsNotFollowed: ['Case', 'Visit__c'] });
    expect(namesElsewhereSaid(said)).toBe(feedsNotFollowedSaid(['Case', 'Visit__c']));
    expect(feedsNotFollowedSaid(['Case', 'Visit__c'])).toMatch(
      /^Not read: the feed of Case and Visit__c, which the org does not follow now\. Posts made while it did, if any, still say the values from before\. .*turn on feed tracking.*verify the masking/,
    );
    // One the org would not describe is not said: nothing tells whether it is followed.
    const refused = async (): Promise<unknown> => Promise.reject(new Error('INVALID_TYPE'));
    expect(await namesElsewhereOf(masked, refused)).toEqual({});
  });

  it('says nothing of a run that masked no name', async () => {
    expect(await namesElsewhereOf([work('Contact', ['Contact.Email'])], orgBut())).toEqual({});
    expect(namesElsewhereSaid({})).toBe('');
    expect(namesElsewhereSaid({ namesElsewhere: [] })).toBe('');
  });

  it('says where they are, and that a verification does not read them', () => {
    expect(namesElsewhereSaid({ namesElsewhere: ['Contact', 'Lead'] })).toMatch(
      /^Not read: records that point at a masked Contact or Lead keep the names from before.*does not read them either/,
    );
  });

  it('names the activities it masked, whose own history neither a run nor a verification reads', async () => {
    const said = await namesElsewhereOf(
      [
        work('Task', ['Task.Subject']),
        work('Event', ['Event.Subject'], 0),
        work('Contact', ['Contact.LastName']),
      ],
      orgBut(),
    );
    expect(said).toEqual({ namesElsewhere: ['Contact'], activitiesElsewhere: ['Task'] });
    expect(namesElsewhereSaid({ activitiesElsewhere: ['Task'] })).toMatch(
      /^Not read: the history of activities \(ActivityFieldHistory\), .*the fields it tracks of Task keep there their values from before/,
    );
    expect(namesElsewhereSaid(said)).toMatch(
      /^Not read: records that point.* Not read: the history/,
    );
  });
});
