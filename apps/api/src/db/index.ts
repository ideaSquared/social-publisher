import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import * as schema from './schema.js';

export { schema };
export type {
  AccountTest,
  Brand,
  Campaign,
  CampaignSuggestion,
  Draft,
  ExternalPost,
  ImportKey,
  LinkedinConnection,
  LinkedinPage,
  MediaAsset,
  MetaConnection,
  MetaFacebookPage,
  MetaInstagramAccount,
  Organisation,
  Post,
  ScheduleSettingsRow,
  PublicationVariant,
  SocialAccount,
  TiktokConnection,
  YoutubeConnection,
  User,
  Workspace,
} from './schema.js';

/** The app's database: Drizzle over the Durable Object's SQLite storage. */
export type Database = DrizzleSqliteDODatabase<typeof schema>;
/** A transaction has the same query methods as the database. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
