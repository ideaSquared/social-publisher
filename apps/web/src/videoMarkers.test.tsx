import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { PostBox } from './components/PostBox.js';
import { coverDownloadName, videoDownloadName } from './components/VideoDownloads.js';
import { groupEntriesByPost } from './thisWeek.js';
import { videoDto } from './test/fakeVideoApi.js';
import {
  approvalItemDto,
  attentionReply,
  brandDto,
  calendarEntryDto,
  listItem,
  mockApi,
  postDto,
  readyItemDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const cover = { id: 'c1', url: '/media/ws/cover.jpg', width: 1080, height: 1920 };

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('the video marker', () => {
  it('shows on a calendar box for a post with a video, and not for a post without one', () => {
    const rows = groupEntriesByPost([
      calendarEntryDto({ postId: 'p1', hasVideo: true, format: 'video', imageUrl: '/media/c.jpg' }),
      calendarEntryDto({ variantId: 'v2', postId: 'p2', imageCount: 1, imageUrl: '/media/s.jpg' }),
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
    expect(screen.getAllByText('Video')).toHaveLength(1);
  });

  it('shows on the posts list with the cover, and a placeholder when there is none, never playing', async () => {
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
              title: 'With cover',
              video: videoDto({ cover, durationMs: 83_000 }),
              effectiveFormat: 'video',
              variants: [variantDto()],
            }),
            postDto({
              id: 'p2',
              title: 'No cover',
              video: videoDto({ cover: null, durationMs: 9_000 }),
              effectiveFormat: 'video',
            }),
          ].map(listItem),
        },
      },
    });
    renderAt('/posts');
    expect(await screen.findByText('Video, 1:23')).toBeInTheDocument();
    expect(screen.getByAltText('Cover of the video for With cover')).toHaveAttribute(
      'src',
      '/media/ws/cover.jpg',
    );
    expect(screen.getByText('Video, 0:09')).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Video for No cover, no cover image' }),
    ).toBeInTheDocument();
    // Nothing on the list plays: there is no video element.
    expect(document.querySelector('video')).toBeNull();
  });

  it('shows on an approval card with the cover and the length', async () => {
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
                video: videoDto({ cover, durationMs: 41_000 }),
                effectiveFormat: 'video',
                variants: [],
              },
            }),
          ],
        },
      },
    });
    renderAt('/needs-approval?view=list');
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(within(card).getByText(/Format: Video/)).toBeInTheDocument();
    expect(within(card).getByText('Video, 0:41')).toBeInTheDocument();
    expect(within(card).getByAltText('Cover of the video for Post a')).toHaveAttribute(
      'src',
      '/media/ws/cover.jpg',
    );
    expect(card.querySelector('video')).toBeNull();
  });

  it('warns on an approval card about what would stop an account being scheduled, such as the index', async () => {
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
                video: videoDto({ fastStart: false }),
                effectiveFormat: 'video',
              },
            }),
          ],
        },
      },
    });
    renderAt('/needs-approval?view=list');
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(await within(card).findAllByText(/-movflags \+faststart/)).not.toHaveLength(0);
  });
});

describe('Ready to post with a video', () => {
  const ready = (extra: Parameters<typeof readyItemDto>[0] = {}) =>
    readyItemDto({
      platform: 'tiktok',
      handle: 'alpha_tt',
      postFormat: 'video',
      title: 'Launch reel',
      image: null,
      images: [],
      video: {
        url: '/media/w1/launch.mp4',
        filename: 'Launch reel.mp4',
        mimeType: 'video/mp4',
        fileSize: 12 * 1024 * 1024,
        width: 1080,
        height: 1920,
        durationMs: 32_000,
        cover: { url: '/media/w1/launch.jpg', filename: 'cover.png', width: 1080, height: 1920 },
      },
      ...extra,
    });

  function renderReady(items: unknown[]) {
    mockApi({
      ...session,
      'GET /attention': attentionReply({ readyToPost: items.length }),
      'GET /ready-to-post': { status: 200, body: { items, count: items.length } },
      'GET /posts/p1': { status: 200, body: { post: postDto({ id: 'p1' }) } },
    });
    renderAt('/ready-to-post');
  }

  it('offers the video and its cover to download, with names that keep the type', async () => {
    renderReady([ready()]);
    const video = await screen.findByRole('link', { name: 'Download video' });
    expect(video).toHaveAttribute('href', '/media/w1/launch.mp4');
    expect(video).toHaveAttribute('download', 'Launch reel.mp4');
    const image = screen.getByRole('link', { name: 'Download cover image' });
    expect(image).toHaveAttribute('href', '/media/w1/launch.jpg');
    expect(image).toHaveAttribute('download', 'Launch reel-cover.jpg');
    // The row carries the marker, and no old line says that only images are stored.
    expect(screen.getByText('Video, 0:32')).toBeInTheDocument();
    expect(screen.queryByText(/This app stores images only/)).not.toBeInTheDocument();
    expect(screen.queryByText(/no video is stored here/)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /Download the video and its cover image, then upload them on TikTok yourself/,
      ),
    ).toBeInTheDocument();
  });

  it('plays the video only when asked, in the details, with controls and nothing loaded first', async () => {
    const user = userEvent.setup();
    renderReady([ready()]);
    await screen.findByRole('link', { name: 'Download video' });
    await user.click(screen.getByText('Details'));
    const player = await screen.findByLabelText('Video for Launch reel');
    expect(player.tagName).toBe('VIDEO');
    expect(player).toHaveAttribute('controls');
    expect(player).toHaveAttribute('preload', 'none');
    expect(player).not.toHaveAttribute('autoplay');
    expect(player).toHaveAttribute('poster', '/media/w1/launch.jpg');
    expect(
      screen.getByText(/32 seconds long, 1080 x 1920 \(tall \(9:16\)\), 12 MB/),
    ).toBeInTheDocument();
  });

  it('offers only the video when it has no cover, and keeps the old line for a video format with nothing stored', async () => {
    renderReady([
      ready({
        video: {
          url: '/media/w1/launch.mp4',
          filename: 'Launch reel.mp4',
          mimeType: 'video/mp4',
          fileSize: 1000,
          width: 1080,
          height: 1920,
          durationMs: 32_000,
          cover: null,
        },
      }),
      readyItemDto({
        variantId: 'v9',
        platform: 'youtube',
        handle: 'alpha_yt',
        postFormat: 'text',
        title: 'No video',
        image: null,
        images: [],
      }),
    ]);
    await screen.findByRole('link', { name: 'Download video' });
    expect(screen.queryByRole('link', { name: 'Download cover image' })).not.toBeInTheDocument();
    // Where no video is stored the line stays, once, for the YouTube row only.
    await waitFor(() => expect(screen.getAllByText(/This app stores images only/)).toHaveLength(1));
  });

  it('names a download after the video, with the right extension', () => {
    expect(videoDownloadName('Launch.mov', 'video/quicktime')).toBe('Launch.mov');
    expect(videoDownloadName('Launch.MP4', 'video/mp4')).toBe('Launch.mp4');
    expect(videoDownloadName('', 'video/mp4')).toBe('video.mp4');
    expect(coverDownloadName('Launch.mp4')).toBe('Launch-cover.jpg');
  });
});

describe('robots.txt', () => {
  /** A reading of the file as RFC 9309 says a crawler must: the longest matching rule wins. */
  function allowed(agent: string, path: string): boolean {
    const text = readFileSync(join(process.cwd(), 'public', 'robots.txt'), 'utf8');
    const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }> = [];
    for (const raw of text.split('\n')) {
      const line = raw.replace(/#.*/, '').trim();
      const [field, ...rest] = line.split(':');
      const value = rest.join(':').trim();
      if (field === undefined || (value === '' && field.toLowerCase() !== 'disallow')) continue;
      const name = field.toLowerCase();
      if (name === 'user-agent') {
        const last = groups[groups.length - 1];
        if (last !== undefined && last.rules.length === 0) last.agents.push(value.toLowerCase());
        else groups.push({ agents: [value.toLowerCase()], rules: [] });
      } else if (name === 'allow' || name === 'disallow') {
        groups[groups.length - 1]?.rules.push({ allow: name === 'allow', path: value });
      }
    }
    const lower = agent.toLowerCase();
    const group =
      groups.find((entry) => entry.agents.some((name) => name !== '*' && lower.includes(name))) ??
      groups.find((entry) => entry.agents.includes('*'));
    const matching = (group?.rules ?? []).filter(
      (rule) => rule.path !== '' && path.startsWith(rule.path),
    );
    matching.sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow));
    return matching[0]?.allow ?? true;
  }

  it("lets Meta's fetcher read /media/ and nothing else", () => {
    const fetcher = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
    expect(allowed(fetcher, '/media/ws/abc.mp4')).toBe(true);
    expect(allowed(fetcher, '/media/ws/abc.jpg')).toBe(true);
    for (const path of ['/', '/api/v1/health', '/posts', '/robots.txt']) {
      expect(allowed(fetcher, path), path).toBe(false);
    }
  });

  it('keeps every other crawler out of the whole site, media included', () => {
    for (const agent of ['Googlebot', 'bingbot', 'GPTBot', 'Mozilla/5.0']) {
      for (const path of ['/', '/media/ws/abc.mp4', '/posts']) {
        expect(allowed(agent, path), `${agent} ${path}`).toBe(false);
      }
    }
  });
});
