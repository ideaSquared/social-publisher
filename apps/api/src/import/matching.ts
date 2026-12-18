import { and, eq, sql } from 'drizzle-orm';
import { PLATFORM_RULES, formatAccountName, matchKey, normaliseAccountName } from '@sp/contracts';
import type { Platform, YoutubePostSettings } from '@sp/contracts';
import type { Brand, Campaign, SocialAccount, Transaction, Workspace } from '../db/index.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError } from '../http/errors.js';
import type { ImportPostRequest } from './schema.js';
import { platformOf } from './schema.js';

const { brands, workspaces, socialAccounts, campaigns } = schema;

type Fields = Array<{ path: string; message: string }>;

/** A request that cannot be matched to the app's records: 422, with the reason for each field. */
function unmatched(message: string, fields: Fields): HttpError {
  return new HttpError(422, 'validation_failed', message, fields);
}

export interface ResolvedBrand {
  readonly brand: Brand;
  readonly workspace: Workspace;
}

/** The brands of an organisation, each with its workspace. Everything the import can reach. */
export function brandsOf(db: Database, organisationId: string): ResolvedBrand[] {
  return db
    .select({ brand: brands, workspace: workspaces })
    .from(brands)
    .innerJoin(workspaces, eq(workspaces.id, brands.workspaceId))
    .where(and(eq(workspaces.organisationId, organisationId), eq(workspaces.isInternal, false)))
    .orderBy(workspaces.name, brands.name)
    .all();
}

/**
 * The brand a request means. Never a brand of another organisation.
 *
 * - `brandId` is exact.
 * - A name is matched as the bulk account import matches it: ignoring case, spaces and
 *   punctuation, first against brand names, then against workspace names that have exactly one
 *   brand. Several matches are an error that lists them, so nothing is guessed.
 */
export function resolveBrand(
  db: Database,
  organisationId: string,
  input: { readonly brand?: string | undefined; readonly brandId?: string | undefined },
  path = 'brand',
): ResolvedBrand {
  const all = brandsOf(db, organisationId);
  if (input.brandId !== undefined) {
    const found = all.find((entry) => entry.brand.id === input.brandId);
    if (found === undefined) {
      throw unmatched('No such brand.', [{ path: 'brandId', message: 'No brand has that id.' }]);
    }
    return found;
  }
  const name = input.brand ?? '';
  const key = matchKey(name);
  if (key === '') {
    throw unmatched('No such brand.', [{ path, message: 'Send the brand name.' }]);
  }
  const describe = (entries: readonly ResolvedBrand[]): string =>
    entries.map((entry) => `${entry.brand.name} (${entry.workspace.name})`).join(', ');

  const byBrand = all.filter((entry) => matchKey(entry.brand.name) === key);
  if (byBrand.length === 1 && byBrand[0] !== undefined) return byBrand[0];
  if (byBrand.length > 1) {
    throw unmatched('The brand is ambiguous.', [
      {
        path,
        message: `Several brands are called "${name}": ${describe(byBrand)}. Send brandId instead.`,
      },
    ]);
  }
  const workspaceIds = new Set(
    all.filter((entry) => matchKey(entry.workspace.name) === key).map((e) => e.workspace.id),
  );
  const inWorkspaces = all.filter((entry) => workspaceIds.has(entry.workspace.id));
  if (workspaceIds.size === 1 && inWorkspaces.length === 1 && inWorkspaces[0] !== undefined) {
    return inWorkspaces[0];
  }
  if (inWorkspaces.length > 1) {
    throw unmatched('The brand is ambiguous.', [
      {
        path,
        message: `"${name}" matches a workspace with several brands: ${describe(inWorkspaces)}. Name the brand, or send brandId.`,
      },
    ]);
  }
  throw unmatched('No such brand.', [
    { path, message: `No brand or workspace matches "${name}". Check GET /import/whoami.` },
  ]);
}

export interface VariantMatch {
  readonly index: number;
  readonly platform: Platform;
  /** What the caller sent for `account`, if anything. */
  readonly requestedAccount: string | undefined;
  readonly caption: string;
  /** The YouTube settings sent, if any. */
  readonly youtube: YoutubePostSettings | undefined;
  /** The account the variant goes to, or undefined when it was skipped. */
  readonly account: SocialAccount | undefined;
  /** Why it was skipped. Null when it was matched. */
  readonly skipReason: string | null;
}

/**
 * Chooses the account for each variant.
 *
 * - The brand has one account on the platform: that one.
 * - It has several: the caller must name one (`account`, matched as the app stores account names).
 * - It has none: the variant is skipped and the rest go ahead.
 * - It has several and none is named, or the name matches none of them: the request is refused,
 *   because guessing would post to the wrong account.
 */
export function matchVariants(
  db: Database,
  brand: Brand,
  variants: ImportPostRequest['variants'],
): VariantMatch[] {
  const accounts = db
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.brandId, brand.id))
    .all();
  const problems: Fields = [];
  const matches = variants.map((variant, index): VariantMatch => {
    const platform = platformOf(variant);
    const label = PLATFORM_RULES[platform].label;
    const own = accounts.filter((account) => account.platform === platform);
    const base = {
      index,
      platform,
      requestedAccount: variant.account,
      caption: variant.caption,
      youtube: variant.youtube,
    };
    if (own.length === 0) {
      return {
        ...base,
        account: undefined,
        skipReason: `no ${label} account for ${brand.name}`,
      };
    }
    const names = own.map((account) => formatAccountName(platform, account.handle)).join(', ');
    if (variant.account === undefined) {
      if (own.length === 1 && own[0] !== undefined) {
        return { ...base, account: own[0], skipReason: null };
      }
      problems.push({
        path: `variants.${index}.account`,
        message: `${brand.name} has ${own.length} ${label} accounts (${names}). Name the one to use in "account".`,
      });
      return { ...base, account: undefined, skipReason: null };
    }
    const wanted = normaliseAccountName(platform, variant.account).toLowerCase();
    const found = own.find((account) => account.handle.toLowerCase() === wanted);
    if (found === undefined) {
      problems.push({
        path: `variants.${index}.account`,
        message: `${brand.name} has no ${label} account called "${variant.account}". Its ${label} accounts: ${names}.`,
      });
    }
    return { ...base, account: found, skipReason: null };
  });

  const used = new Map<string, number>();
  matches.forEach((match) => {
    if (match.account === undefined) return;
    const earlier = used.get(match.account.id);
    if (earlier !== undefined) {
      problems.push({
        path: `variants.${match.index}`,
        message: `Variants ${earlier} and ${match.index} are for the same account. Send one variant for each account.`,
      });
    }
    used.set(match.account.id, match.index);
  });
  if (problems.length > 0) throw unmatched('The accounts could not be matched.', problems);
  return matches;
}

/** The campaign of the brand with this name (ignoring case), made if there is none. */
export function findOrCreateCampaign(tx: Transaction, brand: Brand, name: string): Campaign {
  const found = tx
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.brandId, brand.id), sql`lower(${campaigns.name}) = lower(${name})`))
    .get();
  if (found !== undefined) return found;
  return tx
    .insert(campaigns)
    .values({ workspaceId: brand.workspaceId, brandId: brand.id, name })
    .returning()
    .get();
}
