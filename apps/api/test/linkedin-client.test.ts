import { describe, expect, it } from 'vitest';
import {
  LINKEDIN_VERSION,
  LinkedInError,
  classifyLinkedInError,
  createLinkedInClient,
} from '../src/linkedin/client.js';
import { FakeLinkedIn, IMAGE_URN, ORG_URN, UPLOAD_URL, linkedInError } from './fake-linkedin.js';

const TOKEN = 'LINKEDIN-TOKEN-SECRET-VALUE';

function setup(): { fake: FakeLinkedIn; client: ReturnType<typeof createLinkedInClient> } {
  const fake = new FakeLinkedIn();
  return { fake, client: createLinkedInClient({ fetch: fake.fetch }) };
}

async function failure(promise: Promise<unknown>): Promise<LinkedInError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof LinkedInError) return error;
    throw error;
  }
  throw new Error('Expected the call to fail.');
}

describe('LinkedIn client', () => {
  it('sends the version, protocol and bearer headers, and never puts the token in the URL', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/posts', { status: 201, headers: { 'x-restli-id': 'urn:li:share:1' } });
    await client.createPost(TOKEN, { author: ORG_URN, commentary: 'Hello', imageUrn: null });
    const call = fake.calls[0];
    expect(call?.headers.get('linkedin-version')).toBe(LINKEDIN_VERSION);
    expect(call?.headers.get('x-restli-protocol-version')).toBe('2.0.0');
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(call?.query.toString()).not.toContain(TOKEN);
  });

  it('uses one API version constant, in YYYYMM form', () => {
    expect(LINKEDIN_VERSION).toMatch(/^20\d\d(0[1-9]|1[0-2])$/);
  });

  it('creates a text post and reads the post URN from x-restli-id', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/posts', { status: 201, headers: { 'x-restli-id': 'urn:li:share:99' } });
    const id = await client.createPost(TOKEN, {
      author: ORG_URN,
      commentary: 'Hi',
      imageUrn: null,
    });
    expect(id).toBe('urn:li:share:99');
    expect(fake.calls[0]?.body).toEqual({
      author: ORG_URN,
      commentary: 'Hi',
      visibility: 'PUBLIC',
      distribution: {
        feedDistribution: 'MAIN_FEED',
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    });
  });

  it('creates an image post with the image URN as media', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/posts', { status: 201, headers: { 'x-restli-id': 'urn:li:share:100' } });
    await client.createPost(TOKEN, { author: ORG_URN, commentary: 'Pic', imageUrn: IMAGE_URN });
    expect(fake.calls[0]?.body).toMatchObject({ content: { media: { id: IMAGE_URN } } });
  });

  it('returns undefined when a created post carries no id header', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/posts', { status: 201 });
    expect(
      await client.createPost(TOKEN, { author: ORG_URN, commentary: 'x', imageUrn: null }),
    ).toBe(undefined);
  });

  it('initialises an image upload for the organisation', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/images', { body: { value: { uploadUrl: UPLOAD_URL, image: IMAGE_URN } } });
    const slot = await client.initializeImageUpload(TOKEN, ORG_URN);
    expect(slot).toEqual({ uploadUrl: UPLOAD_URL, imageUrn: IMAGE_URN });
    expect(fake.calls[0]?.query.get('action')).toBe('initializeUpload');
    expect(fake.calls[0]?.body).toEqual({ initializeUploadRequest: { owner: ORG_URN } });
  });

  it('fails when initialising gives no upload address', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/images', { body: { value: {} } });
    const error = await failure(client.initializeImageUpload(TOKEN, ORG_URN));
    expect(error.kind).toBe('api');
  });

  it('puts the image bytes to the upload address with the bearer token', async () => {
    const { fake, client } = setup();
    fake.on('PUT', '/dms-uploads/C4E10AQFoyyAjHPMQuQ/uploaded-image/0', { status: 201 });
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    await client.uploadImage(TOKEN, UPLOAD_URL, bytes, 'image/jpeg');
    const call = fake.calls[0];
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(call?.headers.get('content-type')).toBe('image/jpeg');
    expect(call?.body).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('refuses to send the token to an address that is not on linkedin.com', async () => {
    const { fake, client } = setup();
    const error = await failure(
      client.uploadImage(TOKEN, 'https://evil.example/upload', new ArrayBuffer(1), 'image/jpeg'),
    );
    expect(error.message).not.toContain(TOKEN);
    expect(fake.calls).toHaveLength(0);
    const lookalike = await failure(
      client.uploadImage(
        TOKEN,
        'https://linkedin.com.evil.example/x',
        new ArrayBuffer(1),
        'image/jpeg',
      ),
    );
    expect(lookalike.kind).toBe('api');
    expect(fake.calls).toHaveLength(0);
  });

  it('reads an image status, and calls an unknown one UNKNOWN', async () => {
    const { fake, client } = setup();
    fake.on(
      'GET',
      `/images/${IMAGE_URN}`,
      { body: { status: 'AVAILABLE' } },
      { body: { status: 'SOMETHING_NEW' } },
    );
    expect(await client.imageStatus(TOKEN, IMAGE_URN)).toBe('AVAILABLE');
    expect(await client.imageStatus(TOKEN, IMAGE_URN)).toBe('UNKNOWN');
  });

  it('lists recent posts with the author finder', async () => {
    const { fake, client } = setup();
    fake.on('GET', '/posts', {
      body: {
        elements: [
          {
            id: 'urn:li:share:1',
            author: ORG_URN,
            commentary: 'Text',
            lifecycleState: 'PUBLISHED',
            createdAt: 1_700_000_000_000,
            content: { media: { id: IMAGE_URN } },
          },
          { notAPost: true },
        ],
      },
    });
    const posts = await client.recentPosts(TOKEN, ORG_URN, 10);
    expect(posts).toEqual([
      {
        id: 'urn:li:share:1',
        author: ORG_URN,
        commentary: 'Text',
        lifecycleState: 'PUBLISHED',
        createdAt: 1_700_000_000_000,
        imageUrn: IMAGE_URN,
      },
    ]);
    const call = fake.calls[0];
    expect(call?.query.get('q')).toBe('author');
    expect(call?.query.get('author')).toBe(ORG_URN);
    expect(call?.headers.get('x-restli-method')).toBe('FINDER');
  });

  it('returns null for a post that does not exist', async () => {
    const { fake, client } = setup();
    fake.on('GET', '/posts/urn:li:share:7', linkedInError(404, 'Not found'));
    expect(await client.getPost(TOKEN, 'urn:li:share:7')).toBeNull();
  });

  it('deletes a post', async () => {
    const { fake, client } = setup();
    fake.on('DELETE', '/posts/urn:li:share:8', { status: 204 });
    await client.deletePost(TOKEN, 'urn:li:share:8');
    expect(fake.calls[0]?.headers.get('x-restli-method')).toBe('DELETE');
    expect(fake.calls[0]?.method).toBe('DELETE');
  });

  it('lists administered organisations with their names, treating showcase pages as organisations', async () => {
    const { fake, client } = setup();
    fake.on('GET', '/organizationAcls', {
      body: {
        elements: [
          { role: 'ADMINISTRATOR', state: 'APPROVED', organization: 'urn:li:organization:11' },
          { role: 'ADMINISTRATOR', state: 'APPROVED', organization: 'urn:li:organizationBrand:22' },
          {
            role: 'ADMINISTRATOR',
            state: 'APPROVED',
            organizationTarget: 'urn:li:organization:11',
          },
          { role: 'ADMINISTRATOR', state: 'APPROVED', organization: 'urn:li:person:bad' },
        ],
      },
    });
    fake.on('GET', '/organizationsLookup', {
      body: {
        results: {
          '11': {
            localizedName: 'Company',
            vanityName: 'company',
            primaryOrganizationType: 'NONE',
          },
          '22': {
            localizedName: 'Showcase',
            vanityName: 'showcase',
            primaryOrganizationType: 'BRAND',
          },
        },
      },
    });
    const organisations = await client.administeredOrganisations(TOKEN);
    expect(organisations).toEqual([
      {
        urn: 'urn:li:organization:11',
        id: '11',
        name: 'Company',
        vanityName: 'company',
        primaryType: 'NONE',
      },
      {
        urn: 'urn:li:organization:22',
        id: '22',
        name: 'Showcase',
        vanityName: 'showcase',
        primaryType: 'BRAND',
      },
    ]);
    const acl = fake.calls[0];
    expect(acl?.query.get('q')).toBe('roleAssignee');
    expect(acl?.query.get('role')).toBe('ADMINISTRATOR');
    expect(fake.calls[1]?.query.get('ids')).toBe('List(11,22)');
  });

  describe('errors', () => {
    it('keeps LinkedIn text, never the token, and records the status', async () => {
      const { fake, client } = setup();
      fake.on('POST', '/posts', linkedInError(403, `Not enough permissions Bearer ${TOKEN}`));
      const error = await failure(
        client.createPost(TOKEN, { author: ORG_URN, commentary: 'x', imageUrn: null }),
      );
      expect(error.httpStatus).toBe(403);
      expect(error.message).not.toContain(TOKEN);
    });

    it('turns a timeout and a network failure into their own kinds', async () => {
      const { fake, client } = setup();
      fake.on('POST', '/posts', { throws: 'timeout' });
      const timeout = await failure(
        client.createPost(TOKEN, { author: ORG_URN, commentary: 'x', imageUrn: null }),
      );
      expect(timeout.kind).toBe('timeout');
      fake.on('POST', '/posts', { throws: 'network' });
      const network = await failure(
        client.createPost(TOKEN, { author: ORG_URN, commentary: 'x', imageUrn: null }),
      );
      expect(network.kind).toBe('network');
    });

    it('classifies failures', () => {
      const api = (status: number): LinkedInError => new LinkedInError('api', 'x', status);
      expect(classifyLinkedInError(api(401))).toBe('token');
      expect(classifyLinkedInError(api(403))).toBe('permission');
      expect(classifyLinkedInError(api(429))).toBe('rate_limit');
      expect(classifyLinkedInError(api(409))).toBe('transient');
      expect(classifyLinkedInError(api(500))).toBe('transient');
      expect(classifyLinkedInError(api(503))).toBe('transient');
      expect(classifyLinkedInError(api(400))).toBe('rejected');
      expect(classifyLinkedInError(api(422))).toBe('rejected');
      expect(classifyLinkedInError(new LinkedInError('timeout', 'x'))).toBe('transient');
      expect(classifyLinkedInError(new LinkedInError('network', 'x'))).toBe('transient');
    });
  });
});
