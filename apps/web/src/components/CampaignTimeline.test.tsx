import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { campaignDetailDto, postDto, variantDto } from '../test/mockApi.js';
import { CampaignTimeline } from './CampaignTimeline.js';

// 1 March 2099 is a Sunday, so the period 1 to 21 March spans four Monday-to-Sunday weeks.
const post = (id: string, title: string, variants: Parameters<typeof variantDto>[0][]) =>
  postDto({ id, title, variants: variants.map((v, i) => variantDto({ id: `${id}-${i}`, ...v })) });

function renderTimeline(posts: ReturnType<typeof post>[], today = '2099-03-10') {
  render(
    <MemoryRouter>
      <CampaignTimeline
        campaign={campaignDetailDto({ startDate: '2099-03-01', endDate: '2099-03-21', posts })}
        workspaceId="w1"
        timeZone="Europe/London"
        today={today}
      />
    </MemoryRouter>,
  );
}

describe('the campaign timeline', () => {
  it('is a table with a caption, day-name headers and a row for each week', () => {
    renderTimeline([]);
    const table = screen.getByRole('table', { name: 'Posts by day, in Europe/London time' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual([
      'Week',
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ]);
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((header) => header.textContent),
    ).toEqual(['Week of 23 February', 'Week of 2 March', 'Week of 9 March', 'Week of 16 March']);
  });

  it('puts the table in a labelled, focusable scroll region', () => {
    renderTimeline([]);
    const region = screen.getByRole('region', { name: 'Timeline of posts by week' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(within(region).getByRole('table')).toBeInTheDocument();
  });

  it('lists each post on its day with its time, as a link to the post', () => {
    renderTimeline([
      post('p1', 'Teaser', [{ status: 'scheduled', scheduledAt: '2099-03-03T12:30:00.000Z' }]),
      post('p2', 'Launch', [{ status: 'draft', plannedAt: '2099-03-03T09:00:00.000Z' }]),
    ]);
    const cell = screen.getByRole('cell', { name: /^3 Mar/ });
    const links = within(cell).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['09:00 Launch', '12:30 Teaser']);
    expect(links[0]).toHaveAttribute('href', '/workspaces/w1/posts/p2');
  });

  it('uses the earliest of the published, scheduled or planned time of each post', () => {
    renderTimeline([
      post('p1', 'Two accounts', [
        { status: 'scheduled', scheduledAt: '2099-03-05T15:00:00.000Z' },
        {
          status: 'published',
          publishedAt: '2099-03-04T08:00:00.000Z',
          scheduledAt: '2099-03-08T08:00:00.000Z',
        },
      ]),
    ]);
    expect(
      within(screen.getByRole('cell', { name: /^4 Mar/ })).getByRole('link'),
    ).toHaveTextContent('08:00 Two accounts');
    expect(within(screen.getByRole('cell', { name: /^5 Mar/ })).queryByRole('link')).toBeNull();
  });

  it('shows the time in the workspace time zone', () => {
    renderTimeline([
      post('p1', 'Summer', [{ status: 'scheduled', scheduledAt: '2099-03-03T23:30:00.000Z' }]),
    ]);
    expect(screen.getByRole('link', { name: '23:30 Summer' })).toBeInTheDocument();
  });

  it('marks today, and days outside the period, in words', () => {
    renderTimeline([]);
    const today = screen.getByRole('cell', { name: /^10 Mar/ });
    expect(today).toHaveTextContent('Today');
    expect(screen.getAllByText('Today')).toHaveLength(1);
    // 23 to 28 February and 22 March onwards: only the days before the start are in the table.
    const first = screen.getByRole('cell', { name: /^23 Feb/ });
    expect(first).toHaveTextContent('Outside the period');
    expect(first).toHaveClass('timeline-outside');
    expect(screen.getByRole('cell', { name: /^1 Mar/ })).not.toHaveTextContent(
      'Outside the period',
    );
    expect(screen.getByRole('cell', { name: /^2 Mar/ })).not.toHaveTextContent(
      'Outside the period',
    );
  });

  it('lists posts with no time under the table', () => {
    renderTimeline([post('p1', 'Not timed', [{ status: 'draft' }]), post('p2', 'Also not', [])]);
    const line = screen.getByText(/^No time yet:/);
    expect(
      within(line)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Not timed', 'Also not']);
  });

  it('warns above the table about times outside the period, and says they were not moved', () => {
    renderTimeline([
      post('p1', 'Early', [
        { status: 'scheduled', scheduledAt: '2099-02-27T09:00:00.000Z', handle: 'alpha_ig' },
      ]),
      post('p2', 'Late', [
        {
          status: 'draft',
          plannedAt: '2099-04-01T09:00:00.000Z',
          platform: 'x',
          handle: 'alpha_x',
        },
      ]),
      post('p3', 'Inside', [{ status: 'scheduled', scheduledAt: '2099-03-03T09:00:00.000Z' }]),
    ]);
    const warning = screen.getByRole('note', { name: 'Times outside the campaign period' });
    expect(warning).toHaveTextContent('2 posts have a time outside the campaign period.');
    const [early, late] = within(warning).getAllByRole('listitem');
    expect(early).toHaveTextContent(
      'Early, @alpha_ig (Instagram), 27 Feb 2099, 09:00 (Europe/London)',
    );
    expect(late).toHaveTextContent('Late, @alpha_x (X), 1 Apr 2099, 10:00 (Europe/London)');
    expect(within(warning).queryByText(/Inside/)).not.toBeInTheDocument();
    expect(warning).toHaveTextContent(
      'Their times were not moved. Use Recommend times to see a proposal, or change the time on the post.',
    );
    const table = screen.getByRole('table');
    expect(warning.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says 1 post in the singular', () => {
    renderTimeline([
      post('p1', 'Early', [{ status: 'scheduled', scheduledAt: '2099-02-27T09:00:00.000Z' }]),
    ]);
    expect(screen.getByText('1 post has a time outside the campaign period.')).toBeInTheDocument();
  });

  it('shows no warning when every time is inside the period', () => {
    renderTimeline([
      post('p1', 'Inside', [{ status: 'scheduled', scheduledAt: '2099-03-03T09:00:00.000Z' }]),
    ]);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('shows nothing for a campaign without dates', () => {
    const { container } = render(
      <MemoryRouter>
        <CampaignTimeline
          campaign={campaignDetailDto({ startDate: null, endDate: null })}
          workspaceId="w1"
          timeZone="Europe/London"
        />
      </MemoryRouter>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
