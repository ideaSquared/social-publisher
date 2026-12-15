import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CampaignPeriod, formatDateRange, formatLongDate } from './CampaignPeriod.js';

function show(startDate: string | null, endDate: string | null, today: string) {
  render(
    <CampaignPeriod
      startDate={startDate}
      endDate={endDate}
      timeZone="Europe/London"
      today={today}
    />,
  );
}

describe('formatting dates', () => {
  it('writes a date in full', () => {
    expect(formatLongDate('2026-12-01')).toBe('1 December 2026');
  });

  it('shortens a range as far as it can without becoming unclear', () => {
    expect(formatDateRange('2026-12-01', '2026-12-21')).toBe('1 to 21 December 2026');
    expect(formatDateRange('2026-11-20', '2026-12-21')).toBe('20 November to 21 December 2026');
    expect(formatDateRange('2026-12-20', '2027-01-10')).toBe('20 December 2026 to 10 January 2027');
    expect(formatDateRange('2026-12-01', '2026-12-01')).toBe('1 December 2026');
  });
});

describe('the campaign period', () => {
  it('says where today is while the period is running', () => {
    show('2026-12-01', '2026-12-21', '2026-12-14');
    expect(
      screen.getByText(
        '1 to 21 December 2026 (21 days). Day 14 of 21. 8 days left, including today.',
      ),
    ).toBeInTheDocument();
  });

  it('says how long until it starts', () => {
    show('2026-12-01', '2026-12-21', '2026-11-28');
    expect(
      screen.getByText('1 to 21 December 2026 (21 days). Starts in 3 days.'),
    ).toBeInTheDocument();
  });

  it('says how long ago it ended', () => {
    show('2026-12-01', '2026-12-21', '2026-12-23');
    expect(
      screen.getByText('1 to 21 December 2026 (21 days). Ended 2 days ago.'),
    ).toBeInTheDocument();
  });

  it('uses the singular for one day', () => {
    show('2026-12-01', '2026-12-01', '2026-11-30');
    expect(screen.getByText('1 December 2026 (1 day). Starts in 1 day.')).toBeInTheDocument();
  });

  it('says so when there are no dates', () => {
    show(null, null, '2026-12-14');
    expect(
      screen.getByText('No dates set. Add a start and end date under Change campaign.'),
    ).toBeInTheDocument();
  });
});
