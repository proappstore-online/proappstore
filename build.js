const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { FALLBACK, ownedUrl } = require('./scripts/listing-images.cjs');
// JSON for an inline <script>: escape characters that could end the tag or break parsing.
const jsonLd = value => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, char =>
  `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
const ROOT = __dirname;
const REGISTRY_PATH = process.env.REGISTRY_PATH || path.join(ROOT, 'registry.json');
const OUT_DIR = process.env.OUT_DIR || ROOT;
const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));

// Private apps never render (issue #3). Everything below derives from `apps`, so dropping
// them here keeps them out of cards, apps/<id>/ pages, the sitemap, catalogue.json,
// /promoters and /ideas. PUBLIC_INVENTORY=live fetches the platform's public list now;
// PUBLIC_INVENTORY_PATH reads a saved response. Either failing to load fails the build.
// With neither set (local/test builds) only entries explicitly marked private are dropped.
const publicInventory = require('./scripts/public-inventory.cjs');
function loadPublicIds() {
  try {
    if (process.env.PUBLIC_INVENTORY_PATH) {
      return publicInventory.parseInventory(publicInventory.readInventoryFile(process.env.PUBLIC_INVENTORY_PATH));
    }
    if (process.env.PUBLIC_INVENTORY === 'live') {
      const stdout = require('child_process').execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'public-inventory.cjs')], {
        env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26,
      });
      return publicInventory.parseInventory(JSON.parse(stdout));
    }
  } catch (error) {
    console.error(`Public inventory unavailable, refusing to build with every registry app: ${String(error.stderr || error.message).trim()}`);
    process.exit(1);
  }
  console.warn('Public inventory not loaded (set PUBLIC_INVENTORY=live to filter private apps); only entries marked private are dropped');
  return null;
}
const { kept: apps, dropped: droppedApps } = publicInventory.filterPublic(registry.apps, loadPublicIds());
for (const d of droppedApps) console.log(`Not rendering ${d.id}: ${d.reason}`);
if (!apps.length) {
  console.error('No public apps left to render; refusing to publish an empty storefront');
  process.exit(1);
}

// Registry shape validator — stop malformed/malicious entries at build time.
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const URL_RE = /^https:\/\/[a-z0-9.-]+\.proappstore\.online(?:\/.*)?$/;
function safeText(s, max) {
  return typeof s === 'string' && s.length > 0 && s.length <= max && !/[\x00-\x1f\x7f]/.test(s);
}
function validateRegistry(items) {
  const errors = [];
  const seenIds = new Set();
  const seenSlugs = new Set();
  for (const a of items) {
    if (!a.id || !ID_RE.test(a.id)) errors.push(`bad id: ${JSON.stringify(a.id)}`);
    else if (seenIds.has(a.id)) errors.push(`duplicate id: ${JSON.stringify(a.id)}`);
    else seenIds.add(a.id);
    const slug = a.publicSlug || a.id;
    if (!ID_RE.test(slug)) errors.push(`${a.id}: invalid publicSlug`);
    else if (seenSlugs.has(slug)) errors.push(`${a.id}: duplicate public listing slug`);
    else seenSlugs.add(slug);
    if (!safeText(a.name, 80)) errors.push(`${a.id}: name must be 1-80 chars without control chars`);
    if (!a.appUrl || !URL_RE.test(a.appUrl)) errors.push(`${a.id}: appUrl must be https://*.proappstore.online, got ${JSON.stringify(a.appUrl)}`);
    if (a.iconBg && !COLOR_RE.test(a.iconBg)) errors.push(`${a.id}: iconBg must be a #hex color, got ${JSON.stringify(a.iconBg)}`);
    if (a.category != null && !safeText(a.category, 80)) errors.push(`${a.id}: bad category ${JSON.stringify(a.category)}`);
    if (a.description != null && !safeText(a.description, 500)) errors.push(`${a.id}: description must be 1-500 chars without control chars`);
    if (a.proFeatures != null) {
      if (!Array.isArray(a.proFeatures)) errors.push(`${a.id}: proFeatures must be an array`);
      else if (a.proFeatures.length > 8) errors.push(`${a.id}: proFeatures > 8 items`);
      else for (const f of a.proFeatures) if (!safeText(f, 60)) errors.push(`${a.id}: bad proFeature ${JSON.stringify(f)}`);
    }
    if (a.sitemapUrl != null) {
      try {
        const sitemapUrl = new URL(a.sitemapUrl);
        if (sitemapUrl.href !== new URL('/sitemap.xml', a.appUrl).href) errors.push(`${a.id}: sitemapUrl must be the approved PAS launch host's /sitemap.xml`);
      } catch { errors.push(`${a.id}: invalid sitemapUrl`); }
    }
    if (a.socialImageUrl != null && (typeof a.socialImageUrl !== 'string' ||
        a.socialImageUrl !== ownedUrl(a.socialImageUrl, a.appUrl, a.appUrl, a.id))) {
      errors.push(`${a.id}: socialImageUrl must use the approved launch or store origin`);
    }
    for (const field of ['iconUrl', 'heroImageUrl']) {
      if (a[field] != null && (typeof a[field] !== 'string' || a[field] !== ownedUrl(a[field], a.appUrl, a.appUrl, a.id))) {
        errors.push(`${a.id}: ${field} must use the approved launch or store origin`);
      }
    }
  }
  if (errors.length) {
    console.error('Registry validation failed:\n  - ' + errors.join('\n  - '));
    process.exit(1);
  }
}
validateRegistry(apps);

const indexTemplate = fs.readFileSync(path.join(ROOT, 'templates', 'index.html'), 'utf8');
const detailTemplate = fs.readFileSync(path.join(ROOT, 'templates', 'app-detail.html'), 'utf8');

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Per-card icon backgrounds live in card-styles.css so a malformed iconBg
// slipping past validation never reaches an HTML style attribute.
function escapeAttrCss(s) { return String(s).replace(/[^a-z0-9_-]/gi, '_'); }
const cardIconBackgrounds = apps
  .map(a => `.app-card[data-id="${escapeAttrCss(a.id)}"] .app-icon { background: ${a.iconBg || '#7c3aed'}; }
.app-hero-icon[data-id="${escapeAttrCss(a.id)}"] { --icon-bg: ${a.iconBg || '#7c3aed'}; }`)
  .join('\n');

const cards = apps.map((app) => {
  const letter = esc((app.name || '?').trim().charAt(0).toUpperCase());
  const desc = esc(app.description || '');
  return `        <div class="app-card" data-id="${esc(app.id)}" data-category="${esc(app.category)}">
          <a class="app-card-body" href="/apps/${esc(app.publicSlug || app.id)}/" aria-label="View ${esc(app.name)} details">
            <div class="app-icon" data-letter="${letter}">
              <img src="${esc(app.socialImageUrl || FALLBACK)}" alt="" loading="lazy" />
            </div>
            <div class="app-body">
              <span class="app-name">${esc(app.name)}</span>
              <span class="app-category">${esc(app.category)}</span>
              <span class="app-desc">${desc}</span>
            </div>
          </a>
          <a href="${esc(app.appUrl)}" target="_blank" rel="noopener" class="app-cta" aria-label="Open ${esc(app.name)}">Open</a>
        </div>`;
}).join('\n');

const platformFeatures = [
  ['Per-app SQL Database', 'Full D1 access. Custom schema, indexes, joins. Your own isolated database.'],
  ['Auth (GitHub + Google + Email)', 'Platform-level sign-in. One account across all Pro apps.'],
  ['Real-time Rooms', 'WebSocket fan-out. Chat, presence, multiplayer. Uncapped on Pro.'],
  ['Stripe Payments', 'Checkout and webhooks for what your app sells. Platform fee is 10% per transaction; you keep the rest.'],
  ['Per-user KV + Counters', 'User storage + shared atomic counters for votes, views, leaderboards.'],
  ['File Storage (R2)', 'Upload images, videos, documents. 50 MB per file. SDK: app.storage.upload().'],
  ['Maps + Geocoding + Routing', 'Geocode addresses, driving directions, embed maps. OpenStreetMap powered, no Google keys.'],
  ['Push Notifications', 'Web Push via VAPID. Subscribe users, send targeted or broadcast pushes.'],
  ['SMS', 'Twilio-backed text messages. Send reminders, confirmations, broadcasts. Creator-only.'],
  ['Server-side AI', 'Workers AI text generation, chat, and embeddings. Two model tiers, free during the trial.'],
  ['ProShell + Hooks', 'Platform auth gate and app shell. ProShell or hooks — you control the UI.'],
];

const featuresHtml = platformFeatures
  .map(([title, body]) => `        <div class="feature-card"><strong>${esc(title)}</strong><p>${esc(body)}</p></div>`)
  .join('\n');

// script-src allows exactly the inline scripts the site serves: every bare <script>
// in the hand-written pages and the page templates (type="application/…" data
// islands do not execute and need no hash). Hashed, never 'unsafe-inline'.
const htmlSources = [ROOT, path.join(ROOT, 'templates')].flatMap(dir =>
  fs.readdirSync(dir).filter(f => f.endsWith('.html')).map(f => path.join(dir, f)));
const inlineScriptHashes = [...new Set(htmlSources.flatMap(file =>
  [...fs.readFileSync(file, 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m => 'sha256-' + crypto.createHash('sha256').update(m[1]).digest('base64'))))].sort();

// SRI hashes for local scripts (CDN/repo tamper defense).
function sriHash(filename) {
  const content = fs.readFileSync(path.join(ROOT, filename));
  return 'sha256-' + crypto.createHash('sha256').update(content).digest('base64');
}
const sriHashes = {
  STOREFRONT_JS: sriHash('storefront.js'),
  THEME_JS: sriHash('theme.js'),
  DETAIL_PAGE_JS: sriHash('detail-page.js'),
  PRISM_JS: sriHash('prism.js'),
  PRISM_AUTODETECT_JS: sriHash('prism-autodetect.js'),
  IDEAS_JS: sriHash('ideas.js'),
  IDEAS_CLAIMS_JS: sriHash('ideas-claims.js'),
  PROMOTERS_JS: sriHash('promoters.js'),
  TEAM_JS: sriHash('team.js'),
  CONTRIBUTORS_JS: sriHash('contributors.js'),
};

let html = indexTemplate
  .replaceAll('{{APPS_GRID}}', cards)
  .replaceAll('{{FEATURES}}', featuresHtml);
for (const [k, v] of Object.entries(sriHashes)) {
  html = html.replaceAll(`{{SRI_${k}}}`, v);
}

fs.writeFileSync(path.join(OUT_DIR, 'index.html'), html);
fs.writeFileSync(path.join(OUT_DIR, 'card-styles.css'), cardIconBackgrounds + '\n');
console.log(`Built ${apps.length} app cards`);

// Security headers via CF Pages _headers — single source of truth for CSP and
// every other security header. <meta> CSP intentionally absent.
const csp = [
  "default-src 'self'",
  "img-src 'self' https://*.proappstore.online data:",
  `script-src 'self' ${inlineScriptHashes.map(h => `'${h}'`).join(' ')} https://static.cloudflareinsights.com`,
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "connect-src 'self' https://*.proappstore.online https://api.proappstore.online https://cloudflareinsights.com",
  "frame-src https://*.proappstore.online",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://api.proappstore.online",
  "object-src 'none'",
  "upgrade-insecure-requests",
  // CSP3 reporting + back-compat directive.
  "report-to csp-endpoint",
  "report-uri /v1/csp-report",
].join('; ');

fs.writeFileSync(path.join(OUT_DIR, '_headers'), [
  '/*',
  '  X-Frame-Options: DENY',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: strict-origin-when-cross-origin',
  '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
  '  Cross-Origin-Opener-Policy: same-origin',
  '  Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=(), midi=()',
  '  Reporting-Endpoints: csp-endpoint="/v1/csp-report"',
  `  Content-Security-Policy: ${csp}`,
  `  Content-Security-Policy-Report-Only: ${csp}`,
  '',
  '/preview/*',
  '  X-Robots-Tag: noindex, nofollow',
  '',
].join('\n'));

// Per-app detail pages at /apps/{id}/. Each page is a static shell that
// inlines the registry-known fields (name, category, dev, etc.) and then
// progressively enhances client-side by fetching the listing JSON from
// the PAS API. That way the page is meaningful even before the live
// fetch completes — and CDN-cacheable.
const appsDir = path.join(OUT_DIR, 'apps');
// This directory contains generated pages only. Retired/private entries must not survive a rebuild.
fs.rmSync(appsDir, { recursive: true, force: true });
fs.mkdirSync(appsDir, { recursive: true });
for (const app of apps) {
  const dir = path.join(appsDir, app.publicSlug || app.id);
  fs.mkdirSync(dir, { recursive: true });
  const firstLetter = (app.name || '?').trim().charAt(0).toUpperCase().replace(/[\\']/g, '\\$&');
  // An app's marketing website lives on an about-<app>.proappstore.online host; anything else is refused.
  const websiteUrl = app.websiteUrl || null;
  if (websiteUrl && !/^https:\/\/about-[a-z0-9-]+\.proappstore\.online\/?$/.test(websiteUrl)) {
    throw new Error(`${app.id}: websiteUrl must be an https://about-<app>.proappstore.online site`);
  }
  const websiteButtonHtml = websiteUrl
    ? `<a href="${esc(websiteUrl)}" target="_blank" rel="noopener" class="app-btn-secondary">Website</a>`
    // No registered site: detail-page.js fills this from the creator's listing, if it names one.
    : '<a id="websiteButton" target="_blank" rel="noopener" class="app-btn-secondary" hidden>Website</a>';
  const websiteMetaHtml = websiteUrl
    ? `<div class="app-meta-item">
        <div class="label">Website</div>
        <div class="value"><a href="${esc(websiteUrl)}" target="_blank" rel="noopener">${esc(new URL(websiteUrl).host)}</a></div>
      </div>`
    : `<div class="app-meta-item" id="websiteRow" hidden>
        <div class="label">Website</div>
        <div class="value"><a id="websiteLink" target="_blank" rel="noopener"></a></div>
      </div>`;
  const featuresSectionHtml = (app.proFeatures || []).length
    ? `<section class="app-section">
      <h2>Features</h2>
      <ul class="pro-features-list">${app.proFeatures.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
    </section>`
    : '';
  let detail = detailTemplate
    .replaceAll('{{ID}}', esc(app.id))
    .replaceAll('{{SLUG}}', esc(app.publicSlug || app.id))
    .replaceAll('{{NAME}}', esc(app.name))
    .replaceAll('{{DESCRIPTION}}', esc(app.description || ''))
    .replaceAll('{{CATEGORY}}', esc(app.category || ''))
    .replaceAll('{{FIRST_LETTER}}', firstLetter)
    .replaceAll('{{APP_URL}}', esc(app.appUrl))
    .replaceAll('{{SOCIAL_IMAGE}}', esc(app.socialImageUrl || FALLBACK))
    .replaceAll('{{APP_HOST}}', esc(new URL(app.appUrl).host))
    .replaceAll('{{WEBSITE_BUTTON_HTML}}', websiteButtonHtml)
    .replaceAll('{{WEBSITE_META_HTML}}', websiteMetaHtml)
    .replaceAll('{{FEATURES_SECTION_HTML}}', featuresSectionHtml)
    .replaceAll('{{ABOUT_HTML}}', (app.about || app.description || '')
      .split('\n\n')
      .map(p => `        <p>${esc(p.trim())}</p>`)
      .join('\n'));
  for (const [k, v] of Object.entries(sriHashes)) {
    detail = detail.replaceAll(`{{SRI_${k}}}`, v);
  }
  detail = detail.replace('{{DETAIL_SCHEMA}}', jsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://proappstore.online/' },
          { '@type': 'ListItem', position: 2, name: 'Apps', item: 'https://proappstore.online/' },
          { '@type': 'ListItem', position: 3, name: app.name },
        ],
      },
      {
        '@type': 'SoftwareApplication', name: app.name, description: app.description || '',
        applicationCategory: app.category || '', operatingSystem: 'Web', url: app.appUrl,
        ...(websiteUrl ? { sameAs: [websiteUrl] } : {}),
        image: app.socialImageUrl || FALLBACK, isAccessibleForFree: true,
        isPartOf: { '@id': 'https://proappstore.online/#website' },
        // Free to users. An app's own plans or transaction fees are not platform offers.
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      },
    ],
  }));
  fs.writeFileSync(path.join(dir, 'index.html'), detail);
}
console.log(`Built ${apps.length} app detail pages under apps/`);

fs.writeFileSync(
  path.join(OUT_DIR, 'manifest.json'),
  JSON.stringify(
    {
      name: 'ProAppStore',
      short_name: 'ProApps',
      start_url: '/',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#7c3aed',
      icons: [
        { src: '/icon-192.png?v=2026-11-18', sizes: '192x192', type: 'image/png' },
        { src: '/icon-512.png?v=2026-11-18', sizes: '512x512', type: 'image/png' },
      ],
    },
    null,
    2,
  ),
);

// --- App ideas (/ideas) ---
// The same ideas FreeAppStore shows (data/app-ideas.json, synced from the FAS
// repo by scripts/sync-ideas.cjs), with each card's verdict computed from
// ProAppStore's own data/capabilities.json. Pro-only ideas come first; ideas
// that need nothing paid point to FreeAppStore. Bad data fails the build.
const { validateIdeas, validateCapabilities, renderIdeasPage } = require('./scripts/ideas.cjs');
const readData = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));
const ideasData = process.env.IDEAS_PATH ? JSON.parse(fs.readFileSync(process.env.IDEAS_PATH, 'utf8')) : readData('app-ideas.json');
const pasCapabilities = readData('capabilities.json');
const fasCapabilities = readData('fas-capabilities.json');
const ideasErrors = [...validateIdeas(ideasData), ...validateCapabilities(pasCapabilities), ...validateCapabilities(fasCapabilities)];
if (ideasErrors.length) {
  console.error('App ideas validation failed:\n  - ' + ideasErrors.join('\n  - '));
  process.exit(1);
}
let ideasHtml = renderIdeasPage(fs.readFileSync(path.join(ROOT, 'templates', 'ideas.html'), 'utf8'), ideasData, {
  key: 'pas',
  name: 'ProAppStore',
  caps: pasCapabilities,
  apps,
  appsField: 'pasApps',
  appHref: (id) => `/apps/${encodeURIComponent(apps.find(app => app.id === id)?.publicSlug || id)}/`,
  initCommand: (id) => `pas create ${id}`,
  buildHint: 'Scaffold with `pas create`, run `pas check` before `pas publish`. Guide: https://proappstore.online/skills.md',
  edgeLabel: 'Your edge:',
}, {
  key: 'fas',
  name: 'FreeAppStore',
  caps: fasCapabilities,
  ideasUrl: 'https://freeappstore.online/ideas',
}, esc);
for (const [k, v] of Object.entries(sriHashes)) {
  ideasHtml = ideasHtml.replaceAll(`{{SRI_${k}}}`, v);
}
fs.writeFileSync(path.join(OUT_DIR, 'ideas.html'), ideasHtml);
console.log(`Built /ideas (${ideasData.ideas.length} ideas)`);

// --- Promoter recruitment page (/promoters) ---
// The app list is rendered from the same reconciled registry as the storefront
// (no second roster). The CTAs are links only when data/promoter-destination.json
// says the Console promoter workspace is ready; otherwise they are inert,
// aria-disabled buttons with an honest status. A bad destination fails the build.
const { buildDestination } = require('./promoters.js');
const destinationPath = process.env.PROMOTER_DESTINATION_PATH || path.join(ROOT, 'data', 'promoter-destination.json');
const promoterDestination = JSON.parse(fs.readFileSync(destinationPath, 'utf8'));
if (typeof promoterDestination.ready !== 'boolean') {
  console.error('promoter-destination.json: "ready" must be true or false');
  process.exit(1);
}
let promoterUrl = null;
try {
  if (promoterDestination.ready) promoterUrl = buildDestination(promoterDestination.url, null, []);
} catch (error) {
  console.error('promoter-destination.json: ready=true needs a valid Console promoter URL: ' + error.message);
  process.exit(1);
}
const promoCtas = [['btn-primary', 'Get started'], ['btn-outline', 'Promoter sign in']];
const promoCtaHtml = promoCtas.map(([cls, label]) => promoterUrl
  ? `<a class="${cls} promo-cta" href="${esc(promoterUrl)}" data-destination="${esc(promoterUrl)}">${label}</a>`
  : `<button type="button" class="${cls} promo-cta" aria-disabled="true" aria-describedby="promoStatus">${label}</button>`
).join('\n        ');
const promoStatusHtml = promoterUrl
  ? '<p class="promo-status" id="promoStatus">Choose an app below first if you already know which one you want to promote.</p>'
  : '<p class="promo-status" id="promoStatus" role="status">Promoter sign-in is not open yet, so there is nothing to sign in to today. This page explains how promotion will work. Check back, or read about <a href="/get-started">building an app</a> if you would rather contribute code.</p>';
// Production always filters recruitment through the readiness API. Tests may
// supply an isolated snapshot; unavailable/invalid discovery never lists all apps.
let promoApps = apps;
try {
  let inventory;
  if (process.env.PROMOTER_INVENTORY_PATH) inventory = JSON.parse(fs.readFileSync(process.env.PROMOTER_INVENTORY_PATH, 'utf8'));
  else if (process.env.PUBLIC_INVENTORY === 'live') inventory = JSON.parse(require('child_process').execFileSync(process.execPath, [path.join(ROOT, 'scripts/promoter-inventory.cjs')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  else if (promoterUrl && !process.env.REGISTRY_PATH) throw new Error('Ready production destination requires live promoter discovery');
  if (inventory) {
    require('./scripts/promoter-inventory.cjs').parsePage(inventory);
    if (inventory.next !== null) throw new Error('Incomplete promoter inventory');
    const ids = new Set(inventory.apps.map(a => a.appId));
    promoApps = apps.filter(a => ids.has(a.id));
  }
} catch (error) { console.error('Promoter discovery unavailable: ' + error.message); process.exit(1); }
const promoAppsHtml = promoApps.length ? promoApps.map((app) =>
  `<li><button type="button" class="promo-app" data-app-id="${esc(app.id)}" data-app-name="${esc(app.name)}" aria-pressed="false"><span class="promo-app-name">${esc(app.name)}</span><span class="promo-app-cat">${esc(app.category || '')}</span></button> <a class="promo-app-link" href="/apps/${esc(app.publicSlug || app.id)}/" aria-label="About ${esc(app.name)}">About</a></li>`
).join('\n        ') : '<li>No apps are accepting promoters right now. Please check back soon.</li>';
let promotersHtml = fs.readFileSync(path.join(ROOT, 'templates', 'promoters.html'), 'utf8')
  .replaceAll('{{PROMO_CTAS}}', promoCtaHtml)
  .replaceAll('{{PROMO_STATUS}}', promoStatusHtml)
  .replaceAll('{{PROMO_APPS}}', promoAppsHtml);
for (const [k, v] of Object.entries(sriHashes)) {
  promotersHtml = promotersHtml.replaceAll(`{{SRI_${k}}}`, v);
}
fs.writeFileSync(path.join(OUT_DIR, 'promoters.html'), promotersHtml);
console.log(`Built /promoters (${apps.length} apps, destination ${promoterUrl ? 'ready' : 'unavailable'})`);

// --- Generate sitemap.xml ---
// Lists every top-level marketing page + every per-app detail page so Google
// can discover them all from one URL. Linked from robots.txt.

const sitemapEntries = [
  `  <url><loc>https://proappstore.online/</loc><priority>1.0</priority></url>`,
  `  <url><loc>https://proappstore.online/about</loc><priority>0.8</priority></url>`,
  `  <url><loc>https://proappstore.online/pricing</loc><priority>0.9</priority></url>`,
  `  <url><loc>https://proappstore.online/fair-pricing</loc><priority>0.8</priority></url>`,
  `  <url><loc>https://proappstore.online/dating-economics</loc><priority>0.8</priority></url>`,
  `  <url><loc>https://proappstore.online/ownership</loc><priority>0.8</priority></url>`,
  `  <url><loc>https://proappstore.online/get-started</loc><priority>0.9</priority></url>`,
  `  <url><loc>https://proappstore.online/build-with-ai</loc><priority>0.85</priority></url>`,
  `  <url><loc>https://proappstore.online/guidelines</loc><priority>0.7</priority></url>`,
  `  <url><loc>https://proappstore.online/roadmap</loc><priority>0.7</priority></url>`,
  `  <url><loc>https://proappstore.online/privacy</loc><priority>0.5</priority></url>`,
  `  <url><loc>https://proappstore.online/terms</loc><priority>0.5</priority></url>`,
  `  <url><loc>https://proappstore.online/ideas</loc><priority>0.8</priority></url>`,
  `  <url><loc>https://proappstore.online/promoters</loc><priority>0.8</priority></url>`,
  ...apps.map((app) =>
    `  <url><loc>https://proappstore.online/apps/${app.publicSlug || app.id}/</loc><priority>0.9</priority></url>`,
  ),
];
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapEntries.join('\n')}
</urlset>
`;
fs.writeFileSync(path.join(OUT_DIR, 'sitemap.xml'), sitemap);
// The storefront is anonymous: nothing that names who built an app is published, even if a stale registry carries it.
const publicApps = apps.map(({ developer, repo, creatorGithub, ...rest }) => rest);
fs.writeFileSync(path.join(OUT_DIR, 'catalogue.json'), JSON.stringify({ apps: publicApps }, null, 2) + '\n');
console.log(`Generated sitemap.xml (${sitemapEntries.length} URLs)`);

// One Search Console Domain property and this submitted index cover approved
// public app subdomains. Reconciliation withholds alternate-canonical hosts.
// Google cross-site submission requires verified ownership of every child site.
const childSitemaps = [...new Set([
  'https://proappstore.online/sitemap.xml',
  ...apps.filter(app => app.sitemapUrl !== null).map(app => app.sitemapUrl || new URL('/sitemap.xml', app.appUrl).href),
])];
const sitemapIndex = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${childSitemaps.map(url => `  <sitemap><loc>${esc(url)}</loc></sitemap>`).join('\n')}
</sitemapindex>
`;
fs.writeFileSync(path.join(OUT_DIR, 'sitemap-index.xml'), sitemapIndex);
console.log(`Generated sitemap-index.xml (${childSitemaps.length} sitemaps)`);
