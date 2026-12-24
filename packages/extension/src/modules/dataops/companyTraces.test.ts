import { describe, expect, it } from 'vitest';

import { companyTraceOf } from './companyTraces.js';

const list = (names: string): string[] => names.trim().split(/\s+/);

/** Of these fields of a type, those read as the page of a company or of a person. */
const pages = (names: string, type: string): string[] =>
  list(names).filter((name) => companyTraceOf(name, type) === 'website');

describe('companyTraceOf', () => {
  it('reads the platform’s own: the name D&B gives a company, its number there, its symbol on a market', () => {
    expect(companyTraceOf('Tradestyle', 'string')).toBe('company_name');
    for (const name of ['TickerSymbol', 'DunsNumber', 'CompanyDunsNumber']) {
      expect(companyTraceOf(name, 'string'), name).toBe('company_identifier');
    }
    // What says a trade or a size, or is the org's own number.
    for (const name of ['Sic', 'SicDesc', 'NaicsCode', 'AccountNumber', 'Site', 'YearStarted']) {
      expect(companyTraceOf(name, 'string'), name).toBeUndefined();
    }
  });

  it('reads a link to a website or to a profile, by the words of its name', () => {
    const names = `
      Website Company_Website__c Web_Site__c Site_Web__c SiteWeb__c Homepage__c Home_Page_URL__c
      Company_URL__c Site_URL__c Webseite__c Sitio_Web__c Personal_Website__c LinkedIn__c
      LinkedIn_Profile__c Linkedin_URL__c LinkedInUrl__c Contact_LinkedIn__c Twitter_URL__c
      Facebook_Page__c Xing_Profil__c Instagram__c YouTube_Channel__c GitHub__c Profile_URL__c
      ProfilePictureUrl`;
    expect(pages(names, 'url')).toEqual(list(names));
  });

  it('leaves a link to a document, a ticket, a campaign or a product, and one that does not say what it opens', () => {
    expect(
      pages(
        `
        Document_Url__c Ticket_Url__c Jira_Link__c LinkUrl ContentUrl DisplayUrl
        Facebook_Campaign_Url__c Landing_Page_Url__c Survey_Link__c Contract_Link__c Folder_URL__c
        Url__c Link__c Tracking_Url__c Product_Website__c Website_Ticket_Url__c Google_Maps_Url__c
        Company_Logo_Url__c Event_Site_Url__c Zoom_Link__c Profile_Report_Url__c Image_URL__c
        User_Profile_Link__c Opposite_Url__c Composite_Link__c`,
        'url',
      ),
    ).toEqual([]);
  });

  it('leaves a link of the work itself: code, a shared folder, a plan or a photo of a site, a video', () => {
    const links = `
      GitHub_PR_URL__c GitHub_Pull_Request__c GitHub_Repository_URL__c GitHub_Repo__c
      Github_Branch_Link__c GitHub_Commit__c GitHub_Release_URL__c GitLab_Profile__c
      SharePoint_Site_URL__c Sharepoint_Site__c OneDrive_Site__c Confluence_Site_URL__c
      Intranet_Site__c Site_Plan_Link__c Site_Photo_URL__c Site_Photos__c Site_Inspection_Link__c
      Test_Site_URL__c Site_Visit_Link__c Risk_Profile_URL__c Credit_Profile__c Load_Profile_Link__c
      Vimeo_URL__c Vimeo_Embed_URL__c YouTube_Embed_URL__c YouTube_Playlist__c Datasheet_Web_Page__c`;
    expect(pages(links, 'url')).toEqual([]);
  });

  it('reads the page of a person or a company whose name has one of those words beside', () => {
    const names = `
      GitHub__c GitHub_Profile_URL__c GitHub_Link__c Vimeo_Channel__c Vimeo_Profile__c YouTube_URL__c
      Branch_Website__c Profile_Photo_URL__c Profile_Image_URL__c LinkedIn_Photo_URL__c
      Site_URL__c Web_Page__c Company_Profile_URL__c`;
    expect(pages(names, 'url')).toEqual(list(names));
  });

  it('reads no text that holds the page someone came from: "/pricing"', () => {
    expect(pages('Web_Page__c Website_Page__c Webpage__c Vimeo__c Vimeo_Id__c', 'string')).toEqual(
      [],
    );
    const names = 'Home_Page__c Homepage__c Facebook_Page__c Website__c Web_Site__c GitHub__c';
    expect(pages(names, 'string')).toEqual(list(names));
  });

  it('reads a page kept as a text where its name says that alone', () => {
    const names = `
      Website__c Company_Website__c LinkedIn__c LinkedIn_URL__c LinkedIn_Profile__c
      Twitter_Handle__c Facebook_Page__c`;
    expect(pages(names, 'string')).toEqual(list(names));
    expect(
      pages(
        `
        Site__c Profile__c Profile_Id__c Website_Id__c Website_Status__c Website_Source__c
        Website_Name__c LinkedIn_Campaign__c LinkedIn_Status__c Facebook_Lead_Id__c
        Twitter_Followers__c Homepage_Layout__c Site_Code__c Company_Link__c Web_Page_Title__c`,
        'string',
      ),
    ).toEqual([]);
  });

  it('reads no flag, choice or number', () => {
    for (const type of ['boolean', 'picklist', 'double', 'reference', 'textarea']) {
      expect(pages('Website__c LinkedIn__c Company_URL__c', type), type).toEqual([]);
    }
  });
});
