import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import {
  APPROVAL_STATES,
  CAMPAIGN_PACINGS,
  CAMPAIGN_STAGES,
  CAMPAIGN_STATUSES,
  ACCOUNT_TEST_FAILURES,
  ACCOUNT_TEST_POST_STATES,
  ACCOUNT_TEST_STATUSES,
  CONNECTION_STATUSES,
  CAMPAIGN_SUGGESTION_STATES,
  DRAFT_FORMATS,
  EXTERNAL_POST_FORMATS,
  DRAFT_STATES,
  INSTAGRAM_DELETE_STATES,
  FACEBOOK_PAGES_STATES,
  FAILURE_KINDS,
  IMPORT_KEY_SCOPES,
  ORGANISATION_ROLES,
  PLATFORMS,
  POST_FORMATS,
  POST_SOURCES,
  VARIANT_STATUSES,
  WORKSPACE_ROLES,
  WORKSPACE_STATUSES,
} from '@sp/contracts';
import type {
  DraftMessage,
  DraftSource,
  Platform,
  TiktokCreatorFacts,
  TiktokPostSettings,
  YoutubePostSettings,
  AccountTestStep,
  AccountTestStepStatus,
  PostingTimesByGroup,
  SlotGroup,
  SlotRule,
} from '@sp/contracts';

/**
 * The database is SQLite inside a Durable Object.
 *
 * - IDs are UUIDs stored as text, made by the app.
 * - Times are stored as whole milliseconds since 1970 (UTC) and read back as Date objects.
 * - A column with a fixed set of values is text, limited by the lists in the API contract.
 */
const id = () =>
  text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const time = (name: string) => integer(name, { mode: 'timestamp_ms' });
const createdAt = () =>
  time('created_at')
    .notNull()
    .$defaultFn(() => new Date());
const timestamps = {
  createdAt: createdAt(),
  updatedAt: time('updated_at')
    .notNull()
    .$defaultFn(() => new Date()),
};

/** Top-level tenant. Slice 0 has exactly one: ideaSquared. */
/** What a `post_media` row is. */
export const POST_MEDIA_ROLES = ['image', 'video', 'cover'] as const;
export type PostMediaRole = (typeof POST_MEDIA_ROLES)[number];

export const organisations = sqliteTable('organisations', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  ...timestamps,
});

export const users = sqliteTable('users', {
  id: id(),
  /** Always stored lowercase. */
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  ...timestamps,
});

export const sessions = sqliteTable(
  'sessions',
  {
    /** SHA-256 of the cookie token, so a database leak does not hand out live sessions. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: time('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('sessions_user_id_idx').on(table.userId)],
);

export const organisationMemberships = sqliteTable(
  'organisation_memberships',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ORGANISATION_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique('organisation_memberships_org_user_unique').on(table.organisationId, table.userId),
    index('organisation_memberships_user_id_idx').on(table.userId),
  ],
);

/** A venture or a client. Everything a workspace owns carries its ID. */
export const workspaces = sqliteTable(
  'workspaces',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    timezone: text('timezone').notNull().default('Europe/London'),
    status: text('status', { enum: WORKSPACE_STATUSES }).notNull().default('active'),
    /**
     * The venture's colour, `#rrggbb` in lower case, or null for a palette colour chosen from
     * the id. See `ventureColours.ts` in contracts.
     */
    colour: text('colour'),
    /**
     * True for the hidden workspace that holds connection-test posts while they are being
     * published. Nobody is a member and no list shows it. See account-tests/service.ts.
     */
    isInternal: integer('is_internal', { mode: 'boolean' }).notNull().default(false),
    ...timestamps,
  },
  (table) => [unique('workspaces_org_slug_unique').on(table.organisationId, table.slug)],
);

export const workspaceMemberships = sqliteTable(
  'workspace_memberships',
  {
    id: id(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: WORKSPACE_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique('workspace_memberships_workspace_user_unique').on(table.workspaceId, table.userId),
    index('workspace_memberships_user_id_idx').on(table.userId),
  ],
);

/** A public-facing identity inside a workspace. Social accounts belong to a brand. */
export const brands = sqliteTable(
  'brands',
  {
    id: id(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    ...timestamps,
  },
  (table) => [unique('brands_workspace_slug_unique').on(table.workspaceId, table.slug)],
);

/**
 * An organisation's Meta login. The token is encrypted (AES-GCM) and is never returned by the
 * API. One login covers many Instagram accounts, so social accounts point here instead of
 * holding their own copy. The app uses one login per organisation for now, but nothing in
 * the schema stops an organisation having more.
 *
 * Disconnecting deletes the token and sets the status to `not_connected`. The row, its list of
 * accounts and the assignments are kept, so connecting again restores them.
 */
export const metaConnections = sqliteTable(
  'meta_connections',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** Null after the login was disconnected. */
    tokenCiphertext: text('token_ciphertext'),
    /** When Meta said the token stops working. Null when Meta did not say. */
    expiresAt: time('expires_at'),
    status: text('status', { enum: CONNECTION_STATUSES }).notNull().default('connected'),
    /** When the list of Instagram accounts was last read from Meta. */
    refreshedAt: time('refreshed_at'),
    /**
     * What the last attempt to list Facebook Pages found: `not_checked` (never tried, such as
     * for a login made before Pages were supported), `available`, `permission_missing` (the login
     * does not include the Page permissions) or `error` (Meta failed for another reason).
     */
    facebookPagesState: text('facebook_pages_state', { enum: FACEBOOK_PAGES_STATES })
      .notNull()
      .default('not_checked'),
    /** Meta's own message when the last attempt failed. Never contains a token. */
    facebookPagesMessage: text('facebook_pages_message'),
    facebookPagesCheckedAt: time('facebook_pages_checked_at'),
    /**
     * What the last attempt to delete an Instagram post learned: `works`, `refused` (Meta said
     * the app lacks `instagram_manage_contents`) or `unknown` (not tried since the login was made).
     */
    instagramDeleteState: text('instagram_delete_state', { enum: INSTAGRAM_DELETE_STATES })
      .notNull()
      .default('unknown'),
    instagramDeleteCheckedAt: time('instagram_delete_checked_at'),
    ...timestamps,
  },
  (table) => [index('meta_connections_organisation_id_idx').on(table.organisationId)],
);

/**
 * An Instagram account that Meta returned for a login. Rows are never deleted when Meta stops
 * returning an account: `unavailableSince` is set instead, so assignments and history stay.
 * Which workspace and brand an account is used by is the `social_accounts` row with the same
 * `instagram_user_id`.
 */
export const metaInstagramAccounts = sqliteTable(
  'meta_instagram_accounts',
  {
    id: id(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => metaConnections.id, { onDelete: 'cascade' }),
    /** Instagram's own ID. Digits only. */
    instagramUserId: text('instagram_user_id').notNull(),
    /** Lowercase, without the leading @. */
    username: text('username').notNull(),
    firstSeenAt: createdAt(),
    lastSeenAt: time('last_seen_at').notNull(),
    /** Set when Meta stopped returning the account. Null while it is available. */
    unavailableSince: time('unavailable_since'),
  },
  (table) => [
    unique('meta_instagram_accounts_connection_user_unique').on(
      table.connectionId,
      table.instagramUserId,
    ),
  ],
);

/**
 * A Facebook Page that Meta returned for a login. Like the Instagram accounts, rows are never
 * deleted: `unavailableSince` is set when Meta stops returning the Page. Which workspace and
 * brand uses a Page is the `social_accounts` row of platform `facebook` with the same
 * `platform_account_id`. No Page access token is stored here or anywhere.
 */
export const metaFacebookPages = sqliteTable(
  'meta_facebook_pages',
  {
    id: id(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => metaConnections.id, { onDelete: 'cascade' }),
    /** Facebook's own ID for the Page. Digits only. */
    pageId: text('page_id').notNull(),
    name: text('name').notNull(),
    /** The Page's address on facebook.com, when Meta gave one. */
    link: text('link'),
    /** The Page's @username, when it has one. */
    username: text('username'),
    firstSeenAt: createdAt(),
    lastSeenAt: time('last_seen_at').notNull(),
    unavailableSince: time('unavailable_since'),
  },
  (table) => [
    unique('meta_facebook_pages_connection_page_unique').on(table.connectionId, table.pageId),
  ],
);

/** A pending Meta login. Only the hash of the state is stored. Single use, 10 minutes. */
export const metaOauthStates = sqliteTable(
  'meta_oauth_states',
  {
    /** SHA-256 of the state value sent to Meta. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    expiresAt: time('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('meta_oauth_states_expires_at_idx').on(table.expiresAt)],
);

/**
 * A social media identity that belongs to a brand. It can be added by handle before it is
 * connected, so posts can be drafted for it; publishing needs it connected.
 */
export const socialAccounts = sqliteTable(
  'social_accounts',
  {
    id: id(),
    /** Copied from the brand, so isolation checks need no join. */
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    brandId: text('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    platform: text('platform', { enum: PLATFORMS }).notNull(),
    /**
     * The account's name on the platform. For a handle platform: without the leading @, stored
     * lowercase. For a display-name platform (Facebook, Discord): as written, with spaces and
     * capitals. Unique per platform, ignoring case.
     */
    handle: text('handle').notNull(),
    /** The address of the account's page on the platform. Checked against the platform's domains. */
    profileUrl: text('profile_url'),
    displayName: text('display_name').notNull().default(''),
    connectionStatus: text('connection_status', { enum: CONNECTION_STATUSES })
      .notNull()
      .default('not_connected'),
    /**
     * The platform's own ID for the account, once it has been linked through a Meta login: the
     * Instagram user ID, or the Facebook Page ID. Null for an account that is not linked.
     */
    platformAccountId: text('platform_account_id'),
    metaConnectionId: text('meta_connection_id').references(() => metaConnections.id, {
      onDelete: 'set null',
    }),
    /**
     * Discord only: the incoming webhook address, encrypted (see discord/webhook-crypto.ts). It
     * is a secret and is never returned by the API. Its presence is what "linked" means for a
     * Discord account.
     */
    discordWebhookCiphertext: text('discord_webhook_ciphertext'),
    /** The webhook's own name, as Discord reported it when the webhook was saved. Not secret. */
    discordWebhookName: text('discord_webhook_name'),
    /** The channel and server the webhook posts to. Not secret. Used to build message links. */
    discordChannelId: text('discord_channel_id'),
    discordGuildId: text('discord_guild_id'),
    /**
     * TikTok only: the `tiktok_connections` row holding this account's own TikTok login. Its
     * presence is what "linked" means for a TikTok account. No foreign key, because the
     * connection row points back at the account; both are written in one transaction.
     */
    tiktokConnectionId: text('tiktok_connection_id'),
    /**
     * YouTube only: the `youtube_connections` row holding this account's own Google login. Its
     * presence is what "linked" means for a YouTube account. No foreign key, for the same reason.
     */
    youtubeConnectionId: text('youtube_connection_id'),
    /**
     * LinkedIn only: the organisation's LinkedIn login this account posts through. Its presence is
     * what "linked" means for a LinkedIn account; `platform_account_id` then holds the page's
     * LinkedIn organization ID (the number in `urn:li:organization:N`). Cleared in the same
     * transaction that deletes the login when it is disconnected, which puts the account back to
     * being posted by hand. No foreign key: SQLite cannot add one with ON DELETE to an existing
     * table, and the TikTok and YouTube links have none either.
     */
    linkedinConnectionId: text('linkedin_connection_id'),
    /**
     * TikTok only: the ID of the TikTok channel in Postiz ("integration") this account publishes
     * through. Its presence is what "linked" means for a TikTok account, as well as its own TikTok
     * login, and it wins over that login: a linked account's videos go through Postiz. One Postiz
     * channel is linked to one account at most. See docs/setup/postiz.md.
     */
    postizIntegrationId: text('postiz_integration_id'),
    /** The channel's name in Postiz when it was linked. Shown on the account. */
    postizChannelName: text('postiz_channel_name'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('social_accounts_postiz_integration_id_unique').on(table.postizIntegrationId),
    unique('social_accounts_platform_account_id_unique').on(
      table.platform,
      table.platformAccountId,
    ),
    // One handle on one platform is one real account, so it belongs to one brand only.
    unique('social_accounts_platform_handle_unique').on(table.platform, table.handle),
    // Names that differ only in capitals are the same account ("Adopt Dont Shop", "adopt dont shop").
    uniqueIndex('social_accounts_platform_handle_nocase_unique').on(
      table.platform,
      sql`lower(${table.handle})`,
    ),
    index('social_accounts_workspace_id_idx').on(table.workspaceId),
    index('social_accounts_brand_id_idx').on(table.brandId),
  ],
);

/**
 * One TikTok account's own login. TikTok has no organisation-wide login: one login is one TikTok
 * account, so a connection belongs to one `social_accounts` row. Tokens are encrypted (see
 * tiktok/token-crypto.ts); the account's ID is bound to them. Disconnecting deletes the row.
 */
export const tiktokConnections = sqliteTable(
  'tiktok_connections',
  {
    id: id(),
    socialAccountId: text('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** TikTok's ID for the person, unique to this app. One TikTok account is one social account. */
    openId: text('open_id').notNull(),
    /** The name shown on the TikTok profile, from the user info call. May be null. */
    nickname: text('nickname'),
    /** The @name without the @, from creator info. May be null. */
    username: text('username'),
    /** The scopes TikTok said the person granted, comma separated. */
    scopes: text('scopes').notNull(),
    accessTokenCiphertext: text('access_token_ciphertext').notNull(),
    refreshTokenCiphertext: text('refresh_token_ciphertext').notNull(),
    accessExpiresAt: time('access_expires_at').notNull(),
    refreshExpiresAt: time('refresh_expires_at').notNull(),
    /** `connected`, or `needs_attention` when TikTok refused the refresh. */
    status: text('status', { enum: CONNECTION_STATUSES }).notNull().default('connected'),
    /** Why the account needs to be connected again, in words. Null while connected. */
    statusMessage: text('status_message'),
    /** What creator info said last: privacy options, switches and the longest video. */
    creatorFacts: text('creator_facts', { mode: 'json' }).$type<TiktokCreatorFacts>(),
    creatorCheckedAt: time('creator_checked_at'),
    ...timestamps,
  },
  (table) => [
    unique('tiktok_connections_social_account_unique').on(table.socialAccountId),
    unique('tiktok_connections_open_id_unique').on(table.openId),
  ],
);

/**
 * One YouTube account's own Google login. One login is one channel, so a connection belongs to
 * one `social_accounts` row. Tokens are encrypted (see youtube/token-crypto.ts); the connection's
 * ID is bound to them. Google's refresh token has no expiry date to store: it works until it is
 * revoked or goes unused for six months. Disconnecting deletes the row.
 */
export const youtubeConnections = sqliteTable(
  'youtube_connections',
  {
    id: id(),
    socialAccountId: text('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** YouTube's ID for the channel (starts with UC). One channel is one social account. */
    channelId: text('channel_id').notNull(),
    channelTitle: text('channel_title'),
    /** The @handle without the @, from the channel's `customUrl`. May be null. */
    channelHandle: text('channel_handle'),
    /** The scopes Google said the person granted, space separated. */
    scopes: text('scopes').notNull(),
    accessTokenCiphertext: text('access_token_ciphertext').notNull(),
    refreshTokenCiphertext: text('refresh_token_ciphertext').notNull(),
    accessExpiresAt: time('access_expires_at').notNull(),
    /** `connected`, or `needs_attention` when Google refused the refresh. */
    status: text('status', { enum: CONNECTION_STATUSES }).notNull().default('connected'),
    /** Why the account needs to be connected again, in words. Null while connected. */
    statusMessage: text('status_message'),
    ...timestamps,
  },
  (table) => [
    unique('youtube_connections_social_account_unique').on(table.socialAccountId),
    unique('youtube_connections_channel_id_unique').on(table.channelId),
  ],
);

/** A pending Google login for one account. Only the hash of the state is stored. Single use, 10 minutes. */
export const youtubeOauthStates = sqliteTable(
  'youtube_oauth_states',
  {
    /** SHA-256 of the state value sent to Google. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    socialAccountId: text('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    expiresAt: time('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('youtube_oauth_states_expires_at_idx').on(table.expiresAt)],
);

/**
 * An organisation's LinkedIn login: one member who is an admin of every page logs in once, and
 * each LinkedIn account in the app is linked to one of the pages that login administers (as for
 * Meta). Tokens are encrypted (see linkedin/token-crypto.ts); the connection's ID is bound to
 * them. LinkedIn's access token lasts 60 days; a refresh token is given only to some apps, so it
 * may be null. Disconnecting deletes the row, which unlinks every account.
 */
export const linkedinConnections = sqliteTable(
  'linkedin_connections',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** The scopes LinkedIn said were granted, space or comma separated as LinkedIn sent them. */
    scopes: text('scopes').notNull(),
    accessTokenCiphertext: text('access_token_ciphertext').notNull(),
    accessExpiresAt: time('access_expires_at').notNull(),
    /** Null when LinkedIn gave no refresh token (most apps). */
    refreshTokenCiphertext: text('refresh_token_ciphertext'),
    refreshExpiresAt: time('refresh_expires_at'),
    /** `connected`, or `needs_attention` when LinkedIn refused the login or it ended. */
    status: text('status', { enum: CONNECTION_STATUSES }).notNull().default('connected'),
    /** Why the login needs the person, in words. Null while connected. */
    statusMessage: text('status_message'),
    /** When the list of pages was last read from LinkedIn. */
    pagesCheckedAt: time('pages_checked_at'),
    ...timestamps,
  },
  (table) => [unique('linkedin_connections_organisation_unique').on(table.organisationId)],
);

/**
 * A LinkedIn page (company page or showcase page) the login administers. Rows are kept when
 * LinkedIn stops listing a page (`unavailable_since`), as for Meta. Which app account uses a page
 * is the `social_accounts` row of platform `linkedin` with the same `platform_account_id`.
 */
export const linkedinPages = sqliteTable(
  'linkedin_pages',
  {
    id: id(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => linkedinConnections.id, { onDelete: 'cascade' }),
    /** LinkedIn's organization ID: the number in `urn:li:organization:N`. Digits only. */
    organizationId: text('organization_id').notNull(),
    name: text('name').notNull(),
    /** The name in the page's address, lower case. Null when LinkedIn did not give it. */
    vanityName: text('vanity_name'),
    /** `company`, or `showcase` (LinkedIn's `primaryOrganizationType` BRAND). */
    kind: text('kind', { enum: ['company', 'showcase'] }).notNull(),
    /** The member's role on the page, such as ADMINISTRATOR or CONTENT_ADMINISTRATOR. */
    role: text('role').notNull(),
    firstSeenAt: createdAt(),
    lastSeenAt: time('last_seen_at').notNull(),
    unavailableSince: time('unavailable_since'),
  },
  (table) => [
    unique('linkedin_pages_connection_organization_unique').on(
      table.connectionId,
      table.organizationId,
    ),
  ],
);

/** A pending LinkedIn login. Only the hash of the state is stored. Single use, 10 minutes. */
export const linkedinOauthStates = sqliteTable(
  'linkedin_oauth_states',
  {
    /** SHA-256 of the state value sent to LinkedIn. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    expiresAt: time('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('linkedin_oauth_states_expires_at_idx').on(table.expiresAt)],
);

/** A pending TikTok login for one account. Only the hash of the state is stored. Single use, 10 minutes. */
export const tiktokOauthStates = sqliteTable(
  'tiktok_oauth_states',
  {
    /** SHA-256 of the state value sent to TikTok. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    socialAccountId: text('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    expiresAt: time('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('tiktok_oauth_states_expires_at_idx').on(table.expiresAt)],
);

export const mediaAssets = sqliteTable(
  'media_assets',
  {
    id: id(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    filename: text('filename').notNull(),
    /** Where the file is in R2. Random, so the public address cannot be guessed. */
    storageKey: text('storage_key').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    /**
     * SHA-256 (hex) of the stored file, set for images uploaded through the import API so the
     * same image sent twice is stored once. Null for images uploaded in the composer.
     */
    sha256: text('sha256'),
    /** `image` for everything uploaded before video, `video` for a stored video (see media/video-*.ts). */
    kind: text('kind', { enum: ['image', 'video'] })
      .notNull()
      .default('image'),
    /** Video only. */
    durationMs: integer('duration_ms'),
    /** Video only: the sample entry type of the video track, such as `avc1`. */
    videoCodec: text('video_codec'),
    hasAudio: integer('has_audio', { mode: 'boolean' }),
    /** Video only: the sample entry type of the first sound track, such as `mp4a`. Null for none or unknown. */
    audioCodec: text('audio_codec'),
    /** Video only: average frames per second, or null when it could not be read. */
    frameRate: real('frame_rate'),
    /** Video only: the index (`moov`) is before the media data. */
    fastStart: integer('fast_start', { mode: 'boolean' }),
    /** Video only: an image in the same workspace shown as the video's cover. */
    coverMediaAssetId: text('cover_media_asset_id').references(
      (): AnySQLiteColumn => mediaAssets.id,
      {
        onDelete: 'set null',
      },
    ),
    createdAt: createdAt(),
  },
  (table) => [
    index('media_assets_workspace_id_idx').on(table.workspaceId),
    index('media_assets_workspace_sha256_idx').on(table.workspaceId, table.sha256),
  ],
);

/**
 * A video being sent in parts. Rows are removed 24 hours after the upload finishes or goes
 * quiet; see media/video-uploads.ts. The parts themselves are held by R2 until completion.
 */
export const mediaUploads = sqliteTable(
  'media_uploads',
  {
    id: id(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Null for an upload made through the import API. */
    uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    /** The file's SHA-256 as the client declared it. Verified when the upload is completed. */
    sha256: text('sha256'),
    coverMediaAssetId: text('cover_media_asset_id'),
    /** Where the finished file will be in R2. */
    storageKey: text('storage_key').notNull().unique(),
    /** R2's id of the multipart upload. */
    r2UploadId: text('r2_upload_id').notNull(),
    state: text('state', { enum: ['uploading', 'completing', 'completed'] })
      .notNull()
      .default('uploading'),
    /** Set when the upload is completed. */
    mediaAssetId: text('media_asset_id'),
    createdAt: createdAt(),
    updatedAt: time('updated_at')
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index('media_uploads_workspace_id_idx').on(table.workspaceId),
    index('media_uploads_updated_at_idx').on(table.updatedAt),
  ],
);

/** One stored part of a video upload. Sending a part again replaces its row. */
export const mediaUploadParts = sqliteTable(
  'media_upload_parts',
  {
    uploadId: text('upload_id')
      .notNull()
      .references(() => mediaUploads.id, { onDelete: 'cascade' }),
    partNumber: integer('part_number').notNull(),
    etag: text('etag').notNull(),
    size: integer('size').notNull(),
  },
  (table) => [primaryKey({ columns: [table.uploadId, table.partNumber] })],
);

/**
 * A named group of posts for one brand. The name is unique within the brand, ignoring case.
 * Posts point at it with `posts.campaign_id`; deleting a campaign never leaves a post pointing
 * at nothing (the column is cleared first).
 */
export const campaigns = sqliteTable(
  'campaigns',
  {
    id: id(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    brandId: text('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    stage: text('stage', { enum: CAMPAIGN_STAGES }),
    /** Free text, such as "Always-on" or "Direct ask". */
    type: text('type').notNull().default(''),
    /**
     * The stored note. For a campaign with dates the API returns the status the dates give
     * (`effectiveCampaignStatus`); only `paused` is still read from here.
     */
    status: text('status', { enum: CAMPAIGN_STATUSES }).notNull().default('planned'),
    /** Inclusive calendar dates "YYYY-MM-DD" in the workspace time zone. Both or neither. */
    startDate: text('start_date'),
    endDate: text('end_date'),
    /** How the campaign's posts are spread over its dates. */
    pacing: text('pacing', { enum: CAMPAIGN_PACINGS }).notNull().default('even'),
    goal: text('goal').notNull().default(''),
    audience: text('audience').notNull().default(''),
    callToAction: text('call_to_action').notNull().default(''),
    watchFor: text('watch_for').notNull().default(''),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('campaigns_brand_name_nocase_unique').on(table.brandId, sql`lower(${table.name})`),
    index('campaigns_workspace_id_idx').on(table.workspaceId),
  ],
);

/**
 * The rules a workspace's post times are worked out from. One row per workspace, made the first
 * time the settings are saved. Without a row the default slots apply and week 1 is unknown.
 */
export const scheduleSettings = sqliteTable('schedule_settings', {
  workspaceId: text('workspace_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  /** A Monday, "YYYY-MM-DD". */
  week1Start: text('week1_start').notNull(),
  /** A Monday, or null for no break. */
  breakStart: text('break_start'),
  breakWeeks: integer('break_weeks').notNull().default(0),
  /**
   * The first time of day and the gap for each platform group, as saved before posting times
   * existed. Still written, because the column is NOT NULL, but read only to derive posting times
   * for a row whose `posting_times` is null.
   */
  slots: text('slots', { mode: 'json' }).$type<Record<SlotGroup, SlotRule>>().notNull(),
  /** Recommended windows and cadence for each platform group. Null for a row saved earlier. */
  postingTimes: text('posting_times', { mode: 'json' }).$type<PostingTimesByGroup>(),
  ...timestamps,
});

/**
 * A key the generator tool uses to call the import API. Only the SHA-256 of the key is stored,
 * as for sessions, so reading the database does not yield a usable key. A revoked key is kept
 * (with `revokedAt`) so the list still shows what existed.
 */
export const importKeys = sqliteTable(
  'import_keys',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** The first characters of the key. Not secret: it only tells keys apart. */
    keyPrefix: text('key_prefix').notNull(),
    /** SHA-256 (hex) of the whole key. */
    keyHash: text('key_hash').notNull().unique(),
    /** What the key may do. Keys made before scopes existed are `full`. */
    scope: text('scope', { enum: IMPORT_KEY_SCOPES }).notNull().default('full'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    lastUsedAt: time('last_used_at'),
    revokedAt: time('revoked_at'),
  },
  (table) => [index('import_keys_organisation_id_idx').on(table.organisationId)],
);

/** One piece of content for a brand. What is sent to each account is a publication variant. */
export const posts = sqliteTable(
  'posts',
  {
    id: id(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    /** Copied from the workspace so a post code can be unique across the organisation. */
    organisationId: text('organisation_id').references(() => organisations.id, {
      onDelete: 'restrict',
    }),
    brandId: text('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** Internal name. Never published. */
    title: text('title').notNull().default(''),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    /** The planning sheet's code, such as "ISQ-V00". Unique per organisation, ignoring case. */
    postCode: text('post_code'),
    pillar: text('pillar').notNull().default(''),
    /** Null means the default: text without an image, card with one. */
    format: text('format', { enum: POST_FORMATS }),
    checkNotes: text('check_notes').notNull().default(''),
    link: text('link'),
    /** The planned slot: a week and weekday, or a fixed date. */
    plannedWeek: integer('planned_week'),
    plannedWeekday: integer('planned_weekday'),
    plannedDate: text('planned_date'),
    approvalState: text('approval_state', { enum: APPROVAL_STATES })
      .notNull()
      .default('not_needed'),
    approvalDecidedBy: text('approval_decided_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    approvalDecidedAt: time('approval_decided_at'),
    approvalNote: text('approval_note'),
    /** `composer` for a post made in the app, `import` for one pushed in by the generator. */
    source: text('source', { enum: POST_SOURCES }).notNull().default('composer'),
    /**
     * The generator's own key for the post (the planning sheet's post code). Null for a post
     * made in the composer, which the import API never matches or touches. Unique per
     * organisation, ignoring case.
     */
    importRef: text('import_ref'),
    /** SHA-256 (hex) of everything the generator last sent for the post. See import/content-hash.ts. */
    contentHash: text('content_hash'),
    /** When imported content last arrived: the post was created, or its content changed. */
    lastImportedAt: time('last_imported_at'),
    /**
     * When an import key asked to delete the post and a person has to confirm it. The post is
     * untouched, and still goes out at its time, until someone signed in decides.
     */
    deletionRequestedAt: time('deletion_requested_at'),
    ...timestamps,
  },
  (table) => [
    index('posts_workspace_id_idx').on(table.workspaceId),
    index('posts_campaign_id_idx').on(table.campaignId),
    uniqueIndex('posts_org_post_code_nocase_unique').on(
      table.organisationId,
      sql`lower(${table.postCode})`,
    ),
    uniqueIndex('posts_org_import_ref_nocase_unique').on(
      table.organisationId,
      sql`lower(${table.importRef})`,
    ),
  ],
);

/**
 * What a post holds, in order: either its images (`role = 'image'`, position 0 is the first
 * image, the cover) or exactly one video (`role = 'video'`, position 0) with an optional cover
 * image (`role = 'cover'`, position 1). A post has images or a video, never both. The same asset
 * may appear at two image positions. Deleting the post removes its rows; the files themselves
 * are left to the clean-up in `media/cleanup.ts`, which treats every row alike, so a video and
 * its cover are kept for as long as a post uses them.
 */
export const postMedia = sqliteTable(
  'post_media',
  {
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    mediaAssetId: text('media_asset_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'restrict' }),
    position: integer('position').notNull(),
    /** `image` for everything before video was attached to posts. */
    role: text('role', { enum: POST_MEDIA_ROLES }).notNull().default('image'),
  },
  (table) => [
    primaryKey({ columns: [table.postId, table.position] }),
    index('post_media_media_asset_id_idx').on(table.mediaAssetId),
  ],
);

/** The version of a post that goes to one social account, with its own caption, time and status. */
export const publicationVariants = sqliteTable(
  'publication_variants',
  {
    id: id(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    socialAccountId: text('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'restrict' }),
    caption: text('caption').notNull().default(''),
    status: text('status', { enum: VARIANT_STATUSES }).notNull().default('draft'),
    scheduledAt: time('scheduled_at'),
    /**
     * The time planned for this account. A post held for approval keeps its variants as drafts
     * with a planned time and no scheduled time, so nothing can publish them. Approving moves
     * the planned time into `scheduled_at`.
     */
    plannedAt: time('planned_at'),
    /** `calculated` follows the schedule settings and is recalculated with them. `manual` is not. */
    plannedAtSource: text('planned_at_source', { enum: ['calculated', 'manual'] }),
    publishedAt: time('published_at'),
    /** When the post was marked as deleted from the platform. Set only while the status is "deleted". */
    deletedAt: time('deleted_at'),
    /** The platform's own ID for the published post. */
    externalPostId: text('external_post_id'),
    /** The post's public address on the platform, when the platform gave one. */
    externalUrl: text('external_url'),
    failureReason: text('failure_reason'),
    failureKind: text('failure_kind', { enum: FAILURE_KINDS }),
    /** How many times publishing has been started since the variant was last scheduled. */
    attemptCount: integer('attempt_count').notNull().default(0),
    /** Set after a temporary error: the variant is not tried again before this time. */
    nextAttemptAt: time('next_attempt_at'),
    /** When the current attempt began. Only meaningful while the status is "publishing". */
    publishStartedAt: time('publish_started_at'),
    /**
     * Set while the platform is still processing a video the app has handed over (an
     * `in_progress` outcome), and kept across the waits between checks. The engine gives up when
     * this is too long ago. Null the rest of the time.
     */
    processingStartedAt: time('processing_started_at'),
    /**
     * What the platform adapter has done so far in the current attempt, such as the ID of
     * an upload it created. Lets an interrupted attempt be checked instead of repeated.
     */
    providerCheckpoint: text('provider_checkpoint', { mode: 'json' }).$type<
      Record<string, string>
    >(),
    /**
     * TikTok only: what the person chose for this post (who can view it, comments, duet, stitch,
     * commercial content, consent). Null for every other platform.
     */
    tiktokSettings: text('tiktok_settings', { mode: 'json' }).$type<TiktokPostSettings>(),
    /**
     * Set by the import API for an account that was already posted, or scheduled, on the platform
     * itself (`handledOutside`). The status is then `published` with no external ID, and
     * `published_at` is the time it was or will be posted, which may be ahead. The app never
     * publishes such a variant: it is by hand in `variantPublishMode` and its SQL twins. Cleared
     * only by "Undo", which returns the variant to a draft that needs approval.
     */
    handledOutside: integer('handled_outside', { mode: 'boolean' }).notNull().default(false),
    /**
     * YouTube only: what the person chose for this video (title, visibility, made for kids,
     * category, tags, notify subscribers). Null for every other platform.
     */
    youtubeSettings: text('youtube_settings', { mode: 'json' }).$type<YoutubePostSettings>(),
    /**
     * What the platform said about the post once published, shown to the person: for YouTube,
     * the visibility read back from YouTube, or that it kept the video private. Null otherwise.
     */
    publishNote: text('publish_note'),
    /**
     * TikTok only: the post is approved but this account's planned time is further ahead than
     * TikTok can be scheduled, so it stays a draft with its time kept. The scheduler schedules
     * it as soon as the time is inside the window (`TIKTOK_SCHEDULE_WINDOW_DAYS`) and clears this.
     */
    awaitingWindow: integer('awaiting_window', { mode: 'boolean' }).notNull().default(false),
    ...timestamps,
  },
  (table) => [
    unique('publication_variants_post_account_unique').on(table.postId, table.socialAccountId),
    index('publication_variants_workspace_scheduled_idx').on(table.workspaceId, table.scheduledAt),
    // The scheduler looks up what is due by status and time.
    index('publication_variants_status_scheduled_idx').on(table.status, table.scheduledAt),
  ],
);

/**
 * How a published post did on one account, as a person read it in the platform's own app, or as the
 * app read it from YouTube. One row per reading, so that later readings can be compared with earlier ones. See results/routes.ts.
 */
export const postResults = sqliteTable(
  'post_results',
  {
    id: id(),
    variantId: text('variant_id')
      .notNull()
      .references(() => publicationVariants.id, { onDelete: 'cascade' }),
    readAt: time('read_at').notNull(),
    views: integer('views').notNull(),
    /** How much of the video people watched on average. Can pass 100. Null when it is not known. */
    watchedPercent: real('watched_percent'),
    /** True when the app read it from the platform (see results/youtube.ts). */
    automatic: integer('automatic', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [index('post_results_variant_read_idx').on(table.variantId, table.readAt)],
);

/**
 * The copy of a published post that the ideaSquared bot puts in Discord: one row per post, however
 * many accounts it went to, so it is copied once. Rows exist only for posts that went live while
 * copying was switched on. See announcements/service.ts.
 */
export const postAnnouncements = sqliteTable(
  'post_announcements',
  {
    postId: text('post_id')
      .primaryKey()
      .references(() => posts.id, { onDelete: 'cascade' }),
    attemptCount: integer('attempt_count').notNull().default(0),
    /** When to try (again). Null once it was sent or given up. */
    nextAttemptAt: time('next_attempt_at'),
    sentAt: time('sent_at'),
    createdAt: createdAt(),
  },
  (table) => [index('post_announcements_next_attempt_idx').on(table.nextAttemptAt)],
);

/** One step of a connection test, as stored. */
export interface StoredTestStep {
  status: AccountTestStepStatus;
  startedAt: number | null;
  finishedAt: number | null;
  message: string | null;
}
/** Only the steps the platform has are stored (see `accountTestStepsFor`). */
export type StoredTestSteps = Partial<Record<AccountTestStep, StoredTestStep>>;

/**
 * One "Test this account" run: post, check, delete, check. A first-class record that the
 * scheduler drives (see account-tests/service.ts), so it survives restarts.
 *
 * While the test post is being published it exists as a hidden post and variant in the
 * organisation's internal workspace, so the publishing engine sends it exactly like a real
 * post. Their IDs are kept here with no foreign keys, because they are removed as soon as
 * publishing ends; what is needed afterwards (the platform's ID, address, checkpoint) is copied
 * into this row.
 */
export const accountTests = sqliteTable(
  'account_tests',
  {
    id: id(),
    /** The account's workspace, for access checks. */
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    socialAccountId: text('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    startedBy: text('started_by').references(() => users.id, { onDelete: 'set null' }),
    batchId: text('batch_id'),
    caption: text('caption').notNull(),
    status: text('status', { enum: ACCOUNT_TEST_STATUSES }).notNull().default('queued'),
    steps: text('steps', { mode: 'json' }).$type<StoredTestSteps>().notNull(),
    postState: text('post_state', { enum: ACCOUNT_TEST_POST_STATES })
      .notNull()
      .default('not_posted'),
    failure: text('failure', { enum: ACCOUNT_TEST_FAILURES }),
    message: text('message'),
    /** The hidden post, variant and image while the test post is being published. */
    hiddenPostId: text('hidden_post_id'),
    hiddenVariantId: text('hidden_variant_id'),
    hiddenMediaAssetId: text('hidden_media_asset_id'),
    /** Copied from the variant once published: what delete and exists need. */
    externalPostId: text('external_post_id'),
    externalUrl: text('external_url'),
    providerCheckpoint: text('provider_checkpoint', { mode: 'json' }).$type<
      Record<string, string>
    >(),
    /** Set when the person dealt with a test post that could not be deleted by the app. */
    resolvedAt: time('resolved_at'),
    resolvedBy: text('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    startedAt: time('started_at'),
    finishedAt: time('finished_at'),
    ...timestamps,
  },
  (table) => [
    index('account_tests_account_idx').on(table.socialAccountId, table.createdAt),
    index('account_tests_status_idx').on(table.status),
    index('account_tests_workspace_idx').on(table.workspaceId),
  ],
);

export type Organisation = typeof organisations.$inferSelect;
export type User = typeof users.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type Brand = typeof brands.$inferSelect;
/**
 * What the generator has written for a post that is not built yet. The app builds a post from it
 * (state `building`, then `built`), and the owner approves that post. Per organisation; the key
 * is unique ignoring case. See docs/DRAFTS-API.md.
 */
export const drafts = sqliteTable(
  'drafts',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** The generator's key: the post code the built post will have. */
    key: text('key').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    brandId: text('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    format: text('format', { enum: DRAFT_FORMATS }).notNull(),
    /** The main platform. */
    platform: text('platform').$type<Platform>().notNull(),
    alsoPostTo: text('also_post_to', { mode: 'json' })
      .$type<Platform[]>()
      .notNull()
      .default(sql`'[]'`),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    pillar: text('pillar').notNull().default(''),
    /** The generator's content script, with its `Caption:` blocks. */
    content: text('content').notNull(),
    checkNotes: text('check_notes').notNull().default(''),
    link: text('link'),
    plannedWeek: integer('planned_week'),
    plannedWeekday: integer('planned_weekday'),
    plannedDate: text('planned_date'),
    music: text('music').notNull().default(''),
    sources: text('sources', { mode: 'json' })
      .$type<DraftSource[]>()
      .notNull()
      .default(sql`'[]'`),
    state: text('state', { enum: DRAFT_STATES }).notNull().default('queued'),
    /** Starts at 1 and goes up by one each time the content changes. */
    revision: integer('revision').notNull().default(1),
    /** SHA-256 (hex) of the content as last written, so writing it again is not a change. */
    contentHash: text('content_hash').notNull(),
    /** SHA-256 (hex) of the token the builder holds while it builds. The token is never stored. */
    claimTokenHash: text('claim_token_hash'),
    claimedAt: time('claimed_at'),
    leaseExpiresAt: time('lease_expires_at'),
    claimedBy: text('claimed_by'),
    /** What the builder reported: errors and warnings. */
    resultMessages: text('result_messages', { mode: 'json' })
      .$type<DraftMessage[]>()
      .notNull()
      .default(sql`'[]'`),
    /** The post built from this draft. Null until one is. */
    postId: text('post_id').references(() => posts.id, { onDelete: 'set null' }),
    rejectedNote: text('rejected_note'),
    /** The import key that made the draft. Also what the create limit counts. */
    createdByKeyId: text('created_by_key_id').references(() => importKeys.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('drafts_org_key_nocase_unique').on(table.organisationId, sql`lower(${table.key})`),
    index('drafts_org_state_idx').on(table.organisationId, table.state),
    index('drafts_created_by_key_idx').on(table.createdByKeyId, table.createdAt),
    index('drafts_workspace_id_idx').on(table.workspaceId),
  ],
);

/**
 * A post that is handled outside the app, for example scheduled by hand on the platform itself.
 * It is only a record, so the weekly drafting task knows the key and the angle are taken. It is
 * not a post: nothing publishes it, and no screen, calendar or count includes it.
 */
export const externalPosts = sqliteTable(
  'external_posts',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    brandId: text('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    /** The same pattern as a post code. Never equal to a post code or a draft key. */
    key: text('key').notNull(),
    title: text('title').notNull(),
    format: text('format', { enum: EXTERNAL_POST_FORMATS }).notNull(),
    platforms: text('platforms', { mode: 'json' }).$type<Platform[]>().notNull(),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    pillar: text('pillar').notNull().default(''),
    plannedDate: text('planned_date'),
    note: text('note').notNull().default(''),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('external_posts_org_key_nocase_unique').on(
      table.organisationId,
      sql`lower(${table.key})`,
    ),
    index('external_posts_brand_id_idx').on(table.brandId),
  ],
);

/**
 * A campaign the weekly drafting task suggests. It is not a campaign: it becomes one only when the
 * owner approves it, and then `campaignId` points at the campaign made. Dismissed ones are kept,
 * so the same name is not suggested again.
 */
export const campaignSuggestions = sqliteTable(
  'campaign_suggestions',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** The task's own key for the suggestion. */
    key: text('key').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    brandId: text('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    goal: text('goal').notNull().default(''),
    audience: text('audience').notNull().default(''),
    callToAction: text('call_to_action').notNull().default(''),
    startDate: text('start_date'),
    endDate: text('end_date'),
    reason: text('reason').notNull(),
    sources: text('sources', { mode: 'json' })
      .$type<DraftSource[]>()
      .notNull()
      .default(sql`'[]'`),
    state: text('state', { enum: CAMPAIGN_SUGGESTION_STATES }).notNull().default('suggested'),
    /** The campaign made when the owner approved it. */
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    /** SHA-256 (hex) of the content as last written, so writing it again is not a change. */
    contentHash: text('content_hash').notNull(),
    /** The import key that made it. Also what the create limit counts. */
    createdByKeyId: text('created_by_key_id').references(() => importKeys.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('campaign_suggestions_org_key_nocase_unique').on(
      table.organisationId,
      sql`lower(${table.key})`,
    ),
    uniqueIndex('campaign_suggestions_brand_name_nocase_unique').on(
      table.brandId,
      sql`lower(${table.name})`,
    ),
    index('campaign_suggestions_workspace_state_idx').on(table.workspaceId, table.state),
    index('campaign_suggestions_created_by_key_idx').on(table.createdByKeyId, table.createdAt),
  ],
);

export type MetaConnection = typeof metaConnections.$inferSelect;
export type TiktokConnection = typeof tiktokConnections.$inferSelect;
export type YoutubeConnection = typeof youtubeConnections.$inferSelect;
export type LinkedinConnection = typeof linkedinConnections.$inferSelect;
export type LinkedinPage = typeof linkedinPages.$inferSelect;
export type MetaFacebookPage = typeof metaFacebookPages.$inferSelect;
export type MetaInstagramAccount = typeof metaInstagramAccounts.$inferSelect;
export type SocialAccount = typeof socialAccounts.$inferSelect;
export type MediaAsset = typeof mediaAssets.$inferSelect;
export type MediaUpload = typeof mediaUploads.$inferSelect;
export type Post = typeof posts.$inferSelect;
export type PostMediaRow = typeof postMedia.$inferSelect;
export type ImportKey = typeof importKeys.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type Draft = typeof drafts.$inferSelect;
export type ExternalPost = typeof externalPosts.$inferSelect;
export type CampaignSuggestion = typeof campaignSuggestions.$inferSelect;
export type ScheduleSettingsRow = typeof scheduleSettings.$inferSelect;
export type AccountTest = typeof accountTests.$inferSelect;
export type PublicationVariant = typeof publicationVariants.$inferSelect;
