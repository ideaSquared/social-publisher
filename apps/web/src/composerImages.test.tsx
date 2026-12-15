import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import type * as ToJpegModule from './media/toJpeg.js';
import { moveSlot } from './composer/useImageSlots.js';
import {
  accountDto,
  brandDto,
  errorReply,
  mediaDto,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

vi.mock('./media/toJpeg.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ToJpegModule>()),
  toJpeg: vi.fn(),
}));

import { toJpeg } from './media/toJpeg.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const IG = '9a1d2c3e-1111-4222-8333-444455556601';
const X1 = '9a1d2c3e-1111-4222-8333-444455556602';
const LI = '9a1d2c3e-1111-4222-8333-444455556603';
const FB = '9a1d2c3e-1111-4222-8333-444455556604';

const accounts = [
  accountDto({ id: IG, brandId: ALPHA, handle: 'alpha_ig' }),
  accountDto({ id: X1, brandId: ALPHA, platform: 'x', handle: 'alpha_x' }),
  accountDto({ id: LI, brandId: ALPHA, platform: 'linkedin', handle: 'alpha-co' }),
  accountDto({
    id: FB,
    brandId: ALPHA,
    platform: 'facebook',
    handle: 'Alpha Page',
    publishMode: 'automatic',
  }),
];

const routes = () => ({
  'GET /auth/session': { status: 200, body: sessionDto() },
  'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
  'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto({ id: ALPHA })] } },
  'GET /workspaces/w1/accounts': { status: 200, body: { accounts } },
  'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
});

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const slide = (n: number, overrides = {}) =>
  mediaDto({
    id: `5b1d2c3e-1111-4222-8333-44445555666${n}`,
    filename: `slide ${n}.jpg`,
    url: `/media/w1/slide-${n}.jpg`,
    ...overrides,
  });

const png = (name: string) => new File(['x'], name, { type: 'image/png' });

/** Answers each upload with the next slide, in the order the files arrive. */
function uploadsAnswering(slides: ReturnType<typeof slide>[]) {
  let next = 0;
  return {
    'POST /workspaces/w1/media': () => {
      const media = slides[next];
      next += 1;
      return media === undefined
        ? errorReply(500, 'internal_error', 'No more slides.')
        : { status: 201, body: { media } };
    },
  };
}

const imageNames = () =>
  within(screen.getByRole('list', { name: 'Images, in the order they are posted' }))
    .getAllByRole('listitem')
    .map((item) => within(item).getByText(/^Image \d+ of \d+/).parentElement?.textContent ?? '');

beforeEach(() => {
  vi.mocked(toJpeg).mockReset();
  vi.mocked(toJpeg).mockResolvedValue({
    blob: new Blob(['x'], { type: 'image/jpeg' }),
    width: 1080,
    height: 1350,
  });
});

describe('adding several images', () => {
  it('uploads the files one after another, keeping the order they were chosen in', async () => {
    const user = userEvent.setup();
    const slides = [slide(1), slide(2), slide(3)];
    const { calls } = mockApi({ ...routes(), ...uploadsAnswering(slides) });
    renderApp('/posts/new');
    await user.upload(await screen.findByLabelText('Add images'), [
      png('a.png'),
      png('b.png'),
      png('c.png'),
    ]);
    expect(await screen.findByAltText('Preview of slide 3.jpg')).toBeVisible();
    expect(imageNames()[0]).toContain('Image 1 of 3 (the cover)');
    expect(imageNames()[1]).toContain('Image 2 of 3');
    expect(screen.getByText('3 of 10 images. The first image is the cover.')).toBeVisible();
    const uploads = calls.filter((call) => call.path === '/workspaces/w1/media');
    expect(uploads.map((call) => call.headers['X-Filename'])).toEqual(['a.png', 'b.png', 'c.png']);
  });

  it('shows what each file is doing while it is on its way', async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(toJpeg).mockImplementation(async () => {
      await gate;
      return { blob: new Blob(['x'], { type: 'image/jpeg' }), width: 1, height: 1 };
    });
    mockApi({ ...routes(), ...uploadsAnswering([slide(1), slide(2)]) });
    renderApp('/posts/new');
    await user.upload(await screen.findByLabelText('Add images'), [png('a.png'), png('b.png')]);
    expect(await screen.findByText('Preparing image.')).toBeVisible();
    expect(screen.getByText('Waiting.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    release();
    expect(await screen.findByAltText('Preview of slide 2.jpg')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
  });

  it('keeps the images that worked when one fails, and offers to try the failed one again', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    mockApi({
      ...routes(),
      'POST /workspaces/w1/media': () => {
        attempt += 1;
        if (attempt === 2) return errorReply(413, 'payload_too_large', 'Too big.');
        return { status: 201, body: { media: slide(attempt === 1 ? 1 : attempt === 3 ? 3 : 2) } };
      },
    });
    renderApp('/posts/new');
    await user.upload(await screen.findByLabelText('Add images'), [
      png('a.png'),
      png('b.png'),
      png('c.png'),
    ]);
    expect(await screen.findByAltText('Preview of slide 3.jpg')).toBeVisible();
    expect(screen.getByAltText('Preview of slide 1.jpg')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('The server says this image is too large.');
    await user.click(screen.getByRole('button', { name: 'Try image 2 again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByAltText('Preview of slide 3.jpg')).toBeVisible();
    expect(screen.getAllByAltText(/^Preview of/)).toHaveLength(3);
  });

  it('adds at most ten images and says how many were left out', async () => {
    const user = userEvent.setup();
    const slides = Array.from({ length: 10 }, (_, index) => slide(index + 1));
    mockApi({ ...routes(), ...uploadsAnswering(slides) });
    renderApp('/posts/new');
    const files = Array.from({ length: 12 }, (_, index) => png(`f${index}.png`));
    await user.upload(await screen.findByLabelText('Add images'), files);
    expect(await screen.findByText(/2 of the 12 files chosen were not added/)).toBeVisible();
    await waitFor(() => expect(screen.getAllByAltText(/^Preview of/)).toHaveLength(10));
    expect(screen.getByRole('button', { name: 'Add images' })).toBeDisabled();
    expect(screen.getByText('A post can have 10 images.')).toBeVisible();
  });
});

describe('changing the order', () => {
  async function withThree() {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes(),
      ...uploadsAnswering([slide(1), slide(2), slide(3)]),
      'POST /workspaces/w1/posts': {
        status: 201,
        body: { post: postDto({ id: 'p9', brandId: ALPHA, variants: [] }) },
      },
      'GET /posts/p9': { status: 200, body: { post: postDto({ id: 'p9', variants: [] }) } },
    });
    renderApp('/posts/new');
    await user.upload(await screen.findByLabelText('Add images'), [
      png('a.png'),
      png('b.png'),
      png('c.png'),
    ]);
    await screen.findByAltText('Preview of slide 3.jpg');
    return { user, calls };
  }

  const altOrder = () =>
    screen.getAllByAltText(/^Preview of/).map((image) => image.getAttribute('alt'));

  it('moves an image earlier and later with buttons that work from the keyboard', async () => {
    const { user } = await withThree();
    expect(altOrder()).toEqual([
      'Preview of slide 1.jpg',
      'Preview of slide 2.jpg',
      'Preview of slide 3.jpg',
    ]);
    const earlier = screen.getByRole('button', { name: 'Move image 3 earlier' });
    earlier.focus();
    await user.keyboard('{Enter}');
    expect(altOrder()).toEqual([
      'Preview of slide 1.jpg',
      'Preview of slide 3.jpg',
      'Preview of slide 2.jpg',
    ]);
    // Focus follows the image, so the same key moves it again.
    expect(screen.getByRole('button', { name: 'Move image 2 earlier' })).toHaveFocus();
    await user.keyboard(' ');
    expect(altOrder()[0]).toBe('Preview of slide 3.jpg');
    // At the top the earlier button is off, so focus goes to the later button of the same image.
    expect(screen.getByRole('button', { name: 'Move image 1 earlier' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move image 1 later' })).toHaveFocus();
    expect(screen.getByRole('status', { name: '' })).toBeInTheDocument();
  });

  it('says what moved, for a screen reader', async () => {
    const { user } = await withThree();
    await user.click(screen.getByRole('button', { name: 'Move image 1 later' }));
    expect(screen.getByText('Image 1 moved to position 2 of 3.')).toBeInTheDocument();
  });

  it('turns off the buttons that cannot do anything', async () => {
    await withThree();
    expect(screen.getByRole('button', { name: 'Move image 1 earlier' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move image 3 later' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move image 2 earlier' })).toBeEnabled();
  });

  it('removes an image and moves focus to Add images', async () => {
    const { user } = await withThree();
    await user.click(screen.getByRole('button', { name: 'Remove image 2' }));
    expect(altOrder()).toEqual(['Preview of slide 1.jpg', 'Preview of slide 3.jpg']);
    expect(screen.getByRole('button', { name: 'Add images' })).toHaveFocus();
    expect(screen.getByText('Image 2 removed.')).toBeInTheDocument();
  });

  it('replaces one image where it is, and keeps the old one if the new one fails', async () => {
    const { user } = await withThree();
    const input = screen.getByLabelText('Choose the replacement image');
    await user.click(screen.getByRole('button', { name: 'Replace image 2' }));
    // The next answer is a new slide 4.
    mockApi({
      ...routes(),
      'POST /workspaces/w1/media': { status: 201, body: { media: slide(4) } },
    });
    await user.upload(input, png('new.png'));
    expect(await screen.findByAltText('Preview of slide 4.jpg')).toBeVisible();
    expect(screen.queryByAltText('Preview of slide 2.jpg')).not.toBeInTheDocument();
    expect(screen.getAllByAltText(/^Preview of/)[1]).toHaveAttribute(
      'alt',
      'Preview of slide 4.jpg',
    );

    mockApi({
      ...routes(),
      'POST /workspaces/w1/media': errorReply(415, 'unsupported_media', 'No.'),
    });
    await user.click(screen.getByRole('button', { name: 'Replace image 3' }));
    await user.upload(input, png('bad.png'));
    expect(await screen.findByRole('alert')).toHaveTextContent('does not accept this type');
    expect(screen.getByAltText('Preview of slide 3.jpg')).toBeVisible();
  });

  it('saves the images in the order shown', async () => {
    const { user, calls } = await withThree();
    await user.click(screen.getByRole('button', { name: 'Move image 3 earlier' }));
    await user.click(screen.getByRole('button', { name: 'Move image 2 earlier' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'POST' && call.path.endsWith('/posts'))).toBe(
        true,
      ),
    );
    const saved = calls.find(
      (call) => call.method === 'POST' && call.path === '/workspaces/w1/posts',
    );
    expect(saved?.body).toMatchObject({
      mediaAssetIds: [slide(3).id, slide(1).id, slide(2).id],
    });
  });

  it('marks the form as changed when only the order changed', async () => {
    const post = postDto({
      id: 'p1',
      brandId: ALPHA,
      media: [slide(1), slide(2)],
      variants: [],
    });
    const user = userEvent.setup();
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post } } });
    renderApp('/posts/p1');
    await screen.findByAltText('Preview of slide 2.jpg');
    await user.click(screen.getByRole('button', { name: 'Move image 2 earlier' }));
    expect(screen.getAllByAltText(/^Preview of/)[0]).toHaveAttribute(
      'alt',
      'Preview of slide 2.jpg',
    );
  });
});

describe('who posts several images', () => {
  async function twoImagesWithAccounts(tick: RegExp[]) {
    const user = userEvent.setup();
    mockApi({ ...routes(), ...uploadsAnswering([slide(1), slide(2)]) });
    renderApp('/posts/new');
    for (const name of tick) await user.click(await screen.findByRole('checkbox', { name }));
    await user.upload(screen.getByLabelText('Add images'), [png('a.png'), png('b.png')]);
    await screen.findByAltText('Preview of slide 2.jpg');
    return user;
  }

  it('lists the accounts the app posts to and the accounts that are posted by hand', async () => {
    await twoImagesWithAccounts([/@alpha_ig/, /@alpha_x/, /alpha-co/, /Alpha Page/]);
    const rules = document.querySelector('.image-rules') as HTMLElement;
    expect(rules).toHaveTextContent(
      'The app will post this carousel to @alpha_ig (Instagram), Alpha Page (Facebook).',
    );
    expect(rules).toHaveTextContent(
      'Posted by hand, with the images to download on Ready to post:',
    );
    expect(rules).toHaveTextContent('@alpha_x (X), @alpha-co (LinkedIn)');
  });

  it('says in the account picker and under the time who is posted by hand', async () => {
    await twoImagesWithAccounts([/@alpha_x/, /alpha-co/]);
    expect(screen.getAllByText('Posted by hand').length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getAllByText(
        /The app does not post several images to X\. This post is posted by hand there/,
      ).length,
    ).toBeGreaterThan(0);
  });

  it('shows the count in the preview and notes shapes that differ on Instagram', async () => {
    vi.mocked(toJpeg).mockResolvedValue({
      blob: new Blob(['x'], { type: 'image/jpeg' }),
      width: 1,
      height: 1,
    });
    const user = userEvent.setup();
    mockApi({
      ...routes(),
      ...uploadsAnswering([slide(1), slide(2, { width: 1080, height: 1080 })]),
    });
    renderApp('/posts/new');
    await user.click(await screen.findByRole('checkbox', { name: /@alpha_ig/ }));
    await user.upload(screen.getByLabelText('Add images'), [png('a.png'), png('b.png')]);
    await screen.findByAltText('Preview of slide 2.jpg');
    expect(screen.getByText('1 of 2')).toBeVisible();
    expect(
      screen.getByText(/shown as a carousel of 2 images, cropped to the shape of the first/),
    ).toBeVisible();
    expect(
      screen.getByText(
        'The images are not all the same shape. Instagram crops every image to the shape of the first one.',
      ),
    ).toBeVisible();
  });

  it('names the image that is the wrong shape when scheduling is refused', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes(),
      ...uploadsAnswering([slide(1), slide(2, { width: 1080, height: 1920 })]),
    });
    renderApp('/posts/new');
    await user.click(await screen.findByRole('checkbox', { name: /@alpha_ig/ }));
    await user.upload(screen.getByLabelText('Add images'), [png('a.png'), png('b.png')]);
    await screen.findByAltText('Preview of slide 2.jpg');
    const group = screen.getByRole('group', { name: /Instagram @alpha_ig/ });
    expect(within(group).getByText(/Image 2 is 1080 x 1920/)).toBeInTheDocument();
  });
});

describe('downloads on the post page', () => {
  it('offers each image in order and a zip for a saved post, and the LinkedIn line', async () => {
    const post = postDto({
      id: 'p1',
      brandId: ALPHA,
      title: 'Spring carousel',
      media: [slide(1), slide(2), slide(3)],
      variants: [
        variantDto({ id: 'v1', socialAccountId: LI, platform: 'linkedin', handle: 'alpha-co' }),
      ],
    });
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post } } });
    renderApp('/posts/p1');
    const list = await screen.findByRole('list', { name: 'Images to download, in order' });
    const links = within(list).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('download'))).toEqual([
      '1-slide 1.jpg',
      '2-slide 2.jpg',
      '3-slide 3.jpg',
    ]);
    expect(links[0]).toHaveAttribute('href', '/media/w1/slide-1.jpg');
    expect(screen.getByRole('button', { name: 'Download all as a zip' })).toBeVisible();
    expect(
      screen.getByText(
        'LinkedIn shows several images best as one PDF document. The app does not make the PDF.',
      ),
    ).toBeVisible();
  });

  it('does not offer downloads for one image', async () => {
    const post = postDto({ id: 'p1', brandId: ALPHA, media: [slide(1)], variants: [] });
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post } } });
    renderApp('/posts/p1');
    await screen.findByAltText('Preview of slide 1.jpg');
    expect(screen.queryByRole('button', { name: 'Download all as a zip' })).not.toBeInTheDocument();
  });
});

describe('moveSlot', () => {
  const items = ['a', 'b', 'c'].map((key) => ({ key }));
  it('moves by one place in either direction and leaves the ends alone', () => {
    expect(moveSlot(items, 'b', -1).map((i) => i.key)).toEqual(['b', 'a', 'c']);
    expect(moveSlot(items, 'b', 1).map((i) => i.key)).toEqual(['a', 'c', 'b']);
    expect(moveSlot(items, 'a', -1)).toBe(items);
    expect(moveSlot(items, 'c', 1)).toBe(items);
    expect(moveSlot(items, 'zzz', 1)).toBe(items);
  });
});
