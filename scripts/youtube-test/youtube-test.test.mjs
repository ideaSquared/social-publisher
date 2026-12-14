/* global fetch, URL, URLSearchParams, Buffer */
// Offline tests for youtube-test.mjs against a local fake server. Run: node --test scripts/youtube-test/
// Not run against real Google.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), 'youtube-test.mjs');
const state = {
  refreshOk: true,
  actualPrivacy: 'unlisted',
  received: null,
  initBody: null,
  initHeaders: null,
  verifier: null,
  challenge: null,
};
let server;
let base;
let dir;

const readBody = async (req) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
};

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const json = (code, obj, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === '/token') {
      const p = new URLSearchParams((await readBody(req)).toString());
      if (p.get('grant_type') === 'authorization_code') {
        const ok =
          p.get('code') === 'CODE1' &&
          createHash('sha256').update(p.get('code_verifier')).digest('base64url') ===
            state.challenge;
        if (!ok)
          return json(400, { error: 'invalid_grant', error_description: 'bad code or verifier' });
        return json(200, { access_token: 'AT0', refresh_token: 'RT1', scope: 'x' });
      }
      if (p.get('refresh_token') === 'RT1' && state.refreshOk)
        return json(200, { access_token: 'AT2' });
      return json(400, {
        error: 'invalid_grant',
        error_description: 'Token has been expired or revoked.',
      });
    }
    if (req.headers.authorization !== 'Bearer AT0' && req.headers.authorization !== 'Bearer AT2') {
      return json(401, { error: { message: 'bad token' } });
    }
    if (url.pathname === '/api/channels')
      return json(200, { items: [{ id: 'UC1', snippet: { title: 'My Channel' } }] });
    if (url.pathname === '/api/videos') {
      return json(200, {
        items: [
          {
            snippet: { title: 'T' },
            status: { privacyStatus: state.actualPrivacy, uploadStatus: 'uploaded' },
            processingDetails: { processingStatus: 'processing' },
          },
        ],
      });
    }
    if (url.pathname === '/upload/videos' && req.method === 'POST') {
      state.initBody = JSON.parse((await readBody(req)).toString());
      state.initHeaders = req.headers;
      if (state.initBody.status.privacyStatus === 'public') {
        return json(403, {
          error: { message: 'Forbidden thing', errors: [{ reason: 'forbidden' }] },
        });
      }
      res.writeHead(200, { Location: `${base}/session/1` });
      return res.end();
    }
    if (url.pathname === '/session/1' && req.method === 'PUT') {
      state.received = await readBody(req);
      return json(200, { id: 'VID123' });
    }
    json(404, {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = await mkdtemp(join(tmpdir(), 'yt-test-'));
  await copyFile(SRC, join(dir, 'youtube-test.mjs'));
  await writeFile(
    join(dir, 'client.json'),
    JSON.stringify({ installed: { client_id: 'cid', client_secret: 'SECRET' } }),
  );
});
after(() => server.close());

const env = () => ({
  ...process.env,
  PATH: dir + ':' + process.env.PATH, // never reaches a real xdg-open/open that would work
  YT_TEST_TOKEN_URL: `${base}/token`,
  YT_TEST_API_BASE: `${base}/api`,
  YT_TEST_UPLOAD_BASE: `${base}/upload`,
});
const run = (...args) =>
  new Promise((resolve) =>
    execFile(
      'node',
      [join(dir, 'youtube-test.mjs'), ...args],
      { env: env() },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }),
    ),
  );

test('check/upload without login fails clearly', async () => {
  const r = await run('check');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Run: node scripts\/youtube-test\/youtube-test\.mjs login/);
});

test('login: PKCE, state check, token exchange, channel list, 0600 file', async () => {
  const child = spawn('node', [join(dir, 'youtube-test.mjs'), 'login'], { env: env() });
  let out = '';
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const url = await new Promise((resolve) => {
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/https:\/\/accounts\.google\.com\S+/);
      if (m) resolve(new URL(m[0]));
    });
  });
  const q = url.searchParams;
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('access_type'), 'offline');
  assert.equal(q.get('prompt'), 'consent');
  assert.match(q.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.match(q.get('scope'), /youtube\.upload.*youtube\.readonly/);
  state.challenge = q.get('code_challenge');
  const redirect = new URL(q.get('redirect_uri'));
  // wrong state is rejected
  redirect.search = new URLSearchParams({ code: 'CODE1', state: 'wrong' }).toString();
  await fetch(redirect);
  const code = await new Promise((r) => child.on('close', r));
  assert.equal(code, 1);
  assert.match(err, /state/);

  // second attempt with correct state
  const child2 = spawn('node', [join(dir, 'youtube-test.mjs'), 'login'], { env: env() });
  let out2 = '';
  const url2 = await new Promise((resolve) => {
    child2.stdout.on('data', (d) => {
      out2 += d;
      const m = out2.match(/https:\/\/accounts\.google\.com\S+/);
      if (m) resolve(new URL(m[0]));
    });
  });
  state.challenge = url2.searchParams.get('code_challenge');
  const cb = new URL(url2.searchParams.get('redirect_uri'));
  cb.search = new URLSearchParams({
    code: 'CODE1',
    state: url2.searchParams.get('state'),
  }).toString();
  await fetch(cb);
  assert.equal(await new Promise((r) => child2.on('close', r)), 0);
  assert.match(out2, /My Channel/);
  assert.doesNotMatch(out2, /SECRET|RT1|AT0/);
  const tokens = JSON.parse(await readFile(join(dir, '.tokens.json'), 'utf8'));
  assert.equal(tokens.refresh_token, 'RT1');
  assert.equal((await stat(join(dir, '.tokens.json'))).mode & 0o777, 0o600);
});

test('upload streams file, sends headers and body, then checks (unlisted OK)', async () => {
  const file = join(dir, 'v.mp4');
  const data = Buffer.alloc(3 * 1024 * 1024 + 7, 'abc');
  await writeFile(file, data);
  const r = await run('upload', file, '--title', 'Hello');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /REFRESH OK/);
  assert.match(r.stdout, /watch\?v=VID123/);
  assert.match(r.stdout, /RESULT: The video is unlisted as requested\. The lock does not apply\./);
  assert.deepEqual(state.received, data);
  assert.equal(state.initBody.snippet.title, 'Hello');
  assert.equal(state.initBody.snippet.categoryId, '22');
  assert.equal(state.initBody.status.privacyStatus, 'unlisted');
  assert.equal(state.initBody.status.selfDeclaredMadeForKids, false);
  assert.equal(state.initHeaders['x-upload-content-length'], String(data.length));
  assert.equal(state.initHeaders['x-upload-content-type'], 'video/mp4');
  assert.doesNotMatch(r.stdout + r.stderr, /SECRET|RT1|AT2/);
});

test('check verdict: forced private', async () => {
  state.actualPrivacy = 'private';
  const r = await run('check');
  assert.equal(r.code, 0);
  assert.match(
    r.stdout,
    /RESULT: YouTube forced this video to private\. The lock still applies to this project\./,
  );
});

test('check verdict: unlisted as requested, explicit video id', async () => {
  state.actualPrivacy = 'unlisted';
  const r = await run('check', 'VID123');
  assert.match(r.stdout, /RESULT: The video is unlisted as requested/);
});

test('YouTube HTTP error and missing file', async () => {
  const file = join(dir, 'v.mp4');
  const r = await run('upload', file, '--privacy', 'public');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /HTTP 403/);
  assert.match(r.stderr, /Forbidden thing/);
  assert.match(r.stderr, /reason: forbidden/);
  const m = await run('upload', join(dir, 'nope.mp4'));
  assert.equal(m.code, 1);
  assert.match(m.stderr, /File not found/);
});

test('refresh failure invalid_grant', async () => {
  state.refreshOk = false;
  const r = await run('check');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /error: invalid_grant/);
  assert.match(r.stderr, /error_description: Token has been expired or revoked\./);
  assert.match(r.stderr, /expired or was revoked/);
  state.refreshOk = true;
});

test('missing client.json', async () => {
  const d2 = await mkdtemp(join(tmpdir(), 'yt-test2-'));
  await copyFile(SRC, join(d2, 'youtube-test.mjs'));
  const r = await new Promise((resolve) =>
    execFile('node', [join(d2, 'youtube-test.mjs'), 'login'], { env: env() }, (e, so, se) =>
      resolve({ code: e?.code, se }),
    ),
  );
  assert.equal(r.code, 1);
  assert.match(r.se, /Missing .*client\.json/);
});
