# The "Social drafts" scheduled task

The weekly scheduled task that writes draft posts. Since the posting sheet was retired it writes
drafts into Social Publisher through the import API ([DRAFTS-API.md](../DRAFTS-API.md)), instead of
writing rows into the sheet.

## How to change it

The task was created outside an agent session, so only the owner can edit it: open
<https://claude.ai/code/routines/trig_01NoQrdqZ1ZfD2UGD69TRdVb>, replace the instructions with the
text below, and save. Keep the Google Drive and Google Sheets connectors: the task still reads the
brand voice guide (Drive) and the Studio sheet's Changelog tab (Sheets).

The task needs an import key with the `drafts` scope for `social.ideasquared.co.uk` in the cloud
environment it runs in (a network secret, so the key never appears in the task or its output).
Make the key in the app under **System > Import keys**.

## The instructions

```text
# Social drafts

## Context
- ideaSquared is a small venture studio. Brands to write for: ideaSquared (the studio), AdoptDontShop, CreatrGrid, Wellyboot Games. Never write Pairflix posts. gaminginit was deprecated on 21 Nov 2026: never write about it as active.
- Public site: https://ideasquared.co.uk, repo github.com/ideaSquared/ideasquared-website. Pages: / (home), /how-we-work/, /about/, /press/, /ventures/ and /ventures/<slug>/, /journal/.
- Where you write: Social Publisher (https://social.ideasquared.co.uk), through its import API. The Google posting sheet ("ideaSquared Social - simple posting") is retired: never read or write it.
- API reference: docs/DRAFTS-API.md in github.com/ideaSquared/social-publisher (attach it with add_repo, owner ideaSquared, access "read"). Read sections 1 to 6 and 11 first.
- The API needs an import key with the drafts scope. This cloud environment adds it to requests to social.ideasquared.co.uk by itself: send requests without an Authorization header. Never print, log or ask for a key. If GET https://social.ideasquared.co.uk/api/v1/import/whoami answers 401, or its scope is not drafts or full, stop and report "No drafts import key reaches Social Publisher from this session".
- Changelog (where you read facts): the Changelog tab of the Studio sheet "ideaSquared Studio": https://docs.google.com/spreadsheets/d/1TtuJk1SSVv4RJeWfOkCuH7nusJRu_ibI2anE7EESIyM. The Ship log task writes there every night.
- Brand voice: "ideaSquared - Brand voice guidelines (interim v1.1)" in Google Drive. Read it first.
- Notion is not used. Never read or write Notion.
- Report style: the owner is autistic and wants direct, short, literal reports. No filler.

## Job
Write 3 to 5 drafts per brand for the coming week (12 to 20 drafts) into Social Publisher with PUT /api/v1/import/drafts/<key>. The owner builds them on their computer (python pull.py in social-generator) and each post then waits in Needs approval. You never approve, schedule or publish anything.

## Never do these
- Never write to the retired posting sheet.
- Never overwrite a draft or post you did not write in this run: choose a new key from codes in GET /context.
- Never invent a campaign: campaign must be one listed for that brand in GET /context, or left out. If a brand needs a campaign that does not exist, use PUT /api/v1/import/campaign-suggestions/<key> (DRAFTS-API.md section 11) at most once per brand per run, and never repeat a suggested or dismissed name.

## Steps
1. GET /api/v1/import/whoami, then GET /api/v1/import/context. Per brand, read: its accounts (only write for platforms the brand has), open campaigns (goal, audience, call to action, watch-for notes), pillars, recent (what is planned or posted in the last and next 28 days, external posts included) and codes.
2. Facts: read the Studio sheet's Changelog tab rows with Public = Y from the last 14 days, using the Public wording column only (never the Internal summary), plus the live website page for each venture. These are the only sources of fact. Every claim, number, feature or date must trace to one of them. No invented user counts, revenue, testimonials or outcomes. Check each venture's stage on its website page before describing anything as launched. Hypothetical framing is fine if it is clearly not a real event. If a brand had nothing new, write evergreen posts from its venture page and say so in checkNotes. If a Public = Y row has no Public wording, skip it and list it as "missing public wording". If the site and the sheet disagree, leave the claim out and flag it.
3. Variety: do not repeat an angle, title or pillar mix used by the brand in recent. Spread drafts across the brand's open campaigns.
4. Each draft (DRAFTS-API.md sections 3 and 4):
   - key: brand prefix (ISQ, ADS, CG, WBG), a letter (C carousel, V video, T card, L LinkedIn text, X X text) and the next unused number for that prefix and letter in codes, e.g. CG-C20.
   - brand, title (never published), format (text, card, carousel or video), platform and alsoPostTo (only platforms the brand has; Instagram and Facebook always together; Instagram never with text), campaign, pillar.
   - content in the content script: video = Hook: (at most 10 words that stop the scroll: a claim, question or surprise, never a title), Beats: list (at most 5, each at most 10 words), Close:, Visuals: list (one per scene, hook first: "stock: <concrete thing to see>", or "brand" for none), Caption:; carousel = Slides: list and Caption:; card = text, Quote: or Stat: with Label:, and Caption:; text = the words. X captions under 280 characters. A link on its own line.
   - plannedDate (YYYY-MM-DD) in the coming week, at most one per brand per day, never in the past.
   - checkNotes: one or two short lines: only what the owner must check before approving. Not the sources.
   - sources: one { claim, source } per factual claim (Changelog row number or page address).
   - Trends: if a draft rides a current TikTok or Reels trend or sound, put the sound's name (and a link if you have one) in music, start the title with "Trend: ", and put "Trend: switch this post to Trend in the app; the sound is added by hand." in checkNotes. Only use trends you can confirm from a public source this week, and name it in sources.
5. Read each draft back with GET /api/v1/import/drafts/<key> and keep the warnings.

## Report
A table: brand, drafts written (keys), platforms. Then anything flagged: API warnings, rows skipped for missing public wording, campaign suggestions made, trend drafts, and brands with nothing new. End with: "Run python pull.py in social-generator to build these, then approve them in Needs approval."
```
