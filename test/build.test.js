'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const BUILD_JS = path.join(REPO_ROOT, 'build.js');
const REAL_REGISTRY = path.join(REPO_ROOT, 'registry.json');

function runBuild({ registryPath, outDir }) {
  execFileSync(process.execPath, [BUILD_JS], {
    env: {
      ...process.env,
      REGISTRY_PATH: registryPath,
      OUT_DIR: outDir,
    },
    cwd: REPO_ROOT,
    stdio: 'pipe',
  });
}

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pas-build-test-'));
}

test('sitemap index keeps the storefront map and only eligible PAS app maps', () => {
  const tmp = makeTmpDir();
  try {
    const registry = JSON.parse(fs.readFileSync(REAL_REGISTRY, 'utf8'));
    registry.apps = [
      { ...registry.apps[0], id: 'public', appUrl: 'https://public.proappstore.online', sitemapUrl: 'https://public.proappstore.online/sitemap.xml' },
      { ...registry.apps[0], id: 'secondary', appUrl: 'https://secondary.proappstore.online', sitemapUrl: null },
    ];
    const fixture = path.join(tmp, 'registry.json');
    fs.writeFileSync(fixture, JSON.stringify(registry));
    runBuild({ registryPath: fixture, outDir: tmp });
    const index = fs.readFileSync(path.join(tmp, 'sitemap-index.xml'), 'utf8');
    assert.match(index, /<sitemapindex xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
    assert.deepEqual([...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]), ['https://proappstore.online/sitemap.xml', 'https://public.proappstore.online/sitemap.xml']);
    registry.apps[0].sitemapUrl = 'https://unverified.example/sitemap.xml';
    fs.writeFileSync(fixture, JSON.stringify(registry));
    assert.throws(() => runBuild({ registryPath: fixture, outDir: tmp }), /Command failed/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('build.js writes index.html containing every app id from registry.json', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const html = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
    const registry = JSON.parse(fs.readFileSync(REAL_REGISTRY, 'utf8'));

    assert.ok(registry.apps.length > 0, 'fixture registry has apps');

    for (const app of registry.apps) {
      // Every app surfaces by name and by appUrl. The id is not literal in the
      // HTML, but the appUrl is derived from it and is the load-bearing field
      // (it's what a user clicks). We assert both.
      assert.match(
        html,
        new RegExp(escapeRegExp(app.name)),
        `index.html missing app name for id="${app.id}"`,
      );
      assert.match(
        html,
        new RegExp(escapeRegExp(app.appUrl)),
        `index.html missing appUrl for id="${app.id}"`,
      );
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('build.js HTML-escapes app fields (XSS injection)', () => {
  const tmp = makeTmpDir();
  const fixtureRegistry = path.join(tmp, 'registry.json');
  try {
    const base = JSON.parse(fs.readFileSync(REAL_REGISTRY, 'utf8'));
    // Fields exercised here are exactly the ones the compact card renders:
    // name, category, proFeatures. Description isn't rendered in the redesigned
    // cards (compact rows only), so we don't assert on it — but if someone
    // re-adds it, the existing esc() pipeline must catch it; that's a separate
    // test to write at the time.
    base.apps.push({
      id: 'xss-fixture',
      name: '<script>alert(1)</script>',
      category: '<img src=x onerror=alert(3)>',
      icon: '&#9888;',
      iconBg: '#fff',
      description: 'unused in current template',
      appUrl: 'https://xss.proappstore.online',
      repo: 'proappstore-online/xss-fixture',
      type: 'connected',
      developer: 'Test',
      proFeatures: ['<img src=x onerror=alert(2)>'],
    });
    fs.writeFileSync(fixtureRegistry, JSON.stringify(base));

    runBuild({ registryPath: fixtureRegistry, outDir: tmp });
    const html = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
    const detailHtml = fs.readFileSync(
      path.join(tmp, 'apps', 'xss-fixture', 'index.html'),
      'utf8',
    );

    // Escaped versions must appear — proves esc() ran on each rendered field.
    assert.ok(
      html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'),
      'expected escaped <script> from name in output',
    );
    assert.ok(
      html.includes('&lt;img src=x onerror=alert(3)&gt;'),
      'expected escaped <img> from category in output',
    );
    assert.ok(
      detailHtml.includes('&lt;img src=x onerror=alert(2)&gt;'),
      'expected escaped <img> from proFeatures in detail output',
    );
    // And the working tags must NOT appear anywhere — XSS leak guard.
    assert.ok(
      !html.includes('<script>alert(1)</script>'),
      'unescaped <script> tag from name leaked into output — XSS vulnerability',
    );
    assert.ok(
      !html.includes('<img src=x onerror=alert(3)>'),
      'unescaped <img> tag from category leaked into output — XSS vulnerability',
    );
    assert.ok(
      !detailHtml.includes('<img src=x onerror=alert(2)>'),
      'unescaped <img> tag from proFeatures leaked into output — XSS vulnerability',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('build.js writes manifest.json with PWA fields', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const manifest = JSON.parse(
      fs.readFileSync(path.join(tmp, 'manifest.json'), 'utf8'),
    );
    assert.equal(manifest.name, 'ProAppStore');
    assert.equal(manifest.start_url, '/');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('every generated listing is free to users and names no platform subscription', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const registry = JSON.parse(fs.readFileSync(REAL_REGISTRY, 'utf8'));
    for (const app of registry.apps) {
      const html = fs.readFileSync(path.join(tmp, 'apps', app.publicSlug || app.id, 'index.html'), 'utf8');
      const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
      const software = graph.find(node => node['@type'] === 'SoftwareApplication');
      assert.equal(software.name, app.name);
      assert.equal(software.isAccessibleForFree, true);
      assert.equal(software.offers.price, '0');
      assert.equal(graph.find(node => node['@type'] === 'Service'), undefined);
      assert.match(html, /<div class="label">Price<\/div>\s*<div class="value">Free<\/div>/);
      assert.doesNotMatch(html, /\$5\/mo|\{\{/);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ── Validator + security-regression tests ──

const VALID_APP = {
  id: 'valid-app',
  name: 'Valid',
  category: 'social',
  icon: '&#9728;',
  iconBg: '#f5f3ff',
  description: 'ok',
  appUrl: 'https://valid.proappstore.online',
  repo: 'proappstore-online/valid',
  type: 'connected',
  developer: 'ProAppStore',
};

function runBuildExpectFail(apps) {
  const tmp = makeTmpDir();
  const tmpRegistry = path.join(tmp, 'registry.json');
  fs.writeFileSync(tmpRegistry, JSON.stringify({ apps }));
  try {
    execFileSync(process.execPath, [BUILD_JS], {
      env: { ...process.env, REGISTRY_PATH: tmpRegistry, OUT_DIR: tmp },
      cwd: REPO_ROOT,
      stdio: 'pipe',
    });
    return { ok: true, stderr: '', tmp };
  } catch (err) {
    return { ok: false, stderr: (err.stderr && err.stderr.toString()) || err.message, tmp };
  }
}

test('listing image URL survives HTML and JSON contexts and replaces guessed icon paths', () => {
  const tmp = makeTmpDir();
  try {
    const image = 'https://valid.proappstore.online/assets/icons/brand.png?v=1&size=512';
    const fixture = path.join(tmp, 'registry.json');
    fs.writeFileSync(fixture, JSON.stringify({ apps: [{ ...VALID_APP, socialImageUrl: image }] }));
    runBuild({ registryPath: fixture, outDir: tmp });
    const html = fs.readFileSync(path.join(tmp, 'apps/valid-app/index.html'), 'utf8');
    const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
    assert.equal(graph.find(item => item['@type'] === 'SoftwareApplication').image, image);
    assert.ok(html.includes(`content="${image.replace(/&/g, '&amp;')}"`));
    assert.ok(!html.includes('https://valid.proappstore.online/icon-512.png'));
    assert.ok(!html.includes('https://valid.proappstore.online/apple-touch-icon.png'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('validator rejects wrong-host appUrl', () => {
  const { ok, stderr, tmp } = runBuildExpectFail([
    { ...VALID_APP, appUrl: 'https://evil.example.com' },
  ]);
  try {
    assert.equal(ok, false);
    assert.match(stderr, /appUrl must be https:\/\/\*\.proappstore\.online/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validator rejects a foreign iconUrl', () => {
  const { ok, stderr, tmp } = runBuildExpectFail([
    { ...VALID_APP, iconUrl: 'https://evil.example/x.png' },
  ]);
  try {
    assert.equal(ok, false);
    assert.match(stderr, /iconUrl must use the approved launch or store origin/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validator rejects bad iconBg', () => {
  const { ok, stderr, tmp } = runBuildExpectFail([
    { ...VALID_APP, iconBg: 'url(javascript:alert(1))' },
  ]);
  try {
    assert.equal(ok, false);
    assert.match(stderr, /iconBg must be a #hex color/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validator rejects bad id', () => {
  for (const badId of ['UPPER', 'two words', '']) {
    const { ok, tmp } = runBuildExpectFail([{ ...VALID_APP, id: badId }]);
    try {
      assert.equal(ok, false, `id="${badId}" should reject`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('no inline onerror + has data-letter', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const html = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
    assert.ok(!/\sonerror\s*=/i.test(html), 'inline onerror= leaked');
    assert.ok(/<div class="app-icon" data-letter="/.test(html), 'data-letter missing');
    // No inline style attribute on app-icon either; iconBg lives in card-styles.css.
    assert.ok(
      !/<div class="app-icon" data-letter="[^"]*" style=/.test(html),
      'inline style= leaked onto .app-icon',
    );
    const css = fs.readFileSync(path.join(tmp, 'card-styles.css'), 'utf8');
    const registry = JSON.parse(fs.readFileSync(REAL_REGISTRY, 'utf8'));
    for (const a of registry.apps) {
      assert.ok(
        css.includes(`.app-card[data-id="${a.id}"] .app-icon`),
        `card-styles.css missing rule for "${a.id}"`,
      );
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function readHeadersCsp(outDir) {
  const headers = fs.readFileSync(path.join(outDir, '_headers'), 'utf8');
  const m = headers.match(/Content-Security-Policy:\s*([^\n]+)/);
  return { headers, csp: m ? m[1] : '' };
}

test('_headers ships X-Frame-Options + HSTS + COOP + frame-ancestors', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const { headers, csp } = readHeadersCsp(tmp);
    assert.match(headers, /X-Frame-Options:\s*DENY/);
    assert.match(headers, /Strict-Transport-Security:\s*max-age=31536000/);
    assert.match(headers, /Cross-Origin-Opener-Policy:\s*same-origin/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(headers, /\/preview\/\*\n  X-Robots-Tag: noindex, nofollow/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('style-src is locked, no inline style= in body', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const { csp } = readHeadersCsp(tmp);
    const styleSrc = (csp.match(/style-src[^;]*/) || [''])[0];
    assert.ok(!styleSrc.includes("'unsafe-inline'"), `style-src still 'unsafe-inline': ${styleSrc}`);
    const html = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
    const body = html.replace(/<head>[\s\S]*?<\/head>/, '');
    assert.ok(!/\sstyle="/.test(body), 'inline style= survived in body');
    assert.ok(!/meta\s+http-equiv="Content-Security-Policy"/i.test(html), 'CSP meta re-appeared in index');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("script-src locked with hash, no 'unsafe-inline'", () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const { csp } = readHeadersCsp(tmp);
    const scriptSrc = (csp.match(/script-src[^;]*/) || [''])[0];
    assert.ok(scriptSrc.includes("'sha256-"), `needs sha256 hash: ${scriptSrc}`);
    assert.ok(!scriptSrc.includes("'unsafe-inline'"), `unsafe-inline leaked: ${scriptSrc}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CSP reporting wired (report-to + Reporting-Endpoints + handler file)', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const { headers, csp } = readHeadersCsp(tmp);
    assert.match(csp, /report-to csp-endpoint/);
    assert.match(csp, /report-uri \/v1\/csp-report/);
    assert.match(headers, /Reporting-Endpoints: csp-endpoint="\/v1\/csp-report"/);
    assert.ok(
      fs.readFileSync(path.join(REPO_ROOT, 'functions/v1/csp-report.js'), 'utf8').includes('onRequestPost'),
      'functions/v1/csp-report.js missing or wrong shape',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('every local <script src> has a valid SRI integrity attribute', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const html = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
    const localScripts = html.match(/<script\s+src="\/[^"]+\.js"[^>]*>/g) || [];
    assert.ok(localScripts.length >= 2, `expected ≥2 local scripts, found ${localScripts.length}`);
    for (const tag of localScripts) {
      assert.match(tag, /integrity="sha256-[A-Za-z0-9+/=]+"/, `<script> missing integrity: ${tag}`);
    }
    assert.ok(!/{{SRI_[A-Z_]+}}/.test(html), 'unsubstituted SRI placeholder');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detail pages have no inline <script> beyond the hashed theme bootstrap', () => {
  const tmp = makeTmpDir();
  try {
    runBuild({ registryPath: REAL_REGISTRY, outDir: tmp });
    const detail = fs.readFileSync(path.join(tmp, 'apps', 'meetup', 'index.html'), 'utf8');
    // Count bare <script>…</script> blocks (no src=, no type=application/json).
    const inlineCount = (detail.match(/<script>[\s\S]*?<\/script>/g) || []).length;
    assert.equal(inlineCount, 1, `expected 1 inline <script> (theme bootstrap), found ${inlineCount}`);
    assert.ok(!/meta\s+http-equiv="Content-Security-Policy"/i.test(detail), 'CSP meta still on detail page');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validator rejects duplicate ids and unbounded/ctrl-char names', () => {
  let r = runBuildExpectFail([{ ...VALID_APP }, { ...VALID_APP }]);
  try {
    assert.equal(r.ok, false);
    assert.match(r.stderr, /duplicate id/);
  } finally { fs.rmSync(r.tmp, { recursive: true, force: true }); }
  r = runBuildExpectFail([{ ...VALID_APP, name: 'x'.repeat(200) }]);
  try {
    assert.equal(r.ok, false);
    assert.match(r.stderr, /name must be 1-80 chars/);
  } finally { fs.rmSync(r.tmp, { recursive: true, force: true }); }
  r = runBuildExpectFail([{ ...VALID_APP, name: 'tab' + String.fromCharCode(9) + 'name' }]);
  try {
    assert.equal(r.ok, false);
    assert.match(r.stderr, /name must be/);
  } finally { fs.rmSync(r.tmp, { recursive: true, force: true }); }
});

test('detail pages render expected name + escape XSS in description', () => {
  const tmp = makeTmpDir();
  const tmpRegistry = path.join(tmp, 'registry.json');
  try {
    const base = JSON.parse(fs.readFileSync(REAL_REGISTRY, 'utf8'));
    base.apps.push({
      id: 'detail-xss',
      name: 'DetailXSS',
      category: 'social',
      icon: '&#9888;',
      iconBg: '#fff',
      description: '<script>alert(99)</script>',
      appUrl: 'https://detail-xss.proappstore.online',
      repo: 'proappstore-online/detail-xss',
      type: 'connected',
      developer: 'Test',
    });
    fs.writeFileSync(tmpRegistry, JSON.stringify(base));
    runBuild({ registryPath: tmpRegistry, outDir: tmp });
    const detail = fs.readFileSync(path.join(tmp, 'apps', 'detail-xss', 'index.html'), 'utf8');
    // Name renders.
    assert.match(detail, /DetailXSS/);
    // Description's <script> is escaped, never raw.
    assert.ok(detail.includes('&lt;script&gt;alert(99)&lt;/script&gt;'), 'description not escaped on detail');
    assert.ok(!detail.includes('<script>alert(99)</script>'), 'raw <script> leaked on detail');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('app detail pages link the app website only when websiteUrl is set, and refuse foreign hosts', () => {
  const tmp = makeTmpDir();
  try {
    const registry = JSON.parse(fs.readFileSync(REAL_REGISTRY, 'utf8'));
    registry.apps = [
      { ...registry.apps[0], id: 'withsite', appUrl: 'https://withsite.proappstore.online', sitemapUrl: null, websiteUrl: 'https://about-withsite.proappstore.online' },
      { ...registry.apps[0], id: 'nosite', appUrl: 'https://nosite.proappstore.online', sitemapUrl: null, websiteUrl: undefined },
    ];
    const fixture = path.join(tmp, 'registry.json');
    fs.writeFileSync(fixture, JSON.stringify(registry));
    runBuild({ registryPath: fixture, outDir: tmp });
    const withSite = fs.readFileSync(path.join(tmp, 'apps', 'withsite', 'index.html'), 'utf8');
    assert.match(withSite, /href="https:\/\/about-withsite\.proappstore\.online"[^>]*>Website<\/a>/);
    assert.match(withSite, /"sameAs":\["https:\/\/about-withsite\.proappstore\.online"\]/);
    const noSite = fs.readFileSync(path.join(tmp, 'apps', 'nosite', 'index.html'), 'utf8');
    assert.doesNotMatch(noSite, /about-nosite/);
    assert.match(noSite, /id="websiteButton"[^>]* hidden>Website</);
    assert.doesNotMatch(noSite, /\{\{WEBSITE_/);
    registry.apps[0].websiteUrl = 'https://evil.example';
    fs.writeFileSync(fixture, JSON.stringify(registry));
    assert.throws(() => runBuild({ registryPath: fixture, outDir: tmp }), /Command failed/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('no public page promises a platform subscription or a usage-pool payout', () => {
  const root = path.join(__dirname, '..');
  const pages = ['index.html', 'pricing.html', 'fair-pricing.html', 'dating-economics.html', 'ownership.html',
    'services.html', 'about.html', 'terms.html', 'guidelines.html', 'skills.md', 'llms.txt'];
  for (const page of pages) {
    const text = fs.readFileSync(path.join(root, page), 'utf8');
    assert.doesNotMatch(text, /\$5\s*\/\s*(mo|month)|\$40\/yr|reward pool|Spotify-style|10\/10\/80/i, page);
  }
  assert.match(fs.readFileSync(path.join(root, 'pricing.html'), 'utf8'), /10% fee/);
});
