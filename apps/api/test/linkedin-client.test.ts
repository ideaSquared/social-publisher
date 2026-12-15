import { describe, expect, it } from 'vitest';
import {
  LINKEDIN_VERSION,
  LinkedInError,
  classifyLinkedInError,
  createLinkedInClient,
} from '../src/linkedin/client.js';
import {
  FakeLinkedIn,
  IMAGE_URN,
  ORG_URN,
  UPLOAD_URL,
  VIDEO_URN,
  linkedInError,
  videoPartUrl,
} from './fake-linkedin.js';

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
    await client.createPost(TOKEN, {
      author: ORG_URN,
      commentary: 'Hello',
      content: { kind: 'none' },
    });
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
      content: { kind: 'none' },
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
    await client.createPost(TOKEN, {
      author: ORG_URN,
      commentary: 'Pic',
      content: { kind: 'media', id: IMAGE_URN },
    });
    expect(fake.calls[0]?.body).toMatchObject({ content: { media: { id: IMAGE_URN } } });
  });

  it('creates a multi-image post with every image in order', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/posts', { status: 201, headers: { 'x-restli-id': 'urn:li:ugcPost:1' } });
    await client.createPost(TOKEN, {
      author: ORG_URN,
      commentary: 'Pics',
      content: { kind: 'multiImage', ids: ['urn:li:image:A', 'urn:li:image:B'] },
    });
    expect(fake.calls[0]?.body).toMatchObject({
      content: { multiImage: { images: [{ id: 'urn:li:image:A' }, { id: 'urn:li:image:B' }] } },
    });
  });

  it('creates a video post with the video URN as media', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/posts', { status: 201, headers: { 'x-restli-id': 'urn:li:ugcPost:2' } });
    await client.createPost(TOKEN, {
      author: ORG_URN,
      commentary: 'Film',
      content: { kind: 'media', id: VIDEO_URN },
    });
    expect(fake.calls[0]?.body).toMatchObject({ content: { media: { id: VIDEO_URN } } });
  });

  it('returns undefined when a created post carries no id header', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/posts', { status: 201 });
    expect(
      await client.createPost(TOKEN, {
        author: ORG_URN,
        commentary: 'x',
        content: { kind: 'none' },
      }),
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
    await client.uploadImage(TOKEN, UPLOAD_URL, new Uint8Array([1, 2, 3]));
    const call = fake.calls[0];
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(call?.headers.get('content-type')).toBe('application/octet-stream');
    expect(call?.body).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('refuses to send the token to an address that is not on linkedin.com', async () => {
    const { fake, client } = setup();
    const error = await failure(
      client.uploadImage(TOKEN, 'https://evil.example/upload', new Uint8Array(1)),
    );
    expect(error.message).not.toContain(TOKEN);
    expect(fake.calls).toHaveLength(0);
    const lookalike = await failure(
      client.uploadImage(TOKEN, 'https://linkedin.com.evil.example/x', new Uint8Array(1)),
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
        mediaUrns: [IMAGE_URN],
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
    expect(await client.deletePost(TOKEN, 'urn:li:share:8')).toBe('deleted');
    expect(fake.calls[0]?.headers.get('x-restli-method')).toBe('DELETE');
    expect(fake.calls[0]?.method).toBe('DELETE');
  });

  it('lists the pages the member may post to, with names, treating showcase pages as organizations', async () => {
    const { fake, client } = setup();
    fake.on('GET', '/organizationAcls', {
      body: {
        elements: [
          { role: 'ADMINISTRATOR', state: 'APPROVED', organization: 'urn:li:organization:11' },
          {
            role: 'CONTENT_ADMINISTRATOR',
            state: 'APPROVED',
            organization: 'urn:li:organizationBrand:22',
          },
          { role: 'ANALYST', state: 'APPROVED', organizationTarget: 'urn:li:organization:33' },
          { role: 'ADMINISTRATOR', state: 'REQUESTED', organization: 'urn:li:organization:44' },
          { role: 'ADMINISTRATOR', state: 'APPROVED', organization: 'urn:li:person:bad' },
        ],
      },
    });
    fake.on('GET', '/organizations/11', {
      body: { localizedName: 'Company', vanityName: 'company', primaryOrganizationType: 'NONE' },
    });
    // A content admin is refused the admin-only lookup; the public lookup gives the name.
    fake.on('GET', '/organizations/22', linkedInError(403, 'Viewer does not have permission'));
    fake.on('GET', '/organizationsLookup', {
      body: {
        results: {
          '22': {
            localizedName: 'Showcase',
            vanityName: 'showcase',
            primaryOrganizationType: 'BRAND',
          },
        },
      },
    });
    const pages = await client.administeredPages(TOKEN);
    expect(pages).toEqual([
      {
        organizationId: '11',
        role: 'ADMINISTRATOR',
        name: 'Company',
        vanityName: 'company',
        primaryType: 'NONE',
      },
      {
        organizationId: '22',
        role: 'CONTENT_ADMINISTRATOR',
        name: 'Showcase',
        vanityName: 'showcase',
        primaryType: 'BRAND',
      },
    ]);
    const acl = fake.calls[0];
    expect(acl?.query.get('q')).toBe('roleAssignee');
    expect(acl?.query.get('state')).toBe('APPROVED');
    expect(acl?.query.get('role')).toBeNull();
    // One GET per page: BATCH_GET is not allowed in the development tier.
    expect(fake.callsTo('GET', '/organizationsLookup')[0]?.query.get('ids')).toBe('List(22)');
  });

  it('exchanges a code with the secret in the form body, never in the address', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/oauth/v2/accessToken', {
      body: { access_token: 'AT', expires_in: 5_184_000, scope: 'w_organization_social' },
    });
    const now = new Date('2026-12-15T00:00:00Z');
    const tokens = await client.exchangeCode(
      { clientId: 'id', clientSecret: 'SECRET' },
      'CODE',
      'https://app.test/api/v1/oauth/linkedin/callback',
      now,
    );
    expect(tokens.accessToken).toBe('AT');
    expect(tokens.refreshToken).toBeNull();
    expect(tokens.accessExpiresAt.toISOString()).toBe('2027-02-13T00:00:00.000Z');
    const call = fake.calls[0];
    expect(call?.query.toString()).toBe('');
    expect(call?.body).toMatchObject({
      grant_type: 'authorization_code',
      client_secret: 'SECRET',
      code: 'CODE',
    });
  });

  it('keeps a refresh token when LinkedIn gives one', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/oauth/v2/accessToken', {
      body: {
        access_token: 'AT',
        expires_in: 60,
        refresh_token: 'RT',
        refresh_token_expires_in: 120,
        scope: '',
      },
    });
    const now = new Date('2026-12-15T00:00:00Z');
    const tokens = await client.refresh({ clientId: 'id', clientSecret: 'S' }, 'RT', now);
    expect(tokens.refreshToken).toBe('RT');
    expect(tokens.refreshExpiresAt?.toISOString()).toBe('2026-12-15T00:02:00.000Z');
    expect(fake.calls[0]?.body).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'RT' });
  });

  it('reads an OAuth refusal as its error word', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/oauth/v2/accessToken', {
      status: 400,
      body: { error: 'invalid_request', error_description: 'The refresh token is invalid' },
    });
    const error = await failure(
      client.refresh({ clientId: 'id', clientSecret: 'S' }, 'RT', new Date()),
    );
    expect(error.oauthError).toBe('invalid_request');
    expect(error.message).toBe('The refresh token is invalid');
  });

  it('initialises a video upload and checks the parts cover the file', async () => {
    const { fake, client } = setup();
    fake.on(
      'POST',
      '/videos',
      {
        body: {
          value: {
            video: VIDEO_URN,
            uploadToken: '',
            uploadInstructions: [
              { uploadUrl: videoPartUrl(1), firstByte: 4194304, lastByte: 4999999 },
              { uploadUrl: videoPartUrl(0), firstByte: 0, lastByte: 4194303 },
            ],
          },
        },
      },
      {
        body: {
          value: {
            video: VIDEO_URN,
            uploadInstructions: [{ uploadUrl: videoPartUrl(0), firstByte: 0, lastByte: 10 }],
          },
        },
      },
    );
    const upload = await client.initializeVideoUpload(TOKEN, ORG_URN, 5_000_000);
    expect(upload.parts.map((part) => part.firstByte)).toEqual([0, 4194304]);
    expect(fake.calls[0]?.body).toEqual({
      initializeUploadRequest: {
        owner: ORG_URN,
        fileSizeBytes: 5_000_000,
        uploadCaptions: false,
        uploadThumbnail: false,
      },
    });
    const short = await failure(client.initializeVideoUpload(TOKEN, ORG_URN, 5_000_000));
    expect(short.message).toContain('upload instructions');
  });

  it('sends a video part without the token and returns its ETag', async () => {
    const { fake, client } = setup();
    fake.on('PUT', '/dms-uploads/C5505AQH-oV1qvnFtKA/uploadedVideo/0', {
      status: 200,
      headers: { etag: '/ambry-video/signedId/abc.bin' },
    });
    const etag = await client.uploadVideoPart(videoPartUrl(0), new Uint8Array([1, 2]));
    expect(etag).toBe('/ambry-video/signedId/abc.bin');
    expect(fake.calls[0]?.headers.get('authorization')).toBeNull();
  });

  it('finalises a video with the ETags in order', async () => {
    const { fake, client } = setup();
    fake.on('POST', '/videos', { status: 200, body: {} });
    await client.finalizeVideoUpload(TOKEN, VIDEO_URN, '', ['a', 'b']);
    expect(fake.calls[0]?.query.get('action')).toBe('finalizeUpload');
    expect(fake.calls[0]?.body).toEqual({
      finalizeUploadRequest: { video: VIDEO_URN, uploadToken: '', uploadedPartIds: ['a', 'b'] },
    });
  });

  describe('errors', () => {
    it('keeps LinkedIn text, never the token, and records the status', async () => {
      const { fake, client } = setup();
      fake.on('POST', '/posts', linkedInError(403, `Not enough permissions Bearer ${TOKEN}`));
      const error = await failure(
        client.createPost(TOKEN, { author: ORG_URN, commentary: 'x', content: { kind: 'none' } }),
      );
      expect(error.httpStatus).toBe(403);
      expect(error.message).not.toContain(TOKEN);
    });

    it('turns a timeout and a network failure into their own kinds', async () => {
      const { fake, client } = setup();
      fake.on('POST', '/posts', { throws: 'timeout' });
      const timeout = await failure(
        client.createPost(TOKEN, { author: ORG_URN, commentary: 'x', content: { kind: 'none' } }),
      );
      expect(timeout.kind).toBe('timeout');
      fake.on('POST', '/posts', { throws: 'network' });
      const network = await failure(
        client.createPost(TOKEN, { author: ORG_URN, commentary: 'x', content: { kind: 'none' } }),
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
