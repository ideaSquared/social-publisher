#!/usr/bin/env node
/* global fetch, console, URL, URLSearchParams, setTimeout, clearTimeout */
// Throwaway YouTube Data API test. Dependency-free: Node built-ins and global fetch only.
// See README.md in this directory.
//
// Test-only overrides (used by youtube-test.test.mjs against a local fake server):
//   YT_TEST_TOKEN_URL   replaces https://oauth2.googleapis.com/token
//   YT_TEST_API_BASE    replaces https://www.googleapis.com/youtube/v3
//   YT_TEST_UPLOAD_BASE replaces https://www.googleapis.com/upload/youtube/v3

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile, chmod } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import process from 'node:process';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const CLIENT_FILE = join(DIR, 'client.json');
const TOKENS_FILE = join(DIR, '.tokens.json');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = process.env.YT_TEST_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const API_BASE = process.env.YT_TEST_API_BASE || 'https://www.googleapis.com/youtube/v3';
const UPLOAD_BASE =
  process.env.YT_TEST_UPLOAD_BASE || 'https://www.googleapis.com/upload/youtube/v3';
const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

class Fail extends Error {}

function fail(message) {
  throw new Fail(message);
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    fail(`Could not read ${file}: ${e.message}`);
  }
}

async function loadClient() {
  const raw = await readJson(CLIENT_FILE);
  if (!raw) {
    fail(
      `Missing ${CLIENT_FILE}. Download the OAuth client JSON (type "Desktop app") from Google ` +
        'Cloud and save it at that path. See README.md.',
    );
  }
  const c = raw.installed || raw.web || raw;
  if (!c.client_id || !c.client_secret) {
    fail(`${CLIENT_FILE} does not contain client_id and client_secret.`);
  }
  return { clientId: c.client_id, clientSecret: c.client_secret };
}

async function loadTokens() {
  const t = await readJson(TOKENS_FILE);
  if (!t || !t.refresh_token) {
    fail(
      `No stored login found (${TOKENS_FILE}). Run: node scripts/youtube-test/youtube-test.mjs login`,
    );
  }
  return t;
}

async function saveTokens(tokens) {
  await writeFile(TOKENS_FILE, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  await chmod(TOKENS_FILE, 0o600);
}

async function postToken(params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

async function refreshAccessToken() {
  const client = await loadClient();
  const tokens = await loadTokens();
  const { res, body } = await postToken({
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: client.clientId,
    client_secret: client.clientSecret,
  });
  if (!res.ok || !body.access_token) {
    const lines = [
      'REFRESH FAILED: Google did not accept the stored refresh token.',
      `  error: ${body.error || `HTTP ${res.status}`}`,
      `  error_description: ${body.error_description || '(none)'}`,
    ];
    if (body.error === 'invalid_grant') {
      lines.push(
        '  invalid_grant means the login has expired or was revoked. Run "login" again and note how long the previous login lasted.',
      );
    }
    fail(lines.join('\n'));
  }
  tokens.access_token = body.access_token;
  tokens.last_refresh_at = new Date().toISOString();
  if (body.refresh_token) tokens.refresh_token = body.refresh_token;
  await saveTokens(tokens);
  console.log('REFRESH OK: the stored refresh token produced a new access token.');
  return { accessToken: body.access_token, tokens };
}

async function youtubeGet(accessToken, path) {
  const res = await fetch(`${API_BASE}/${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return handleApi(res, `GET ${path.split('?')[0]}`);
}

async function handleApi(res, what) {
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const err = json && json.error;
    const reason = err && err.errors && err.errors[0] && err.errors[0].reason;
    fail(
      `YouTube API error on ${what}: HTTP ${res.status}\n` +
        `  message: ${(err && err.message) || text.slice(0, 300) || '(none)'}\n` +
        `  reason: ${reason || (err && err.status) || '(none)'}`,
    );
  }
  return json;
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(cmd, [url], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // ignore: the URL is printed for manual use
  }
}

const b64url = (buf) => buf.toString('base64url');

async function login() {
  const client = await loadClient();
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(16));

  let settle;
  const result = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const gotState = url.searchParams.get('state');
    let message = 'Login complete. You can close this tab and return to the terminal.';
    if (error) {
      message = `Login failed: ${error}`;
      settle.reject(new Fail(`Google returned an error on the redirect: ${error}`));
    } else if (gotState !== state) {
      message = 'Login failed: state mismatch.';
      settle.reject(new Fail('The "state" value on the redirect did not match. Login aborted.'));
    } else if (!code) {
      message = 'Login failed: no code.';
      settle.reject(new Fail('The redirect did not contain an authorisation code.'));
    } else {
      settle.resolve(code);
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;

  const authUrl = new URL(AUTH_URL);
  authUrl.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();

  console.log('Open this URL in a browser and sign in with the account that owns the channel:\n');
  console.log(authUrl.toString());
  console.log('\nWaiting for Google to redirect back (5 minute limit)...');
  openBrowser(authUrl.toString());

  const timer = setTimeout(
    () => settle.reject(new Fail('Timed out waiting for the login. Run "login" again.')),
    5 * 60 * 1000,
  );
  let code;
  try {
    code = await result;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections?.();
  }

  const { res, body } = await postToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    code_verifier: verifier,
  });
  if (!res.ok || !body.access_token) {
    fail(
      'Token exchange failed.\n' +
        `  error: ${body.error || `HTTP ${res.status}`}\n` +
        `  error_description: ${body.error_description || '(none)'}`,
    );
  }
  if (!body.refresh_token) {
    fail(
      'Google did not return a refresh token. Revoke this app at https://myaccount.google.com/permissions and run "login" again.',
    );
  }
  const tokens = {
    refresh_token: body.refresh_token,
    access_token: body.access_token,
    scope: body.scope,
    logged_in_at: new Date().toISOString(),
  };
  await saveTokens(tokens);
  console.log(`\nLogin OK. Tokens saved to ${TOKENS_FILE} (mode 0600).`);

  const channels = await youtubeGet(body.access_token, 'channels?part=snippet&mine=true');
  const items = (channels && channels.items) || [];
  if (items.length === 0) {
    console.log(
      'WARNING: this login has no YouTube channel. Log in again and choose the account or Brand Account that owns the channel.',
    );
  } else {
    console.log('This login can upload to:');
    for (const c of items) console.log(`  - ${c.snippet.title} (channel id ${c.id})`);
  }
}

function contentTypeFor(file) {
  switch (extname(file).toLowerCase()) {
    case '.mp4':
      return 'video/mp4';
    case '.mov':
      return 'video/quicktime';
    case '.webm':
      return 'video/webm';
    default:
      return 'application/octet-stream';
  }
}

function parseUploadArgs(args) {
  const out = { file: null, privacy: 'unlisted', title: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--privacy') out.privacy = args[++i];
    else if (a === '--title') out.title = args[++i];
    else if (a.startsWith('--')) fail(`Unknown option: ${a}`);
    else if (!out.file) out.file = a;
    else fail(`Unexpected argument: ${a}`);
  }
  if (!out.file)
    fail('Usage: upload <path-to-video-file> [--privacy unlisted|private|public] [--title "..."]');
  if (!['unlisted', 'private', 'public'].includes(out.privacy)) {
    fail(`--privacy must be unlisted, private or public (got "${out.privacy}").`);
  }
  if (!out.title) out.title = `API test upload ${new Date().toISOString()}`;
  return out;
}

async function upload(args) {
  const opts = parseUploadArgs(args);
  let size;
  try {
    const s = await stat(opts.file);
    if (!s.isFile()) fail(`Not a file: ${opts.file}`);
    size = s.size;
  } catch (e) {
    if (e instanceof Fail) throw e;
    if (e.code === 'ENOENT') fail(`File not found: ${opts.file}`);
    fail(`Cannot read ${opts.file}: ${e.message}`);
  }
  if (size === 0) fail(`File is empty: ${opts.file}`);

  const { accessToken, tokens } = await refreshAccessToken();
  const type = contentTypeFor(opts.file);

  console.log(
    `Starting resumable upload (${size} bytes, ${type}, requested privacy: ${opts.privacy})...`,
  );
  const init = await fetch(`${UPLOAD_BASE}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(size),
      'X-Upload-Content-Type': type,
    },
    body: JSON.stringify({
      snippet: { title: opts.title, description: 'Test upload. Safe to delete.', categoryId: '22' },
      status: { privacyStatus: opts.privacy, selfDeclaredMadeForKids: false },
    }),
  });
  if (!init.ok) await handleApi(init, 'POST videos?uploadType=resumable');
  const location = init.headers.get('location');
  if (!location) fail('YouTube did not return an upload URL (no Location header).');

  console.log('Sending file...');
  const put = await fetch(location, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Length': String(size),
      'Content-Type': type,
    },
    body: Readable.toWeb(createReadStream(opts.file)),
    duplex: 'half',
  });
  const video = await handleApi(put, 'PUT upload');
  if (!video || !video.id) fail('Upload finished but the response contained no video id.');

  tokens.last_video_id = video.id;
  tokens.last_requested_privacy = opts.privacy;
  await saveTokens(tokens);

  console.log(`Uploaded. Video id: ${video.id}`);
  console.log(`https://www.youtube.com/watch?v=${video.id}\n`);
  await check([video.id], { skipRefresh: true, accessToken, tokens });
}

async function check(args, preset) {
  let accessToken;
  let tokens;
  if (preset && preset.skipRefresh) {
    ({ accessToken, tokens } = preset);
  } else {
    ({ accessToken, tokens } = await refreshAccessToken());
  }
  const id = args[0] || tokens.last_video_id;
  if (!id) fail('No video id given and no previous upload recorded. Run: check <videoId>');

  const data = await youtubeGet(
    accessToken,
    `videos?part=status,snippet,processingDetails&id=${encodeURIComponent(id)}`,
  );
  const video = data && data.items && data.items[0];
  if (!video) {
    fail(
      `YouTube returned no video for id ${id}. It may have been deleted, or belong to another channel.`,
    );
  }
  const st = video.status || {};
  const requested =
    args[0] && args[0] !== tokens.last_video_id ? null : tokens.last_requested_privacy;
  console.log(`Video id:          ${id}`);
  console.log(`Title:             ${video.snippet && video.snippet.title}`);
  console.log(`Requested privacy: ${requested || '(unknown)'}`);
  console.log(`Actual privacy:    ${st.privacyStatus}`);
  console.log(`Upload status:     ${st.uploadStatus}`);
  if (st.rejectionReason) console.log(`Rejection reason:  ${st.rejectionReason}`);
  if (st.failureReason) console.log(`Failure reason:    ${st.failureReason}`);
  const pd = video.processingDetails;
  if (pd) console.log(`Processing status: ${pd.processingStatus}`);

  if (st.privacyStatus === 'private' && requested && requested !== 'private') {
    console.log(
      '\nRESULT: YouTube forced this video to private. The lock still applies to this project.',
    );
  } else if (st.privacyStatus === 'private' && !requested) {
    console.log(
      '\nRESULT: The video is private. The requested privacy is unknown for this id, so this does not show whether the lock applies.',
    );
  } else {
    console.log(
      `\nRESULT: The video is ${st.privacyStatus} as requested. The lock does not apply.`,
    );
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case 'login':
      return login();
    case 'upload':
      return upload(rest);
    case 'check':
      return check(rest);
    default:
      fail(
        'Usage:\n  login\n  upload <path-to-video-file> [--privacy unlisted|private|public] [--title "..."]\n  check [videoId]',
      );
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Fail ? e.message : `Unexpected error: ${e && e.stack}`);
    process.exit(1);
  },
);
