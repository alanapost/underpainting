# underpainting.club

This repo holds two things:

- **The public site** (underpainting.club). Edit `index.html`; GitHub Pages publishes `main` automatically.
- **The members app** (members.underpainting.club). Plain Node with no dependencies, in `app/`, serving the pages in `members/`. It runs on Fly.io (`fly.toml`, `Dockerfile`). Pushing to `main` runs its tests (`node --test app/server.test.mjs`) and deploys it when `app/`, `members/`, `Dockerfile` or `fly.toml` change.

To roll back either one, revert the commit.

Design rules and pre-push checks: [DESIGN.md](DESIGN.md). Run `bash scripts/design-check.sh` before pushing. How agents should work here: [AGENTS.md](AGENTS.md).
