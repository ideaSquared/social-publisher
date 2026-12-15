import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { PostBox } from './components/PostBox.js';
import { groupEntriesByPost } from './thisWeek.js';
import {
  approvalItemDto,
  attentionReply,
  brandDto,
  calendarEntryDto,
  listItem,
  mediaDto,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const three = [1, 2, 3].map((n) =>
  mediaDto({ id: `5b1d2c3e-1111-4222-8333-44445555666${n}`, url: `/media/s${n}.jpg` }),
);

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('the "n images" marker', () => {
  it('shows on a calendar box for a post with several images, and not for one image', () => {
    const rows = groupEntriesByPost([
      calendarEntryDto({ postId: 'p1', imageCount: 3, imageUrl: '/media/s1.jpg' }),
      calendarEntryDto({ variantId: 'v2', postId: 'p2', imageCount: 1, imageUrl: '/media/s1.jpg' }),
    ]);
    render(
      <MemoryRouter>
        {rows.map((row) => (
          <PostBox
            key={row.postId}
            row={row}
            timeZone="Europe/London"
            colour="#e8911a"
            showVenture={false}
          />
        ))}
      </MemoryRouter>,
    );
    expect(screen.getAllByText('3 images')).toHaveLength(1);
    expect(screen.queryByText('1 images')).not.toBeInTheDocument();
    expect(screen.queryByText('1 image')).not.toBeInTheDocument();
  });

  it('shows on the posts list beside the cover image', async () => {
    mockApi({
      ...session,
      'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
      'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto()] } },
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
      'GET /posts': {
        status: 200,
        body: {
          posts: [
            postDto({
              id: 'p1',
              title: 'Swipe post',
              media: three,
              effectiveFormat: 'carousel',
              variants: [variantDto()],
            }),
            postDto({
              id: 'p2',
              title: 'Single',
              media: three.slice(0, 1),
              effectiveFormat: 'card',
            }),
          ].map(listItem),
        },
      },
    });
    renderAt('/posts');
    expect(await screen.findByText(/Format: Carousel · 3 images/)).toBeInTheDocument();
    expect(screen.getByAltText('Image for Swipe post')).toHaveAttribute('src', '/media/s1.jpg');
    expect(screen.getByText(/Format: Card$/)).toBeInTheDocument();
  });

  it('shows on an approval card with the first image', async () => {
    mockApi({
      ...session,
      'GET /attention': attentionReply({ awaitingApproval: 1 }),
      'GET /approvals?state=awaiting_approval': {
        status: 200,
        body: {
          items: [
            approvalItemDto({
              post: {
                id: 'a',
                title: 'Post a',
                media: three,
                effectiveFormat: 'carousel',
                variants: [],
              },
            }),
          ],
        },
      },
    });
    renderAt('/needs-approval?view=list');
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(within(card).getByText(/Format: Carousel · 3 images/)).toBeInTheDocument();
    expect(within(card).getByAltText('Image for Post a')).toHaveAttribute('src', '/media/s1.jpg');
  });
});
