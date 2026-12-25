# Design principles and tests

How Underpainting pages should look and read, and how to check a page before it goes live. Applies to the public site, the members app, and branded tool pages. The brand kit (`brand/`) holds colors, type and logo files.

Sources: the user's own design feedback (2026-11-08 onward) and section 4 of "The Filmmaker's Rulebook: Quick Checklist" (birep's "LLM UI Smells" gist), adopted 2026-12-06 and adapted to this project.

## Owner

The Design Lead (a hat Claude wears; see AGENTS.md) owns this file and every visual change. Each change is checked against the principles, the Style reference and the history below, and this file is updated in the same commit when a rule changes. Goal: one small, consistent set of parts that makes new pages easy.

**Raise, don't hold back (owner, 2026-12-24):** when one page gets better, the other pages are raised to its level; never make a page plainer so it doesn't outshine the rest. Improvements go into the shared parts first.

**Design goals:** calm and spacious, one picture that shows a real under-layer, fewer elements each spaced well, one button per view, text links for the rest, two typefaces, no card grids, at most one moving thing per page, nothing from ad-funded companies. **History:** the owner's design feedback and the reasons behind these rules are in the decision log (DECISIONS.md, private operating repo) and project memory ("feedback-members-design", "members-page-jobs"). Read them before changing a rule.

**Keeping this file current:** add, change, or remove a rule here in the same commit as the page change that needs it. Test T11 flags a commit that changes CSS without touching this file.

## Principles

1. **Every visual move has a reason.** A border, gradient, animation or extra style must show state or hierarchy. "It looked too plain" is not a reason. Calm and plain is the goal.
2. **Space and type do the structuring.** A consistent spacing scale, at most two type styles per page. No rows of identical bordered cards. Fewer elements, each spaced well: the space above and below a line of text must look equal, so measure it on phone and desktop (the home page trims text boxes with `text-box` to make this exact). If an element can't be spaced well, leave it out.
3. **One primary action per view.** One button; everything else is a text link.
4. **Talk about the reader's work, not the tools.** Say "your plan", not the app's name or "board". Don't name hosting, sign-in or AI tools in public copy.
5. **Plain, direct words.** "I" and "you", never "we/us". No hype verbs (elevate, supercharge, unlock, seamless). Simple, and not sounding like AI. "Coaching" appears once, in the FAQ only.
6. **Labels only when something is live or unusual.** No status pills, tags, eyebrow labels or monospace numbers for decoration. Mark a state only if it changes or needs attention.
7. **No emoji in headings or buttons.** Icons only when they do a job, monochrome, matching the text color. No drawn illustrations on the landing page. One picture is allowed in the home page's first screen: a real under-layer (underpainting, X-ray, underdrawing), tinted warm, with a credit in the footer (`images/CREDITS.md`). Later, the owner's own photos and drawings, or work by artists they know, with written permission and a credit. The influences page (`/influences/`) may show a few pictures inside its rows, only where the picture explains the entry, each with its credit and license under it.
8. **No outside company unless the user said yes to it.** No links, scripts, fonts, embeds or names of Google or any other company the user hasn't approved. To the user, an unapproved one on the site is the same as the site being defaced. Approved now: Stripe (payments), UptimeRobot (status page), Belvedere (picture credit link only); links only, on the influences page: Wikipedia, The New York Times, bluemoon.ee, State Library of NSW, edwardtufte.com, and creativecommons.org for license links (user, 2026-12-24). Flickr, as the credit link for the murmuration photo the user chose (user, 2026-12-25). Self-hosted tools on underpainting.club subdomains are fine.

## Tests

Run before pushing a page change. **Auto** = `bash scripts/design-check.sh` (also runs on every push to main; a failure emails you). **Look** = 2-minute manual check on phone and desktop.

| # | Test | How |
|---|------|-----|
| T1 | Each border, gradient, animation and color change answers "what state or level does this show?" No explanatory comments in the code (user, 2026-12-25); the reason lives in this file. | Look |
| T2 | No monospace type, eyebrow labels or decorative numbers. | Auto (mono) + Look |
| T3 | Every badge, pill or tag marks a live, important or non-default state. Count them; zero is normal. | Look |
| T4 | No tool or stack names in public copy (Vikunja, openTodo, Pocket ID, Fly.io, Claude, etc.). | Auto |
| T5 | No hype verbs, no we/us/our, no "board" or "shared plan", "coach" at most once. Read the page aloud: does it sound like a person? | Auto + Look |
| T6 | No rows of identical bordered boxes; at most two type styles; spacing feels even. | Look |
| T7 | No emoji; any icon is monochrome and does a job. | Auto (emoji) + Look |
| T8 | Exactly one primary button in view at a time. | Look |
| T10 | Style budget: the number of different font sizes and hex colors in each stylesheet may only go down. A new page uses the parts in "Style reference" below; a new size or color must replace one, not add one. | Auto |
| T13 | Spacing: every visible gap on every public page, at phone and desktop width, matches the rule for what it sits between ("Spacing" below). Measured from the rendered page by `scripts/spacing-check.mjs`, baseline to cap top, ±6px. New pages are found automatically. It also checks every inline icon: its middle must sit between the middle of the x-height and the middle of the capitals of the text beside it, ±1px (added after the footer palette icon slipped low twice). And it checks that nothing covers a link at the top of each page, so every menu link can be tapped (added after the influences and free access menus stopped working, 2026-12-25). | Auto |
| T14 | Lean code: one stylesheet, `site.css`, linked by every public page; no `<style>` in a page; size limits in `scripts/design-check.sh` that may only go down. | Auto |
| T9 | No unapproved outside company: no Google or other ad-company names, links or scripts, and every outside link is on the approved list in `scripts/design-check.sh`. | Auto |

## Style reference

The small set of styles every page is built from. Check a design against this list before building; if a page seems to need something new, change this list first (and say why).

**Status:** the parts are Live (home page and members page, verified 2026-12-24 by screenshots). The token set is Planned: the two stylesheets still carry older sizes and colors; T10 stops them growing while they are merged down to this set.

**Spacing** (scale, only these): s1 .5rem · s2 1rem · s3 1.5rem · s4 2.5rem · s5 4rem · s6 6rem. All text is trimmed to cap height and baseline (`text-box`), so the space set in `site.css` is the space you see. Rules by what a gap sits between, phone / desktop, tested by T13 (Live 2026-12-25, after the owner had to point out uneven gaps one by one):

| Between | Gap |
|---|---|
| Two blocks of text, text and its link, a line and its text | s3 (24px); a heading or display line to its text may be s2–s3 |
| A label, area or caption and what it names | s1–s2 |
| Choices in a list (radio options) | s1–s2 |
| Two items (rows, tiers, form fields: 32–40px) | s4 / s5, rule included; a rule between them sits halfway, same space above and below (tested) |
| A group heading over several lines ("Before you decide") and its text | s3 / s3 + s1 |
| Tiles | s4; s5 across and down when there are three columns |
| A section heading and its first item | s4 (s2 to the rule, s3 below it) |
| A dark edge (picture band, dark row, dark section) and the content on either side | s4 / s5; a dark tile: s4 |
| Two light sections | s5 / s6 |
| The picture band's opening text | s1–s4, one composition; the one button s4 below the line above it |

No exceptions: a link sits the same distance below the last line of its own column, even when columns end at different heights (user, 2026-12-25).

**Type** (two faces: Cormorant Garamond for headings, Source Serif 4 for text):
- Display: home wordmark `clamp(3.4rem, 11vw, 8.5rem)`; page title `clamp(2.8rem, 7vw, 5rem)`.
- Hero lede (two short sentences, one per line): `max(1.125rem, min(5.5vw, 1.5rem), min(2.6vw, 2rem))`, so each sentence stays on one line on phones, never smaller than text.
- Section heading: `clamp(1.9rem, 3.2vw, 2.6rem)`.
- Group heading: 1.35rem.
- Text: 18px. Small: 16px. Fine print and notes under links: 15px.

**Colors:** ground `#f2ece1`, ink `#2a221d`, muted `#6b5b4d`, accent `#7c3f25`, line `#ddd1bf`; on the picture: dark `#17110e`, cream `#f6efe4`, cream muted `#e9ddcf`; live green `#7fd18b` (studio time open, nothing else).

**Parts:**
- Picture band: dark first screen with the under-layer picture and a left-to-right wash; menu on top.
- Top pattern: a line, its link right under it, a gap, then one button. Several lines stack as pairs. Exactly one button.
- Row: heading left, text and links right; thin rule between rows. A row may start its text with one line (`.line`), italic and one step smaller than the row's heading so the two don't compete; if one row in a list has it, every row has it. A row's form goes in the left column under the heading, like a picture. A row with a picture puts it under the heading, at most 15rem wide.
- Dark row (`.feature`, Live 2026-12-25): the one row that matters most, full window width, no rule beside it.
- Section headings: a section you read through puts its heading on its own line over a thin rule (`.ruled`); a section you look things up in (`.side`: Questions, Privacy) puts it beside the content. Never mix the two in one section. A dark section (`.dark`) uses the picture texture and alternates with light ones.
- Account group: group heading left, actions right; each action names what it does and where it opens.
- Text link: bold, with an arrow in front. Button: cream on the picture, accent elsewhere.
- Hover and keyboard focus: the charcoal sweep behind the link. No underline change, no motion.
- Icons (Live 2026-12-24, home footer background switch): Lucide only (lucide.dev, ISC license). Paste the SVG into the page; never load it from another site. Size 1em so it sits on the text line (`.icon`, centered on the capital letters), color follows the text, stroke 2. An icon goes next to words, or has an `aria-label` when it stands alone. At most one icon per line. Never use an icon only to decorate.
  - Live 2026-12-24: `arrow-up-right` after a link to another site (influences page titles), with the site name in hidden text for screen readers. Planned, not built: the same icon after a link that opens another tool (members page account links, "Opens your billing page on Stripe"); `calendar-plus` on "Add studio time to your calendar". Not planned: icons in menus or headings, or in place of the text-link arrow.
- Wordmark (Live 2026-12-24): the word "Underpainting" in Cormorant Garamond 500, nothing else. The brand files (`brand/email-wordmark.png`, `brand/vikunja-logo-*.png`) use the same plain wordmark; the rust square "U" is only the small icon (favicon, app icons). When the wordmark changes, remake the brand files in the same commit: tools load them by address.
- Inner page top (Live 2026-12-24, `/influences/`): the same menu and dark picture band as the home page, shortened (not full screen), with the plain wordmark "Underpainting" at the left of the menu linking home. Page title and one lede line in the band. The layered two-colour mark is an unused leftover from the 2026-12-24 redesign previews; never show it. Test T12 checks every public page for the menu and band.
- Tiles for long lists (Live 2026-12-24, `/influences/`): when a list passes about six items, rows blur together, so use tiles in columns (1 on phones, 2 from 40rem, 3 from 64rem; CSS columns, DOM order = reading order). Each text tile: linked title (16px semibold, with the outside-link icon), area (16px italic muted), one display line at section-heading size (italic with quote marks when it's a quote), then 16px text. Two tile kinds: dark (an echo of the picture band) and open (text on the page ground). Which is which has a rule (user, 2026-12-25): a quote (someone's own words) and an old picture with its entry get a dark tile; everything else is open. About one tile in three is dark, spread so no two dark tiles or pictures sit one above the other. No light filled boxes and no borders, because those read as cards. A picture sits on top of its own entry's tile with its credit under it; a picture that belongs to no entry gets its own tile. A moving picture plays when fully on screen, again each time it returns, never with reduced motion, and ends on a still frame; it is the page's one moving thing. One gap between tiles, the same across and down (`--s4`; `--s5` with three columns, user 2026-12-25: "crowded"), measured from what you can see: a dark box's edge, a caption's last line, or an open tile's first and last line of text (text-box trim, no padding on open tiles). Inside a tile, a picture's credit sits closer to its entry (`--s2`) than to the next tile.
- Live dot: green, only while studio time is open. Open-now pill: bottom of the window, only while studio time is open.

## Known exceptions

- `brand/` is an internal reference page: it names tools and shows color chips on purpose. Not scanned.
- Pricing tiers on the landing page use three bordered boxes. Side-by-side tiers are a real comparison, so this is allowed for now; revisit if the page feels boxy (T6).

## Building a new page

Link `/site.css` and start from a copy of the menu, picture band and footer (inner pages: `influences/index.html`'s header with the wordmark), then add parts from the Style reference. Don't add a `<style>`: if a part is missing, add it to `site.css` and this file. Run the design check (with T13) on the page before showing it to anyone, previews included. Before publishing, put screenshots of the new page and the home page side by side, on a phone and a desktop, and check the frame matches. If a page seems to need a different frame, ask the owner first; don't write a new variant into this file to fit the build.

## Changing this file

Change a principle only with a DECISIONS.md entry. Add a word to the scan in `scripts/design-check.sh` when a review catches the same thing twice.
