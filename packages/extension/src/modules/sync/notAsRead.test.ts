import { describe, expect, it } from 'vitest';
import { toldByTheRunFile } from './notAsRead.js';

describe('toldByTheRunFile — what a run’s file says of the fields it wrote otherwise than it read them', () => {
  it('names the fields it anonymized with the short texts it read, said apart, those it left out and those it left as read', () => {
    expect(
      toldByTheRunFile({
        notAsRead: {
          Contact: { anonymized: ['Email', 'LastName'], shortTexts: ['Title', 'LastName'] },
          Lead: { shortTexts: ['Title'] },
          Account: { without: ['Industry'] },
          Opportunity: { shortTexts: ['NextStep'], asRead: ['Name'] },
        },
      }),
    ).toEqual({
      anonymized: {
        Contact: ['Email', 'LastName', 'Title'],
        Lead: ['Title'],
        Opportunity: ['NextStep'],
      },
      shortTexts: { Contact: ['Title'], Lead: ['Title'], Opportunity: ['NextStep'] },
      writtenWithout: { Account: { Industry: 'some' } },
      leftAsRead: { Opportunity: ['Name'] },
    });
  });

  it('says nothing of a run whose file names none: it wrote every field as it read it', () => {
    expect(toldByTheRunFile({ notAsRead: {} })).toEqual({});
  });

  it('says that it is not known of a file kept before files named them', () => {
    expect(toldByTheRunFile({})).toEqual({ anonymizationUnknown: true });
    expect(toldByTheRunFile({}, true)).toEqual({ anonymizationUnknown: true });
  });

  it('knows it of such a file when the configuration says that it anonymizes nothing', () => {
    expect(toldByTheRunFile({}, false)).toEqual({});
  });
});
