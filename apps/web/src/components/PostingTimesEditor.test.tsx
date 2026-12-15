import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POSTING_TIMES, MAX_WINDOWS_PER_GROUP } from '@sp/contracts';
import type { PostingTimesByGroup } from '@sp/contracts';
import type { FieldErrors } from '../forms.js';
import { PostingTimesEditor, timesRequestOf, timesValuesOf } from './PostingTimesEditor.js';
import type { TimesValues } from './PostingTimesEditor.js';

let latest: TimesValues | undefined;

function Harness({
  initial = DEFAULT_POSTING_TIMES,
  errors = {},
}: {
  readonly initial?: PostingTimesByGroup;
  readonly errors?: FieldErrors;
}) {
  const [values, setValues] = useState<TimesValues>(() => timesValuesOf(initial));
  useEffect(() => {
    latest = values;
  }, [values]);
  return (
    <PostingTimesEditor
      values={values}
      errors={errors}
      onChange={(update) => setValues((current) => update(current))}
    />
  );
}

const groupOf = (name: string) => screen.getByRole('group', { name });

describe('the posting times editor', () => {
  it('has one group for each platform, with its windows and limits', () => {
    render(<Harness />);
    for (const name of [
      'LinkedIn',
      'X',
      'Facebook and Instagram',
      'TikTok',
      'YouTube',
      'Discord',
    ]) {
      const group = groupOf(name);
      expect(within(group).getByRole('button', { name: 'Add a window' })).toBeInTheDocument();
      expect(within(group).getByLabelText('Most posts a day on one account')).toBeInTheDocument();
      expect(
        within(group).getByLabelText('Most posts a week on one account (Monday to Sunday)'),
      ).toBeInTheDocument();
    }
    expect(
      within(groupOf('Discord')).getAllByRole('group', { name: /^Discord, window/ }),
    ).toHaveLength(2);
  });

  it('changes the times, preference and days of a window', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const window1 = within(groupOf('Discord')).getByRole('group', { name: 'Discord, window 1' });
    await user.selectOptions(within(window1).getByLabelText('Preference'), '3 (strongest)');
    await user.click(within(window1).getByLabelText('Saturday'));
    await user.click(within(window1).getByLabelText('Monday'));
    const request = timesRequestOf(latest as TimesValues) as Record<
      string,
      { windows: Array<{ days: number[]; weight: number }> }
    >;
    expect(request['discord']?.windows[0]).toMatchObject({ days: [2, 3, 4, 5, 6], weight: 3 });
  });

  it('adds a window, and stops at the most with the reason shown', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const group = groupOf('Discord');
    const add = within(group).getByRole('button', { name: 'Add a window' });
    for (let count = 2; count < MAX_WINDOWS_PER_GROUP - 1; count += 1) await user.click(add);
    expect(add).toBeEnabled();
    await user.click(add);
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription(
      `Discord has ${MAX_WINDOWS_PER_GROUP} windows, which is the most. Remove one to add another.`,
    );
    await user.click(within(group).getByRole('button', { name: 'Remove window 3 for Discord' }));
    expect(add).toBeEnabled();
    expect(add).toHaveFocus();
  });

  it('removes the window it names and keeps the others as they are', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const group = groupOf('LinkedIn');
    await user.click(within(group).getByRole('button', { name: 'Remove window 1 for LinkedIn' }));
    const first = within(group).getByRole('group', { name: 'LinkedIn, window 1' });
    expect(within(first).getByLabelText('From')).toHaveValue('13:00');
    expect(within(group).getAllByRole('button', { name: /^Remove window/ })).toHaveLength(
      DEFAULT_POSTING_TIMES.linkedin.windows.length - 1,
    );
  });

  it('says so when a platform has no windows', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const group = groupOf('Discord');
    await user.click(within(group).getByRole('button', { name: 'Remove window 1 for Discord' }));
    await user.click(within(group).getByRole('button', { name: 'Remove window 1 for Discord' }));
    expect(within(group).getByText('No recommended windows for Discord.')).toBeInTheDocument();
  });

  it('fills one platform from the researched defaults and leaves the others alone', async () => {
    const user = userEvent.setup();
    const changed: PostingTimesByGroup = {
      ...DEFAULT_POSTING_TIMES,
      x: { ...DEFAULT_POSTING_TIMES.x, windows: [], maxPerDay: 9 },
      tiktok: { ...DEFAULT_POSTING_TIMES.tiktok, maxPerDay: 9 },
    };
    render(<Harness initial={changed} />);
    await user.click(screen.getByRole('button', { name: 'Use the researched defaults for X' }));
    expect(within(groupOf('X')).getByLabelText('Most posts a day on one account')).toHaveValue(
      DEFAULT_POSTING_TIMES.x.maxPerDay,
    );
    expect(within(groupOf('X')).getAllByRole('group', { name: /^X, window/ })).toHaveLength(
      DEFAULT_POSTING_TIMES.x.windows.length,
    );
    expect(within(groupOf('TikTok')).getByLabelText('Most posts a day on one account')).toHaveValue(
      9,
    );
  });

  it('shows errors at the field they belong to', () => {
    render(
      <Harness
        errors={{
          'times.x.windows.0.end': 'The end time must be after the start time.',
          'times.x.windows.1.days': 'Choose at least one day.',
          'times.x.minGapMinutes': 'At least 15 minutes.',
        }}
      />,
    );
    const group = groupOf('X');
    const window1 = within(group).getByRole('group', { name: 'X, window 1' });
    expect(within(window1).getByLabelText('To')).toBeInvalid();
    expect(within(window1).getByLabelText('To')).toHaveAccessibleDescription(
      expect.stringContaining('The end time must be after the start time.'),
    );
    const window2 = within(group).getByRole('group', { name: 'X, window 2' });
    expect(within(window2).getByLabelText('Tuesday')).toBeInvalid();
    expect(within(window2).getByLabelText('Tuesday')).toHaveAccessibleDescription(
      expect.stringContaining('Choose at least one day.'),
    );
    expect(
      within(group).getByLabelText('Shortest gap between two posts on one account, in minutes'),
    ).toBeInvalid();
  });

  it('puts each platform in a details element that is closed until it is opened', async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    const details = container.querySelectorAll('details.posting-group-details');
    expect(details).toHaveLength(6);
    for (const item of details) expect(item).not.toHaveAttribute('open');
    const summary = within(details[0] as HTMLElement).getByText(/^LinkedIn: /);
    await user.click(summary);
    expect(details[0]).toHaveAttribute('open');
    expect(details[1]).not.toHaveAttribute('open');
  });

  it('writes a literal summary of each platform in its summary line', () => {
    const times = {
      ...DEFAULT_POSTING_TIMES,
      linkedin: {
        ...DEFAULT_POSTING_TIMES.linkedin,
        windows: DEFAULT_POSTING_TIMES.linkedin.windows.slice(0, 1),
        maxPerDay: 1,
        maxPerWeek: 6,
        minGapMinutes: 240,
      },
      x: {
        ...DEFAULT_POSTING_TIMES.x,
        windows: [],
        maxPerDay: 2,
        maxPerWeek: 10,
        minGapMinutes: 15,
      },
    };
    render(<Harness initial={times} />);
    expect(
      screen.getByText(
        'LinkedIn: 1 window; at most 1 post a day and 6 a week on one account; at least 240 minutes apart',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'X: 0 windows; at most 2 posts a day and 10 a week on one account; at least 15 minutes apart',
      ),
    ).toBeInTheDocument();
  });

  it('updates the summary as the limits change', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const field = within(groupOf('LinkedIn')).getByLabelText(
      'Shortest gap between two posts on one account, in minutes',
    );
    await user.clear(field);
    await user.type(field, '90');
    expect(screen.getByText(/^LinkedIn: .*; at least 90 minutes apart$/)).toBeInTheDocument();
    await user.clear(field);
    expect(screen.getByText(/^LinkedIn: .*; limits need checking$/)).toBeInTheDocument();
  });

  it('opens a platform that has a field with an error, and only that one', () => {
    const { container } = render(
      <Harness errors={{ 'times.x.minGapMinutes': 'At least 15 minutes.' }} />,
    );
    const open = [...container.querySelectorAll('details.posting-group-details')].filter((item) =>
      item.hasAttribute('open'),
    );
    expect(open).toHaveLength(1);
    expect(within(open[0] as HTMLElement).getByRole('group', { name: 'X' })).toBeInTheDocument();
    expect(
      within(open[0] as HTMLElement).getByLabelText(
        'Shortest gap between two posts on one account, in minutes',
      ),
    ).toBeInvalid();
  });
});
