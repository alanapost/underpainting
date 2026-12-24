// Every outside link the members app shows, in one place. The app tests check that pages use only these,
// and scripts/link-check.mjs opens each one weekly. When a tool changes, edit this file only.
const ISSUER = process.env.OIDC_ISSUER ?? "https://login.underpainting.club";
export const LINKS = {
  plan: "https://plan.underpainting.club",
  chat: "https://chat.underpainting.club",
  chatSettings: "https://chat.underpainting.club/account/preferences",
  signIn: `${ISSUER}/settings/account`,
  book: "https://book.underpainting.club/paint/one-on-one",
  billing: "https://billing.stripe.com/p/login/3cIfZga4H9mp8Fwaj28Ra00",
  contact: "mailto:hello@underpainting.club?subject=Member%20question",
  close: "mailto:hello@underpainting.club?subject=Please%20close%20my%20account",
};
