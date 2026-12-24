# Design principles and tests

How Underpainting pages should look and read, and how to check a page before it goes live. Applies to the public site, the members app, and branded tool pages. The brand kit (`brand/`) holds colors, type and logo files.

Sources: the user's own design feedback (2026-11-08 onward) and section 4 of "The Filmmaker's Rulebook: Quick Checklist" (birep's "LLM UI Smells" gist), adopted 2026-12-06 and adapted to this project.

## Principles

1. **Every visual move has a reason.** A border, gradient, animation or extra style must show state or hierarchy. "It looked too plain" is not a reason. Calm and plain is the goal.
2. **Space and type do the structuring.** A consistent spacing scale, at most two type styles per page. No rows of identical bordered cards. Fewer elements, each spaced well: the space above and below a line of text must look equal, so measure it on phone and desktop (the home page trims text boxes with `text-box` to make this exact). If an element can't be spaced well, leave it out.
3. **One primary action per view.** One button; everything else is a text link.
4. **Talk about the reader's work, not the tools.** Say "your plan", not the app's name or "board". Don't name hosting, sign-in or AI tools in public copy.
5. **Plain, direct words.** "I" and "you", never "we/us". No hype verbs (elevate, supercharge, unlock, seamless). Simple, and not sounding like AI. "Coaching" appears once, in the FAQ only.
6. **Labels only when something is live or unusual.** No status pills, tags, eyebrow labels or monospace numbers for decoration. Mark a state only if it changes or needs attention.
7. **No emoji in headings or buttons.** Icons only when they do a job, monochrome, matching the text color. No drawn illustrations on the landing page. One picture is allowed in the home page's first screen: a real under-layer (underpainting, X-ray, underdrawing), tinted warm, with a credit in the footer (`images/CREDITS.md`). Later, the owner's own photos and drawings, or work by artists they know, with written permission and a credit.
8. **No outside company unless the user said yes to it.** No links, scripts, fonts, embeds or names of Google or any other company the user hasn't approved. To the user, an unapproved one on the site is the same as the site being defaced. Approved now: Stripe (payments), UptimeRobot (status page), Belvedere (picture credit link only). Self-hosted tools on underpainting.club subdomains are fine.

## Tests

Run before pushing a page change. **Auto** = `bash scripts/design-check.sh` (also runs on every push to main; a failure emails you). **Look** = 2-minute manual check on phone and desktop.

| # | Test | How |
|---|------|-----|
| T1 | Each border, gradient, animation and color change answers "what state or level does this show?" Animations/gradients carry a `/* why: ... */` comment. | Auto (comment) + Look |
| T2 | No monospace type, eyebrow labels or decorative numbers. | Auto (mono) + Look |
| T3 | Every badge, pill or tag marks a live, important or non-default state. Count them; zero is normal. | Look |
| T4 | No tool or stack names in public copy (Vikunja, openTodo, Pocket ID, Fly.io, Claude, etc.). | Auto |
| T5 | No hype verbs, no we/us/our, no "board" or "shared plan", "coach" at most once. Read the page aloud: does it sound like a person? | Auto + Look |
| T6 | No rows of identical bordered boxes; at most two type styles; spacing feels even. | Look |
| T7 | No emoji; any icon is monochrome and does a job. | Auto (emoji) + Look |
| T8 | Exactly one primary button in view at a time. | Look |
| T9 | No unapproved outside company: no Google or other ad-company names, links or scripts, and every outside link is on the approved list in `scripts/design-check.sh`. | Auto |

## Known exceptions

- `brand/` is an internal reference page: it names tools and shows color chips on purpose. Not scanned.
- Pricing tiers on the landing page use three bordered boxes. Side-by-side tiers are a real comparison, so this is allowed for now; revisit if the page feels boxy (T6).

## Changing this file

Change a principle only with a DECISIONS.md entry. Add a word to the scan in `scripts/design-check.sh` when a review catches the same thing twice.
