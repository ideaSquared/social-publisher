/**
 * The shapes that cross the API boundary. The server validates requests against these
 * schemas and the web app uses the same types, so the two cannot drift apart.
 */
import { z } from 'zod';

export const ORGANISATION_ROLES = ['owner', 'admin', 'member'] as const;
export const WORKSPACE_ROLES = ['admin', 'editor', 'publisher', 'approver', 'viewer'] as const;
export const WORKSPACE_STATUSES = ['active', 'planned', 'archived'] as const;

export type OrganisationRole = (typeof ORGANISATION_ROLES)[number];
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 200;

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const slugSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(slugPattern, 'Use lowercase letters, numbers and single hyphens.');

const nameSchema = z.string().trim().min(1).max(100);
const descriptionSchema = z.string().trim().max(500);

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z
  .string()
  .max(64)
  .refine(isTimeZone, 'Use an IANA time zone such as Europe/London.');

/** Turns a name into a slug: "Wellyboot Games!" becomes "wellyboot-games". */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

// ---------- Auth ----------

export const loginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254)),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export interface UserDto {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

export interface OrganisationDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  /** The signed-in user's role in this organisation. */
  readonly role: OrganisationRole;
}

export interface SessionDto {
  readonly user: UserDto;
  readonly organisations: readonly OrganisationDto[];
}

// ---------- Workspaces ----------

export const createWorkspaceRequestSchema = z.object({
  name: nameSchema,
  /** Derived from the name when left out. */
  slug: slugSchema.optional(),
  description: descriptionSchema.optional(),
  timezone: timeZoneSchema.optional(),
  status: z.enum(WORKSPACE_STATUSES).optional(),
});
export type CreateWorkspaceRequest = z.infer<typeof createWorkspaceRequestSchema>;

export const updateWorkspaceRequestSchema = z
  .object({
    name: nameSchema,
    description: descriptionSchema,
    timezone: timeZoneSchema,
    status: z.enum(WORKSPACE_STATUSES),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change.');
export type UpdateWorkspaceRequest = z.infer<typeof updateWorkspaceRequestSchema>;

export interface WorkspaceDto {
  readonly id: string;
  readonly organisationId: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string;
  readonly timezone: string;
  readonly status: WorkspaceStatus;
  /** Whether the signed-in user may change this workspace and its brands. */
  readonly canManage: boolean;
}

// ---------- Brands ----------

export const createBrandRequestSchema = z.object({
  name: nameSchema,
  /** Derived from the name when left out. */
  slug: slugSchema.optional(),
  description: descriptionSchema.optional(),
});
export type CreateBrandRequest = z.infer<typeof createBrandRequestSchema>;

export const updateBrandRequestSchema = z
  .object({ name: nameSchema, description: descriptionSchema })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change.');
export type UpdateBrandRequest = z.infer<typeof updateBrandRequestSchema>;

export interface BrandDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string;
}

// ---------- Errors ----------

export const ERROR_CODES = [
  'validation_failed',
  'unauthenticated',
  'invalid_credentials',
  'too_many_attempts',
  'forbidden',
  'not_found',
  'conflict',
  'bad_origin',
  'worker_unavailable',
  'internal_error',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    /** Present for validation_failed: one entry per rejected field. */
    readonly fields?: ReadonlyArray<{ readonly path: string; readonly message: string }>;
  };
}
