import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { numberedName, zipName } from './components/ImageDownloads.js';
import { attentionReply, mockApi, readyItemDto, sessionDto } from './test/mockApi.js';

const image = (n: number) => ({
  url: `/media/w1/s${n}.jpg`,
  filename: `slide ${n}.png`,
  width: 1080,
  height: 1350,
});

function renderReady(items: unknown[]) {
  const handle = mockApi({
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /attention': attentionReply({ readyToPost: items.length }),
    'GET /ready-to-post': { status: 200, body: { items, count: items.length } },
  });
  render(
    <MemoryRouter initialEntries={['/ready-to-post']}>
      <App />
    </MemoryRouter>,
  );
  return handle;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('file names', () => {
  it('number the images so they sort in posting order', () => {
    expect(numberedName(0, 3, 'slide 1.png')).toBe('1-slide 1.jpg');
    expect(numberedName(1, 12, 'a.jpeg')).toBe('02-a.jpg');
    expect(numberedName(0, 2, '.png')).toBe('1-image.jpg');
    expect(zipName('Spring: the big one!')).toBe('spring-the-big-one-images.zip');
    expect(zipName('')).toBe('post-images.zip');
  });
});

describe('Ready to post with several images', () => {
  const several = readyItemDto({
    platform: 'linkedin',
    handle: 'alpha-co',
    postFormat: 'carousel',
    title: 'Spring carousel',
    image: image(1),
    images: [image(1), image(2), image(3)],
  });

  it('offers each image in order, numbered, and one download for all of them', async () => {
    renderReady([several]);
    const list = await screen.findByRole('list', { name: 'Images to download, in order' });
    const links = within(list).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      'Download image 1 of 3',
      'Download image 2 of 3',
      'Download image 3 of 3',
    ]);
    expect(links.map((link) => link.getAttribute('download'))).toEqual([
      '1-slide 1.jpg',
      '2-slide 2.jpg',
      '3-slide 3.jpg',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/media/w1/s1.jpg',
      '/media/w1/s2.jpg',
      '/media/w1/s3.jpg',
    ]);
    expect(screen.getByRole('button', { name: 'Download all as a zip' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Download image' })).not.toBeInTheDocument();
  });

  it('says on LinkedIn that several images read best as a PDF, which the app does not make', async () => {
    renderReady([several]);
    expect(
      await screen.findByText(
        'LinkedIn shows several images best as one PDF document. The app does not make the PDF.',
      ),
    ).toBeVisible();
  });

  it('says nothing about a PDF for another platform', async () => {
    renderReady([readyItemDto({ ...several, platform: 'x', handle: 'alpha_x' })]);
    await screen.findByRole('list', { name: 'Images to download, in order' });
    expect(screen.queryByText(/one PDF document/)).not.toBeInTheDocument();
  });

  it('builds a zip in the browser from the images and downloads it', async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderReady([several]);
    const real = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/media/')) return new Response(new Uint8Array([0xff, 0xd8, 1, 2]));
      return (real as NonNullable<typeof real>)(input, init);
    });
    let zipBlob: Blob | undefined;
    const created = vi.fn((blob: Blob) => {
      zipBlob = blob;
      return 'blob:test-zip';
    });
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    let clicked: { download: string; href: string } | undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked = { download: this.download, href: this.href };
    });
    await user.click(await screen.findByRole('button', { name: 'Download all as a zip' }));
    await waitFor(() => expect(clicked).toBeDefined());
    expect(clicked?.download).toBe('spring-carousel-images.zip');
    expect(clicked?.href).toBe('blob:test-zip');
    expect(zipBlob?.type).toBe('application/zip');
    const bytes = new Uint8Array(await (zipBlob as Blob).arrayBuffer());
    const names = [...new TextDecoder().decode(bytes).matchAll(/\d-slide \d\.jpg/g)].map(
      (match) => match[0],
    );
    // Each name is written twice: in the file's own header and in the directory.
    expect(names).toEqual([
      '1-slide 1.jpg',
      '2-slide 2.jpg',
      '3-slide 3.jpg',
      '1-slide 1.jpg',
      '2-slide 2.jpg',
      '3-slide 3.jpg',
    ]);
    expect(await screen.findByText('The zip was made. Check your downloads.')).toBeInTheDocument();
    click.mockRestore();
  });

  it('says so, and points to the single downloads, when the zip cannot be made', async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderReady([several]);
    const real = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/media/')) return new Response('no', { status: 404 });
      return (real as NonNullable<typeof real>)(input, init);
    });
    await user.click(await screen.findByRole('button', { name: 'Download all as a zip' }));
    expect(
      await screen.findByText(
        'The zip could not be made. Download the images one at a time instead.',
      ),
    ).toBeInTheDocument();
  });

  it('keeps the single download for one image, as before', async () => {
    renderReady([readyItemDto()]);
    const link = await screen.findByRole('link', { name: 'Download image' });
    expect(link).toHaveAttribute('download', 'summer photo.jpg');
    expect(screen.queryByRole('button', { name: 'Download all as a zip' })).not.toBeInTheDocument();
  });
});
