Load the project-norms skill before any work. If it is not available, say so in your first reply.
Start your first reply with the project check line from that skill.

# AGENTS.md

## Purpose and state

Underpainting is a one-person studio for people who keep a website, a side project, or other technical work going on their own. This repo holds the public site (underpainting.club, GitHub Pages) and the members app (members.underpainting.club, Fly.io). Both are live. Beta invites go out Tue 2027-01-12.

## Where things are

- Public site: `index.html`, `free-access/`, `images/` (picture credits in `images/CREDITS.md`).
- Members app: `app/` (plain Node, no dependencies) serves `members/`. Env vars are listed at the top of `app/server.mjs`.
- Every outside link the members app shows: `app/links.mjs`. Change links there only.
- Design rules and tests: [DESIGN.md](DESIGN.md). Word rules: [STYLE.md](STYLE.md). Brand kit: `brand/`.
- Decisions, runbook, costs, and the task list live in the owner's private operating repo, not here.

## Commands

- Design check (run before every page push, previews too): `bash scripts/design-check.sh`. It includes the spacing test (`node scripts/spacing-check.mjs`, needs playwright-core). All public pages share one stylesheet, `site.css`; pages have no `<style>`.
- Members app tests: `node --test app/server.test.mjs`
- Run the members app locally: `node app/server.mjs` (sign-in needs the real env vars, so most pages need production).
- Weekly link check (also runs in CI): `node scripts/link-check.mjs`
- Deploy the site: push to `main`. GitHub Pages publishes it.
- Deploy the members app: push to `main`. `.github/workflows/deploy-members-app.yml` runs the tests and deploys when `app/`, `members/`, `Dockerfile`, or `fly.toml` change.
- Roll back: revert the commit and push.

## Rules

- **Design Lead owns how things look.** Any change to layout, spacing, type, color, icons, pictures, or interface text is a Design Lead job, even a one-line fix. Before the change: read DESIGN.md (principles, Style reference, known exceptions) and check the request against it and its history. Prefer an existing part over a new style. In the same commit: update DESIGN.md if a rule was added, changed, or clarified, and keep the T10 style budget the same or lower. After: run the design check, look at it at phone and desktop width, and say in the reply which rule it follows or changes.
- **A new page starts as a copy of the home page frame** (menu, picture band, footer; DESIGN.md "Building a new page"). Compare it side by side with the home page before publishing. Never write a new frame variant into DESIGN.md to fit a build; ask the owner. Test T12 enforces the menu and band. (Added 2026-12-24 after the influences page shipped without them.)
- `main` is live. Fetch before you edit, because other sessions push here too.
- Until the beta invites, site copy and design changes the owner asks for go straight to `main`, no separate approval. After that, ask.
- This repo is public. No secrets, private names, member details, or internal ids. Secrets live in 1Password and Fly secrets.
- Copy is written in a natural human voice, judged against STYLE.md. The owner's chat-reply rules (Simplified Technical English, short status lines) never apply to copy.
- One person runs this: "I" and "you", never "we". Keep the owner unnamed on public pages.
- Say "your plan". Never "board" or "shared plan". No tool or stack names in public copy.
- Every statement and link a visitor or member can see must be true today. If you can't check it, don't publish it, and say so.
- When a name, price, tool, or link changes, fix every public and member-facing mention in the same commit.
- Keep it light and portable: plain HTML, CSS, and JavaScript, few dependencies, standard formats.

## Never do

- Never add Google, or any ad- or tracking-funded company: no links, fonts, scripts, embeds, or "add to Google Calendar". Calendar invites are `.ics` files and emailed invitations only.
- Never skip or weaken a design-check or app test to get green.
- Never commit secrets or `.env` files.

## Ask first

- Any new outside company, service, or dependency.
- Changes to `fly.toml`, the Dockerfile, sign-in, payments, or anything that sends email to members.
- Deleting pages, data, or rooms.

## Definition of done

- `bash scripts/design-check.sh` passes; app changes also pass `node --test app/server.test.mjs`.
- For page changes, look at the page on phone and desktop widths (DESIGN.md "Look" tests).
- Every changed public statement and link is checked as true today.
- The owner's operating docs (decisions, runbook) and project memory are updated in the same piece of work when tools, setup, or architecture change.
