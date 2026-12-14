import { describe, expect, it } from 'vitest';
import {
  createWorkspaceRequestSchema,
  loginRequestSchema,
  slugSchema,
  slugify,
  updateBrandRequestSchema,
} from './index.js';

describe('slugify', () => {
  it.each([
    ['Wellyboot Games!', 'wellyboot-games'],
    ['  AdoptDontShop  ', 'adoptdontshop'],
    ['Café  Olé', 'cafe-ole'],
    ['---', ''],
  ])('turns %j into %j', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  it('produces a valid slug even when cut at the length limit', () => {
    const slug = slugify(`${'a'.repeat(59)} b`);
    expect(slugSchema.safeParse(slug).success).toBe(true);
  });
});

describe('request schemas', () => {
  it('lowercases and trims the login email', () => {
    const parsed = loginRequestSchema.parse({ email: '  Admin@Example.COM ', password: 'x' });
    expect(parsed.email).toBe('admin@example.com');
  });

  it('rejects an unknown time zone', () => {
    const result = createWorkspaceRequestSchema.safeParse({ name: 'A', timezone: 'Mars/Olympus' });
    expect(result.success).toBe(false);
  });

  it('accepts Europe/London', () => {
    const result = createWorkspaceRequestSchema.safeParse({ name: 'A', timezone: 'Europe/London' });
    expect(result.success).toBe(true);
  });

  it('rejects an update with nothing to change', () => {
    expect(updateBrandRequestSchema.safeParse({}).success).toBe(false);
  });
});
