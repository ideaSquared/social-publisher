import { describe, expect, it } from 'vitest';
import {
  accountPublishMode,
  parseDiscordWebhookUrl,
  setDiscordWebhookRequestSchema,
} from './index.js';

const ID = '123456789012345678';
const TOKEN = 'abcDEF_ghi-JKL0123456789abcDEF_ghi-JKL0123456789';

describe('parseDiscordWebhookUrl', () => {
  it.each([
    `https://discord.com/api/webhooks/${ID}/${TOKEN}`,
    `https://discordapp.com/api/webhooks/${ID}/${TOKEN}`,
    `https://canary.discord.com/api/webhooks/${ID}/${TOKEN}`,
    `https://ptb.discord.com/api/webhooks/${ID}/${TOKEN}`,
    `https://discord.com/api/v10/webhooks/${ID}/${TOKEN}`,
    `  https://DISCORD.com/api/webhooks/${ID}/${TOKEN}/  `,
    `https://discord.com/api/webhooks/${ID}/${TOKEN}?wait=true`,
  ])('accepts %s', (value) => {
    expect(parseDiscordWebhookUrl(value)).toEqual({ id: ID, token: TOKEN });
  });

  it.each([
    '',
    'not a url',
    `http://discord.com/api/webhooks/${ID}/${TOKEN}`,
    `https://example.com/api/webhooks/${ID}/${TOKEN}`,
    `https://discord.com.evil.test/api/webhooks/${ID}/${TOKEN}`,
    `https://user@discord.com/api/webhooks/${ID}/${TOKEN}`,
    `https://discord.com:8443/api/webhooks/${ID}/${TOKEN}`,
    `https://discord.com/webhooks/${ID}/${TOKEN}`,
    `https://discord.com/api/webhooks/${ID}`,
    `https://discord.com/api/webhooks/abc/${TOKEN}`,
    `https://discord.com/api/webhooks/${ID}/short`,
    `https://discord.com/api/webhooks/${ID}/${TOKEN}/extra`,
  ])('refuses %s', (value) => {
    expect(parseDiscordWebhookUrl(value)).toBeNull();
  });

  it('gives a message that does not repeat the address', () => {
    const bad = `https://example.com/secret-${TOKEN}`;
    const result = setDiscordWebhookRequestSchema.safeParse({ url: bad });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});

describe('Discord is decided per account', () => {
  it('is automatic once linked and by hand otherwise', () => {
    expect(accountPublishMode('discord', true)).toBe('automatic');
    expect(accountPublishMode('discord', false)).toBe('manual');
  });
});
