import { beforeEach, describe, expect, it } from 'vitest';
import { createLinkedInClient } from '../src/linkedin/client.js';
import type { LogFields, Logger } from '../src/logger.js';
import {
  createLinkedInProvider,
  fromLittleText,
  toLittleText,
} from '../src/publishing/linkedin-provider.js';
import type {
  LinkedInCredentials,
  LinkedInNotConnected,
  LinkedInProblem,
} from '../src/publishing/linkedin-provider.js';
import type {
  Checkpoint,
  PublishOutcome,
  PublishRequest,
  SocialProvider,
} from '../src/publishing/provider.js';
import { FakeLinkedIn, IMAGE_URN, ORG_URN, UPLOAD_URL, linkedInError } from './fake-linkedin.js';
import { imagesOf } from './publish-request.js';
import type { RequestOverrides } from './publish-request.js';

const TOKEN = 'LINKEDIN-TOKEN-SECRET-VALUE';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const CAPTION = 'A caption for the page';
const POST_URN = 'urn:li:share:6844785523593134080';
const IMAGE = {
  url: 'https://app.test/media/abc',
  publiclyReachable: true,
  width: 1200,
  height: 800,
};
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

let linkedin: FakeLinkedIn;
let logged: string[];
let problems: Array<[string, LinkedInProblem]>;
let credentialsResult: LinkedInCredentials | LinkedInNotConnected;

const capturingLogger: Logger = {
  info: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
  warn: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
  error: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
};

beforeEach(() => {
  linkedin = new FakeLinkedIn();
  logged = [];
  problems = [];
  credentialsResult = { organisationUrn: ORG_URN, accessToken: TOKEN };
});

function provider(): SocialProvider {
  return createLinkedInProvider({
    client: createLinkedInClient({ fetch: linkedin.fetch }),
    credentials: () => Promise.resolve(credentialsResult),
    fetch: linkedin.fetch,
    logger: capturingLogger,
    reportProblem: (accountId, problem) => void problems.push([accountId, problem]),
    now: () => NOW,
    sleep: () => Promise.resolve(),
  });
}

interface Saved {
  readonly request: PublishRequest;
  readonly saved: Checkpoint[];
}

function request(overrides: RequestOverrides = {}): Saved {
  const saved: Checkpoint[] = [];
  return {
    saved,
    request: {
      variantId: 'variant-1',
      account: {
        id: 'account-1',
        platform: 'linkedin',
        handle: 'company',
        connectionStatus: 'connected',
      },
      caption: CAPTION,
      checkpoint: null,
      saveCheckpoint: (checkpoint) => {
        saved.push(checkpoint);
        return Promise.resolve();
      },
      ...imagesOf(overrides, null),
    },
  };
}

function whenImageWorks(): void {
  linkedin
    .on('GET', '/media/abc', { bytes: JPEG, headers: { 'content-type': 'image/jpeg' } })
    .on('POST', '/images', { body: { value: { uploadUrl: UPLOAD_URL, image: IMAGE_URN } } })
    .on('PUT', '/dms-uploads/C4E10AQFoyyAjHPMQuQ/uploaded-image/0', { status: 201 })
    .on('GET', `/images/${IMAGE_URN}`, { body: { status: 'AVAILABLE' } });
}

function post(
  id: string,
  extra: Partial<{
    commentary: string;
    createdAt: number;
    lifecycleState: string;
    image: string;
  }> = {},
): Record<string, unknown> {
  return {
    id,
    author: ORG_URN,
    commentary: extra.commentary ?? '',
    lifecycleState: extra.lifecycleState ?? 'PUBLISHED',
    createdAt: extra.createdAt ?? NOW.getTime() + 1000,
    ...(extra.image === undefined ? {} : { content: { media: { id: extra.image } } }),
  };
}

const created = (id: string = POST_URN) => ({ status: 201, headers: { 'x-restli-id': id } });

function expectKind<K extends PublishOutcome['kind']>(
  outcome: PublishOutcome,
  kind: K,
): Extract<PublishOutcome, { kind: K }> {
  expect(outcome.kind).toBe(kind);
  return outcome as Extract<PublishOutcome, { kind: K }>;
}

describe('text posts', () => {
  it('posts as the organisation and returns the post and its address', async () => {
    linkedin.on('POST', '/posts', created());
    const { request: req, saved } = request();
    const outcome = expectKind(await provider().publish(req), 'published');
    expect(outcome.externalPostId).toBe(POST_URN);
    expect(outcome.permalink).toBe(`https://www.linkedin.com/feed/update/${POST_URN}/`);
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
    expect(linkedin.callsTo('POST', '/posts')[0]?.body).toMatchObject({
      author: ORG_URN,
      commentary: CAPTION,
      visibility: 'PUBLIC',
      lifecycleState: 'PUBLISHED',
    });
    expect(saved[0]).toMatchObject({ stage: 'publishing', kind: 'text' });
    expect(saved[saved.length - 1]).toMatchObject({ stage: 'created', postId: POST_URN });
  });

  it('records the checkpoint before the public call', async () => {
    const order: string[] = [];
    linkedin.on('POST', '/posts', () => {
      order.push('post');
      return created();
    });
    const { request: req } = request({
      saveCheckpoint: (checkpoint) => {
        order.push(`checkpoint:${checkpoint['stage']}`);
        return Promise.resolve();
      },
    });
    await provider().publish(req);
    expect(order.slice(0, 2)).toEqual(['checkpoint:publishing', 'post']);
  });

  it('escapes characters LinkedIn reserves, keeping hashtags', async () => {
    linkedin.on('POST', '/posts', created());
    const { request: req } = request({ caption: 'Hello (world) @you #launch C# *bold*' });
    await provider().publish(req);
    expect(linkedin.callsTo('POST', '/posts')[0]?.body).toMatchObject({
      commentary: 'Hello \\(world\\) \\@you #launch C\\# \\*bold\\*',
    });
  });

  it('reads escaped text back to what was typed', () => {
    const typed = 'Hello (world) @you #launch C# *bold* a_b {x} a|b';
    expect(fromLittleText(toLittleText(typed))).toBe(typed);
    expect(fromLittleText('Go {hashtag|\\#|coding}')).toBe('Go #coding');
  });

  it('refuses an empty or too long caption without calling LinkedIn', async () => {
    expectKind(await provider().publish(request({ caption: '   ' }).request), 'rejected');
    expectKind(
      await provider().publish(request({ caption: 'a'.repeat(3001) }).request),
      'rejected',
    );
    expect(linkedin.calls).toHaveLength(0);
  });
});

describe('connection problems', () => {
  it('reports not connected when there are no credentials', async () => {
    credentialsResult = { kind: 'not_connected', message: 'No page is linked.' };
    const outcome = expectKind(await provider().publish(request().request), 'not_connected');
    expect(outcome.message).toBe('No page is linked.');
    expect(linkedin.calls).toHaveLength(0);
  });

  it('rejects an organisation that is not an organisation URN', async () => {
    credentialsResult = { organisationUrn: 'urn:li:person:abc', accessToken: TOKEN };
    expectKind(await provider().publish(request().request), 'not_connected');
    expect(linkedin.calls).toHaveLength(0);
  });

  it('does not send an expired token, and says so', async () => {
    credentialsResult = {
      organisationUrn: ORG_URN,
      accessToken: TOKEN,
      expiresAt: new Date(NOW.getTime() - 1000),
    };
    expectKind(await provider().publish(request().request), 'not_connected');
    expect(problems).toEqual([['account-1', 'token']]);
    expect(linkedin.calls).toHaveLength(0);
  });

  it('treats 401 as a reconnect, with no search for the post', async () => {
    linkedin.on('POST', '/posts', linkedInError(401, 'Invalid access token'));
    expectKind(await provider().publish(request().request), 'not_connected');
    expect(problems).toEqual([['account-1', 'token']]);
    expect(linkedin.callsTo('GET', '/posts')).toHaveLength(0);
  });

  it('treats 403 as a missing permission', async () => {
    linkedin.on('POST', '/posts', linkedInError(403, 'ACCESS_DENIED'));
    const outcome = expectKind(await provider().publish(request().request), 'not_connected');
    expect(outcome.message).toContain('w_organization_social');
    expect(problems).toEqual([['account-1', 'permission']]);
  });

  it('retries after 429 without searching', async () => {
    linkedin.on('POST', '/posts', linkedInError(429, 'Too many requests'));
    expectKind(await provider().publish(request().request), 'retry');
    expect(linkedin.callsTo('GET', '/posts')).toHaveLength(0);
  });

  it('rejects a post LinkedIn refuses as invalid', async () => {
    linkedin.on('POST', '/posts', linkedInError(422, 'Unprocessable'));
    const outcome = expectKind(await provider().publish(request().request), 'rejected');
    expect(outcome.message).toContain('Unprocessable');
  });
});

describe('image posts', () => {
  it('downloads, uploads, waits for the image, then posts it', async () => {
    whenImageWorks();
    linkedin.on('POST', '/posts', created());
    const { request: req, saved } = request({ image: IMAGE });
    expectKind(await provider().publish(req), 'published');
    expect(
      linkedin.callsTo('PUT', '/dms-uploads/C4E10AQFoyyAjHPMQuQ/uploaded-image/0')[0]?.body,
    ).toEqual(JPEG);
    expect(linkedin.callsTo('POST', '/posts')[0]?.body).toMatchObject({
      content: { media: { id: IMAGE_URN } },
    });
    expect(saved.map((s) => s['stage'])).toEqual(['image_uploaded', 'publishing', 'created']);
    expect(saved[1]).toMatchObject({ imageUrn: IMAGE_URN, kind: 'image' });
  });

  it('reuses an image already uploaded by an earlier attempt', async () => {
    linkedin
      .on('GET', `/images/${IMAGE_URN}`, { body: { status: 'AVAILABLE' } })
      .on('POST', '/posts', created());
    const { request: req } = request({
      image: IMAGE,
      checkpoint: { stage: 'image_uploaded', imageUrn: IMAGE_URN },
    });
    expectKind(await provider().publish(req), 'published');
    expect(linkedin.callsTo('POST', '/images')).toHaveLength(0);
    expect(linkedin.callsTo('GET', '/media/abc')).toHaveLength(0);
  });

  it('waits while LinkedIn processes the image', async () => {
    whenImageWorks();
    linkedin
      .on(
        'GET',
        `/images/${IMAGE_URN}`,
        { body: { status: 'PROCESSING' } },
        { body: { status: 'AVAILABLE' } },
      )
      .on('POST', '/posts', created());
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'published');
    expect(linkedin.callsTo('GET', `/images/${IMAGE_URN}`)).toHaveLength(2);
  });

  it('retries, keeping the image, when it is still processing', async () => {
    whenImageWorks();
    linkedin.on('GET', `/images/${IMAGE_URN}`, { body: { status: 'PROCESSING' } });
    const { request: req, saved } = request({ image: IMAGE });
    expectKind(await provider().publish(req), 'retry');
    expect(saved).toEqual([{ stage: 'image_uploaded', imageUrn: IMAGE_URN }]);
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(0);
  });

  it('rejects an image LinkedIn cannot process', async () => {
    whenImageWorks();
    linkedin.on('GET', `/images/${IMAGE_URN}`, { body: { status: 'PROCESSING_FAILED' } });
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'rejected');
  });

  it('retries when the image cannot be downloaded for now, and rejects when it never can', async () => {
    linkedin.on('GET', '/media/abc', { status: 503 });
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'retry');
    linkedin.on('GET', '/media/abc', { status: 404 });
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'rejected');
    linkedin.on('GET', '/media/abc', { throws: 'network' });
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'retry');
  });

  it('rejects something that is not a JPEG or PNG', async () => {
    linkedin.on('GET', '/media/abc', { bytes: JPEG, headers: { 'content-type': 'text/html' } });
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'rejected');
  });

  it('retries when the upload itself fails temporarily', async () => {
    linkedin
      .on('GET', '/media/abc', { bytes: JPEG, headers: { 'content-type': 'image/jpeg' } })
      .on('POST', '/images', { body: { value: { uploadUrl: UPLOAD_URL, image: IMAGE_URN } } })
      .on('PUT', '/dms-uploads/C4E10AQFoyyAjHPMQuQ/uploaded-image/0', { status: 503 });
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'retry');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(0);
  });
});

describe('an unclear result', () => {
  const unclear = [{ status: 503 }, { throws: 'timeout' }, { throws: 'network' }] as const;

  for (const reply of unclear) {
    it(`finds a text post that was made (${JSON.stringify(reply)}) and never sends twice`, async () => {
      linkedin.on('POST', '/posts', reply);
      linkedin.on('GET', '/posts', {
        body: { elements: [post('urn:li:share:55', { commentary: CAPTION })] },
      });
      const outcome = expectKind(await provider().publish(request().request), 'published');
      expect(outcome.externalPostId).toBe('urn:li:share:55');
      expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
    });
  }

  it('finds an image post by its image, whatever the text reads back as', async () => {
    whenImageWorks();
    linkedin.on('POST', '/posts', { throws: 'timeout' });
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:56', { commentary: 'odd', image: IMAGE_URN })] },
    });
    const outcome = expectKind(
      await provider().publish(request({ image: IMAGE }).request),
      'published',
    );
    expect(outcome.externalPostId).toBe('urn:li:share:56');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
  });

  it('matches escaped text as it is read back', async () => {
    linkedin.on('POST', '/posts', { status: 503 });
    linkedin.on('GET', '/posts', {
      body: {
        elements: [post('urn:li:share:57', { commentary: 'Hi \\(there\\) {hashtag|\\#|go}' })],
      },
    });
    const outcome = expectKind(
      await provider().publish(request({ caption: 'Hi (there) #go' }).request),
      'published',
    );
    expect(outcome.externalPostId).toBe('urn:li:share:57');
  });

  it('retries only after looking twice and finding nothing', async () => {
    linkedin.on('POST', '/posts', { status: 503 });
    linkedin.on('GET', '/posts', {
      body: {
        elements: [
          post('urn:li:share:1', { commentary: 'old', createdAt: NOW.getTime() - 3_600_000 }),
        ],
      },
    });
    expectKind(await provider().publish(request().request), 'retry');
    expect(linkedin.callsTo('GET', '/posts')).toHaveLength(2);
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
  });

  it('is uncertain when other posts appeared that could be ours', async () => {
    linkedin.on('POST', '/posts', { throws: 'timeout' });
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:2', { commentary: 'something else' })] },
    });
    expectKind(await provider().publish(request().request), 'uncertain');
  });

  it('ignores a post that failed to publish', async () => {
    linkedin.on('POST', '/posts', { status: 503 });
    linkedin.on('GET', '/posts', {
      body: {
        elements: [
          post('urn:li:share:3', { commentary: CAPTION, lifecycleState: 'PUBLISH_FAILED' }),
        ],
      },
    });
    expectKind(await provider().publish(request().request), 'retry');
  });

  it('is uncertain when the page cannot be read', async () => {
    linkedin.on('POST', '/posts', { status: 503 });
    linkedin.on('GET', '/posts', linkedInError(403, 'ACCESS_DENIED'));
    expectKind(await provider().publish(request().request), 'uncertain');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
  });

  it('never retries a post LinkedIn accepted without naming it', async () => {
    linkedin.on('POST', '/posts', { status: 201 });
    linkedin.on('GET', '/posts', { body: { elements: [] } });
    expectKind(await provider().publish(request().request), 'uncertain');
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:58', { commentary: CAPTION })] },
    });
    const outcome = expectKind(await provider().publish(request().request), 'published');
    expect(outcome.externalPostId).toBe('urn:li:share:58');
  });
});

describe('recover', () => {
  const stored = (extra: Record<string, string> = {}): Checkpoint => ({
    stage: 'publishing',
    startedAt: String(NOW.getTime()),
    kind: 'text',
    ...extra,
  });

  function recover(checkpoint: Checkpoint | null): ReturnType<SocialProvider['recover']> {
    const { request: req } = request({ checkpoint });
    return provider().recover(req);
  }

  it('says nothing was published when nothing was recorded', async () => {
    expect(await recover(null)).toEqual({ kind: 'not_published' });
    expect(await recover({ stage: 'image_uploaded', imageUrn: IMAGE_URN })).toEqual({
      kind: 'not_published',
    });
    expect(linkedin.calls).toHaveLength(0);
  });

  it('finds the post on the page', async () => {
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:60', { commentary: CAPTION })] },
    });
    expect(await recover(stored())).toMatchObject({
      kind: 'published',
      externalPostId: 'urn:li:share:60',
    });
  });

  it('asks for the post directly when its ID was recorded', async () => {
    linkedin.on('GET', `/posts/${POST_URN}`, { body: post(POST_URN, { commentary: CAPTION }) });
    expect(await recover(stored({ stage: 'created', postId: POST_URN }))).toMatchObject({
      kind: 'published',
      externalPostId: POST_URN,
    });
    expect(linkedin.callsTo('GET', '/posts')).toHaveLength(0);
  });

  it('falls back to the list when the recorded post is gone', async () => {
    linkedin.on('GET', `/posts/${POST_URN}`, linkedInError(404, 'Not found'));
    linkedin.on('GET', '/posts', { body: { elements: [] } });
    expect(await recover(stored({ stage: 'created', postId: POST_URN }))).toEqual({
      kind: 'not_published',
    });
  });

  it('matches an image post by its recorded image', async () => {
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:61', { image: IMAGE_URN })] },
    });
    expect(await recover(stored({ kind: 'image', imageUrn: IMAGE_URN }))).toMatchObject({
      kind: 'published',
      externalPostId: 'urn:li:share:61',
    });
  });

  it('is uncertain when the record is unreadable or LinkedIn cannot be asked', async () => {
    expect((await recover({ stage: 'mystery' })).kind).toBe('uncertain');
    linkedin.on('GET', '/posts', linkedInError(500, 'Server error'));
    expect((await recover(stored())).kind).toBe('uncertain');
    credentialsResult = { kind: 'not_connected', message: 'x' };
    expect((await recover(stored())).kind).toBe('uncertain');
  });
});

describe('secrets', () => {
  it('never puts the token in an outcome message or a log line', async () => {
    linkedin.on('POST', '/posts', linkedInError(503, `Failure for Bearer ${TOKEN}`));
    linkedin.on('GET', '/posts', linkedInError(500, `Failure for Bearer ${TOKEN}`));
    const outcome = await provider().publish(request().request);
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
    expect(logged.join('\n')).not.toContain(TOKEN);
  });
});
