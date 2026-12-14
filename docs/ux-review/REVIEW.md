# Social Publisher: UI and UX review

Reviewed 14 December 2026 against `origin/main` at commit 30be5bd, running locally with `MOCK_PUBLISHING=true`. Screenshots are in `/tmp/claude-0/s/379890555566/scratchpad/ux-review/shots/` and listed in `/tmp/claude-0/s/379890555566/scratchpad/ux-review/index.md`. File names below omit the folder. Every name has a `-desktop-light`, `-mobile-light`, `-desktop-dark` or `-mobile-dark` suffix. I cite the light pair unless stated.

## 1. Verdict in five sentences

1. You cannot find things: the app opens on a calendar that has no "New post" button, there is no "this week" page that says what needs you, and a post lives three levels down (Workspaces, a workspace, its Posts tab), so every basic job starts with a search through the navigation.
2. Problems that need your attention (failed posts, accounts that need reconnecting, posts ready to post by hand) are in different places, and only "Ready to post" has a count in the navigation; failed posts and reconnects have no count and no list anywhere.
3. Making one post for several accounts means filling a separate caption and a separate date field for every account, and the Brand selector defaults to the first brand alphabetically, so a post can silently go to the wrong brand.
4. The calendar draws one box per account, not one per post, with truncated text and no venture colour, so a week with six posts looks like twenty-five boxes; on a phone the month grid is 800px wide inside a 356px column.
5. The look is generic: system fonts, indigo and cool grey, small rounded rectangles and no logo, none of which come from the ideaSquared Design System (Inter Tight and Fraunces, warm paper `#f7f6f2` and navy `#08182a`, signal orange `#e8911a`, pill buttons, 18px cards, the squared-dots mark).

Accessibility is not the problem. Automated axe-core found no violations on 10 pages in light and dark at desktop width and one on a phone (section 4, F-22).

## 2. Brand gap

**Source of truth: the "ideaSquared Design System" folder in the owner's Google Drive** (folder id `1DMyNczkNOrENlmPo1noLftRZGhubmCRM`), as instructed. I read `tokens.css` (`1zmnU4VM…`), `colors_and_type.css` (`1QmF4rpN…`), `tokens.md` (`1Do4DdR9…`), `README.md` (brand assets, `1hBQRaiU…`), `buttons.html`, `badges.html`, `navigation.html`, the two logo SVGs and the "Brand voice guidelines (interim v1.1)" (`1v9kJXq5…`). I did not read `forms.html`, `form-fields.html`, `cards.html`, `surfaces.html`, `iconography.html`, `logo.html`, `colors-accent.html`, `Nav.jsx`, `Primitives.jsx` or READMEs 1 to 3: see section 7.

Copies in `/tmp/claude-0/s/379890555566/scratchpad/ux-review/brand/`:

- `logo-mark.svg` and `logo-mark-on-dark.svg`: byte-exact (downloaded).
- `tokens.css`: **a transcription, not a copy.** The connector returns Google-escaped text and cannot write files, so I retyped it. All token values are exact; the long per-token comments are shortened. Re-download the original before the rebuild.
- `colors_and_type.css` and `tokens.md`: not saved. I read both in full. Their values are the same as `tokens.css`, plus the motion tokens and the type-style table, which I put in the transcription's footer comments.

Cross-check, public site `https://ideasquared.co.uk` (fetched, 200): its `tokens.css` matches the Drive tokens value for value. The older `social-generator` repo (`brandkit.py`, `render.py`) uses the same navy `#08182a`, paper `#f7f6f2`, signal `#e8911a`/`#c4750c`, Fraunces and Inter Tight, and the mark in `isq_mark`. The Drive voice guide lists an older "Deep Blue `#02273F`, Electric Cyan `#00E0FF`" palette as an interim default and marks the Fraunces/Inter Tight/Signal system as the Notion-era direction; the owner has said the Design System folder is authoritative, so I use it.

| Item             | Brand value                                                                                                                                                                                                               | Source                                                                   | App now (`apps/web/src/styles/tokens.css`)                                                                                                                   | Gap                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page background  | Paper `#f7f6f2` (warm)                                                                                                                                                                                                    | Drive `tokens.css` `--bg`                                                | `#f4f5f8` (cool blue-grey)                                                                                                                                   | Wrong hue                                                                                                                                           |
| Raised surface   | White `#ffffff`, "reserved for raised cards on paper"; sunken `#efece4`                                                                                                                                                   | Drive `tokens.css`                                                       | surface `#ffffff`, surface-2 `#eceef3`                                                                                                                       | Sunken is cool grey                                                                                                                                 |
| Text             | `fg #14130f`, body `#2c2a25`, muted `#5b574c`, subtle `#6f6a5c`                                                                                                                                                           | Drive `tokens.css`                                                       | `#171a23`, muted `#4d5364`                                                                                                                                   | Cool, not warm. Contrast is fine (7.04:1)                                                                                                           |
| Accent           | Signal `#e8911a`, text on it navy `#08182a` (7.23:1 measured). "Use once per viewport"                                                                                                                                    | Drive `tokens.css` `--accent`, `--accent-fg`; `buttons.html`             | Indigo `#4338ca`, used on every primary button, the active tab, the focus ring, links and the Month/Week toggle                                              | Entirely different colour, used many times per screen                                                                                               |
| Links            | Navy `#08182a`, underlined 1px, hover `#9a5c09`                                                                                                                                                                           | Drive `tokens.css`                                                       | Indigo `#4338ca`                                                                                                                                             | Wrong                                                                                                                                               |
| Focus ring       | `#bf7613` on paper (3.34:1 measured), `#e8911a` on navy                                                                                                                                                                   | Drive `tokens.css`                                                       | 3px solid indigo, offset 2px                                                                                                                                 | Colour wrong; the app's ring is more visible than the brand's: keep 3px, use the brand colour                                                       |
| Control border   | `#928566` (3.37:1 measured)                                                                                                                                                                                               | Drive `tokens.css` `--line-strong`                                       | `#7a8193` (3.90:1 on white)                                                                                                                                  | Colour wrong, contrast fine                                                                                                                         |
| Hairline         | `#e2ddd1`; dark `rgba(255,255,255,.08)`                                                                                                                                                                                   | Drive `tokens.css` `--line`                                              | `#d3d7e0`                                                                                                                                                    | Cool grey                                                                                                                                           |
| Dark theme       | Navy `#08182a` page, raised `#0f2238`, sunken `#04121f`, border `#284765`                                                                                                                                                 | Drive `tokens.css` `[data-theme=dark]`                                   | `#0f1117` near-black, surface `#171a22`                                                                                                                      | Dark is neutral grey-black, not navy                                                                                                                |
| Status colours   | success `#227769`, warning `#975e0f`, danger `#ba4238`, info `#356f9d`; dark `#2fa692`, `#e8911a`, `#d06b62`, `#4c8ec3`. "Pair with a word or icon"                                                                       | Drive `tokens.css`                                                       | Green `#166534`, orange `#8a4b00`, red `#b42318`, blue `#075985`, **purple `#6b21a8` for "Ready to post"**                                                   | Purple is the brand's "Equity plum" (`#7c4fa4`), reserved for "equity and cap-table contexts"; using purple for your most important status is wrong |
| Display type     | Fraunces 500, opsz 96 for h1, letter-spacing -0.02em                                                                                                                                                                      | Drive `tokens.css` `--text-h1`                                           | System sans 650 at 26px                                                                                                                                      | No display face                                                                                                                                     |
| UI type          | Inter Tight (h2 700, h3 600, body 400/16px, small 14px, caption 12px)                                                                                                                                                     | Drive `tokens.css`                                                       | `system-ui`, body 15px, small 13px, labels 12px                                                                                                              | Wrong face, body is 1px smaller than the brand's 16px (measured `bodyFont`, `h1Font` in `kb-results.json`)                                          |
| Mono             | JetBrains Mono                                                                                                                                                                                                            | Drive `tokens.css`                                                       | `ui-monospace` stack                                                                                                                                         | Minor                                                                                                                                               |
| Eyebrow          | 12px/600, uppercase, 0.14em, 18px hairline before                                                                                                                                                                         | Drive `tokens.css` `--text-eyebrow`                                      | Used once, as "DANGER AREA", without the hairline                                                                                                            | Unused as a system                                                                                                                                  |
| Radius           | xs 4, sm 8 (small controls), md 12 (inputs), lg 18 (cards), xl 28 (hero only), pill 999 (buttons and chips)                                                                                                               | Drive `tokens.css`                                                       | sm 4, md 6, lg 10; buttons and chips are rectangles                                                                                                          | Every radius differs; buttons and chips should be pills                                                                                             |
| Spacing          | 4px base: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128. Card padding 24 to 32                                                                                                                                        | Drive `tokens.css`                                                       | 4, 8, 12, 16, 24, 32, 48                                                                                                                                     | Close. Missing 20, 40, 64+. Cards are padded about 16 to 20                                                                                         |
| Shadows          | xs, sm (card at rest), md (hover), lg (menus), signal glow                                                                                                                                                                | Drive `tokens.css`                                                       | None                                                                                                                                                         | Flat                                                                                                                                                |
| Buttons          | Primary: signal fill, navy text, pill, 14px/600, hover signal-600 with white text and 1px lift. Secondary: navy fill, white text. Ghost: transparent, `line-strong` border. Text: arrow after label                       | Drive `buttons.html`                                                     | Rectangular, indigo primary, white outline secondary                                                                                                         | Shape and colour                                                                                                                                    |
| Chips and badges | Pill, 12px/600, 6px dot, 1px border; count badge: signal fill, JetBrains Mono 11px                                                                                                                                        | Drive `badges.html`                                                      | Pill-like chips with dot; count badge is a purple outline                                                                                                    | Close in structure, wrong colours                                                                                                                   |
| Navigation       | Pill nav bar 56px, blurred paper; active link `rgba(8,24,42,.08)` pill; one CTA in navy (light) or signal (dark)                                                                                                          | Drive `navigation.html`                                                  | 15rem left sidebar; active item is an indigo-tinted block with a left bar                                                                                    | Different pattern (a sidebar is fine for an app, but style it from the brand)                                                                       |
| Logo             | Squared-dots mark: navy stem and tittle, `#c4750c` numeral on light; white and `#e8911a` on dark. "ideaSquared" one word, lowercase i. The voice guide says the _wordmark_ is uppercase and stacked in the logo file only | Drive `logo-mark.svg`, `logo-mark-on-dark.svg`, `README.md`, voice guide | No mark. The product name "Social Publisher" is plain bold text. No favicon (`favicon: false` measured). Page title "Posts - ideaSquared - Social Publisher" | Missing                                                                                                                                             |
| Tone             | Considered, direct, warm, evidence-first. "Product UI: functional, brief. 'Save changes'." Avoid "simply", "just", "leverage". UK English. Name is `ideaSquared`, never "Idea Squared"                                    | Drive voice guide v1.1 (interim, not yet approved)                       | Mostly meets it: plain, literal, UK English. Weak spots in section 4 (F-19)                                                                                  | Small                                                                                                                                               |

Inferred, not verified: that a left sidebar is acceptable beside the website's top pill nav (the Design System shows only the website pattern); that the app should use the studio's parent brand rather than a venture's. The voice guide says ventures own their own palette, so the app, being the studio's tool, uses the parent brand.

## 3. The six tasks

Click counts are interactions (clicks, ticks, typed fields, file choices) measured by walking each flow as a first-time user, starting from the page you land on after signing in (the calendar). Scripts: `scripts/flows1.js` to `flows5.js`.

### 3.1 See what is going out this week and what needs attention

Current steps (3 or more clicks, and the answer is never complete):

1. Land on `/calendar` (`10-calendar-org-month`). It shows the **month**, not the week. Click "Week" (1) to see 14 to 20 December (`11-calendar-org-week`).
2. Read 25 boxes: one per account per post. "Meet Biscuit" is 4 boxes, "Studio notes" is 4. Text is truncated (`Studio note…`, `@id…`) in the month (`10-calendar-org-month`).
3. For failures, look at the previous Saturday and Sunday in the month view: the red boxes sit in last week (12 and 13 December), which the week view does not show. Click "Previous" (1) to see them in the week view.
4. For "ready to post", read the badge (`12`) in the navigation, then click "Ready to post" (1).
5. For "reconnect needed": nothing in the navigation or calendar. You find it by opening a workspace, scrolling its overview (5,500px tall, `31-workspace-detail`) to the account's "Status" line (`74-workspace-creatrgrid`). I only found it because I seeded it. The System page lists "Failed 2" but only says "Open a workspace's Posts page to see what failed and why" (`80-system`).

Problems:

- No page answers "what is going out this week and what needs me". Failed and reconnect have no count anywhere.
- The month cell shows at most four boxes, then "4 more" (14 December, `10-calendar-org-month`), a link to a different view.
- Venture is only readable from a truncated string `ideaSqu…` / `AdoptDo…` printed twice per box (brand and workspace, which are the same name for three of the four ventures).
- Status is shown by colour, a shape and a word, which is good (see F-13), but the purple "Ready to post" is hard to tell from the blue "Scheduled" in a dense grid.

Proposed (1 click, 0 for the home page): sign in lands on **This week**, which shows the needs-attention list at the top (failed, reconnect needed, ready to post), then the next seven days grouped by day and then by post. See section 5.

### 3.2 Create a post for several accounts, with an image, and schedule it or post it now

Current steps for a four-account post (about 19 interactions):

1. Workspaces (1), then the venture name (2), then the "Posts" tab (3), then "New post" (4). The same button also exists on the workspace's own Calendar tab, but not on the organisation calendar you land on. No global "New post" exists.
2. The Brand selector is preselected to the first brand alphabetically. For ideaSquared that is "Founder notes", not "ideaSquared" (`50a-composer-new-default`, code: `useState(post?.brandId ?? brands[0]?.id)`, `PostComposerPage.tsx:307`). I created a post on the wrong brand by following the form top to bottom. Changing it resets the ticked accounts (`setVariants([])`).
3. Choose a file (1). The upload converts to JPEG in the browser; the page then shows a public address in monospace and three buttons: "Remove image", "Check public access", "Copy address" (`51-composer-image-added`). These are developer controls, placed where you expect only a thumbnail.
4. Tick each account (4) from a flat list that includes accounts you may not want (`52-composer-four-accounts-ticked`).
5. Each ticked account adds its own fieldset with its own Caption box and its own "Schedule for" date-time field. Type the caption four times (4) and the date four times (4) (`53-composer-filled-with-over-limit-x`). There is no "same caption for all", "same time for all" or "start from the first account's caption".
6. Save (1). The only confirmation is the line "Post saved." beside the buttons, and the form stays on screen (`55-composer-after-save`). The preview panel is on the right on desktop and below everything on a phone (the phone page is 8,600px tall at 2x, `53-…-mobile-light`).

Total: 4 + 1 (brand fix) + 1 + 4 + 4 + 4 + 1 = 19.

Other problems:

- You cannot make one post for accounts of different brands, so "ideaSquared on LinkedIn plus Founder notes on LinkedIn" is two posts.
- The error for an over-limit X caption is clear ("The caption is 389 characters. X allows 280." in red under the date field), but it is below the caption, below the date, and nothing moves you there after Save (`54-composer-save-error`).
- "Save" and "Save and post now" are side by side with no explanation of the difference until you press the second and get a confirmation question (`56-composer-post-now-confirm`).
- A draft with no accounts and no image can be saved; the only warning is the grey line "No accounts selected. This will be saved as a draft that is not going anywhere yet."
- The date field is a native `datetime-local`: it is typed field by field and a laptop user cannot pick "tomorrow 09:00" quickly.
- Keyboard: from the top of the page, 24 Tab presses reach "Save" with one account ticked (measured in `kb-results.json`; with four accounts there are 3 more fields each, so about 33).

Proposed (about 9 interactions for the same four-account post): a "New post" button in the header of every page (1), a composer that starts from the brand and accounts you choose in one picker (brand tabs, accounts as chips, all ticked or none ticked: 4 clicks), one shared caption and one shared time (2 typed fields), a per-account "Change caption for this account" disclosure only where needed, image (1), and one primary button "Schedule 4 posts" (1). See section 5.

### 3.3 Find a post, then change, cancel or delete it

Current steps:

1. There is no search and no global posts list. Find the venture (Workspaces, then the venture, then "Posts": 3 clicks). The list is ordered by newest scheduled date first, so the 22 and 23 December posts come before today's (`40-posts-list`). With 12 to 15 posts per venture that is acceptable; with a year of posts it is not.
2. Open the post (4). The edit page has no "Back to posts" link; "Back to workspaces" at the top goes up two levels.
3. To change: edit and Save (5 or more).
4. To cancel: each account has its own "Cancel scheduled post" button (`60s-post-scheduled`), so a four-account post is four cancellations. There is no "cancel all".
5. To delete: scroll to the red "DANGER AREA" at the very bottom (`61-post-published`, `71-delete-post-confirm`), click "Delete post" and confirm. A published post also shows "Mark as deleted" or "Check if still on Instagram" within each account, plus "Delete from accounts" where the platform allows. Two different delete concepts sit on one page: "Delete post" (removes it from the app) and "Delete from accounts" (removes it from the platform). A published Instagram post cannot be deleted by the app at all, and the page explains why only in the account's block.

Problems: no search, no filter by status or account, no "failed" filter, three kinds of delete, per-account cancel only, no post-level status line. A failed post offers "Try again" but the date field beneath it is empty and the form below is the normal editor (`62-post-failed-rejected`): it is not clear whether "Try again" uses the old time.

Proposed: a global search and jump ("Cmd/Ctrl+K" and a visible search box in the header) that finds posts by title, caption text, venture or account; a Posts page with filters (venture, status, account) reachable from the navigation; a post page with one status line at the top and an overflow menu holding "Cancel all", "Delete". 2 clicks to open any post from the header search.

### 3.4 Work through the "Ready to post" list

Current steps (1 click to reach, then per item 4 steps):

1. Click "Ready to post (12)" (1). The page lists 12 cards (11 in the screenshot after a seed change), 5,600px tall (`20-ready-to-post`).
2. For each: "Copy caption" (1), "Download image" (2), "Open X" (3, new tab), paste and attach on the platform, return, optionally paste the post address, "Mark as posted" (4). The same caption appears three times for a three-account post because each account is its own card.
3. After "Mark as posted" the card disappears and the count falls, but there is no confirmation message and no undo prompt on screen (`21-ready-after-mark-posted`). The API has "undo posted" but I found no control for it on this page.

Problems: no grouping by post or platform (a filter "Show: All platforms (10)" exists but defaults to all); every card repeats the image, the due date and the long explanation line "Open X fills in the caption. It cannot attach the image: download it and add it there."; the "Post address (optional)" box and its hint take as much room as the actions; overdue items are not marked as overdue (due 9 December is shown the same as due today); no keyboard order that moves you to the next card after marking. The empty state is good and literal (`23-ready-empty`).

Proposed: one row per post-and-platform, a compact list with a "Do this" button that opens a small panel with the caption, image and "Open X" together, "Mark as posted" in the panel, then the panel advances to the next item; overdue items first with the word "Overdue" and the number of days; the post address field behind a "Add the post's address" link. Target: 3 clicks per item (Open panel, Copy and open, Mark as posted), and the second can be one button ("Copy caption and open X").

### 3.5 Connect and assign accounts

Current steps:

- Meta (Instagram and Facebook Pages): "Meta accounts" in the navigation (1). It says "Not connected" with a "Connect Meta" button, and empty "Instagram accounts" and "Facebook Pages" cards below (`70-meta-accounts`). The link is visible only to owners and admins (`Shell.tsx`, `managesOrganisation`). The label "Meta accounts" is the name of the company, not of what you do; a first-time user looks for "Instagram" (the page used to be called that: `App.tsx` redirects `/instagram-accounts`). I could not test the connected state or the assignment tables (section 7).
- Discord: Workspaces (1), the venture (2), scroll the 5,500px overview to the Discord account, "Replace webhook" or the add-webhook control (`31-workspace-detail`). Not obvious from the navigation.
- Add many accounts: "Add accounts from a list" is a link at the bottom of the Workspaces page, and a sentence inside each workspace overview. Steps: open it (2), paste (3), "Check the list" (4), choose a brand for each unmatched name (5), "Add 5 accounts" (6) (`61a` to `61d`). The preview is clear and literal ("4 will be added, 0 already exist, 2 skipped, 1 need a brand, 1 with a problem"). But: the brand chooser lists brands from all workspaces without saying which workspace each belongs to (AdoptDontShop Rescues, Founder notes), a brand that does not exist cannot be created here ("Boot Camp" needs a trip to the workspace page), and Instagram rows are "Skipped" with an explanation that sends you to another page.
- Add one account: at the bottom of each brand's block on the workspace overview, a form with Platform, Handle, Display name, Profile address (`31-workspace-detail`). Each existing account shows its own "Profile address" form, a "Save profile address" button that is permanently greyed when nothing has changed, and a "Delete" button with no visible confirmation in the screenshot (I did not press it).

Problems: five different places; the workspace overview is both a settings page and the only place to see an account's connection state; "Posted by hand" and "Connected" chips are the only status words (good), but "Reconnect needed" does not reach the navigation.

Proposed: a top-level **Accounts** page: one table, one row per account (venture, brand, platform, handle, how it posts: "Automatic" or "By hand", status: Connected, Reconnect needed, Not connected), filter by venture, "Add accounts" and "Connect Meta" at the top. Account rows open a side panel for the profile address, Discord webhook and delete. The workspace page then holds only the workspace's name, time zone, brands and a link to its accounts.

### 3.6 Know where you are, and get to a venture and back

Current: the top-left "Social Publisher" link goes to `/workspaces`, not to the landing page, and the landing page is `/calendar`. Inside a venture there are two navigation systems at once: the left sidebar (Calendar, Ready to post, Workspaces, Meta accounts, System) and the venture tabs (Overview, Calendar, Posts). "Calendar" appears in both with different meanings (all ventures, one venture). The active left item stays "Workspaces" while you are on a venture's calendar, so "Calendar" is not highlighted when you are looking at a calendar (`62-post-failed-rejected`). The way back is "Back to workspaces" (a text link, 12px). The words "workspace", "brand" and "venture" are all used: the owner thinks "venture", the app says "workspace" for it and "brand" for its subdivision. Your three ventures have one brand each, so "ideaSquared / ideaSquared / ideaSquared" is repeated three times in every calendar box. The page title (browser tab) is the only place the venture and page are together: "Posts - ideaSquared - Social Publisher".

Proposed: a venture switcher in the header showing "All ventures" or the current venture (1 click opens it, 1 click chooses), and breadcrumbs `All ventures / ideaSquared / Posts`. Rename "Workspace" to "Venture" in the interface (the data model can keep its name) and show "Brand" only where a venture has more than one.

## 4. Findings, ranked

Ranking follows the instruction to weight finding things, then doing the basic jobs, then visual quality. "Fix" lines are specific enough to ticket.

### Blocker

**F-01. No home page that says what is going out and what needs you.** Where: `/` redirects to `/calendar` (`App.tsx`); the calendar opens on the month. Evidence: `10-calendar-org-month`; the navigation counts only "Ready to post". Fix: add a This week page as the landing route (wireframes in section 5): needs-attention list (failed, reconnect, ready to post, overdue) and the next 7 days grouped by day.

**F-02. Failed posts and "reconnect needed" accounts have no count and no list.** Where: navigation, System page. Evidence: `80-system` shows "Failed 2" with the text "Open a workspace's Posts page to see what failed and why"; reconnect state appears only on the workspace overview (`74-workspace-creatrgrid`). Fix: an "Attention" list (failed with reason, reconnect needed with the account, ready to post) on This week, and a count badge in the navigation for the sum. Source: `/api/v1/publishing/summary` already returns the counts.

**F-03. No way to start a post from where you are, and no search.** Where: header, organisation calendar. Evidence: "New post" exists only on a venture's Posts tab and its Calendar tab (`PostsPage.tsx:28`, `Calendar.tsx:212`); the organisation calendar has none. Fix: a "New post" button in the header on every page (signal-coloured, the one accent per viewport); if the current page is inside a venture, it preselects that venture. Add a search box and Ctrl/Cmd+K jump that matches posts (title, caption), ventures and accounts.

**F-04. The composer's Brand selector defaults to the first brand alphabetically and resets accounts on change.** Where: `PostComposerPage.tsx:307`, `:843-851`. Evidence: `50a-composer-new-default` (Founder notes preselected in the ideaSquared venture); I created a post on the wrong brand. Fix: preselect the venture's main brand (the brand whose slug equals the venture's), or the brand you used last; do not clear accounts that belong to the new brand too.

### Major

**F-05. One caption and one date per account.** Where: `VariantFieldset` (`PostComposerPage.tsx:1140-1200`). Evidence: `53-composer-filled-with-over-limit-x`: four accounts means four fieldsets, 4,400px tall at 2x on desktop and 8,600px on a phone. Fix: one shared caption and one shared time at the top; per-account override behind "Change for this account" shown only for accounts that exceed limits or when asked; show character counts for all selected platforms in one line ("X 389/280, Instagram 65/2,200").

**F-06. Calendar draws one box per account, not per post.** Where: `Calendar.tsx`. Evidence: `10-calendar-org-month`, `11-calendar-org-week` (24 boxes for 12 posts). Fix: one box per post with the platform icons or initials as small chips; status is the worst status among the accounts, with a count ("2 of 4 ready"); the venture shown as a coloured stripe with the venture name in the box.

**F-07. Month grid is unusable on a phone.** Where: `calendar.css`, `.calendar-scroll`. Evidence: measured `calendar-scroll sw=800 cw=356`; `10-calendar-org-month-mobile-light` shows only Monday to Wednesday and a clipped Thursday. Fix: on screens under 40rem show the week as an agenda list (the week view on a phone is already an agenda, `11-calendar-org-week-mobile-light`, but 4,300px tall); make the agenda the phone default and show the month as a 7-column dot grid (a dot per day, tap to see the day).

**F-08. Two navigation systems with the same word.** Where: `Shell.tsx`, `WorkspaceLayout.tsx`. Evidence: sidebar "Calendar" and venture tab "Calendar"; the sidebar highlights "Workspaces" on a venture's calendar (`62-post-failed-rejected`). Fix: a venture switcher plus breadcrumbs; the sidebar keeps global destinations only (This week, Calendar, Posts, Ready to post, Accounts, System); inside a venture the same pages are filtered, not duplicated as tabs.

**F-09. Account management is spread over five places.** Where: Meta accounts page, workspace overview, Add accounts from a list, Workspaces page link, Discord controls. Fix: one Accounts page (section 3.5).

**F-10. Workspace overview is 5,500 CSS pixels tall.** Where: `WorkspaceDetailPage.tsx`, `BrandsSection.tsx`, `AccountsSection.tsx`. Evidence: `31-workspace-detail` (11,096 px at 2x). Every account has its own address form, save button and delete button; the edit-workspace form opens the page. Fix: move the accounts to the Accounts page; keep the name, time zone and brands on the overview; collapse "Edit workspace" behind a button.

**F-11. "Ready to post" is one long list of repeated cards.** Where: `ReadyToPostPage.tsx`. Evidence: `20-ready-to-post` (5,600px). Fix: section 3.4.

**F-12. Delete concepts are confusing and the danger area sits at the bottom.** Where: `PostComposerPage.tsx:1304`, `:1432`. Evidence: `61-post-published`, `71-delete-post-confirm`. Fix: one "Delete" action in the post header menu; its dialog says exactly what happens per account in a table (Removed by the app / You delete it yourself / Already gone); keep the confirmation step and the red styling.

**F-13. Status language mixes the app's states with the platform's and uses colour that clashes with the brand.** Where: `StatusChip.tsx`, tokens. Evidence: chips are Draft, Scheduled, Ready to post, Publishing, Published, Failed, Cancelled, Deleted; each has colour, dot shape and word, which is good. But "Ready to post" in purple is the brand's equity colour and is easily confused with "Scheduled" blue in a dense grid (`10-calendar-org-month`). Fix: map to brand semantic colours: Scheduled = info `#356f9d`, Ready to post = warning `#975e0f` on `#fef4e6` (this needs you), Published = success `#227769`, Failed = danger `#ba4238`, Draft/Cancelled/Deleted = muted `#5b574c`. Keep the dot shapes. Rename "Ready to post" to "Post by hand" in the interface only if you agree: the owner's word is "ready to post"; I leave it as is.

**F-14. Feedback after actions is thin.** Where: composer, Ready to post, workspace forms. Evidence: "Post saved." in plain text next to Save (`55-composer-after-save`); no message after "Mark as posted" (`21-ready-after-mark-posted`). Fix: a toast or banner at the top of the page ("Saved. 4 posts scheduled for Wed 16 Dec 09:00. View in calendar") with a link and a one-step "Undo" where the API supports it (mark-posted has an undo endpoint).

**F-15. Terminology: workspace, brand, venture.** Fix: section 3.6.

**F-16. Visual identity does not match the brand.** Section 2. Evidence: every screenshot.

### Minor

**F-17. Empty states.** Mostly good and literal (`23-ready-empty`, `41-posts-empty`). The new empty workspace gives no next step: "Add a brand" is at the bottom of the overview (`33-workspace-empty-overview`). Fix: a single "Next step" line with a button.

**F-18. Login is plain.** `01-login` has the product name and two fields. Fix: add the mark, and use the brand's navy hero (Design System dark tokens) so the first thing seen is recognisably ideaSquared.

**F-19. Copy.** The voice guide says "Product UI: functional, brief". Most copy is. Fix these: "Posts can be drafted and scheduled for an account that is not connected yet. The app publishes to Instagram accounts and Facebook Pages that are connected on the Meta accounts page. Every other account is posted to by hand." (Brands section, 3 sentences before any action) to "Instagram and Facebook Pages: the app posts. Other accounts: you post by hand."; "This account cannot be changed because it is publishing or has been published." is fine; "mock platform" strings are for dev only. Page title pattern "Posts - ideaSquared - Social Publisher" starts with the least useful word; use "ideaSquared posts".

**F-20. The product name.** "Social Publisher" appears as bold text. The brand says ideaSquared is one word with lowercase i. Fix: use the mark plus "ideaSquared Social" or keep "Social Publisher" next to the mark; owner's choice.

**F-21. Mobile header uses 205px before content.** Evidence: measured `mobileHeaderHeightBeforeContent=205`; the five navigation items wrap onto two rows, with "Sign out" beneath (`10-calendar-org-month-mobile-light`). Fix: a 56px top bar with the mark, a "New post" button and a menu; a bottom tab bar with This week, Calendar, Ready to post, Accounts.

**F-22. Accessibility details.** axe-core 4.x (wcag2a, wcag2aa, wcag21aa, best-practice) on 10 pages: no violations in light and dark at 1440 wide. On a 390px phone: one, `scrollable-region-focusable` on the `<pre>` that shows the example row on Add accounts (`add-accounts` page); fix: `tabindex="0"` on that element. Manual: focus ring is 3px solid on every control (kept from the app). Heading order is consistent in the pages I read. Target sizes: all measured controls 36px or taller; sidebar links 41px; phone navigation 41 to 44px (above the 24px WCAG 2.2 minimum; below a comfortable 44px for "Workspaces", "Meta accounts" and "System" at 41px). Contrast, measured: app muted text 7.04:1, app accent on white 7.90:1, app border 3.90:1 on white; the app's very light divider `#d3d7e0` on `#f4f5f8` is 1.32:1, acceptable for a hairline.

**F-23. Dates.** Format "9 Dec 2026, 09:00 (Europe/London)" repeated on every card; the time zone is the same everywhere. Fix: show the time zone once in the page header.

**F-24. Dark mode follows the OS only and is neutral grey-black.** Fix: use the brand's navy tokens in dark (section 5).

## 5. Redesign proposal

Direction: keep the engine, API and routes. Change the shell, add one page (This week), rebuild the composer layout, give the calendar one box per post, add an Accounts page, and replace the tokens. Information architecture leads; the look follows from the brand tokens.

### 5.1 Navigation model

A top bar (56px, brand pill style from `navigation.html`) with: the mark and "Social Publisher" (links to This week); a **venture switcher** ("All ventures" by default); **search** (Ctrl/Cmd+K); a **New post** button (signal fill, the only accent per screen); the user menu (Sign out, System). Below it, a sidebar on wide screens, a bottom tab bar on phones.

| Item               | What it is                                            | Replaces                                                                               |
| ------------------ | ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| This week          | Home                                                  | `/calendar` as the landing page                                                        |
| Calendar           | Week and month, all ventures or the chosen one        | Calendar page and each venture's Calendar tab                                          |
| Posts              | Filterable list (venture, status, account)            | Each venture's Posts tab                                                               |
| Ready to post `12` | The by-hand queue                                     | unchanged name, better page                                                            |
| Accounts           | Every account, connect Meta, add from a list, Discord | Meta accounts page, account blocks on the workspace overview, Add accounts from a list |
| Ventures           | Venture settings and brands                           | Workspaces list and overview                                                           |

Every basic job is one or two steps: see the week (0), create (1), find (search: 2), ready list (1), accounts (1), switch venture (2). The venture switcher filters This week, Calendar, Posts, Ready to post and Accounts at once; there are no per-venture tabs.

### 5.2 Wireframes

**Home ("This week"), desktop 1440**

```
+--[i²] Social Publisher--[All ventures v]--[ Search posts, accounts  Ctrl K ]--[+ New post]--[Founder v]+
| This week      | Mon 14 Dec to Sun 20 Dec  (Europe/London)                    [< Prev] [Today] [Next >]|
| Calendar       |                                                                                        |
| Posts          | NEEDS YOU                                                                              |
| Ready to post  | +----------------------------------------------------------------------------------+   |
|   12           | | ! Failed (2)    Sunday sale post, Instagram @adoptdontshop. Rejected.  [Open] [Try again]| |
| Accounts   !1  | | ! Reconnect (1) Instagram @creatrgrid. Token expired.                  [Reconnect]       | |
| Ventures       | | 12 Ready to post  oldest due 9 Dec (5 days overdue)                    [Start posting]   | |
|                | +----------------------------------------------------------------------------------+   |
|                |                                                                                        |
|                | NEXT 7 DAYS                                                                            |
|                | Today, Mon 14                                                                          |
|                |  09:00  This week's rescues   AdoptDontShop   [IG]            Published                |
|                |  10:00  Creator interview     CreatrGrid      [X][LI]         2 ready to post          |
|                | Tue 15                                                                                 |
|                |  18:00  Build log 12          ideaSquared     [IG][Discord]   Scheduled                |
|                | Wed 16                                                                                 |
|                |  09:00  Studio notes: why...  ideaSquared     [IG][LI][X][FB] Scheduled                |
|                |  11:00  One link launch       CreatrGrid      [X][IG!][LI]    Scheduled, IG reconnect  |
|                | Thu 17 ...                    Sun 20: nothing scheduled        [+ New post for Sun 20] |
+------------------------------------------------------------------------------------------------------+
```

**Home, phone 390**

```
+-----------------------------+
| [i²]   Social Publisher  [=]|
| [All ventures v] [+ New post]|
| This week  14 to 20 Dec     |
| NEEDS YOU                   |
| ! 2 failed            [Open]|
| ! 1 reconnect     [Reconnect]|
| 12 ready to post      [Start]|
| TODAY                       |
| 09:00 This week's rescues   |
|  AdoptDontShop  [IG] Published|
| 10:00 Creator interview     |
|  CreatrGrid [X][LI] 2 ready |
| TUE 15                      |
| 18:00 Build log 12 ...      |
+-----------------------------+
| This week|Calendar|Ready 12|Accounts|
+-----------------------------+
```

**Calendar, desktop (week, one box per post)**

```
| Calendar  [Week|Month]  [< Today >]  Venture: [All v]  Show: [All statuses v]            [+ New post]|
|  Mon 14        | Tue 15        | Wed 16         | Thu 17        | Fri 18        | Sat 19  | Sun 20 |
|  |09:00 This   | |18:00 Build  | |09:00 Studio  | |12:00 Meet   | |10:00 Rescue | |10:00  | (empty)|
|  |week's rescu | |log 12       | |notes: why we | |Biscuit      | |spotlight    | |Change | + New  |
|  |[IG] Pub     | |[IG][DC] Sch | |[IG][LI][X][FB]| |[IG][FB][X][TT]| |[IG] Sch    | |log 9  |        |
|  |ADS  (stripe)| |ISQ (stripe) | |ISQ  Scheduled| |ADS  Scheduled| |ADS          | |[X][LI]|        |
|  |10:00 Creator| |             | |11:00 One link| |             | |14:00 (grey) | |[TT]   |        |
|  |[X][LI] 2 rdy| |             | |CG [X][IG!][LI]|              | |Cancelled    | |       |        |
```

Box rules: venture colour stripe on the left (a distinct hue per venture from the brand's palette: navy, signal, circuit, equity are available; use them only for the stripe and name, not for status); the venture's short name in the box; platform chips; one status word.

**Calendar, phone**: agenda list (as the week view is today), 1 row per post, no grid.

**Composer, desktop**

```
| New post                                                                       [Save draft] [Schedule 4] |
| Venture/brand: [ideaSquared v]            Preview            +------------------------------+          |
| Accounts:  [x IG] [x LinkedIn] [x X] [x Facebook] [ ] TikTok [ ] YouTube [ ] Discord  (Select all)  |  |
| Image:   [ thumbnail ]  Replace  Remove                      | [IG] [LI] [X] [FB] tabs      |          |
| Caption (all accounts)                                       |  image + caption as it looks |          |
| [__________________________________________________]        |  X: 389/280  Too long        |          |
| X 389/280 over.  IG 65/2,200  LI 65/3,000  FB 65/63,206      +------------------------------+          |
| When:  [Wed 16 Dec] [09:00]   (Europe/London)    ( ) Draft  (o) Schedule  ( ) Post now                   |
| > Change caption or time for one account (X is too long)                                                |
+-----------------------------------------------------------------------------------------------------------+
```

**Composer, phone**: single column in this order: venture, accounts (chips), image, caption, when, "Change for one account" disclosure, preview (collapsed), sticky bottom bar with "Schedule 4 posts".

**Post detail, desktop**

```
| < Posts    Studio notes: why we write the gates down                        [Edit] [...: Cancel all, Delete]|
| ideaSquared.  Scheduled for Wed 16 Dec 09:00.  4 accounts.                                                   |
| +-- Accounts --------------------------------------------------+   +-- Preview --+                         |
| | Instagram @ideasquared     Scheduled   [Cancel]               |   |             |                         |
| | LinkedIn  @ideasquared     Scheduled   [Cancel]               |   |             |                         |
| | X         @ideasquaredhq   Scheduled   [Cancel]               |   |             |                         |
| | Facebook  ideaSquared      Scheduled   [Cancel]               |   +-------------+                         |
| +---------------------------------------------------------------+                                           |
| Caption (shared)   [ ........ ]    Image [thumb]                                                           |
```

Published or failed posts show the same page with read-only caption, the reason for failure in a box under the account row, and "Try again" on that row.

**Post detail, phone**: the same blocks stacked; the account rows become cards with the action button at the right; the "..." menu holds Cancel all and Delete.

### 5.3 Token changes (proposed values, all from the Design System)

Replace `apps/web/src/styles/tokens.css` names with the Design System names, or alias them. Use `data-theme="dark"` to match `tokens.css`; `color-scheme` follows the OS by default and the user can override.

| Token                             | Light                                                                                                                 | Dark                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `--bg`                            | `#f7f6f2`                                                                                                             | `#08182a`                                   |
| `--bg-raised`                     | `#ffffff`                                                                                                             | `#0f2238`                                   |
| `--bg-sunken`                     | `#efece4`                                                                                                             | `#04121f`                                   |
| `--fg` / `--fg-body`              | `#14130f` / `#2c2a25`                                                                                                 | `#f7f6f2` / `#d8d3c5`                       |
| `--fg-muted` / `--fg-subtle`      | `#5b574c` / `#6f6a5c`                                                                                                 | `#9aa1ab` / `#818995`                       |
| `--line` / `--line-strong`        | `#e2ddd1` / `#928566`                                                                                                 | `rgba(255,255,255,.08)` / `#3f6f9e`         |
| `--accent` / `--accent-fg`        | `#e8911a` / `#08182a`                                                                                                 | `#e8911a` / `#08182a`                       |
| `--link` / `--link-hover`         | `#08182a` / `#9a5c09`                                                                                                 | `#f7f6f2` / `#f4a93b`                       |
| `--focus-ring`                    | `#bf7613`                                                                                                             | `#e8911a`                                   |
| Status: scheduled                 | `#356f9d` on `#eaf1f7`                                                                                                | `#4c8ec3` on `#0f2238`                      |
| Status: ready to post             | `#975e0f` on `#fef4e6`                                                                                                | `#e8911a` on `#33260d`                      |
| Status: published                 | `#227769` on `#e6f5f1`                                                                                                | `#2fa692` on `#0f2238`                      |
| Status: failed                    | `#ba4238` on `#fbe9e7`                                                                                                | `#d06b62` on `#0f2238`                      |
| Status: draft, cancelled, deleted | `#5b574c` on `#efece4`                                                                                                | `#9aa1ab` on `#04121f`                      |
| Fonts                             | `Fraunces` for page titles (500, opsz 96, -0.02em); `Inter Tight` for everything else; `JetBrains Mono` for addresses | same                                        |
| Type sizes                        | body 16/1.6, small 14/1.5, caption 12/1.4, h2 700 28px, h3 600 22px                                                   | same                                        |
| Radius                            | inputs 12, cards 18, small controls 8, buttons and chips 999                                                          | same                                        |
| Spacing                           | 4, 8, 12, 16, 20, 24, 32, 40, 48, 64; card padding 24                                                                 | same                                        |
| Shadow                            | cards `--shadow-sm`, hover `--shadow-md`, menus `--shadow-lg`                                                         | none on dark (the site sets them to `none`) |

The status pairs in the last six rows are my proposal built from the brand's semantic colours; the Design System defines the colours but not the soft fills (the `badges.html` fills `#e6f5f1`, `#fef4e6` are its own). I did not compute contrast for the new soft fills. Do that when building (target 4.5:1 for text).

Components: buttons are pills (primary signal fill with navy text; secondary navy fill; ghost with `--line-strong` border; text button with arrow); "once per viewport" means "New post" (or the page's one primary action) is the only signal-coloured button on screen, so "Save" in the composer becomes navy and "Schedule 4" is signal while "New post" in the header is hidden on the composer page. Chips are pills with a 6px dot and a word. The count badge ("12") is signal with JetBrains Mono 11px and navy text. Inputs 12px radius with `--line-strong` borders. Cards 18px radius, 24px padding, `--shadow-sm`. Use the mark (`logo-mark.svg` on light, `logo-mark-on-dark.svg` on dark) 28px high in the top bar and as the favicon.

Voice: UI text stays functional and brief. Use "Save", "Schedule 4 posts", "Post now". No "just" or "simply". Name the thing: "Ready to post: 12". Never "Idea Squared".

### 5.4 Page by page

- **Login**: navy page with the white mark, "Sign in" in Fraunces, two fields, one signal button. Keep the existing error text.
- **This week** (new): section 5.2.
- **Calendar**: one box per post, venture stripe, week default, month as a compact grid with dots on phones; header holds venture, status filter and New post; "N more" opens a day panel in place.
- **Posts** (new top-level): table with title, venture, accounts as chips, next time, status; filters; sort by next time ascending by default with "Failed" and "Ready" pinned on top.
- **Composer**: section 5.2. After Save, a banner and the post's page; after "Post now", a result table.
- **Post detail**: section 5.2; one delete.
- **Ready to post**: compact list and panel; overdue first.
- **Accounts** (new): table and side panel; Meta connect, Discord webhook, add from a list as buttons at the top.
- **Ventures**: list of the four ventures with counts (posts this week, accounts needing attention); venture page = name, time zone, brands.
- **System**: add links from each count to the filtered Posts page.
- **Not found**: add "Go to This week" (the page already has a link).

## 6. Implementation plan

Each slice ships alone and leaves the app working. Order is by what you will notice first: finding things.

### Slice 1: Find things (navigation, This week, search, New post)

Files: `components/Shell.tsx`, `App.tsx` (routes), new `pages/ThisWeekPage.tsx`, new `components/VentureSwitcher.tsx`, `components/SearchBox.tsx`, `components/WorkspaceLayout.tsx` (remove tabs), `styles/layout.css`; API: a read-only search route and the attention summary route reusing `/publishing/summary`, `/ready-to-post` and the posts list (`apps/api/src/posts/routes.ts`).
Owner notices: sign-in lands on This week; the top bar has New post, a venture switcher and search; failed, reconnect and ready to post are one list with counts in the navigation; the venture tabs are gone; the composer's brand defaults to the venture's own brand (F-04).

### Slice 2: Do the jobs (composer, post page, ready to post)

Files: `pages/PostComposerPage.tsx` (split into `ComposerForm`, `AccountPicker`, `SharedCaption`, `AccountOverrides`), `components/PublishingBlock.tsx`, `components/ConfirmDelete.tsx`, `pages/ReadyToPostPage.tsx`, new `components/Toast.tsx`, `styles/composer.css`.
Owner notices: one caption and one time for all accounts, an override only when needed, a result banner after every action, one Delete, "Cancel all", a compact Ready to post list with a panel that moves to the next item.

### Slice 3: Read the schedule (calendar and posts list)

Files: `components/Calendar.tsx`, `pages/CalendarPages.tsx`, new `pages/PostsPage.tsx` (global), `styles/calendar.css`, `StatusChip.tsx`.
Owner notices: one box per post with platform chips and a venture stripe; the phone shows a day agenda, not a clipped grid; a global Posts list with filters.

### Slice 4: Look like ideaSquared (tokens, type, logo, Accounts page)

Files: `styles/tokens.css`, `base.css`, `components.css`, `forms.css`, `layout.css` (new values from section 5.3), `apps/web/index.html` (fonts via self-hosted woff2 from the site assets, favicon, theme-color), new `components/Logo.tsx`, new `pages/AccountsPage.tsx` (merges `MetaAccountsPage.tsx`, `AccountsSection.tsx`, `AddAccountsFromListPage.tsx`, `DiscordWebhookControls.tsx`), `pages/WorkspaceDetailPage.tsx` (slimmed).
Owner notices: paper and navy, Fraunces titles, signal-coloured primary action, pill buttons, the mark in the top bar and as the favicon; one Accounts page.

Slice 4 can move earlier if you want the look first: the token swap alone (without the Accounts page) is safe and takes the least code. I rank it last because you said finding things hurts most.

## 7. What was not checked, and what is unverified

- **Connected Meta state**: only the "Not connected" page was seen (`70-meta-accounts`). The assignment tables, "Refresh", "Disconnect", and the OAuth round trip were not run; there is no real Meta app. Instagram and Facebook Page behaviour is the mock provider's.
- **Real publishing**: `MOCK_PUBLISHING=true`. The Instagram accounts in the seed were set to "connected" by writing to the local database directly (as were Discord webhooks, which need a real Discord check otherwise). Failed, uncertain and published outcomes come from the mock; messages like "The mock platform rejected this post." are dev text.
- **Seed data**: 4 ventures, 6 brands, about 40 posts-variants; the seed script wrote past dates straight into the local SQLite file to create last week's posts. Timestamps for published and failed posts are therefore my edits. The scheduler later changed one variant's state ("Build log 11" on Instagram shows "Scheduled" with a past time, a seeding artefact).
- **Drive files not read**: `forms.html`, `form-fields.html`, `cards.html`, `surfaces.html`, `iconography.html`, `logo.html`, `colors-accent.html`, `Nav.jsx`, `Primitives.jsx`, README (1) to (3). Component specs for forms, cards and icons are therefore not compared. `tokens.css` in the review folder is a transcription (section 2).
- **Fonts**: Inter Tight and Fraunces are not installed in this container; I did not render the proposed typography. Licences: the site says its fonts are self-hosted under SIL OFL.
- **Not pressed**: account "Delete" buttons, "Delete from accounts" (Instagram has none; Facebook and Discord removal paths were not exercised), "Delete" brand, "Replace webhook" and "Remove webhook", the workspace edit form, sign-out. I did not check whether account "Delete" asks for confirmation.
- **Phone testing** is Chromium with touch emulation at 390x844, not a real device. The 205px header and the 800px grid are measured. I did not inspect the dark phone shots in detail.
- **Dark theme** screenshots exist for pages and the composer; the delete flows and Add accounts steps are light only.
- **Click counts** are mine, by walking the flows with Playwright selectors and reading the code. They are not from a user test. The task steps assume you know that Workspaces holds the venture; a first-time user did not (I found the "New post" button by reading the code first, then confirmed it in the UI).
- **Keyboard pass**: measured Tab order and focus outline (3px solid on every control tried). Tab count to Save (24) was taken with one account ticked because the brand default (Founder notes) had one account. I did not test screen readers.
- **axe-core** covers only what automation can detect. It found nothing on 10 pages in light and dark at desktop width and one item on a phone (add accounts); the phone pass covered the same 10 pages in light only.
- **No search exists** in the app today (checked in the code and UI). The API routes and cost of adding search are my estimate.
- **Ranking of findings** reflects the owner's instruction (finding things first) and my judgement; it is not user-tested.
- The local dev server was stopped at the end. `apps/api/.dev.vars` (gitignored) and `apps/api/.wrangler` (local data) were left in the worktree. No application code was changed, nothing was committed or pushed.
