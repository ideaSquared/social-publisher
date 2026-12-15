import { describe, expect, it } from 'vitest';
import { EMPTY_DETAILS, detailsFromPost, detailsToRequest } from './postDetails.js';
import { postDto } from './test/mockApi.js';

describe('post details in the composer', () => {
  it('starts empty for a new post', () => {
    expect(detailsFromPost(undefined)).toEqual(EMPTY_DETAILS);
  });

  it('reads a saved post, with a week plan, a fixed date and a held state', () => {
    const weekly = detailsFromPost(
      postDto({
        campaignId: 'c1',
        postCode: 'ISQ-V00',
        pillar: 'Proof',
        format: 'video',
        checkNotes: 'Check it',
        link: 'https://example.com',
        plannedWeek: 3,
        plannedWeekday: 2,
        approvalState: 'rejected',
      }),
    );
    expect(weekly).toEqual({
      campaignId: 'c1',
      postCode: 'ISQ-V00',
      pillar: 'Proof',
      format: 'video',
      checkNotes: 'Check it',
      link: 'https://example.com',
      plan: 'week',
      week: '3',
      weekday: '2',
      date: '',
      hold: true,
      trend: false,
      trendSound: '',
      trendUseBy: '',
    });
    const dated = detailsFromPost(postDto({ plannedDate: '2099-12-25' }));
    expect(dated).toMatchObject({ plan: 'date', date: '2099-12-25', hold: false });
  });

  it('sends nothing when nothing changed, so an approval or rejection is kept', () => {
    const initial = detailsFromPost(postDto({ approvalState: 'rejected', postCode: 'A-1' }));
    expect(detailsToRequest(initial, initial)).toEqual({});
  });

  it('sends only what changed, with empty fields as null', () => {
    const initial = detailsFromPost(
      postDto({ postCode: 'A-1', campaignId: 'c1', link: 'https://a.example' }),
    );
    expect(
      detailsToRequest({ ...initial, postCode: '  ', campaignId: '', pillar: ' Proof ' }, initial),
    ).toEqual({ postCode: null, campaignId: null, pillar: 'Proof' });
  });

  it('sends the whole plan when any part of it changes, and the approval box when ticked', () => {
    expect(
      detailsToRequest(
        { ...EMPTY_DETAILS, plan: 'week', week: '4', weekday: '5', hold: true },
        EMPTY_DETAILS,
      ),
    ).toEqual({
      plannedWeek: 4,
      plannedWeekday: 5,
      plannedDate: null,
      holdForApproval: true,
    });
    expect(
      detailsToRequest({ ...EMPTY_DETAILS, plan: 'date', date: '2099-12-25' }, EMPTY_DETAILS),
    ).toEqual({ plannedWeek: null, plannedWeekday: null, plannedDate: '2099-12-25' });
  });
});
