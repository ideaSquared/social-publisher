/**
 * Adding many social accounts at once from rows pasted out of a spreadsheet.
 *
 * Parsing and matching rules are here so the web app and the server read a row the same way.
 * Nothing in this file uses a value from `index.ts` while the module loads (the two files
 * import each other), only inside functions.
 */
import { z } from 'zod';
import { PLATFORMS, PLATFORM_RULES } from './index.js';
import type { Platform } from './index.js';

// ---------- Parsing ----------

/** One pasted row, cleaned up but not yet checked against any rule. */
export interface ParsedAccountRow {
  /** The line the row started on in the pasted text, counting from 1. */
  readonly line: number;
  readonly brand: string;
  /** As written: "TikTok", "Twitter". Matched to a platform by `matchPlatform`. */
  readonly platform: string;
  /** Without a leading @. */
  readonly handle: string;
  /** Empty when the row has none. */
  readonly profileUrl: string;
  /** Null when the row has no status. */
  readonly status: string | null;
}

export interface ParsedAccountRows {
  readonly rows: readonly ParsedAccountRow[];
  readonly headerSkipped: boolean;
}

/** Splits text into records of fields. Quoted fields may hold the delimiter, quotes and line breaks. */
function splitRecords(text: string, delimiter: string): { line: number; fields: string[] }[] {
  const records: { line: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let recordLine = 1;
  let fieldStart = true;

  const endRecord = (): void => {
    fields.push(field);
    records.push({ line: recordLine, fields });
    fields = [];
    field = '';
    fieldStart = true;
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quoted) {
      if (char === '"') {
        if (text.charAt(i + 1) === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        if (char === '\n') line += 1;
        field += char;
      }
      continue;
    }
    if (char === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else if (char === delimiter) {
      fields.push(field);
      field = '';
      fieldStart = true;
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text.charAt(i + 1) === '\n') i += 1;
      endRecord();
      line += 1;
      recordLine = line;
    } else {
      field += char;
      fieldStart = false;
    }
  }
  if (field !== '' || fields.length > 0) endRecord();
  return records;
}

/** Lower case with only letters and numbers, so "Adopt Dont-Shop" and "adoptdontshop" match. */
export function matchKey(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Reads pasted spreadsheet rows. Cells are separated by tabs (as copied from a spreadsheet) or,
 * when there are no tabs, by commas, with "quoted" fields allowed. Columns are Brand, Platform,
 * Handle and then optionally Profile URL and Account status. A first row naming the columns is
 * skipped. Blank lines are ignored.
 */
export function parseAccountRows(text: string): ParsedAccountRows {
  // Tabs on a line that has other content mean the text came from a spreadsheet.
  const delimiter = text.split(/\r?\n/).some((line) => line.trim() !== '' && line.includes('\t'))
    ? '\t'
    : ',';
  const records = splitRecords(text, delimiter)
    .map((record) => ({ line: record.line, cells: record.fields.map((cell) => cell.trim()) }))
    .filter((record) => record.cells.some((cell) => cell !== ''));

  let headerSkipped = false;
  const first = records[0];
  if (
    first !== undefined &&
    matchKey(first.cells[0] ?? '') === 'brand' &&
    matchKey(first.cells[1] ?? '') === 'platform'
  ) {
    records.shift();
    headerSkipped = true;
  }

  const rows = records.map((record): ParsedAccountRow => {
    const [brand = '', platform = '', handle = '', profileUrl = '', status = ''] = record.cells;
    return {
      line: record.line,
      brand,
      platform,
      handle: handle.replace(/^@/, '').trim(),
      profileUrl,
      status: status === '' ? null : status,
    };
  });
  return { rows, headerSkipped };
}

const PLATFORM_ALIASES: Readonly<Record<string, Platform>> = {
  twitter: 'x',
  xtwitter: 'x',
  twitterx: 'x',
  ig: 'instagram',
  insta: 'instagram',
  fb: 'facebook',
  yt: 'youtube',
};

/** The platform a cell names, by label or id, ignoring case. Null when it names none. */
export function matchPlatform(text: string): Platform | null {
  const key = matchKey(text);
  if (key === '') return null;
  for (const platform of PLATFORMS) {
    if (key === matchKey(platform) || key === matchKey(PLATFORM_RULES[platform].label)) {
      return platform;
    }
  }
  return PLATFORM_ALIASES[key] ?? null;
}

/** True for a status that means the account exists. Any other status means it does not yet. */
export function isCreatedStatus(status: string | null): boolean {
  return status === null || matchKey(status) === 'created';
}

// ---------- Request and response ----------

export const BULK_ROW_LIMIT = 500;

const bulkRowSchema = z.object({
  line: z.number().int().min(1),
  brand: z.string().max(200),
  platform: z.string().max(100),
  handle: z.string().max(200),
  profileUrl: z.string().max(600),
  status: z.string().max(100).nullable(),
});

export const bulkAccountsRequestSchema = z.object({
  /** True: report what would happen and create nothing. */
  dryRun: z.boolean(),
  rows: z.array(bulkRowSchema).min(1).max(BULK_ROW_LIMIT),
  /** Add rows whose status is not "Created" as well. */
  includeNotCreated: z.boolean().default(false),
  /** Add Instagram rows as accounts that are not connected. */
  includeInstagram: z.boolean().default(false),
  /** A brand for each Brand value that matched nothing, or several. Keyed by `matchKey` of the value. */
  brandChoices: z.record(z.string(), z.uuid()).default({}),
  /** When not a dry run: the rows (by index) the preview said would be added. */
  expectedIndexes: z.array(z.number().int().min(0)).max(BULK_ROW_LIMIT).optional(),
});
export type BulkAccountsRequest = z.input<typeof bulkAccountsRequestSchema>;
export type BulkAccountRow = z.infer<typeof bulkRowSchema>;

export const BULK_OUTCOMES = [
  'will_add',
  'exists',
  'not_created',
  'instagram',
  'needs_brand',
  'problem',
] as const;
export type BulkOutcome = (typeof BULK_OUTCOMES)[number];

export interface BulkRowResultDto {
  /** Position in the request's `rows`. */
  readonly index: number;
  readonly line: number;
  readonly outcome: BulkOutcome;
  /** What happens to the row, or what is wrong with it, in plain words. */
  readonly message: string;
  readonly platform: Platform | null;
  /** The account name as it would be shown, or what was pasted when it cannot be read. */
  readonly account: string;
  /** The Brand cell as pasted. */
  readonly brandValue: string;
  /** `matchKey` of the Brand cell: the key for `brandChoices`. */
  readonly brandKey: string;
  /** Where the account goes (will_add) or already is (exists, when the user can see it). */
  readonly workspaceName: string | null;
  readonly brandName: string | null;
  /** For needs_brand: the brands that matched, or empty when nothing did. */
  readonly candidateBrandIds: readonly string[];
}

export interface BulkCountsDto {
  readonly willAdd: number;
  readonly exists: number;
  readonly notCreated: number;
  readonly instagram: number;
  readonly needsBrand: number;
  readonly problems: number;
}

/** A workspace the user can add accounts to, with its brands, for choosing a brand. */
export interface BulkTargetDto {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brands: readonly { readonly id: string; readonly name: string }[];
}

export interface BulkPreviewDto {
  readonly rows: readonly BulkRowResultDto[];
  readonly counts: BulkCountsDto;
  readonly targets: readonly BulkTargetDto[];
}

export interface BulkAddedDto {
  readonly total: number;
  readonly byWorkspace: readonly {
    readonly workspaceId: string;
    readonly workspaceName: string;
    readonly count: number;
  }[];
}

export interface BulkAccountsResponse {
  readonly preview: BulkPreviewDto;
  /** Set only when accounts were created. */
  readonly added: BulkAddedDto | null;
  /** Set when a confirmation was refused and nothing was created. */
  readonly refused: string | null;
}
