/**
 * Cloudflare Web Analytics (free, cookieless, no personal identification — matches the privacy policy).
 * The token comes from Cloudflare dashboard → Web Analytics → the site's JS snippet. It is public by design.
 * Empty = no beacon. Loaded only on public pages (Base layout), never in /admin.
 */
export const CF_BEACON_TOKEN = '';
