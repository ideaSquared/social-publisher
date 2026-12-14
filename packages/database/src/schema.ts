import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export const organisationRole = pgEnum('organisation_role', ['owner', 'admin', 'member']);
export const workspaceRole = pgEnum('workspace_role', [
  'admin',
  'editor',
  'publisher',
  'approver',
  'viewer',
]);
export const workspaceStatus = pgEnum('workspace_status', ['active', 'planned', 'archived']);

/** Top-level tenant. Slice 0 has exactly one: ideaSquared. */
export const organisations = pgTable('organisations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  ...timestamps,
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Always stored lowercase. */
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  ...timestamps,
});

export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 of the cookie token, so a database leak does not hand out live sessions. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('sessions_user_id_idx').on(table.userId)],
);

export const organisationMemberships = pgTable(
  'organisation_memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: organisationRole('role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('organisation_memberships_org_user_unique').on(table.organisationId, table.userId),
    index('organisation_memberships_user_id_idx').on(table.userId),
  ],
);

/** A venture or a client. Everything a workspace owns carries its ID. */
export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    timezone: text('timezone').notNull().default('Europe/London'),
    status: workspaceStatus('status').notNull().default('active'),
    ...timestamps,
  },
  (table) => [unique('workspaces_org_slug_unique').on(table.organisationId, table.slug)],
);

export const workspaceMemberships = pgTable(
  'workspace_memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: workspaceRole('role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('workspace_memberships_workspace_user_unique').on(table.workspaceId, table.userId),
    index('workspace_memberships_user_id_idx').on(table.userId),
  ],
);

/** A public-facing identity inside a workspace. Social accounts will belong to a brand. */
export const brands = pgTable(
  'brands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    ...timestamps,
  },
  (table) => [unique('brands_workspace_slug_unique').on(table.workspaceId, table.slug)],
);

export const platform = pgEnum('platform', ['instagram']);
export const connectionStatus = pgEnum('connection_status', [
  'not_connected',
  'connected',
  'needs_attention',
]);
export const variantStatus = pgEnum('variant_status', [
  'draft',
  'scheduled',
  'publishing',
  'published',
  'failed',
  'cancelled',
]);

export const failureKind = pgEnum('failure_kind', [
  'rejected',
  'not_connected',
  'gave_up',
  'missed',
  'uncertain',
]);

/**
 * A social media identity that belongs to a brand. It can be added by handle before it is
 * connected, so posts can be drafted for it; publishing needs it connected.
 */
export const socialAccounts = pgTable(
  'social_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Copied from the brand, so isolation checks need no join. */
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    platform: platform('platform').notNull(),
    /** Without the leading @, stored lowercase. */
    handle: text('handle').notNull(),
    displayName: text('display_name').notNull().default(''),
    connectionStatus: connectionStatus('connection_status').notNull().default('not_connected'),
    ...timestamps,
  },
  (table) => [
    // One handle on one platform is one real account, so it belongs to one brand only.
    unique('social_accounts_platform_handle_unique').on(table.platform, table.handle),
    index('social_accounts_workspace_id_idx').on(table.workspaceId),
    index('social_accounts_brand_id_idx').on(table.brandId),
  ],
);

export const mediaAssets = pgTable(
  'media_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    filename: text('filename').notNull(),
    /** Where the file is in object storage. Random, so the public address cannot be guessed. */
    storageKey: text('storage_key').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('media_assets_workspace_id_idx').on(table.workspaceId)],
);

/** One piece of content for a brand. What is sent to each account is a publication variant. */
export const posts = pgTable(
  'posts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** Internal name. Never published. */
    title: text('title').notNull().default(''),
    mediaAssetId: uuid('media_asset_id').references(() => mediaAssets.id, {
      onDelete: 'restrict',
    }),
    ...timestamps,
  },
  (table) => [index('posts_workspace_id_idx').on(table.workspaceId)],
);

/** The version of a post that goes to one social account, with its own caption, time and status. */
export const publicationVariants = pgTable(
  'publication_variants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    socialAccountId: uuid('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'restrict' }),
    caption: text('caption').notNull().default(''),
    status: variantStatus('status').notNull().default('draft'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    /** The platform's own ID for the published post. */
    externalPostId: text('external_post_id'),
    failureReason: text('failure_reason'),
    failureKind: failureKind('failure_kind'),
    /** How many times publishing has been started since the variant was last scheduled. */
    attemptCount: integer('attempt_count').notNull().default(0),
    /** Set after a temporary error: the variant is not tried again before this time. */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    /** When the current attempt began. Only meaningful while the status is "publishing". */
    publishStartedAt: timestamp('publish_started_at', { withTimezone: true }),
    /**
     * What the platform adapter has done so far in the current attempt, such as the ID of
     * an upload it created. Lets an interrupted attempt be checked instead of repeated.
     */
    providerCheckpoint: jsonb('provider_checkpoint').$type<Record<string, string>>(),
    ...timestamps,
  },
  (table) => [
    unique('publication_variants_post_account_unique').on(table.postId, table.socialAccountId),
    index('publication_variants_workspace_scheduled_idx').on(table.workspaceId, table.scheduledAt),
    // The worker looks up what is due by status and time.
    index('publication_variants_status_scheduled_idx').on(table.status, table.scheduledAt),
  ],
);

export type Organisation = typeof organisations.$inferSelect;
export type NewOrganisation = typeof organisations.$inferInsert;
export type User = typeof users.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type Brand = typeof brands.$inferSelect;
export type SocialAccount = typeof socialAccounts.$inferSelect;
export type MediaAsset = typeof mediaAssets.$inferSelect;
export type Post = typeof posts.$inferSelect;
export type PublicationVariant = typeof publicationVariants.$inferSelect;
