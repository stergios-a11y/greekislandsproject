'use strict';

const VERSION = 'v4.0';
// Map credits without Leaflet's own "Leaflet" prefix (its licence doesn't need it on the map).
if (typeof L !== 'undefined' && L.Control && L.Control.Attribution) L.Control.Attribution.mergeOptions({ prefix: false });
const BUILD_DATE = '2026-12-31';   // Updated by tools/prerender.py on each deploy

// Booking.com affiliate config.
// Replace BOOKING_AID with your real AID once your booking.com affiliate account
// is approved (apply at https://www.booking.com/affiliate-program/).
// Add island keys to BOOKING_ENABLED_ISLANDS to enable the "Book hotel" button
// on those islands. Leave this list narrow until you've measured click-through
// on a couple of pages.
//
// Safety: the placeholder AID '0000000' is rejected at render time. Even if
// an island is in BOOKING_ENABLED_ISLANDS, the Booking link will not render
// while the AID is still the placeholder — clicks would otherwise go to
// Booking.com with a non-existent affiliate ID and earn no commission.
const BOOKING_AID = '0000000';   // <-- swap when you have your real AID
const BOOKING_PLACEHOLDER_AID = '0000000';
const BOOKING_ENABLED_ISLANDS = new Set([
  // Add island keys here once BOOKING_AID is a real ID.
  // Started with 'santorini' — re-enable when ready.
]);
const BOOKING_READY = (BOOKING_AID && BOOKING_AID !== BOOKING_PLACEHOLDER_AID);

/* ISLANDS_DATA: moved to markets/greece/destinations.json — served via market-data.js (tools/market.py). */

/* Cluster dual-scoring: some islands are not destinations on their own.
   Scored alone they look weak; scored as one leg of a route they read true.
   Data lives in markets/greece/clusters.json. */
/* ISLAND_CLUSTERS: moved to markets/greece/clusters.json — served via market-data.js (tools/market.py). */
const CLUSTER_OF = (() => {
  const m = {};
  Object.entries(ISLAND_CLUSTERS).forEach(([ck, c]) => c.members.forEach(k => { m[k] = ck; }));
  return m;
})();

const ISLANDS = Object.entries(ISLANDS_DATA).map(([key, data]) => ({ key, ...data }));

let mapInstance = null;
let mapMarkers = {};
let miniMapInstance = null;
let itineraryMapInstance = null;
let currentMapMode = 'overall';
let currentGroupFilter = 'all';
// Pre-rendered static comparison pages set window.__INITIAL_COMPARE_PAIR
// in an inline <script> before loading this file, so the SPA can pick up the
// pair immediately and render the right chart on the very first paint — no
// flash of the default mykonos/santorini view. Falls back to those defaults
// when nothing was set (e.g. when the user lands on /#compare).
let compareSelection = (typeof window !== 'undefined'
  && Array.isArray(window.__INITIAL_COMPARE_PAIR)
  && window.__INITIAL_COMPARE_PAIR.length === 2)
  ? [window.__INITIAL_COMPARE_PAIR[0], window.__INITIAL_COMPARE_PAIR[1]]
  : ['mykonos', 'santorini'];
// Picked by the reader (or by the page's address), unlike the two defaults: only these get the ✓ on their island page.
const compareChosen = new Set((typeof window !== 'undefined' && window.__INITIAL_COMPARE_PAIR) || []);
let sortState = { col: 'total', asc: false };
let itinActiveDay = 'all';
let itinRouteLayers = {};
let itinMarkerLayers = {};
let itinBeachMarkers = [];

const SCORE_DIMS = ['beach', 'hist', 'night', 'access', 'afford', 'car_need'];
/* Car-free score: the user-facing, higher-is-better twin of car_need.
   car_need (1 = no car needed … 5 = essential) stays the stored fact and keeps
   driving the filters, quiz weights and cost model; everything that DISPLAYS a
   number shows car_free = 6 − car_need, so 5 is best like the other five. */
function carFreeScore(x) { const v = Number(x); return isNaN(v) ? undefined : Math.round((6 - Math.min(5, Math.max(1, v))) * 10) / 10; }
// ISLANDS (the table's array) is a spread copy made above, so patch both.
Object.values(ISLANDS_DATA).forEach(i => { if (i.car_need != null) i.car_free = carFreeScore(i.car_need); });
ISLANDS.forEach(i => { if (i.car_need != null) i.car_free = carFreeScore(i.car_need); });
// For the compare page we exclude car_need from the chart/histogram — it's shown below as a label
const COMPARE_DIMS = ['beach', 'hist', 'night', 'access', 'afford'];

// DIM_LABELS is now a function — gets translated labels at call time
function getDimLabels() {
  return [t('dim.beach'), t('dim.culture'), t('dim.night'), t('dim.access'), t('dim.afford'), t('dim.car')];
}
// Back-compat constant (recomputed on language change)
let DIM_LABELS = ['Beach', 'Culture', 'Nightlife', 'Access', 'Affordability', 'Easy without a car'];
const SCORE_COLORS = {
  beach: '#1B4F8A', hist: '#5A7A3A', night: '#C0522A', access: '#C4962A', afford: '#7B5EA7', car_need: '#6B7280',
};

const DIM_OPACITY = 0.65;   // home map: islands that fail the active filters (small grey dots, .mk-dot)

function scoreToColor(s) {
  if (s >= 4.5) return '#1B5E20'; // deep green (best)
  if (s >= 3.8) return '#2A8538'; // green (white numbers stay readable on all five)
  if (s >= 3.5) return '#647D1E'; // olive — the rung between gold and green
  if (s >= 3.0) return '#96700F'; // gold/yellow
  return '#C0522A';               // red/terracotta
}
function fmt(n, d = 1) { return Number(n).toFixed(d); }
function fmtNum(n) { return Number(n).toLocaleString(typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el' ? 'el-GR' : 'en-GB'); }
function daysTxt(n) { return n + ' ' + t(n === 1 ? 'common.day' : 'common.days'); }
function quizFitsTxt(n) { return n === 1 ? t('quiz.why.fits.one') : t('quiz.why.fits').replace('{n}', n); }

/* ============================================================
   URL ROUTING
============================================================ */
const VIEW_HASH_MAP = {
  '': 'home', 'map': 'home', 'data': 'data', 'compare': 'compare',
  'hopping': 'hopping', 'international': 'international', 'match': 'match', 'mission': 'mission',
  'shortlist': 'shortlist',   // was missing: a shared /#shortlist link landed on the homepage
};

function parseHash() {
  const hash = window.location.hash.replace('#', '').trim();
  // An explicit hash wins over the page path: on a static /island/x/ page the
  // SPA navigates by hash, so a reload of /island/naxos/#island/paros must
  // restore Paros, and /island/naxos/#compare must restore compare — the
  // path used to win and silently put the first island back.
  if (hash) {
    if (hash.startsWith('island/')) return { view: 'island', param: hash.replace('island/', '') };
    const hc = hash.match(/^compare\/([a-z-]+)-vs-([a-z-]+)$/);
    if (hc) return { view: 'compare', param: { pair: [hc[1], hc[2]] } };
    if (VIEW_HASH_MAP[hash]) return { view: VIEW_HASH_MAP[hash], param: null };
  }
  // Then the URL path — the pre-rendered SEO pages at /island/{key}/
  const path = window.location.pathname.replace(/^\/el\//, '/').replace(/\/$/, '');
  const pathMatch = path.match(/^\/island\/([a-z-]+)$/);
  if (pathMatch) return { view: 'island', param: pathMatch[1], fromPath: true };

  // Pre-rendered comparison pages at /compare/{a}-vs-{b}/ — the slug carries
  // both island keys; the boot logic uses them to pre-select compareSelection
  // before renderCompareView runs. The 'pair' shape is [keyA, keyB].
  const cmpMatch = path.match(/^\/compare\/([a-z-]+)-vs-([a-z-]+)$/);
  if (cmpMatch) return { view: 'compare', param: { pair: [cmpMatch[1], cmpMatch[2]] }, fromPath: true };

  return { view: 'home', param: null };
}

/* ============================================================
   MAP TILES — switch between light and dark tiles based on theme.

   Light is CARTO Voyager: a clean, modern travel-site map with soft teal
   water that matches our brand palette, and it still serves without a key.

   Dark used to be CARTO dark_all on the same CDN. That endpoint now returns
   an "API KEY REQUIRED" watermark tile instead of map data — and it returns
   it with HTTP 200 and a valid 256x256 PNG, so Leaflet fires no `tileerror`
   and nothing looks broken to the code. The map just goes blank. Only
   `rastertiles/voyager` is still keyless; `dark_all` and `light_all` are not.

   Dark is therefore Esri's World Dark Gray Canvas, which needs no key and is
   the same provider we already use for the satellite layer. Two differences
   to keep in mind:
     - Esri tile paths are {z}/{y}/{x}, not {z}/{x}/{y}.
     - The Dark Gray basemap has no labels baked in (CARTO's did), so the
       matching Reference layer is drawn on top — the same base+labels pair
       the satellite "hybrid" already uses.
     - It only has tiles to z16. Past that Esri serves a near-white "no data"
       tile, which in dark mode is worse than useless, so maxNativeZoom caps
       requests at 16 and lets Leaflet upscale beyond that.
============================================================ */
// On-brand day-route ramp: distinct but harmonious colors drawn from the site
// palette, used for itinerary day buttons / cards / map routes by day index.
const DAY_COLOR_RAMP = ['#0B8FAC', '#E8522A', '#3D8B6F', '#C98A00', '#7A5FA0', '#076880'];

/* ------------------------------------------------------------
   ↓↓↓  THE ONE LINE TO EDIT  ↓↓↓
   Paste the CARTO basemap key between the quotes. Get one free at
   https://carto.com/basemaps/apikey — no account, no card, no trial;
   5 million tile requests a month.

   Empty  → dark mode falls back to Esri Dark Gray (keyless, works today).
   Filled → both themes use CARTO, which is the palette this site was
            designed around, and the light map stops being one policy
            change away from the same watermark that broke dark.
   The key is public either way — it ships in this file, like every
   client-side map key. CARTO scopes them per customer, not per domain.
------------------------------------------------------------ */
const CARTO_KEY = 'cb1_2l21_1_d292f89e1479e60b5daf76fb';

const withKey = (url) => CARTO_KEY ? url + '?key=' + encodeURIComponent(CARTO_KEY) : url;

// CARTO Voyager — the light basemap this site's palette was built around.
// Keyless today, but it lives in the same retiring raster service as the
// dark style that already broke, so a key future-proofs it.
const LIGHT_TILE_URL = withKey('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png');
// CARTO's free tier is explicitly in exchange for visible attribution, and
// their terms want both credits linked — not just named.
const CARTO_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>';
const LIGHT_TILE_ATTRIBUTION = CARTO_ATTRIBUTION;

// Dark: CARTO dark_all when a key is present, else Esri World Dark Gray Canvas.
const ESRI_DARK_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
const DARK_LABELS_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}';
const ESRI_DARK_ATTRIBUTION = '&copy; Esri, HERE, Garmin, <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
const DARK_TILE_URL = CARTO_KEY
  ? withKey('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png')
  : ESRI_DARK_URL;
const DARK_TILE_ATTRIBUTION = CARTO_KEY ? CARTO_ATTRIBUTION : ESRI_DARK_ATTRIBUTION;

function isDarkTheme() {
  return document.documentElement.classList.contains('dark');
}

/* CARTO fallback.
   CARTO has failed twice without any signal: once by returning an
   "API KEY REQUIRED" watermark as a valid 200 PNG, once by tiles simply not
   arriving (the map stayed the flat sea colour). Leaflet only reports the
   second kind (tileerror). So: (1) count tileerrors per map and bail after
   three; (2) on load, fetch one land tile and one open-sea tile and compare
   bytes — the watermark placeholder is the same image for every z/x/y, so
   identical bytes mean CARTO is not serving a map. Either way every map
   switches to Esri's keyless Light/Dark Gray canvas + Reference labels. */
let CARTO_DOWN = false;
const ESRI_LIGHT_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';
const LIGHT_LABELS_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}';

function usingEsri() { return CARTO_DOWN || (isDarkTheme() && !CARTO_KEY); }

function getMapTileUrl() {
  if (usingEsri()) return isDarkTheme() ? ESRI_DARK_URL : ESRI_LIGHT_URL;
  return isDarkTheme() ? DARK_TILE_URL : LIGHT_TILE_URL;
}

function getMapTileAttribution() {
  // Credit whoever is actually serving the tiles right now.
  return usingEsri() ? ESRI_DARK_ATTRIBUTION : CARTO_ATTRIBUTION;
}

// Esri's canvases ship without place names and stop at z16.
function mapNeedsLabels() { return usingEsri(); }
function getLabelsUrl() { return isDarkTheme() ? DARK_LABELS_URL : LIGHT_LABELS_URL; }
function mapMaxNativeZoom(maxZoom) { return usingEsri() ? Math.min(16, maxZoom) : maxZoom; }

function cartoFallback(reason) {
  if (CARTO_DOWN) return;
  CARTO_DOWN = true;
  console.warn('CARTO tiles unavailable (' + reason + ') — switching maps to Esri');
  try { swapAllTiles(); } catch (e) { console.warn('swapAllTiles', e); }
}

function cartoCanary() {
  if (CARTO_DOWN || !window.fetch) return;
  // z8 land tile over Thessaloniki vs. z8 open-sea tile south of Rhodes.
  const land = withKey('https://a.basemaps.cartocdn.com/rastertiles/voyager/8/145/98.png');
  const sea  = withKey('https://b.basemaps.cartocdn.com/rastertiles/voyager/8/147/103.png');
  const get = (u) => fetch(u, { mode: 'cors', cache: 'no-store' }).then(r => {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.arrayBuffer();
  });
  Promise.all([get(land), get(sea)]).then(([a, b]) => {
    if (a.byteLength === b.byteLength) {
      const x = new Uint8Array(a), y = new Uint8Array(b);
      let same = true;
      for (let i = 0; i < x.length; i += 7) { if (x[i] !== y[i]) { same = false; break; } }
      if (same) cartoFallback('watermark placeholder');
    }
  }).catch(e => cartoFallback(e && e.message ? e.message : 'fetch failed'));
}

// Esri World Imagery — satellite, no API key required, free for non-commercial use
const SATELLITE_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const SATELLITE_ATTRIBUTION = '© Esri, Maxar, Earthstar Geographics, GIS User Community';
// Esri Reference labels overlay — adds place names + boundaries on top of satellite imagery (= "Hybrid")
const SATELLITE_LABELS_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';

// Track active map registrations so theme swap and toggle persistence work
const _activeMapEntries = [];

function addThemeAwareTiles(map, options = {}) {
  const isDark = document.documentElement.classList.contains('dark');
  const maxZoom = options.maxZoom || 18;

  // Map (theme-aware) layer. The {s} placeholder is only used by the CARTO
  // (light) URL; Esri serves from a single host and simply ignores it.
  const mapLayer = L.tileLayer(getMapTileUrl(), {
    attribution: options.attribution || getMapTileAttribution(),
    maxZoom: maxZoom,
    maxNativeZoom: mapMaxNativeZoom(maxZoom),
    subdomains: 'abcd',
  });
  // Three failed tiles on one map = the provider is down, not a flaky tile.
  let tileErrors = 0;
  mapLayer.on('tileerror', () => {
    if (usingEsri()) return;
    if (++tileErrors >= 3) cartoFallback('tileerror x' + tileErrors);
  });

  // Dark-only labels overlay. Esri's Dark Gray basemap ships without place
  // names, so this rides on top of it; in light mode Voyager already has its
  // own labels and this layer stays off the map entirely.
  const mapLabels = L.tileLayer(getLabelsUrl(), {
    maxZoom: maxZoom,
    maxNativeZoom: 16,
    pane: 'overlayPane',
  });

  // Hybrid satellite: Esri imagery + Esri labels/boundaries overlay
  const satImagery = L.tileLayer(SATELLITE_TILE_URL, {
    attribution: SATELLITE_ATTRIBUTION,
    maxZoom: 19,
  });
  const satLabels = L.tileLayer(SATELLITE_LABELS_URL, {
    maxZoom: 19,
    pane: 'overlayPane',  // labels render above the imagery
  });
  const satLayer = L.layerGroup([satImagery, satLabels]);

  const labelMap = (typeof t === 'function') ? t('map.layer.map') : 'Map';
  const labelSat = (typeof t === 'function') ? t('map.layer.satellite') : 'Satellite';

  const baseLayers = {};
  baseLayers[labelMap] = mapLayer;
  baseLayers[labelSat] = satLayer;

  // Default layer: 'satellite' opt-in per map (island itineraries), else Map.
  if (options.defaultLayer === 'satellite') satLayer.addTo(map); else mapLayer.addTo(map);
  if (mapNeedsLabels() && map.hasLayer(mapLayer)) mapLabels.addTo(map);

  // The dark labels belong to the "Map" base layer, not to the map itself —
  // switching to Satellite (which has its own labels) must take them away.
  map.on('baselayerchange', e => {
    if (e.layer === mapLayer && mapNeedsLabels()) mapLabels.addTo(map);
    else map.removeLayer(mapLabels);
  });

  // Layer control (top-right) — user can toggle in-session, but we don't remember the choice
  let layerControl = null;
  if (!options.hideLayerControl) {
    layerControl = L.control.layers(baseLayers, null, {
      // Bottom-right: at the top it competed with the search/filter pill.
      position: options.layerControlPosition || 'bottomright',
      collapsed: true,
    }).addTo(map);
  }

  _activeMapEntries.push({
    map, mapLayer, mapLabels, satLayer, options, labelMap, labelSat, layerControl,
    attribution: options.attribution || getMapTileAttribution(),
  });
  return mapLayer;
}

/* Home map: Map ⇄ Satellite from the filter bar (desktop). Same layers the
   Leaflet control would switch; firing baselayerchange keeps the dark-mode
   labels logic in sync. */
function _syncLayerSeg(isSat) {
  const hm = document.getElementById('main-map');
  if (hm) hm.classList.toggle('map-sat', isSat);   // island names turn white over the photo
  document.querySelectorAll('#mf-layer-seg .mf-seg, #mh-layer .mf-seg').forEach(b => {
    const on = (b.dataset.layer === 'sat') === isSat;
    b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function toggleHomeBaseLayer(target) {
  const entry = _activeMapEntries.find(e => e.map === mapInstance);
  if (!entry) return;
  const isSat = entry.map.hasLayer(entry.satLayer);
  const toSat = target ? target === 'sat' : !isSat;
  if (toSat === isSat) { _syncLayerSeg(isSat); return; }
  const off = toSat ? entry.mapLayer : entry.satLayer, on = toSat ? entry.satLayer : entry.mapLayer;
  entry.map.removeLayer(off); on.addTo(entry.map);
  entry.map.fire('baselayerchange', { layer: on, name: toSat ? entry.labelSat : entry.labelMap });
  _syncLayerSeg(toSat);
  try { track('map_layer', { layer: toSat ? 'satellite' : 'map' }); } catch (_) {}
}
window.toggleHomeBaseLayer = toggleHomeBaseLayer;

function swapAllTiles() {
  // Theme changed — point the existing "map" layer at the new theme's tiles,
  // add or drop the dark-only labels overlay, and re-credit the new provider.
  // (Satellite layer is theme-independent, no change needed.)
  const isDark = isDarkTheme();
  const nextUrl = getMapTileUrl();
  _activeMapEntries.forEach(entry => {
    const maxZoom = (entry.options && entry.options.maxZoom) || 18;
    // Esri stops at z16; without this the map goes white past that in dark mode.
    entry.mapLayer.options.maxNativeZoom = mapMaxNativeZoom(maxZoom);
    // setUrl() redraws via GridLayer.redraw(), which in Leaflet 1.9 takes
    // map.getZoom() unrounded — with zoomSnap: 0.5 the home map sits at 7.5
    // and every tile request became /dark_all/7.5/x/y.png (a blank 200 PNG),
    // so the map went blind on every theme toggle. Swap the URL without a
    // redraw, then re-add the layer: addTo() goes through _setView, which
    // rounds the tile zoom properly.
    entry.mapLayer.setUrl(nextUrl, true);
    if (entry.map.hasLayer(entry.mapLayer)) {
      entry.map.removeLayer(entry.mapLayer);
      entry.mapLayer.addTo(entry.map);
    }

    // Labels only on Esri canvases, and only while the "Map" base layer is showing.
    entry.mapLabels.setUrl(getLabelsUrl(), true);   // no redraw — same fractional-zoom trap
    entry.map.removeLayer(entry.mapLabels);
    if (mapNeedsLabels() && entry.map.hasLayer(entry.mapLayer)) entry.mapLabels.addTo(entry.map);

    // Swap the credit line. Maps given an explicit attribution keep theirs.
    if (!(entry.options && entry.options.attribution) && entry.map.attributionControl) {
      const next = getMapTileAttribution();
      if (next !== entry.attribution) {
        entry.map.attributionControl.removeAttribution(entry.attribution);
        entry.map.attributionControl.addAttribution(next);
        entry.mapLayer.options.attribution = next;
        entry.attribution = next;
      }
    }
  });
}

/* ============================================================
   GA4 page views for the in-app views.
   The router changes a hash fragment (#compare, #data, …) and GA4 strips
   fragments from Page path, so every in-app view used to collapse into a
   single "/" row — Compare, Islands Data, Ferries, Match and Shortlist were
   invisible in Pages and screens no matter how much they were used.
   We therefore send an explicit page_view with a synthetic path.

   Island views deliberately use the SAME path as the prerendered page
   (/island/naxos/), so in-app browsing and direct search landings add up to
   one number per island instead of being split across two rows.

   Note: gtag('config') still fires its own page_view for the real landing
   URL on first load. That is left alone on purpose — suppressing it with
   send_page_view:false would mean any JS error before this point loses the
   pageview entirely, and a robust count matters more than a tidy one.
============================================================ */
const GA_VIEW_TITLES = {
  home: 'Map', data: 'Islands Data', compare: 'Compare', hopping: 'Ferries & Hopping',
  international: 'International Routes', match: 'Match Me', shortlist: 'My Shortlist',
  mission: 'About',
};
function gaViewPath(view, param) {
  const pre = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? '/el' : '';
  if (view === 'island' && param) return `${pre}/island/${param}/`;
  return `${pre}/app/${view === 'home' ? 'map' : view}`;
}
function trackView(view, param) {
  if (typeof gtag !== 'function') return;
  try {
    const path = gaViewPath(view, param);
    const name = (view === 'island' && typeof islandName === 'function' && param)
      ? islandName(param)
      : (GA_VIEW_TITLES[view] || view);
    gtag('event', 'page_view', {
      page_path: path,
      page_location: window.location.origin + path,
      page_title: name,
    });
  } catch (_) { /* analytics must never break navigation */ }
}

/* One delegated listener for every outbound click, so new affiliate buttons
   are tracked automatically instead of needing their own handler. Partner
   links (booking.com, discovercars, ferry operators) fire affiliate_click with
   the island in context; anything else off-site fires outbound_click. */
const AFFILIATE_HOSTS = ['booking.com', 'discovercars.com', 'ferryhopper.com', 'ferryscanner.com'];

function setupOutboundTracking() {
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href^="http"]');
    if (!a) return;
    let host = '';
    try { host = new URL(a.href).hostname.replace(/^www\./, ''); } catch (_) { return; }
    if (host === window.location.hostname) return;
    const partner = AFFILIATE_HOSTS.find(h => host === h || host.endsWith('.' + h));
    const where = a.closest('[class*="beach"]') ? 'beach'
      : a.closest('[class*="itin"], [class*="stop"]') ? 'itinerary'
      : a.closest('[class*="hero"], .isl-hero-chips') ? 'hero'
      : a.closest('#cta-affiliate') ? 'cta_bar' : 'other';
    track(partner ? 'affiliate_click' : 'outbound_click', {
      partner: partner || host,
      island: currentIslandKey || '',
      placement: where,
      link_text: (a.textContent || '').trim().slice(0, 60),
    });
  }, true);
}

/* Custom GA4 events.
   Search Console tells us what happens BEFORE the click; these tell us what
   happens after. Every call is fire-and-forget and wrapped — analytics must
   never break the page. Event names are snake_case (GA4 convention) and each
   carries the island key where one applies, so the reports can be read per
   island rather than as one blob. */
function track(name, params) {
  if (typeof gtag !== 'function') return;
  try { gtag('event', name, params || {}); } catch (_) {}
}

// Sections already seen on the island page currently open, so section_view
// fires once per section per island rather than on every scroll tick.
let _seenSections = new Set();
let _seenSectionsFor = null;

function navigateTo(view, param) {
  if (view === 'international') { navigateTo('hopping'); scrollToAcrossBorder(); return; }
  const present = document.getElementById(view === 'island' ? 'view-detail' : `view-${view}`);
  if (!present) {
    // Static pages (island guides, compare pairs) don't carry the other views;
    // hiding the current one with nothing to show left a blank page. Jump to
    // the real URL instead, carrying the compare pair along when there is one.
    const base = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? '/el/' : '/';
    let href;
    if (view === 'island') href = `${base}island/${param}/`;
    else if (view === 'home') href = base;
    else if (view === 'compare' && compareSelection[0] && compareSelection[1]) href = `${base}#compare/${compareSelection[0]}-vs-${compareSelection[1]}`;
    else href = `${base}#${view}`;
    window.location.href = href;
    return;
  }
  const hash = view === 'home' ? '#map' : view === 'island' ? `#island/${param}` : `#${view}`;
  if (window.location.hash !== hash) history.pushState({ view, param }, '', hash);
  showView(view, param);
  trackView(view, param);
}

// Navigate to the Mission page and scroll to the How We Score section.
// Used by "how we score" links throughout the site.
function navMission(event) {
  if (event && event.preventDefault) event.preventDefault();
  navigateTo('mission');
  setTimeout(() => {
    const target = document.getElementById('how-we-score');
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 120);
}
window.navMission = navMission;

function showView(view, param) {
  if (view === 'international') { view = 'hopping'; scrollToAcrossBorder(); }
  const homeControls = document.getElementById('home-controls');
  ['home','data','compare','hopping','international','match','shortlist','mission','detail'].forEach(v => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.style.display = 'none';
  });
  const nav = document.getElementById('main-nav');
  if (nav) nav.querySelectorAll('a').forEach(a => a.classList.remove('active'));
  // Site-wide affiliate CTA: show on content views, hide on home (map), island detail (has its own buttons) and mission (no-affiliate page).
  const ctaBar = document.getElementById('cta-affiliate');
  // 'match' joins the hide list: the ferry/car bar used to sit in the middle
  // of the quiz, the two brightest things on the page, before anyone had an
  // answer worth booking. computeQuizResults() reveals it with the results.
  if (ctaBar) ctaBar.style.display = (view === 'home' || view === 'island' || view === 'mission' || view === 'hopping' || view === 'international' || view === 'match') ? 'none' : '';

  if (view === 'island') {
    const el = document.getElementById('view-detail');
    if (el) el.style.display = '';
    if (homeControls) homeControls.style.display = 'none';
    const helpBtn = document.getElementById('help-btn');
    if (helpBtn) helpBtn.style.display = 'none';
    document.body.classList.remove('home-view-active');
    if (param) renderIslandPage(param);
    return;
  }
  const target = document.getElementById(`view-${view}`);
  if (target) target.style.display = '';
  if (homeControls) homeControls.style.display = (view === 'home') ? '' : 'none';
  const navLink = document.getElementById(`nav-${view}`);
  if (navLink) navLink.classList.add('active');
  // Help button is only relevant on the home/map view
  const helpBtn = document.getElementById('help-btn');
  if (helpBtn) helpBtn.style.display = (view === 'home') ? '' : 'none';
  // Lock body scroll when on home view (map shouldn't be scrollable)
  document.body.classList.toggle('home-view-active', view === 'home');
  document.body.dataset.view = view;   // the feedback FAB shows only on the About page (CSS)
  if (nav && nav.classList.contains('open')) nav.classList.remove('open');
  if (view === 'home' && mapInstance) setTimeout(() => mapInstance.invalidateSize(), 100);
  if (view === 'hopping') { setTimeout(renderHopping, 50); setTimeout(renderFerryPlanner, 50); setTimeout(renderInternationalList, 50); }
  if (view === 'match') setupQuizIfNeeded();
  if (view === 'shortlist') renderShortlist();
  if (view === 'compare') {
    // If a pair was passed via /compare/{a}-vs-{b}/ path, pre-select those
    // islands before the view renders. Validates that both keys exist in the
    // dataset (so a bad URL falls through to the default selection).
    if (param && param.pair && param.pair.length === 2) {
      const [a, b] = param.pair;
      if (ISLANDS_DATA && ISLANDS_DATA[a] && ISLANDS_DATA[b]) {
        compareSelection[0] = a;
        compareSelection[1] = b;
        compareChosen.add(a).add(b);
        // Push the dropdowns too — they're the visible source of truth and
        // their change events drive re-render; without this they'd still show
        // the default mykonos/santorini after setupCompare populated them.
        const selA = document.getElementById('compare-select-a');
        const selB = document.getElementById('compare-select-b');
        if (selA) selA.value = a;
        if (selB) selB.value = b;
      }
    }
    setTimeout(renderCompareView, 50);
  }
}

window._openDetail = (key) => navigateTo('island', key);
window._addCmpNav = function(key) { addToCompare(key); navigateTo('compare'); };

document.addEventListener('DOMContentLoaded', () => {
  const hardFallback = setTimeout(dismissLoading, 3000);
  try { setupNav(); } catch(e) { console.warn('setupNav', e); }
  try { applyStaticTranslations(); } catch(e) { console.warn('i18n', e); }
  try { renderBuildStamp(); } catch(e) { console.warn('buildStamp', e); }
  try { DIM_LABELS = getDimLabels(); } catch(e) { console.warn('dimLabels', e); }
  try { setupLanguageToggle(); } catch(e) { console.warn('langToggle', e); }
  updateShortlistCount();
  try { setupDarkMode(); } catch(e) { console.warn('setupDarkMode', e); }
  try { setupVibeChips(); } catch(e) { console.warn('setupVibeChips', e); }
  try { setupVibeTags(); } catch(e) { console.warn('setupVibeTags', e); }
  try { setupGroupFilter(); } catch(e) { console.warn('setupGroupFilter', e); }
  try { setupMap(); } catch(e) { console.warn('setupMap', e); }
  try { renderWhatsOnStrip().then(adjustMapHeightToStrip); } catch(e) { console.warn('whatsOn', e); }
  try { initHomeHero(); } catch(e) { console.warn('homeHero', e); }
  try { setupMapSearch(); } catch(e) { console.warn('mapSearch', e); }
  try { setupVibePanelDismiss(); } catch(e) { console.warn('vibeDismiss', e); }
  try { setupPillPinning(); } catch(e) { console.warn('pillPin', e); }
  try { setupMapJump(); } catch(e) { console.warn('mapJump', e); }
  try { setupMobileHome(); } catch(e) { console.warn('mobileHome', e); }
  try { setupDesktopHome(); } catch(e) { console.warn('desktopHome', e); }
  // Featured cards use per-island hero photos from a small manifest. Render once
  // now (fallback initials) and re-render after the manifest loads (with photos).
  try {
    fetch('/festivals-index.json').then(r => r.ok ? r.json() : {}).then(j => { FESTIVAL_INDEX = j || {}; }).catch(() => {});
    try { cartoCanary(); } catch (e) { console.warn('cartoCanary', e); }
    loadHeroPhotos().then(function () {
      try { refreshQuizLiveThumbs(); } catch (_) {}
    });
  } catch(e) { console.warn('heroPhotos', e); }
  try { setupTable(); } catch(e) { console.warn('setupTable', e); }
  try { setupCompare(); } catch(e) { console.warn('setupCompare', e); }
  try { setupOutboundTracking(); } catch(e) { console.warn('outbound', e); }
  const vd = document.getElementById('version-display');
  if (vd) vd.textContent = `Aegean Blueprint ${VERSION}`;
  clearTimeout(hardFallback);
  dismissLoading();
  try {
    const { view, param, fromPath } = parseHash();
    showView(view, param);
    // Hash deep link (/#compare): gtag('config') logged the landing URL as "/",
    // so send the view itself too. A PATH route (/island/x/, /compare/a-vs-b/) is
    // a real URL that gtag('config') already logged — sending it again logged
    // every compare visit a second time as a phantom "/app/compare" hit with no
    // engagement, which became 21% of all pageviews. Home needs nothing either.
    if (view && view !== 'home' && !fromPath) trackView(view, param);
  }
  catch(e) { showView('home', null); }
});

// Images can finish laying out after the retry window closes; one more go
// once everything has loaded costs nothing and cannot double-build (the
// function removes any existing #secnav first).
window.addEventListener('load', () => {
  if (!document.getElementById('secnav')) {
    secnavRetryReset();
    try { buildSectionNav(); } catch (_) {}
  }
});

window.addEventListener('popstate', () => {
  try { const { view, param } = parseHash(); showView(view, param); trackView(view, param); }
  catch(e) { showView('home', null); }
});

// Lazy images that have not scrolled into view are not in the PDF. Before
// printing, switch every image in the detail view to eager and wait for
// them (capped at 4 s so a dead CDN cannot block the dialog). The print
// stylesheet expands the beach cards and drops the live wind.
function prepareForPrint() {
  const root = document.getElementById('view-detail') || document;
  const imgs = [...root.querySelectorAll('img')];
  const pending = [];
  imgs.forEach(img => {
    if (img.loading === 'lazy') img.loading = 'eager';
    if (img.decoding) img.decoding = 'sync';
    if (!img.complete || img.naturalWidth === 0) {
      pending.push(new Promise(res => { img.addEventListener('load', res, { once: true }); img.addEventListener('error', res, { once: true }); }));
    }
  });
  return Promise.race([Promise.all(pending), new Promise(res => setTimeout(res, 4000))]);
}
let _printing = false;
function printIsland() {
  if (_printing) return;
  _printing = true;
  track('print', { island: currentIslandKey || '' });
  prepareForPrint().then(() => { window.print(); }).finally(() => { _printing = false; });
}
// Cmd/Ctrl+P bypasses the button: eager the images on beforeprint too.
// The dialog opens synchronously so this cannot wait, but it does mean a
// second print (or a cancel and retry) has everything loaded.
window.addEventListener('beforeprint', () => { prepareForPrint(); });

window.printIsland = printIsland;

/* ============================================================
   FEEDBACK MODAL — opens email client with prefilled message
============================================================ */
function openFeedback() {
  const modal = document.getElementById('feedback-modal');
  if (modal) {
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
  }
}

function closeFeedback() {
  const modal = document.getElementById('feedback-modal');
  if (modal) {
    modal.style.display = 'none';
    document.body.style.overflow = '';
  }
}

function submitFeedback(event) {
  event.preventDefault();
  const form = event.target;
  const topic = form.topic.value;
  const message = form.message.value;
  const email = form.email.value || '(not provided)';
  const currentUrl = window.location.href;
  
  const topicLabels = {
    'suggestion': 'Suggestion',
    'error': 'Error / correction',
    'rating': 'Rating correction',
    'missing-island': 'Missing island',
    'missing-restaurant': 'Missing restaurant or beach',
    'other': 'Other'
  };
  const topicLabel = topicLabels[topic] || 'Feedback';
  
  const subject = `[Aegean Blueprint] ${topicLabel}`;
  const body = `Topic: ${topicLabel}\n\nMessage:\n${message}\n\nFrom: ${email}\nPage: ${currentUrl}\n\n---\nSent from aegeanblueprint.com`;
  
  const mailtoLink = `mailto:stergiosgousios@gmail.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  window.location.href = mailtoLink;
  
  // Close modal after a brief delay
  setTimeout(() => {
    closeFeedback();
    form.reset();
  }, 500);
}

// Close modal when clicking outside the content area
document.addEventListener('click', (e) => {
  const modal = document.getElementById('feedback-modal');
  if (modal && e.target === modal) {
    closeFeedback();
  }
});

// Close on Escape key
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const modal = document.getElementById('feedback-modal');
    if (modal && modal.style.display === 'flex') {
      closeFeedback();
    }
  }
});

window.openFeedback = openFeedback;
window.closeFeedback = closeFeedback;
window.submitFeedback = submitFeedback;

/* Action-bar cost pill: '≈ €1,190 · 4 days for 2 →' instead of 'Cost for 4
   days'. The figure comes from cost-hints.json, written by prerender.py with
   the calculator's own arithmetic and rounding at its defaults (June, mid
   tier, 2 people, no hire car, ferry there and back), so the pill shows
   exactly the total the reader will see after clicking. The static
   island pages carry the same text already; this keeps it right after
   in-app navigation to another island. */
let _costHints = null;
function loadCostHints() {
  if (_costHints) return _costHints;
  // 'no-cache' = always revalidate. The first version used 'force-cache',
  // which told the browser to keep serving its old copy regardless of the
  // server's max-age=0 — so after the Ammouliani fare fix the static page
  // said €340 and the SPA immediately overwrote it with a stale €610.
  _costHints = fetch('/cost-hints.json', { cache: 'no-cache' })
    .then(r => r.ok ? r.json() : {})
    .catch(() => ({}));
  return _costHints;
}
function fmtEur(n) {
  const s = String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return CURRENT_LANG === 'el' ? s.replace(/,/g, '.') : s;
}
function setCostPillHint(btn, key) {
  loadCostHints().then(h => {
    const x = h && h[key];
    if (!x || currentIslandKey !== key) return;
    const days = x.d === 1 ? t('detail.tripcost.day1') : t('detail.tripcost.dayn').replace('{d}', x.d);
    btn.textContent = t('detail.tripcost.hint').replace('{total}', fmtEur(x.total)).replace('{days}', days);
    btn.title = t('detail.tripcost.title');
    btn.dataset.total = x.total; btn.dataset.d = x.d;
  });
}

function copyIslandLink() {
  // Island pages live at /island/<key>/ (and /el/island/...), so the hash
  // is empty there and this used to copy the homepage. Prefer the page's
  // canonical URL; fall back to the current path.
  // Built from the island key rather than read from <link rel=canonical>,
  // because SPA navigation pushes '#island/<key>' on top of whatever path
  // the page was opened at, and the canonical tag is not rewritten.
  const url = currentIslandKey
    ? `https://aegeanblueprint.com${CURRENT_LANG === 'el' ? '/el' : ''}/island/${currentIslandKey}/`
    : (location.origin + location.pathname + location.hash);
  track('share_copy', { island: currentIslandKey || '' });
  navigator.clipboard.writeText(url).then(() => {
    const btn = document.getElementById('detail-share-btn');
    if (btn) {
      btn.textContent = '✓';
      setTimeout(() => { btn.textContent = '↗'; }, 2000);
    }
  }).catch(() => {
    // Fallback for older browsers
    const el = document.createElement('textarea');
    el.value = url;
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
    const btn = document.getElementById('detail-share-btn');
    if (btn) {
      btn.textContent = '✓';
      setTimeout(() => { btn.textContent = '↗'; }, 2000);
    }
  });
}

// (first-visit help modal removed — tour retired July 2026)

function dismissLoading() {
  const overlay = document.getElementById('loading-overlay');
  if (overlay) {
    overlay.classList.add('hidden');
    setTimeout(() => { if (overlay) overlay.style.display = 'none'; }, 600);
  }
}

/* ============================================================
   NAV + DARK MODE
============================================================ */
function renderBuildStamp() {
  const el = document.getElementById('footer-updated');
  if (!el) return;
  // Compact one-line stamp: "Updated 01/Aug/2026". The old long form
  // ("Last updated: 1 August 2026") wrapped onto a second line on narrow
  // screens, which pushed the footer taller than it needed to be.
  const el2 = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const d = new Date(BUILD_DATE);
  const MON_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MON_EL = ['Ιαν', 'Φεβ', 'Μαρ', 'Απρ', 'Μαΐ', 'Ιουν',
                  'Ιουλ', 'Αυγ', 'Σεπ', 'Οκτ', 'Νοε', 'Δεκ'];
  const dd = String(d.getDate()).padStart(2, '0');
  const mon = (el2 ? MON_EL : MON_EN)[d.getMonth()];
  const formatted = `${dd}/${mon}/${d.getFullYear()}`;
  const label = el2 ? 'Ενημερώθηκε' : 'Updated';
  // Include the leading " · " separator inside the textContent so that when
  // the footer is in its empty state (no BUILD_DATE), `:empty` keeps the span
  // hidden and we don't end up with a dangling " · " in the inline footer.
  el.textContent = ` · ${label}: ${formatted}`;
}

/* ============================================================
   SEARCH INSIDE THE MAP PILL
   Two earlier attempts put this in the site header; both failed. On desktop
   the header is contested space (nav, language, dark mode) and the icon was
   invisible or never rendered; on mobile it was worse. The map pill is the
   one control surface that is always on screen at every breakpoint.

   Opening search moves the EXISTING .bp-hero-search-wrap node into the pill,
   so the value, listeners, typeahead, live map filtering and pan-to-result
   all come along — there is still exactly one search input on the page.
============================================================ */
function setupMapSearch() {
  const wrap = document.querySelector('.bp-hero-search-wrap');
  const bar = document.getElementById('home-controls');
  const btn = document.getElementById('mf-search-btn');
  const slot = document.getElementById('mf-search-slot');
  const input = document.getElementById('bp-hero-search');
  if (!wrap || !bar || !btn || !slot) return;   // not the homepage

  // Where the wrap lives when it is not in the pill. Zero-sized but laid out —
  // a display:none marker reports a 0,0 rect, which broke the previous version.
  const home = document.createElement('span');
  home.setAttribute('aria-hidden', 'true');
  home.style.cssText = 'display:block;width:0;height:0;overflow:hidden';
  wrap.parentNode.insertBefore(home, wrap);

  let open = false;
  function openSearch() {
    open = true;
    slot.hidden = false;
    slot.appendChild(wrap);
    bar.classList.add('searching');
    btn.setAttribute('aria-expanded', 'true');
    if (input) { input.focus(); input.select(); }
  }
  function closeSearch() {
    open = false;
    bar.classList.remove('searching');
    btn.setAttribute('aria-expanded', 'false');
    slot.hidden = true;
    home.parentNode.insertBefore(wrap, home);
    const sug = document.getElementById('bp-hero-suggest');
    if (sug) { sug.hidden = true; sug.innerHTML = ''; }
  }
  btn.addEventListener('click', () => (open ? closeSearch() : openSearch()));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) closeSearch(); });
  document.addEventListener('click', (e) => {
    if (!open) return;
    if (e.target.closest('#home-controls')) return;
    closeSearch();
  });
  window._closeHeaderSearch = () => { if (open) closeSearch(); };
}

/* When a query narrows to a single island, move the map to it. Filtering
   alone used to leave the one surviving pin wherever it happened to be —
   often off-screen — which read as "search did nothing". */
function panMapToMatches(keys) {
  if (typeof mapInstance === 'undefined' || !mapInstance || !keys || !keys.length) return;
  const pts = keys
    .map(k => (typeof ISLANDS_DATA !== 'undefined' ? ISLANDS_DATA[k] : null))
    .filter(i => i && typeof i.lat === 'number')
    .map(i => [i.lat, i.lng]);
  if (!pts.length) return;
  if (pts.length === 1) mapInstance.setView(pts[0], Math.max(mapInstance.getZoom(), 9), { animate: true });
  else mapInstance.fitBounds(pts, { padding: [40, 40], maxZoom: 9 });
}

function setupNav() {
  const navMap = {
    'nav-home': 'home', 'nav-map': 'home', 'nav-data': 'data',
    'nav-compare': 'compare', 'nav-hopping': 'hopping',
    'nav-international': 'international',
    'nav-match': 'match', 'nav-shortlist': 'shortlist', 'nav-mission': 'mission',
    'hop-intl-link': 'international',   // footer-mission removed: Mission lives in the top nav only
  };
  Object.entries(navMap).forEach(([btnId, view]) => {
    const el = document.getElementById(btnId);
    if (el) el.addEventListener('click', (e) => {
      // real links (logo, island map) still open in a new tab with cmd/ctrl/shift/middle click
      if ((e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) && el.getAttribute('href') && el.getAttribute('href') !== '#') return;
      e.preventDefault(); navigateTo(view);
    });
  });
  const menuToggle = document.getElementById('menu-toggle-btn');
  if (menuToggle) menuToggle.addEventListener('click', toggleMenu);
  const detailBack = document.getElementById('detail-back-btn');
  if (detailBack) detailBack.addEventListener('click', () => navigateTo('home'));
  const detailCmpBtn = document.getElementById('detail-compare-btn');
  if (detailCmpBtn) {
    detailCmpBtn.addEventListener('click', () => {
      const key = detailCmpBtn.dataset.islandKey;
      if (key) addToCompare(key);
      navigateTo('compare');
    });
  }
}

function toggleMenu() {
  const nav = document.getElementById('main-nav');
  if (nav) {
    const open = nav.classList.toggle('open');
    const mt = document.getElementById('menu-toggle-btn');
    if (mt) mt.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  const lm = document.getElementById('lang-menu');   // one open menu at a time
  if (lm) lm.classList.remove('open');
}

function setupLanguageToggle() {
  const btn = document.getElementById('lang-toggle-btn');
  const menu = document.getElementById('lang-menu');
  const currentLabel = document.getElementById('lang-current');
  if (!btn || !menu) return;

  // Languages come from the market config (market-data.js). One language: no switcher at all.
  const langs = (typeof MARKET_LANGS !== 'undefined' && MARKET_LANGS.length) ? MARKET_LANGS
    : [{ code: 'en', label: 'EN' }, { code: 'el', label: 'ΕΛ' }];
  if (langs.length < 2) { (document.getElementById('lang-dropdown') || btn).style.display = 'none'; return; }
  const labels = Object.fromEntries(langs.map(l => [l.code, l.label]));
  menu.querySelectorAll('.lang-option').forEach(a => { if (!labels[a.dataset.lang]) a.remove(); });

  // Set current lang label and mark active option
  if (currentLabel) currentLabel.textContent = labels[CURRENT_LANG] || 'EN';
  menu.querySelectorAll('.lang-option').forEach(a => {
    if (a.dataset.lang === CURRENT_LANG) a.classList.add('active');
  });

  // Toggle menu on button click
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = menu.classList.toggle('open');
    btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (isOpen) {   // close the mobile page menu so the language list isn't hidden under it
      const nav = document.getElementById('main-nav');
      const mt = document.getElementById('menu-toggle-btn');
      if (nav) nav.classList.remove('open');
      if (mt) { mt.classList.remove('open'); mt.setAttribute('aria-expanded', 'false'); }
    }
  });

  // Handle option selection
  menu.querySelectorAll('.lang-option').forEach(a => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const targetLang = a.dataset.lang;
      if (targetLang === CURRENT_LANG) {
        menu.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
        return;
      }
      track('lang_switch', { to: targetLang, from: CURRENT_LANG, view: (window.location.hash || '#map').slice(1) });
      // The page names its twin in the other language (hreflang), so a comparison
      // stays on the same two islands instead of landing on the homepage.
      const twin = document.querySelector(`link[rel="alternate"][hreflang="${targetLang}"]`);
      const path = twin ? new URL(twin.href).pathname : (targetLang === 'el' ? '/el/' : '/');
      window.location.href = path + window.location.hash;
    });
  });

  // Close menu when clicking outside
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#lang-dropdown')) {
      menu.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    }
  });
}

/* Dark mode follows the phone unless the reader overrides it.
   iOS and Android both offer "Automatic — sunset to sunrise" and know the
   user's real location, so honouring prefers-color-scheme gives true sunset
   switching for free. Rolling our own clock would need geolocation, would
   disagree with the OS, and would override people who chose light on purpose.
   The class itself is set by an inline <head> script so there is no flash. */
function setupDarkMode() {
  const btn = document.getElementById('dark-mode-btn');
  const root = document.documentElement;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const stored = () => localStorage.getItem('darkMode');   // null = follow the OS

  function paint() {
    const isDark = root.classList.contains('dark');
    if (btn) {
      if (btn.classList.contains('in-nav')) {
        const el = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
        btn.innerHTML = `<span class="dm-label"><span aria-hidden="true">🌙</span> ${el ? 'Σκούρο θέμα' : 'Dark mode'}</span><span class="dm-switch" aria-hidden="true"><span></span></span>`;
        btn.setAttribute('role', 'switch');
        btn.setAttribute('aria-checked', isDark ? 'true' : 'false');
      } else {
        btn.textContent = isDark ? '☀' : '☾';
      }
      btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    }
  }
  function apply(isDark) {
    root.classList.toggle('dark', isDark);
    paint();
    try { swapAllTiles(); } catch (_) {}
    try { if (ferryMapInstance) renderFerryMap(); } catch (_) {}
  }

  // Live-follow the OS while no manual choice is stored — this is what makes
  // the page go dark at sunset without the reader touching anything.
  const onOsChange = (e) => { if (stored() === null) apply(e.matches); };
  if (mq.addEventListener) mq.addEventListener('change', onOsChange);
  else if (mq.addListener) mq.addListener(onOsChange);

  paint();
  if (!btn) return;

  // On phones the toggle lives inside the hamburger menu; the top bar is too
  // contested to spend a slot on something most people never touch.
  if (window.matchMedia('(max-width: 840px)').matches) {
    const nav = document.getElementById('main-nav');
    if (nav) { btn.classList.add('in-nav'); nav.appendChild(btn); paint(); }
  }

  btn.addEventListener('click', () => {
    const isDark = !root.classList.contains('dark');
    localStorage.setItem('darkMode', isDark);   // manual choice wins from now on
    apply(isDark);
  });
}

/* ============================================================
   MAP
============================================================ */
/* ============================================================
   "Featured islands" homepage grid
   ------------------------------------------------------------
   Renders 6 hand-picked island cards in the homepage content section
   (below the map). Each card has a short tag (mood label) and an
   excerpt drawn from the island's own intro text. The set is curated
   for editorial breadth — different moods, different regions,
   different scores — not algorithmic. Re-curate by editing the
   featured list in markets/greece/home.json.
============================================================ */
/* HOMEPAGE_FEATURED: moved to markets/greece/home.json — served via market-data.js (tools/market.py). */

/* Measure the actual height of the "What's on this month" strip and pass
   it to CSS as --whats-on-strip-height. The default in style.css (~37px)
   is a guess; if the strip ends up taller (long content wrapping to a
   second line) or shorter (font rendering differences, empty strip on
   the off-chance), the map height calc would be off and the "About this
   site" button at the bottom of the map would get clipped or float
   awkwardly. Runs once after the strip is rendered, and again on resize. */
function adjustMapHeightToStrip() {
  const strip = document.getElementById('whats-on-strip');
  if (!strip) return;
  const apply = () => {
    const h = strip.offsetHeight;            // 0 if :empty { display:none } kicked in
    document.documentElement.style.setProperty('--whats-on-strip-height', h + 'px');
    // Force Leaflet to re-measure (otherwise the map tiles don't fill
    // the new bottom space until the next pan/zoom).
    if (typeof mapInstance !== 'undefined' && mapInstance && mapInstance.invalidateSize) {
      mapInstance.invalidateSize();
    }
  };
  apply();
  // Re-measure on window resize — the strip may wrap differently at
  // different widths, changing its height.
  window.addEventListener('resize', apply);
}

/* Smooth-scroll between the map and the homepage content section.
   The map captures mouse-wheel events, so these button-triggered jumps
   are the reliable way to move between the two. */
function scrollToMainMap() {
  // Desktop home is one fixed screen: the map is already in view, and
  // scrollIntoView would drag the band off the top even with overflow hidden.
  if (window.matchMedia('(min-width: 841px)').matches && document.body.classList.contains('home-view-active')) return;
  const m = document.getElementById('main-map');
  if (m) m.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ============================================================
   Homepage photo hero (design A)
   Rotating Cloudinary hero photos + search + live stats.
============================================================ */
/* HOME_HERO_KEYS: moved to markets/greece/home.json — served via market-data.js (tools/market.py). */
async function initHomeHero() {
  const hero = document.getElementById('bp-hero');
  if (!hero) return;

  // Search with autocomplete: suggests islands as you type (EN + EL names);
  // picking one goes straight to its guide. Submitting free text falls back
  // to the map's own search box.
  const form = document.getElementById('bp-hero-search-form');
  const input = document.getElementById('bp-hero-search');
  const sug = document.getElementById('bp-hero-suggest');
  const isElLang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const matches = (q) => {
    q = _foldName(q);
    if (!q) return [];
    // best match first, so "παρος" means Πάρος, not Αντίπαρος
    return Object.keys(ISLANDS_DATA).map(k => [k, _islandMatch(k, q)]).filter(m => m[1]).sort((a, b) => b[1] - a[1]).map(m => m[0]).slice(0, 6);
  };
  const closeSug = () => { if (sug) { sug.innerHTML = ''; sug.hidden = true; } };
  const renderSug = () => {
    if (!sug || !input) return;
    const keys = matches(input.value);
    if (!keys.length) { closeSug(); return; }
    sug.innerHTML = keys.map(k => {
      const m = ISLANDS_DATA[k];
      const score = (typeof m.total === 'number') ? m.total.toFixed(1) : '';
      const grp = (typeof groupName === 'function') ? groupName(m.island_group) : (m.island_group || '');
      return `<a class="bp-sug-item" href="${(isElLang ? '/el/island/' : '/island/') + k + '/'}">` +
        `<span class="bp-sug-name">${escapeHtml(islandName(k))}</span>` +
        `<span class="bp-sug-meta">${escapeHtml(grp)}${score ? ' · ' + score + '/5' : ''}</span></a>`;
    }).join('');
    sug.hidden = false;
  };
  if (input && sug) {
    input.addEventListener('input', () => {
      renderSug();
      // Live-filter the map markers as you type (the map search field is gone)
      try { if (typeof mapInstance !== 'undefined' && mapInstance) renderMapMarkers(); } catch (_) {}
      // ...and move the map to what survived, so a match is never off-screen.
      try {
        const hits = matches(input.value);
        if (input.value.trim().length >= 2 && hits.length) panMapToMatches(hits);
      } catch (_) {}
    });
    input.addEventListener('focus', renderSug);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSug();
      else if (e.key === 'ArrowDown' && sug && !sug.hidden) { const f = sug.querySelector('.bp-sug-item'); if (f) { e.preventDefault(); f.focus(); } }
    });
    // ↑/↓ move through the suggestions, ↑ from the first returns to the box, Esc closes.
    sug.addEventListener('keydown', (e) => {
      const items = [...sug.querySelectorAll('.bp-sug-item')], i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' && i < items.length - 1) { e.preventDefault(); items[i + 1].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? items[i - 1] : input).focus(); }
      else if (e.key === 'Escape') { closeSug(); input.focus(); }
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('.bp-hero-search-wrap')) closeSug(); });
  }
  if (form) form.addEventListener('submit', function (e) {
    e.preventDefault();
    const q = (input || {}).value || '';
    const keys = matches(q);
    if (keys.length === 1 || (keys.length && q.trim().length > 2)) {
      window.location.href = (isElLang ? '/el/island/' : '/island/') + keys[0] + '/';
      return;
    }
    try { if (typeof mapInstance !== 'undefined' && mapInstance) renderMapMarkers(); } catch (_) {}
    try { panMapToMatches(keys); } catch (_) {}
    // Free-text search shows results on the map, so get the dock out of the way.
    try { if (typeof window._closeHeaderSearch === 'function') window._closeHeaderSearch(); } catch (_) {}
    closeSug();
    scrollToMainMap();
  });

  // Rotating photos from the same hero set the island pages use
  const photos = await loadHeroPhotos();
  const keys = HOME_HERO_KEYS.filter(k => photos[k] && photos[k].url);
  const bgsWrap = document.getElementById('bp-hero-bgs');
  const credit = document.getElementById('bp-hero-credit');
  if (!bgsWrap || keys.length === 0) return;
  const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  // Desktop band carries the month's picks as photo tiles; no hero photo.
  if (window.matchMedia('(min-width: 841px)').matches) return;
  bgsWrap.innerHTML = keys.map((k, i) =>
    `<div class="bp-hero-bg${i === 0 ? ' on' : ''}" style="background-image:url('${heroSrc(photos[k].url)}')"></div>`
  ).join('');
  const setCredit = (k) => {
    if (!credit) return;
    credit.textContent = islandName(k);
    credit.href = (isEl ? '/el/island/' : '/island/') + k + '/';
  };
  setCredit(keys[0]);
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (keys.length > 1 && !reduced) {
    let i = 0;
    const bgs = bgsWrap.children;
    setInterval(() => {
      bgs[i].classList.remove('on');
      i = (i + 1) % keys.length;
      bgs[i].classList.add('on');
      setCredit(keys[i]);
    }, 5200);
  }
}

let HERO_PHOTOS = {};
let FESTIVAL_INDEX = {};  // island -> festival count, from /festivals-index.json (built by tools/build_festivals.py)
// Downsize a hero photo URL to a small thumbnail for map/card popups so hovering
// stays light. Cloudinary takes a w_/h_ transform; Wikimedia thumb URLs take a
// smaller pixel width. Anything else is returned unchanged.
function thumbUrl(url) {
  if (!url) return url;
  if (url.indexOf('res.cloudinary.com') > -1)
    return url.replace(/\/upload\/(?:[^/]*\/)?v(\d+)\//, '/upload/w_500,h_300,c_fill,e_improve:outdoor,e_vibrance:20,e_sharpen:60,q_auto,f_auto/v$1/');
  // Wikimedia only serves a FIXED set of thumbnail widths (20,40,60,120,250,
  // 330,500,960,1280,1920,3840); any other size is rejected (400). 500 is the
  // right small bucket. Handle both /thumb/ URLs and originals.
  if (url.indexOf('/thumb/') > -1) return url.replace(/\/\d+px-/, '/500px-');
  var m = url.match(/^(https?:\/\/upload\.wikimedia\.org\/wikipedia\/[a-z]+)\/([0-9a-f])\/([0-9a-f]{2})\/([^/]+)$/);
  if (m) return m[1] + '/thumb/' + m[2] + '/' + m[3] + '/' + m[4] + '/500px-' + m[4];
  return url;
}
// Larger variant for the full-width island hero (1280px bucket / cloudinary fill).
function heroSrc(url) {
  if (!url) return url;
  if (url.indexOf('res.cloudinary.com') > -1)
    return url.replace(/\/upload\/(?:[^/]*\/)?v(\d+)\//, '/upload/w_1280,h_560,c_fill,e_improve:outdoor,e_vibrance:20,e_sharpen:60,q_auto,f_auto/v$1/');
  if (url.indexOf('/thumb/') > -1) return url.replace(/\/\d+px-/, '/1280px-');
  var m = url.match(/^(https?:\/\/upload\.wikimedia\.org\/wikipedia\/[a-z]+)\/([0-9a-f])\/([0-9a-f]{2})\/([^/]+)$/);
  if (m) return m[1] + '/thumb/' + m[2] + '/' + m[3] + '/' + m[4] + '/1280px-' + m[4];
  return url;
}
let HERO_PHOTOS_PROMISE = null;
async function loadHeroPhotos() {
  if (HERO_PHOTOS && Object.keys(HERO_PHOTOS).length) return HERO_PHOTOS;
  // Share one in-flight request: three callers fire at boot before the first
  // response lands, which used to mean three identical fetches.
  if (!HERO_PHOTOS_PROMISE) {
    HERO_PHOTOS_PROMISE = (async () => {
      try {
        const r = await fetch('/hero-photos.json', { cache: 'default' });
        if (r.ok) HERO_PHOTOS = await r.json();
      } catch (e) { console.warn('hero-photos fetch failed', e); }
      return HERO_PHOTOS;
    })();
  }
  return HERO_PHOTOS_PROMISE;
}

/* ============================================================
   "What's on now" home strip
   ------------------------------------------------------------
   Fetches /whats-on.json (built by prerender.py) and renders a small
   strip above the map showing islands tagged "perfect" for the current
   month, plus any festivals happening this month. Refreshes monthly
   automatically — same code, different output in May vs October.
============================================================ */
async function renderWhatsOnStrip() {
  const container = document.getElementById('whats-on-strip');
  if (!container) return;

  let data;
  try {
    const res = await fetch('/whats-on.json', { cache: 'default' });
    if (!res.ok) return;
    data = await res.json();
  } catch (e) {
    console.warn('whats-on fetch failed', e);
    return;
  }

  const month = new Date().getMonth() + 1;   // 1-12
  _whatsOn = data; _whatsOnMonth = month;   // the phone's "Best in" sheet reads the reasons
  const lang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
  const monthNamesEN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const monthNamesEL = ['Ιανουάριο','Φεβρουάριο','Μάρτιο','Απρίλιο','Μάιο','Ιούνιο','Ιούλιο','Αύγουστο','Σεπτέμβριο','Οκτώβριο','Νοέμβριο','Δεκέμβριο'];
  const monthLabel = lang === 'el' ? monthNamesEL[month - 1] : monthNamesEN[month - 1];

  // Find islands tagged "perfect" for this month, then add "great" if too few perfects
  const perfectIslands = [];
  const greatIslands = [];
  Object.keys(data).forEach(key => {
    const entry = data[key];
    if (entry.perfect && entry.perfect.includes(month)) {
      perfectIslands.push(key);
    } else if (entry.great && entry.great.includes(month)) {
      greatIslands.push(key);
    }
  });

  // Pick 6 islands to feature.
  //
  // Strategy depends on how many perfects there are:
  //   - LOTS (>12): peak season — every popular island is "perfect", so showing
  //     top-by-score just surfaces Santorini/Mykonos/Naxos every time. Instead
  //     diversify by island group AND bias toward smaller/less-obvious picks
  //     so the strip gives users something they wouldn't have found themselves.
  //   - SOME (4-12): the sweet spot — show by score, all are genuine.
  //   - FEW (<4): off-season fallback — top up with "great" tagged islands.
  const meta = (typeof ISLANDS_DATA !== 'undefined') ? ISLANDS_DATA : {};
  const byScore = (a, b) => (meta[b]?.total || 0) - (meta[a]?.total || 0);
  const TARGET = 4;   // Four photo cards in the seasonal section

  let islandsToShow = [];
  if (perfectIslands.length > 12) {
    // Peak season — diversify by group, prefer smaller islands within group.
    // First sort by population ascending (cap at 8000 — bigger ones are too obvious).
    // Then walk down in group-rotation order so we get one from each group.
    const popOf = k => meta[k]?.pop || 9999;
    const groupOf = k => meta[k]?.island_group || 'Other';
    // Bucket by group
    const groupBuckets = {};
    perfectIslands.forEach(k => {
      const g = groupOf(k);
      if (!groupBuckets[g]) groupBuckets[g] = [];
      groupBuckets[g].push(k);
    });
    // Sort within each bucket: prefer smaller (less obvious) islands. Each
    // island gets a "deserves-spotlight" rank: pop weight + score boost, so
    // a small island with great score outranks an even smaller mediocre one.
    Object.keys(groupBuckets).forEach(g => {
      groupBuckets[g].sort((a, b) => {
        // Lower pop is better; higher score is better. Tie-break on key.
        const popA = Math.log10(popOf(a) + 1);
        const popB = Math.log10(popOf(b) + 1);
        const scoreA = meta[a]?.total || 0;
        const scoreB = meta[b]?.total || 0;
        // "Hidden gem" score: low population and decent rating
        const gemA = -popA * 1.0 + scoreA * 0.4;
        const gemB = -popB * 1.0 + scoreB * 0.4;
        return gemB - gemA;
      });
    });
    // Round-robin across groups, but with a month-based offset so June and
    // September show different picks (both have ~75 perfects but rotate).
    const groupKeys = Object.keys(groupBuckets).sort();   // stable order
    const monthOffset = month;     // 1-12, used as starting bucket index
    let idx = 0;
    while (islandsToShow.length < TARGET) {
      let added = false;
      for (let i = 0; i < groupKeys.length && islandsToShow.length < TARGET; i++) {
        // Stagger which group is picked first based on the month
        const g = groupKeys[(i + monthOffset) % groupKeys.length];
        // Stagger which item within the group based on month too — for groups
        // with multiple candidates, June picks one, September picks the next.
        const itemIdx = (idx + Math.floor(monthOffset / 3)) % Math.max(groupBuckets[g].length, 1);
        if (groupBuckets[g].length > 0 && !islandsToShow.includes(groupBuckets[g][itemIdx])) {
          islandsToShow.push(groupBuckets[g][itemIdx]);
          added = true;
        }
      }
      if (!added) break;
      idx++;
    }
  } else {
    // Normal case — just pick top-scored perfects, fill with greats if too few
    perfectIslands.sort(byScore);
    greatIslands.sort(byScore);
    islandsToShow = perfectIslands.slice(0, TARGET);
    if (islandsToShow.length < 4) {
      const fill = greatIslands.slice(0, TARGET - islandsToShow.length);
      islandsToShow.push(...fill);
    }
  }

  // Count festivals happening this month — the strip just shows a count + link
  // to the full festival calendar page rather than listing them inline.
  let festivalCount = 0;
  Object.keys(data).forEach(key => {
    const entry = data[key];
    if (!entry.festivals) return;
    entry.festivals.forEach(f => {
      if (f.months && f.months.includes(month)) festivalCount++;
    });
  });

  // Nothing to show? Hide both the strip and the seasonal section.
  if (islandsToShow.length === 0 && festivalCount === 0) {
    container.style.display = 'none';
    const seasonEmpty = document.getElementById('bp-season');
    if (seasonEmpty) seasonEmpty.hidden = true;
    return;
  }

  // The old thin strip is retired — the seasonal photo section below the
  // decision cards (design A) shows the same data with photos. Keep the strip
  // element hidden so adjustMapHeightToStrip measures 0.
  container.style.display = 'none';
  const season = document.getElementById('bp-season');
  if (!season) return;

  const photos = await loadHeroPhotos();
  const cardsHtml = islandsToShow.slice(0, 4).map(key => {
    const name = (typeof islandName === 'function') ? islandName(key) : (meta[key]?.name || key);
    const m = meta[key] || {};
    const score = (typeof m.total === 'number') ? m.total.toFixed(1) : '';
    const grp = (typeof groupName === 'function') ? groupName(m.island_group) : (m.island_group || '');
    const photo = photos[key] && photos[key].url ? thumbUrl(photos[key].url) : '';
    const href = (lang === 'el' ? '/el/island/' : '/island/') + key + '/';
    return `<a class="bp-scard" href="${href}">
      ${photo ? `<img src="${photo}" alt="${escapeAttr(name)}" loading="lazy">` : ''}
      <span class="bp-sc-scrim"></span>
      ${score ? `<span class="bp-sc-score">${score}<small>/5</small></span>` : ''}
      <span class="bp-sc-body"><span class="bp-sc-name">${escapeHtml(name)}</span>${grp ? `<span class="bp-sc-grp">${escapeHtml(grp)}</span>` : ''}</span>
    </a>`;
  }).join('');

  // Up to 3 named festival pills for this month + a link to the calendar
  const festPath = lang === 'el' ? '/el/festivals/' : '/festivals/';
  const pills = [];
  Object.keys(data).forEach(key => {
    (data[key].festivals || []).forEach(f => {
      if (pills.length >= 3) return;
      if (!(f.months && f.months.includes(month))) return;
      const fname = lang === 'el' ? (f.name_el || f.name) : f.name;
      const fwhen = lang === 'el' ? (f.when_el || f.when) : f.when;
      const iname = (typeof islandName === 'function') ? islandName(key) : key;
      pills.push(`<a class="bp-fest-pill" href="${festPath}">🎉 <b>${escapeHtml(fname)}</b> — ${escapeHtml(iname)} <span class="d">${escapeHtml(fwhen)}</span></a>`);
    });
  });
  let festLink = '';
  if (festivalCount > 0) {
    const label = lang === 'el'
      ? `Όλες οι ${festivalCount} γιορτές του μήνα →`
      : `All ${festivalCount} festivals this month →`;
    festLink = `<a class="bp-fest-more" href="${festPath}">${label}</a>`;
  }

  // Label depends on the data shape:
  //   - 0 perfects: "Best in <month>" (fallback to greats)
  //   - 1-3 perfects: "Best for <month>" (small handful of recommended)
  //   - 4-12 perfects: "Perfect in <month>" (the genuine sweet spot)
  //   - >12 perfects: "Underrated picks for <month>" (peak season, diversified)
  let perfectLabel;
  if (perfectIslands.length === 0) {
    perfectLabel = lang === 'el' ? `Τα καλύτερα τον ${monthLabel}` : `Best in ${monthLabel}`;
  } else if (perfectIslands.length < 4) {
    perfectLabel = lang === 'el' ? `Οι κορυφαίες επιλογές τον ${monthLabel}` : `Best for ${monthLabel}`;
  } else if (perfectIslands.length > 12) {
    perfectLabel = lang === 'el' ? `Υποτιμημένες επιλογές τον ${monthLabel}` : `Underrated picks for ${monthLabel}`;
  } else {
    perfectLabel = lang === 'el' ? `Ιδανικά τον ${monthLabel}` : `Perfect in ${monthLabel}`;
  }

  const _n = Object.keys(meta).length || 88;
  const seeAll = lang === 'el' ? `Όλα τα ${_n} ανά μήνα →` : `All ${_n} by month →`;
  season.innerHTML = `
    <div class="bp-sec-head">
      <h2>${perfectLabel}</h2>
      <a class="all" href="${festPath}">${seeAll}</a>
    </div>
    <div class="bp-season-cards">${cardsHtml}</div>
    ${(pills.length || festLink) ? `<div class="bp-fest-strip">${pills.join('')}${festLink}</div>` : ''}
  `;
  season.hidden = false;

  _mhPool = [...new Set([...islandsToShow, ...perfectIslands.slice().sort(byScore), ...greatIslands.slice().sort(byScore)])];
  renderMapRail(islandsToShow.slice(0, 4), perfectLabel, photos, lang);
}

/* ============================================================
   MAP PICK RAIL — polaroids of this month's picks on the map,
   dotted leader lines to their gold dots. Desktop only.
============================================================ */
let railDots = [];
function _fillPickBand(band, keys, label, photos, lang) {
  const meta = (typeof ISLANDS_DATA !== 'undefined') ? ISLANDS_DATA : {};
  keys = keys.filter(k => meta[k]).sort((a, b) => meta[a].lng - meta[b].lng);
  try { railDots.forEach(d => mapInstance.removeLayer(d)); } catch (_) {}
  railDots = [];
  const base = lang === 'el' ? '/el/island/' : '/island/';
  band.innerHTML = `<div class="bp-picks-head"><svg class="ico-cal" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg> ${escapeHtml(label)}</div><div class="bp-picks-row">` +
    keys.map(k => {
      const photo = photos[k] && photos[k].url ? thumbUrl(photos[k].url) : '';
      return `<a class="bp-pick" data-k="${k}" href="${base}${k}/">${photo ? `<img src="${photo}" alt="" loading="lazy">` : ''}`
        + `<i class="bp-pick-s" style="background:${scoreToColor(meta[k].total)}">${fmt(meta[k].total)}</i>`
        + `<span>${escapeHtml(islandName(k))}<small>${escapeHtml(groupName(meta[k].island_group))}</small></span></a>`;
    }).join('') + '</div>';
  band.hidden = false;
  try { _dhSyncChip(); } catch (_) {}
  band.querySelectorAll('.bp-pick').forEach(a => {
    a.addEventListener('click', () => { try { track('pick_click', { island: a.dataset.k, placement: window.matchMedia('(max-width: 840px)').matches ? 'band_mobile' : 'band' }); } catch (_) {} });
  });
  return keys;
}

function renderMapRail(keys, label, photos, lang) {
  // Phones: same photo tiles, swipeable, in the hero. No map rail.
  if (window.matchMedia('(max-width: 840px)').matches) {
    // One "Best in <month>" button on the map; the picks open in a sheet (setupMobileHome).
    if (keys.length) { _mhPicks = { keys: keys.slice(0, 3), label, photos, lang }; _mhRenderPicks(); }
    return;
  }
  const rail = document.getElementById('pick-rail');
  const svg = document.getElementById('rail-svg');
  if (!rail || !svg || typeof mapInstance === 'undefined' || !mapInstance) return;
  if (window.matchMedia('(max-width: 840px)').matches) return;   // mobile uses the bp-season strip
  if (!keys.length) return;
  const meta = (typeof ISLANDS_DATA !== 'undefined') ? ISLANDS_DATA : {};
  // Desktop: the picks live in the band above the map as photo tiles, west to
  // east, each linked to its guide. No rings on the map, no leader lines,
  // no side rail.
  const band = document.getElementById('bp-picks');
  if (band) {
    _fillPickBand(band, keys, label, photos, lang);
    rail.hidden = true; svg.style.display = 'none';
    return;
  }
  const collapsed = localStorage.getItem('bp-rail-off') === '1';
  // Stack the cards north-to-south so the leader lines run roughly parallel
  // instead of crossing (the rail sits on the right edge, cards in a column).
  keys = keys.filter(k => meta[k]).sort((a, b) => meta[b].lat - meta[a].lat);

  // gold dots at real coordinates (once)
  railDots.forEach(d => mapInstance.removeLayer(d));
  railDots = keys.filter(k => meta[k]).map(k => {
    const d = L.circleMarker([meta[k].lat, meta[k].lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#C4962A', fillOpacity: 1, pane: 'markerPane' })
      .addTo(mapInstance).bindTooltip(`${islandName(k)} — ${label}`);
    d.on('click', () => navigateTo('island', k));
    d._railKey = k;
    return d;
  });

  const hideTitle = lang === 'el' ? 'Απόκρυψη' : 'Hide';
  const cards = keys.filter(k => meta[k]).map((k, i) => {
    const photo = photos[k] && photos[k].url ? thumbUrl(photos[k].url) : '';
    const grp = (typeof groupName === 'function') ? groupName(meta[k].island_group) : '';
    return `<div class="bp-pol" data-k="${k}">
      ${photo ? `<img src="${photo}" alt="${escapeAttr(islandName(k))}" loading="lazy">` : ''}
      <span class="bp-pol-cap">${escapeHtml(islandName(k))}</span>
      <span class="bp-pol-tag">${escapeHtml(grp)}</span>
    </div>`;
  }).join('');
  rail.innerHTML = `
    <div class="bp-rail-head"><b><svg class="ico-cal" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg> ${escapeHtml(label)}</b>
      <button class="bp-rail-x" title="${hideTitle}" aria-label="${hideTitle}">✕</button></div>
    ${cards}`;
  const pill = document.createElement('button');
  pill.className = 'bp-rail-pill';
  pill.id = 'bp-rail-pill';
  pill.innerHTML = '<svg class="ico-cal" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg> ' + escapeHtml(label);
  const old = document.getElementById('bp-rail-pill');
  if (old) old.remove();
  rail.parentElement.appendChild(pill);

  function setCollapsed(off) {
    rail.hidden = off;
    svg.style.display = off ? 'none' : '';
    // The pill's stylesheet default is display:none, so clearing the inline
    // style never showed it - once collapsed there was no way back.
    pill.style.display = off ? 'inline-block' : 'none';
    railDots.forEach(d => d.setStyle({ fillOpacity: off ? 0 : 1, opacity: off ? 0 : 1 }));
    localStorage.setItem('bp-rail-off', off ? '1' : '0');
    if (!off) drawRailLeaders();
  }
  rail.querySelector('.bp-rail-x').addEventListener('click', () => setCollapsed(true));
  pill.addEventListener('click', () => setCollapsed(false));
  rail.addEventListener('click', e => {
    const c = e.target.closest('.bp-pol');
    if (c) navigateTo('island', c.dataset.k);
  });

  // leader lines: fade during zoom, redraw on settle, skip off-screen dots
  mapInstance.on('zoomstart', () => { svg.style.opacity = '0'; });
  mapInstance.on('zoomend moveend viewreset', () => { if (!rail.hidden) { drawRailLeaders(); svg.style.opacity = '1'; } });
  mapInstance.on('move', () => { if (!rail.hidden) drawRailLeaders(); });
  setCollapsed(collapsed);
  setTimeout(() => { if (!rail.hidden) drawRailLeaders(); }, 350);
}

function drawRailLeaders() {
  const rail = document.getElementById('pick-rail');
  const svg = document.getElementById('rail-svg');
  if (!rail || !svg || rail.hidden || !mapInstance) return;
  const wrap = svg.parentElement.getBoundingClientRect();
  svg.setAttribute('width', wrap.width);
  svg.setAttribute('height', wrap.height);
  const bounds = mapInstance.getBounds();
  svg.innerHTML = [...rail.querySelectorAll('.bp-pol')].map(card => {
    const k = card.dataset.k;
    const meta = ISLANDS_DATA[k];
    if (card.offsetParent === null) return '';   // card hidden on short viewports
    if (!meta || !bounds.contains([meta.lat, meta.lng])) return '';
    const pt = mapInstance.latLngToContainerPoint([meta.lat, meta.lng]);
    const cr = card.getBoundingClientRect();
    const x1 = cr.left - wrap.left, y1 = cr.top - wrap.top + cr.height / 2;
    return `<path d="M${x1},${y1} Q${(x1 + pt.x) / 2},${y1} ${pt.x},${pt.y}" fill="none" stroke="rgba(196,150,42,.75)" stroke-width="1.5" stroke-dasharray="4 4"/>`;
  }).join('');
}

/* Alphabetical sorting in the language actually on screen.
   Two separate bugs this fixes:
   1. Several dropdowns sorted by the ENGLISH name while displaying the Greek one,
      so «Αίγινα» came before «Αγαθονήσι» (because "Aegina" < "Agathonisi").
   2. Plain code-point sorting throws accented initials to the front — «Άγιος
      Ευστράτιος», «Άνδρος», «Ίος», «Ύδρα» all landed before «Αγαθονήσι», because
      U+038x/U+03Ax sort below α (U+03B1).
   Intl.Collator with the active locale handles both, and sensitivity:'base' also
   folds ς with σ and ignores accents. Built lazily, and cached in a `var` rather
   than a `let`, so it can never be touched in its temporal dead zone if a caller
   fires before this point in the file. */
var _NAME_COLLATOR = null;
function nameCollator() {
  if (!_NAME_COLLATOR) {
    var loc = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
    try {
      _NAME_COLLATOR = new Intl.Collator(loc, { sensitivity: 'base', numeric: true });
    } catch (e) {
      _NAME_COLLATOR = { compare: function (x, y) { return String(x).localeCompare(String(y), loc); } };
    }
  }
  return _NAME_COLLATOR;
}
// Compare two already-localised display strings.
function cmpName(a, b) {
  return nameCollator().compare(a == null ? '' : String(a), b == null ? '' : String(b));
}

// Tiny helpers — escape for HTML attrs and innerHTML use
function escapeAttr(s) {
  return String(s || '').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;');
}
function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function setupMap() {
  const GREECE_BOUNDS = L.latLngBounds(L.latLng(33.8, 18.5), L.latLng(42.2, 30.2));
  /* Phones fit the whole country at zoom 6, which WAS also minZoom — so the map
     opened already pinned against the floor and would not zoom out at all. The
     0.85 viscosity then made panning feel stuck near the edges. Both are relaxed
     on small screens; desktop keeps the tighter framing it was tuned with. */
  const _small = window.matchMedia('(max-width: 840px)').matches;
  mapInstance = L.map('main-map', {
    zoomControl: !_small, scrollWheelZoom: !_small,   // desktop home is fixed: wheel = zoom; phones pinch, no +/- buttons
    minZoom: _small ? 5 : 6, maxZoom: 14, zoomSnap: 0.5,
    maxBounds: GREECE_BOUNDS, maxBoundsViscosity: _small ? 0.25 : 0.85 });
  // Default view hugs the Greek islands (Corfu→Kastellorizo, Crete→Thasos)
  // instead of the padded maxBounds — no half-screen of Italy/Turkey/sea.
  mapInstance.fitBounds(L.latLngBounds(L.latLng(34.6, 19.4), L.latLng(41.1, 28.4)),
    _small ? { padding: [18, 18] } : { paddingTopLeft: [0, 64], paddingBottomRight: [0, 24] });   // keep Thasos out from under the filter bar
  addThemeAwareTiles(mapInstance, { maxZoom: 14, hideLayerControl: true });   // desktop: Map/Satellite in the filter bar; phones: the 🗺|🛰 pill (setupMobileHome)
  L.control.scale({ imperial: false, position: 'bottomleft', maxWidth: 150 }).addTo(mapInstance);   // longer bar: the label fits inside the ticks

  // Google-embed wheel behavior: plain scroll scrolls the page (wheel zoom is
  // off above); Ctrl/Cmd + scroll zooms at the cursor. A brief hint teaches it.
  const mapEl = document.getElementById('main-map');
  let hintTimer = null;
  if (_small) mapEl.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      mapInstance.setZoomAround(mapInstance.mouseEventToLatLng(e), mapInstance.getZoom() + dir * 0.5);
    } else {
      let hint = document.getElementById('map-zoom-hint');
      if (!hint) {
        hint = document.createElement('div');
        hint.id = 'map-zoom-hint';
        hint.className = 'map-zoom-hint';
        const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
        hint.textContent = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el')
          ? `Κράτα ${mac ? '⌘' : 'Ctrl'} + scroll για zoom`
          : `Hold ${mac ? '⌘' : 'Ctrl'} + scroll to zoom`;
        mapEl.appendChild(hint);
      }
      hint.classList.add('show');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => hint.classList.remove('show'), 1100);
    }
  }, { passive: false });
  renderMapMarkers();
  // Every zoom level has its own layout; markers that keep their place are left alone.
  mapInstance.on('zoomend', renderMapMarkers);
  mapInstance.on('zoomstart', () => _mapTip());
  mapInstance.on('click', e => { if (e.originalEvent && _mapIsTouch(e.originalEvent)) _mapTouch(e.containerPoint); });
  // Names are measured in the site font: measure again once it has arrived.
  try {
    document.fonts.load('800 12px ' + getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim())
      .then(() => { _mapTextW = {}; renderMapMarkers(); }).catch(() => {});
  } catch (_) {}
  const searchInput = document.getElementById('islandSearch');
  if (searchInput) searchInput.addEventListener('input', filterIslands);
}

/* ============================================================
   HOME MAP: circles, names and dots (Dec 2026)
   Nothing covers anything. The best-known islands are circles with their score and
   name; every other island is a dot, and becomes a circle once zooming in makes room
   for it. (Before: up to 88 circles at every zoom. On a
   phone 45 of 75 had their score hidden and a tap on Santorini opened Anafi.)
   Who gets a circle first: HOME_MAP (markets/<market>/home.json), or the scores when
   the reader ranks the map. Islands that fail a filter are faint dots and take no room.
   ============================================================ */
const MAP_FAR_ZOOM = 6;              // zoomed out further than this, only the best-known islands are circles…
const MAP_TOP_RANKED = 30;           // …or the first 30 of a ranking
const SPOKE_ZOOM = 8;                // from here dotted lines join small islands to their gateway
let clusterSpokes = [];
let _mapLay = null;                  // what is drawn now, in world pixels: { z, R, C: circles, dots, off }
let _mapPicks = [];                  // this month's picks after 'Show on map': circles first, numbered, with a gold ring

/* Does an island survive the island-group dropdown? */
function _passesGroupFilter(key) {
  if (typeof currentGroupFilter === 'undefined' || currentGroupFilter === 'all') return true;
  const isl = (typeof ISLANDS_DATA !== 'undefined') ? ISLANDS_DATA[key] : null;
  if (!isl) return true;
  if (currentGroupFilter === '__airport_yes__') return !!isl.has_airport;
  if (currentGroupFilter === '__airport_no__') return !isl.has_airport;
  return isl.island_group === currentGroupFilter;
}
/* Does a single island key survive the active vibe filters? */
function satPasses(key) {
  const m = (typeof ISLANDS_DATA !== 'undefined') ? ISLANDS_DATA[key] : null;
  if (!m) return true;
  try { return islandPassesVibeFilters(Object.assign({ key: key }, m)); }
  catch (_) { return true; }
}

/* Islands in the order they get a circle, and how many of them may have one when far out. */
function _mapOrder(list) {
  const hm = (typeof HOME_MAP !== 'undefined' && HOME_MAP) || {}, pos = {};
  (hm.order || []).forEach((k, n) => { pos[k] = n; });
  const fame = i => (i.key in pos ? pos[i.key] : 999);
  const ranked = currentMapMode !== 'overall' || !hm.order;
  const sorted = list.slice().sort(ranked ? (a, b) => (getDisplayScore(b) - getDisplayScore(a)) || (fame(a) - fame(b))
                                          : (a, b) => (fame(a) - fame(b)) || (b.total - a.total));
  const picks = _mapPicks.map(k => sorted.find(i => i.key === k)).filter(Boolean);
  return {
    top: ranked ? MAP_TOP_RANKED : (hm.known || MAP_TOP_RANKED),
    list: [...picks, ...sorted.filter(i => !picks.includes(i))],
  };
}
function _mapLabel(key) {
  const l = ((typeof HOME_MAP !== 'undefined' && HOME_MAP.labels) || {})[key];
  return (_mapPicks.includes(key) ? _mapPicks.indexOf(key) + 1 + '. ' : '') + ((l && l[CURRENT_LANG]) || islandName(key));
}
let _mapTextC = null, _mapTextW = {};   // label widths in the site font; emptied when the web font arrives
function _mapLabelW(s) {
  if (!_mapTextC) _mapTextC = document.createElement('canvas').getContext('2d');
  if (!_mapTextW[s]) {
    _mapTextC.font = '800 11.5px ' + (getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim() || 'sans-serif');
    _mapTextW[s] = Math.ceil(_mapTextC.measureText(s).width) + 3;
  }
  return _mapTextW[s];
}

/* Places every island for the current zoom, in world pixels: panning moves the drawing, it does not redo it.
   One island at a time, the best known first. A circle needs clear water around it and its name must fit beside
   it, so nobody's name or circle is ever covered and a circle without a name is rare. */
function layoutHomeMap() {
  const z = mapInstance.getZoom(), R = z < 6 ? 13 : z < 7 ? 14 : 15, GAP = z < 6 ? 3 : 5, RIM = R + (z < 6 ? 4 : 5), H = 14, FAMOUS = 24;
  const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const toBox = (p, b) => Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.w), Math.max(b.y - p.y, 0, p.y - b.y - H));
  const at = i => { const p = mapInstance.project([i.lat, i.lng], z); return { x: p.x, y: p.y }; };
  const shown = ISLANDS.filter(i => _shownOnMap(i.key));
  const on = shown.filter(islandPassesVibeFilters);
  const off = shown.filter(i => !islandPassesVibeFilters(i)).map(i => { const p = at(i); return { i, kind: 'off', p, t: p }; });
  // A search, filter or region leaves few islands: all of them may be circles, however far out we are.
  const all = z >= MAP_FAR_ZOOM || on.length < ISLANDS.length;
  const { top, list } = _mapOrder(on), view = mapInstance.getPixelBounds();
  const todo = list.map((i, n) => ({ i, n, p: at(i) }));
  // Eight places for each name: right, left, under and over (these two slide to stay on the screen), then the corners.
  // Every place has its price (order of preference, cut off by the edge, dots covered). Who gets in whose way is
  // worked out here once, so that trying many arrangements below costs next to nothing.
  todo.forEach(o => {
    const w = _mapLabelW(_mapLabel(o.i.key)), { x, y } = o.p, r = R * .7;
    const seen = view.contains([x, y]), lo = view.min.x + 3, hi = view.max.x - 3;   // only names on the screen mind its edges
    const cx = seen ? Math.min(x - 6, Math.max(lo, x - w + 6, Math.min(x - w / 2, hi - w))) : x - w / 2;
    const around = todo.filter(q => q !== o && Math.abs(q.p.x - x) < w + 2 * R + 14 && Math.abs(q.p.y - y) < 3 * R + 14);
    o.near = [];
    around.forEach(q => { q.d = far(o.p, q.p); if (q.d < 2 * R + GAP) o.near[q.n] = true; });
    o.spots = [[x + R + 3, y - H / 2, 'r'], [x - R - 3 - w, y - H / 2, 'l'], [cx, y + R + 1], [cx, y - R - 1 - H],
      [x - w + r, y - R - H + 1], [x - r, y - R - H + 1], [x - w + r, y + R - 1], [x - r, y + R - 1]].map(([bx, by, side], s) => {
      const b = { x: bx, y: by, w, h: H, side, air: R + (s > 3 ? 4 : 2), hits: [], level: [], bars: [], blocks: [], cost: s + (seen ? Math.max(0, lo - bx, bx + w - hi) * 3 : 0) };
      around.forEach(q => {
        const d = toBox(q.p, b), k = q.d && q.d < RIM ? RIM / q.d : 1;   // a dot under this circle will sit on its rim
        if ((k > 1 ? toBox({ x: x + (q.p.x - x) * k, y: y + (q.p.y - y) * k }, b) : d) < 4) b.cost += 5;
        if (d >= R + 10) return;
        if (d < b.air) b.hits[q.n] = true;                                             // a circle there and the name does not fit
        if (Math.abs(q.p.y - by - H / 2) < 11) b.level[q.n] = true;                    // it would read as that circle's name: '3.8 Rhodes'
        if (d < R + 2 || b.level[q.n]) { b.bars[q.n] = true; if (q.n > o.n && !o.near[q.n]) b.blocks.push(q); }   // no circle can stand there
      });
      return b;
    });
  });
  const free = (q, C) => C.every(c => !c.near[q.n] && !(c.box && c.box.bars[q.n]));
  const place = (o, C, luck) => {
    if (!(all || o.n < top) || !free(o, C)) return null;
    let box = null, least = 1e9;
    o.spots.forEach(b => {
      const chance = luck();
      if (b.cost + chance >= least || C.some(c => b.hits[c.n] || (c.box && b.x < c.box.x + c.box.w + 3 && b.x + b.w + 3 > c.box.x && Math.abs(b.y - c.box.y) < H))) return;
      const price = b.cost + (C.some(c => b.level[c.n]) ? 15 : 0);
      const harm = b.blocks.reduce((s, q) => s + (free(q, C) ? (q.n < FAMOUS ? 40 - q.n : 12) : 0), 0) + chance;
      if (price + harm < least) { least = price + harm; box = b; b.price = price; }
    });
    return box || o.n < top || z >= 7.5 ? { i: o.i, n: o.n, kind: 'circle', p: o.p, t: o.p, near: o.near, box } : null;
  };
  // On a phone's opening view every pixel counts: arrange the best-known in many ways and keep the one that shows
  // most of them. The 'luck' is the same every time, so the map never changes by itself.
  let C = [], most = -1e9;
  for (let s = 0; s < (z < 6 ? 100 : 1); s++) {
    const a = []; let worth = 0, seed = s * 48271 + 1;
    const luck = () => s && (seed = seed * 16807 % 2147483647) / 2147483647 * 30;
    todo.slice(0, FAMOUS).forEach(o => {
      const c = place(o, a, luck);
      if (c) { a.push(c); worth += (o.n < 12 ? 100 : 60) - o.n - (c.box ? c.box.price : 35); }
    });
    if (worth > most) { most = worth; C = a; }
  }
  todo.slice(FAMOUS).forEach(o => { const c = place(o, C, () => 0); if (c) C.push(c); });
  const circled = new Set(C.map(c => c.i.key));
  const dots = todo.filter(o => !circled.has(o.i.key)).map(o => ({ i: o.i, n: o.n, kind: 'dot', p: { x: o.p.x, y: o.p.y }, t: o.p }));
  // A dot that would sit under a circle moves out to its rim, on its real side.
  dots.forEach(d => {
    const c = C.find(q => far(q.p, d.p) < RIM);
    if (c) { d.a = Math.atan2(d.p.y - c.p.y, d.p.x - c.p.x); (c.moons = c.moons || []).push(d); }
  });
  C.filter(c => c.moons).forEach(c => {
    const m = c.moons.sort((a, b) => a.a - b.a), sep = Math.min(11 / RIM, 2 * Math.PI / m.length);
    for (let r = 0; r < 40 && m.length > 1; r++) m.forEach((a, n) => {
      const b = m[(n + 1) % m.length], gap = b.a - a.a + (n === m.length - 1 ? 2 * Math.PI : 0);
      if (gap < sep) { a.a -= (sep - gap) / 2; b.a += (sep - gap) / 2; }
    });
    m.forEach(d => { d.p = { x: c.p.x + RIM * Math.cos(d.a), y: c.p.y + RIM * Math.sin(d.a) }; });
  });
  return { z, R, C, dots, off };
}

/* Is this island currently drawn on the home map (search box + island-group filter)?
   Spokes must follow it: searching "kastos" used to leave Lefkada's spokes behind. */
function _shownOnMap(key) {
  const isl = (typeof ISLANDS_DATA !== 'undefined') ? ISLANDS_DATA[key] : null;
  if (!isl) return false;
  const term = _foldName(((document.getElementById('islandSearch')?.value || document.getElementById('bp-hero-search')?.value) || ''));
  if (term && !_islandMatch(key, term)) return false;
  return _passesGroupFilter(key);
}

/* Dotted spokes gateway → members, drawn only once zoomed in,
   and only between islands that are both on the map right now. */
function drawClusterSpokes() {
  clusterSpokes.forEach(l => mapInstance.removeLayer(l));
  clusterSpokes = [];
  if (typeof ISLAND_CLUSTERS === 'undefined' || !mapInstance) return;
  if (mapInstance.getZoom() < SPOKE_ZOOM) return;
  const meta = ISLANDS_DATA || {};
  Object.values(ISLAND_CLUSTERS).forEach(c => {
    const g = meta[c.gateway];
    if (!g || !_shownOnMap(c.gateway) || !satPasses(c.gateway)) return;
    (c.members || []).forEach(k => {
      if (!meta[k] || !_shownOnMap(k) || !satPasses(k)) return;   // no spoke to a filtered-out dot
      clusterSpokes.push(L.polyline([[g.lat, g.lng], [meta[k].lat, meta[k].lng]], {
        color: scoreToColor(g.total), weight: 1.6, opacity: 0.45, interactive: false, pane: 'overlayPane',
      }).addTo(mapInstance));
    });
  });
}

function getDisplayScore(island) {
  const modeMap = { overall:'total', beach:'beach', hist:'hist', night:'night', access:'access', afford:'afford', car_need:'car_free' };
  return island[modeMap[currentMapMode] || 'total'];
}

function _mapIcon(o, R) {
  // Filtered out: a small faint dot keeps the archipelago's shape without competing with the matches.
  if (o.kind === 'off') return L.divIcon({ className: 'custom-marker mk-dot', html: '<i class="mk-dot-i"></i>', iconSize: [9, 9], iconAnchor: [4.5, 4.5] });
  const score = getDisplayScore(o.i), color = scoreToColor(score);
  if (o.kind === 'dot') {
    const dx = o.p.x - o.t.x, dy = o.p.y - o.t.y;   // moved out from under a circle
    return L.divIcon({ className: 'custom-marker mk-spot', html: `<i style="background:${color}"></i>`, iconSize: [14, 14], iconAnchor: [7 - dx, 7 - dy], tooltipAnchor: [dx, dy] });
  }
  const b = o.box, pos = b && (b.side === 'l' ? `right:${2 * R + 3}px` : `left:${(b.x - o.p.x + R).toFixed(1)}px`);
  const name = b ? `<span class="mk-name" style="${pos};top:${(b.y - o.p.y + R).toFixed(1)}px">${escapeHtml(_mapLabel(o.i.key))}</span>` : '';
  return L.divIcon({ className: 'custom-marker', html: `<b class="mk-c${R < 14 ? ' mk-c-s' : ''}${_mapPicks.includes(o.i.key) ? ' mk-pick' : ''}" style="background:${color}">${fmt(score)}</b>${name}`,
    iconSize: [2 * R, 2 * R], iconAnchor: [R, R] });
}

const MAP_MODE_LABEL = { beach: 'dim.beach', hist: 'dim.culture', night: 'dim.night', access: 'dim.access', afford: 'dim.afford', car_need: 'dim.car' };
function renderMapMarkers() {
  if (!mapInstance) return;
  drawClusterSpokes();
  const lay = _mapLay = layoutHomeMap(), drawn = new Set();
  _mapTip();
  _mapNone(!lay.C.length && !lay.dots.length);
  [...lay.C, ...lay.dots, ...lay.off].forEach(o => {
    const key = o.i.key, score = getDisplayScore(o.i), b = o.box;
    drawn.add(key);
    const m = mapMarkers[key] || (mapMarkers[key] = _makeMapMarker(o, lay.R));
    // Markers live on between zooms, so keyboard focus and the hover card survive; only what changed is redrawn.
    const sig = [o.kind, score, lay.R, o.n, _mapPicks.includes(key), b ? (b.x - o.p.x).toFixed(1) + ',' + (b.y - o.p.y).toFixed(1) : '', (o.p.x - o.t.x).toFixed(1), (o.p.y - o.t.y).toFixed(1)].join('|');
    if (m._sig === sig) return;
    const grown = m._kind === 'dot' && o.kind === 'circle';
    if (m._sig) m.setIcon(_mapIcon(o, lay.R));
    m._sig = sig; m._kind = o.kind;
    m.setOpacity(o.kind === 'off' ? DIM_OPACITY : 1);
    m.setZIndexOffset(o.kind === 'circle' ? 1000 : o.kind === 'dot' ? Math.max(0, 400 - 4 * o.n) : -500);   // of two dots that touch, the better-known on top
    const pin = m.getElement();
    if (!pin) return;
    // Screen readers used to hear only '4.0'. Say the island and which score it is.
    pin.setAttribute('aria-label', `${islandName(key)}: ${t(MAP_MODE_LABEL[currentMapMode] || 'tooltip.overall')} ${fmt(score)}`);
    pin.setAttribute('tabindex', o.kind === 'off' ? '-1' : '0');
    pin.classList.toggle('mk-grow', grown);
  });
  Object.keys(mapMarkers).forEach(k => { if (!drawn.has(k)) { mapInstance.removeLayer(mapMarkers[k]); delete mapMarkers[k]; } });
}

/* Nothing matches: say so on the map, instead of leaving a field of grey dots. */
function _mapNone(on) {
  let el = document.getElementById('map-none');
  if (!on) { if (el) el.remove(); return; }
  const gr = CURRENT_LANG === 'el', filt = _filterCount() > 0;
  if (!el) {
    el = document.createElement('div'); el.id = 'map-none'; el.setAttribute('role', 'status');
    L.DomEvent.disableClickPropagation(el);
    mapInstance.getContainer().appendChild(el);
  }
  el.innerHTML = `<span>${gr ? 'Κανένα νησί δεν ταιριάζει' : 'No island matches'}</span>`
    + (filt ? `<button type="button">${gr ? 'Καθάρισε τα φίλτρα' : 'Clear filters'}</button>` : '');
  const b = el.querySelector('button');
  if (b) b.addEventListener('click', clearVibeFilters);
}

function _makeMapMarker(o, R) {
  const island = o.i;
  const marker = L.marker([island.lat, island.lng], { icon: _mapIcon(o, R) }).addTo(mapInstance);
  marker.on('click', e => {
    const oe = e.originalEvent;
    if (oe && _mapIsTouch(oe)) _mapTouch(mapInstance.mouseEventToContainerPoint(oe));
    else navigateTo('island', island.key);
  });
  const pin = marker.getElement();
  if (pin) pin.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigateTo('island', island.key); } });
  if (!window.matchMedia('(hover: hover)').matches) return marker;   // the hover card is for mice; touch has _mapTouch
  const carWords = ['', t('car.none'), t('car.helpful'), t('car.useful'), t('car.recommended'), t('car.essential')];
  const carLabel = carWords[Math.round(island.car_need || 0)] || '—';
  marker.bindTooltip(`
    <div class="island-tooltip-inner">
      <div class="itt-media"><img class="itt-photo" alt="" decoding="async"></div>
      <div class="itt-name">${islandName(island.key)}</div>
      <div class="itt-meta">${regionName(island.key)} · ${fmtNum(island.area)} km²</div>
      <div class="itt-overall">${t('tooltip.overall')}: <strong style="color:${scoreToColor(island.total)}">${fmt(island.total)}</strong></div>
      <div class="itt-ratings">
        <div class="itt-rating-row"><span class="itt-rating-label">🏖️ ${t('dim.beach')}</span><span class="itt-rating-bar"><span class="itt-rating-fill itt-fill-beach" style="width:${(island.beach/5)*100}%"></span></span><span class="itt-rating-val">${fmt(island.beach)}</span></div>
        <div class="itt-rating-row"><span class="itt-rating-label">🏛️ ${t('dim.culture')}</span><span class="itt-rating-bar"><span class="itt-rating-fill itt-fill-hist" style="width:${(island.hist/5)*100}%"></span></span><span class="itt-rating-val">${fmt(island.hist)}</span></div>
        <div class="itt-rating-row"><span class="itt-rating-label">🍷 ${t('dim.night')}</span><span class="itt-rating-bar"><span class="itt-rating-fill itt-fill-night" style="width:${(island.night/5)*100}%"></span></span><span class="itt-rating-val">${fmt(island.night)}</span></div>
        <div class="itt-rating-row"><span class="itt-rating-label">🚢 ${t('dim.access')}</span><span class="itt-rating-bar"><span class="itt-rating-fill itt-fill-access" style="width:${(island.access/5)*100}%"></span></span><span class="itt-rating-val">${fmt(island.access)}</span></div>
        <div class="itt-rating-row"><span class="itt-rating-label">💸 ${t('dim.afford')}</span><span class="itt-rating-bar"><span class="itt-rating-fill itt-fill-afford" style="width:${(island.afford/5)*100}%"></span></span><span class="itt-rating-val">${fmt(island.afford)}</span></div>
      </div>
      <div class="itt-car">🚗 ${t('dim.carneed')} <strong>${carLabel}</strong></div>
      ${island.has_airport ? `<div class="itt-airport">✈ <strong>${t('tooltip.hasairport')}</strong></div>` : ''}
      ${island.days ? `<div class="itt-days">⏱ ${daysTxt(island.days)} ${t('tooltip.recommended')}</div>` : ''}
      <div class="itt-cta">${t('tooltip.click')}</div>
    </div>
  `, { sticky: false, opacity: 1, className: 'island-tooltip' });
  // Lazy island photo in the hover tooltip: only load after the pointer
  // settles (~80ms) so sweeping across markers costs nothing. Reuses the
  // already-loaded HERO_PHOTOS manifest + a small thumbnail; browser caches.
  marker.on('tooltipopen', function (e) {
    const hero = HERO_PHOTOS[island.key];
    if (!hero || !hero.url) return;
    const el = e.tooltip && e.tooltip.getElement && e.tooltip.getElement();
    if (!el) return;
    clearTimeout(marker._photoTimer);
    marker._photoTimer = setTimeout(() => {
      const inner = el.querySelector('.island-tooltip-inner');
      const img = el.querySelector('.itt-photo');
      if (!img || img.getAttribute('src')) return;
      img.onload = () => img.classList.add('loaded');
      img.onerror = () => { if (inner) inner.classList.remove('has-photo'); };
      if (inner) inner.classList.add('has-photo');
      img.src = thumbUrl(hero.url);
    }, 80);
  });
  marker.on('tooltipclose', function () { clearTimeout(marker._photoTimer); });
  return marker;
}

/* ---- touch: a finger covers several islands at once, so the nearest thing wins, not whatever lay under its centre.
   A named circle or its name opens the island. A dot (or a circle without a name) says which island it is first; the
   second tap opens it. Several dots close together: zoom in. */
function _mapIsTouch(e) {
  return e.pointerType ? e.pointerType === 'touch' : (e.detail > 0 && window.matchMedia('(pointer: coarse)').matches);
}
let _mapTipM = null;
function _mapTip(o) {
  if (_mapTipM) { mapInstance.removeLayer(_mapTipM); _mapTipM = null; }
  if (!o) return;
  const k = o.i.key, score = getDisplayScore(o.i), pt = mapInstance.latLngToContainerPoint([o.i.lat, o.i.lng]);
  const top = document.getElementById('mh-top'), clear = top ? top.getBoundingClientRect().bottom - mapInstance.getContainer().getBoundingClientRect().top : 0;
  const cls = (pt.x < 90 ? ' mk-tip-l' : pt.x > mapInstance.getSize().x - 90 ? ' mk-tip-r' : '') + (pt.y - 56 < clear ? ' mk-tip-b' : '');
  _mapTipM = L.marker([o.i.lat, o.i.lng], { zIndexOffset: 5000, icon: L.divIcon({ className: 'custom-marker mk-tip' + cls, iconSize: [0, 0], iconAnchor: [o.t.x - o.p.x, o.t.y - o.p.y],
    html: `<span>${escapeHtml(islandName(k))} <b style="background:${scoreToColor(score)}">${fmt(score)}</b> <i aria-hidden="true">›</i></span>` }) }).addTo(mapInstance);
  _mapTipM.on('click', () => navigateTo('island', k));
  const el = _mapTipM.getElement();
  if (el) el.setAttribute('aria-label', `${islandName(k)} ${fmt(score)}`);
}
function _mapTouch(pt) {
  const l = _mapLay;
  _mapTip();
  if (!l || l.z !== mapInstance.getZoom()) return;
  const o = mapInstance.getPixelBounds().min, x = pt.x + o.x, y = pt.y + o.y;
  const dist = p => Math.hypot(p.x - x, p.y - y);
  const onName = (c, m) => c.box && x > c.box.x - m && x < c.box.x + c.box.w + m && y > c.box.y - m && y < c.box.y + c.box.h + m;
  const near = (list, r) => list.map(d => ({ d, q: dist(d.p) })).filter(n => n.q <= r).sort((a, b) => a.q - b.q);
  const dots = near(l.dots, 22);
  const hit = l.C.find(c => dist(c.p) <= l.R + 3) || l.C.find(c => onName(c, 0))
    || (dots.length ? null : l.C.find(c => onName(c, 8)) || l.C.find(c => dist(c.p) <= l.R + 10));
  if (hit) { if (hit.box) navigateTo('island', hit.i.key); else _mapTip(hit); return; }
  if (dots.length > 1 && dots[1].q - dots[0].q < 9 && l.z < 10) {
    if (document.getElementById('mh-top') && typeof _mhFold === 'function') _mhFold(true);   // exploring: same as a first pan or pinch
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches, ll = mapInstance.containerPointToLatLng(pt), z = Math.min(l.z + 1.5, 10);
    if (still) mapInstance.setView(ll, z, { animate: false }); else mapInstance.flyTo(ll, z, { duration: 0.5 });
    return;
  }
  const one = dots[0] || near(l.off, 14)[0];
  if (one) _mapTip(one.d);
}

// ============================================================
//  VIBE FILTER PANEL
// ============================================================
let activeVibeFilters = new Set();

function toggleVibePanel() {
  const panel = document.getElementById('vibe-panel');
  const btn   = document.getElementById('vibe-filter-btn');
  if (!panel) return;
  const open = panel.style.display === 'none';
  panel.style.display = open ? '' : 'none';
  document.body.classList.toggle('mh-vp-open', open);
  btn && btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (!open && _vibeFitPending) _vibeFit();
  if (open) updateVibeMatchCount();
}

function closeVibePanel() {
  const panel = document.getElementById('vibe-panel');
  const btn   = document.getElementById('vibe-filter-btn');
  if (!panel || panel.style.display === 'none') return;
  panel.style.display = 'none';
  document.body.classList.remove('mh-vp-open');
  btn && btn.setAttribute('aria-expanded', 'false');
  if (_vibeFitPending) _vibeFit();
}

/* The filter panel used to stay open until you pressed the button again, so it
   sat over the map you were trying to look at — worst on a phone, where it
   covers most of the screen. Any interaction with the map now dismisses it;
   choosing tags inside the panel does not. */
/* The pill is absolutely positioned inside #main-map, so it scrolled away as
   soon as you moved down the map — exactly when you want to search or filter.
   Pin it under the header while any part of the map is still on screen. */
/* Sticky "see the map" button — mobile only.
   Shows only while #main-map is out of view, so it costs nothing once the user
   can see the map. Deliberately a scroll, not a mode toggle: a mode would need
   a way back out, and this site has no separate map view ('map' aliases to
   'home' in the router). */
function setupMapJump() {
  var btn = document.getElementById('bp-map-jump');
  var map = document.getElementById('main-map');
  if (!btn || !map) return;
  var mq = window.matchMedia('(max-width: 840px)');

  btn.addEventListener('click', function () {
    map.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  var io = null;
  function teardown() {
    if (io) { io.disconnect(); io = null; }
    btn.hidden = true;
    btn.classList.remove('on');
  }
  function setup() {
    if (!mq.matches) { teardown(); return; }
    if (io) return;
    btn.hidden = false;
    io = new IntersectionObserver(function (entries) {
      // Any meaningful sliver of map on screen is enough to retire the button.
      var showing = entries[0].intersectionRatio > 0.12;
      btn.classList.toggle('on', !showing);
    }, { threshold: [0, 0.12, 0.5] });
    io.observe(map);
  }
  setup();
  if (mq.addEventListener) mq.addEventListener('change', setup);
  else if (mq.addListener) mq.addListener(setup);

  // Only relevant on the home view.
  window.addEventListener('hashchange', function () {
    var onHome = !location.hash || location.hash === '#' || location.hash === '#map';
    if (onHome) setup(); else teardown();
  });
}

function setupPillPinning() {
  const bar = document.getElementById('home-controls');
  const map = document.getElementById('main-map');
  const header = document.querySelector('header');
  if (!bar || !map || !header) return;
  const gap = 10;
  function sync() {
    const m = map.getBoundingClientRect();
    const h = header.getBoundingClientRect().height || 64;
    // Pin once the map's own top has passed under the header, and unpin again
    // before the map's bottom leaves, so the pill never floats over the footer.
    const shouldPin = m.top < h + gap && m.bottom > h + 120;
    bar.classList.toggle('pinned', shouldPin);
    // The back-to-top button lives at top:62px inside the map. Once the pill
    // is pinned it occupies that band too and, being z-index 900 against the
    // button's 820, silently covered it. Flag the state so the button can move
    // clear rather than hide underneath.
    document.body.classList.toggle('pill-pinned', shouldPin);
    if (shouldPin) {
      bar.style.top = (h + gap) + 'px';
      const btn = document.querySelector('.map-top-btn');
      if (btn) btn.style.top = (h + gap + Math.round(bar.getBoundingClientRect().height) + 8) + 'px';
    } else {
      bar.style.top = '';
      const btn = document.querySelector('.map-top-btn');
      if (btn) btn.style.top = '';
    }
  }
  window.addEventListener('scroll', sync, { passive: true });
  window.addEventListener('resize', sync);
  sync();
}

function setupVibePanelDismiss() {
  document.addEventListener('click', (e) => {
    const panel = document.getElementById('vibe-panel');
    if (!panel || panel.style.display === 'none') return;
    if (e.target.closest('#vibe-panel') || e.target.closest('#vibe-filter-btn')) return;
    closeVibePanel();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeVibePanel(); });
  // Pan and zoom close it too. Deliberately NOT Leaflet's 'click': the panel is
  // rendered inside #main-map, so a map click also fires when you tap a filter
  // tag, which closed the panel on every selection. Ordinary DOM clicks on the
  // map already bubble to the document handler above, which excludes the panel.
  if (typeof mapInstance !== 'undefined' && mapInstance) {
    mapInstance.on('movestart zoomstart', closeVibePanel);
  }
}

function toggleVibeTag(filter) {
  _mapPicks = [];
  if (activeVibeFilters.has(filter)) {
    activeVibeFilters.delete(filter);
  } else {
    activeVibeFilters.add(filter);
  }
  // Update tag button states
  document.querySelectorAll('.vibe-tag').forEach(btn => {
    btn.classList.toggle('active', activeVibeFilters.has(btn.dataset.filter));
  });
  _syncFilterBadge();
  updateVibeMatchCount();
  renderMapMarkers();
  _vibeFitSoon();
}

/* Few matches, or a region: fly the map to them (animated); back out when filters clear or widen.
   On phones the filter sheet covers the map, so the flight waits for it to close. */
let _vibeZoomed = false, _vibeFitPending = false;
const VIBE_FIT_MAX = 15;
function _vibeFit() {
  _vibeFitPending = false;
  if (typeof mapInstance === 'undefined' || !mapInstance || typeof L === 'undefined') return;
  const hits = _filterCount() ? ISLANDS.filter(i => islandPassesVibeFilters(i) && _shownOnMap(i.key)) : [];
  const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const small = window.matchMedia('(max-width: 840px)').matches;
  if (hits.length && (hits.length < VIBE_FIT_MAX || _regionOn())) {
    mapInstance.flyToBounds(L.latLngBounds(hits.map(i => [i.lat, i.lng])), Object.assign({ maxZoom: 9, duration: 0.8, animate },
      small ? { paddingTopLeft: [30, 130], paddingBottomRight: [30, 80] } : { paddingTopLeft: [60, 110], paddingBottomRight: [60, 40] }));
    _vibeZoomed = true;
  } else if (_vibeZoomed) {
    mapInstance.flyToBounds(L.latLngBounds(L.latLng(34.6, 19.4), L.latLng(41.1, 28.4)), Object.assign({ duration: 0.8, animate },
      small ? { paddingTopLeft: [8, 104], paddingBottomRight: [8, 70] } : { paddingTopLeft: [0, 64], paddingBottomRight: [0, 24] }));
    _vibeZoomed = false;
  }
}
function _vibeFitSoon() {
  const p = document.getElementById('vibe-panel');
  if (p && p.style.display !== 'none') { _vibeFitPending = true; return; }
  _vibeFit();
}

function clearVibeFilters() {
  _mapPicks = [];
  activeVibeFilters.clear();
  document.querySelectorAll('.vibe-tag').forEach(btn => btn.classList.remove('active'));
  if (_regionOn()) { currentGroupFilter = 'all'; const gs = document.getElementById('group-select'); if (gs) gs.value = 'all'; }
  _syncFilterBadge();
  updateVibeMatchCount();
  renderMapMarkers();
  _vibeFitSoon();
}

function updateVibeMatchCount() {
  const el = document.getElementById('vibe-match-count');
  if (!el) return;
  if (!_filterCount()) { el.textContent = ''; return; }
  const n = ISLANDS.filter(i => islandPassesVibeFilters(i)).length;
  const total = ISLANDS.length;
  const gr = CURRENT_LANG === 'el';
  el.textContent = n ? `${n} / ${total} ${gr ? 'νησιά' : 'islands'}` : gr ? 'Κανένα νησί δεν ταιριάζει. Βγάλε ένα φίλτρο.' : 'No island matches. Remove a filter.';
}

/* "Good now" / "Ideal now", ranked relative to the season rather than against
   a fixed threshold.

   The old absolute test (tag >= 2) was uninformative for most of the year: in
   June and September all 79 tagged islands passed, so the filter did nothing,
   while in August only 3 passed and "ideal" returned an empty map. That is
   because the tags answer "is this the island's best month", not "is this
   worth doing now" — and almost nowhere is at its best in August.

   Ranking within the current window always returns a useful shortlist, in
   every month, without touching the underlying editorial tags.

   "Now" is a rolling ~30 days, not a calendar month: from the 21st onward most
   people are planning for the weeks ahead, so someone looking on 29 August is
   answered for early September too. That is also why nothing in the UI names
   a month — it would be wrong for a third of every month. */
var _nowRankCache = null;
function nowRanked() {
  const d = new Date();
  const mo = d.getMonth();
  const spansNext = d.getDate() >= 21;
  const stamp = mo + ':' + (spansNext ? 1 : 0);
  if (_nowRankCache && _nowRankCache.stamp === stamp) return _nowRankCache;

  const next = (mo + 1) % 12;
  const meta = (typeof ISLANDS_DATA !== 'undefined') ? ISLANDS_DATA : {};
  const scored = [];
  for (const k in WTV_TAGS) {
    const v = WTV_TAGS[k];
    if (!v || v.length < 12) continue;
    const season = spansNext ? Math.max(v[mo], v[next]) : v[mo];
    if (!season) continue;                       // 0 = genuinely not the season
    scored.push({ k: k, season: season, rating: (meta[k] && meta[k].total) || 0 });
  }
  // Season first, then island quality. The tags are only 0-3, so without the
  // second key a third of the map ties and the cut becomes arbitrary — this is
  // what made "good" and "ideal" return identical sets on the first attempt.
  scored.sort((a, b) => (b.season - a.season) || (b.rating - a.rating));

  const take = (frac, min) => new Set(
    scored.slice(0, Math.max(min, Math.round(scored.length * frac))).map(x => x.k));

  _nowRankCache = {
    stamp: stamp,
    good: take(0.45, 10),    // a browsable shortlist
    ideal: take(0.18, 5),    // the handful you would actually book
  };
  return _nowRankCache;
}

/* Filters in force: the vibe tags plus a region (island group) when one is picked. */
function _regionOn() { return typeof currentGroupFilter !== 'undefined' && currentGroupFilter !== 'all' && !String(currentGroupFilter).startsWith('__'); }
function _filterCount() { return activeVibeFilters.size + (_regionOn() ? 1 : 0); }
function _syncFilterBadge() {
  const n = _filterCount();
  const clearBtn = document.getElementById('vibe-clear-btn');
  if (clearBtn) clearBtn.style.display = n ? '' : 'none';
  const countBadge = document.getElementById('vibe-filter-count');
  if (countBadge) { countBadge.textContent = n || ''; countBadge.style.display = n ? '' : 'none'; }
  document.querySelectorAll('#vibe-panel .vibe-region').forEach(b => {
    const on = b.dataset.g === (_regionOn() ? currentGroupFilter : 'all');
    b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function setRegionFilter(g) {
  _mapPicks = [];
  const sel = document.getElementById('group-select');
  currentGroupFilter = g || 'all';
  if (sel) sel.value = currentGroupFilter;
  _syncFilterBadge(); updateVibeMatchCount(); renderMapMarkers(); _vibeFitSoon();
}
function islandPassesVibeFilters(island) {
  if (_regionOn() && island && island.key && !_passesGroupFilter(island.key)) return false;
  if (!activeVibeFilters.size) return true;
  const mo = new Date().getMonth(); // 0-indexed
  for (const f of activeVibeFilters) {
    switch (f) {
      case 'good_now': {
        if (!nowRanked().good.has(island.key)) return false;
        break;
      }
      case 'ideal_now': {
        if (!nowRanked().ideal.has(island.key)) return false;
        break;
      }
      case 'car_free':     if (!island.car_need || island.car_need > 1.5) return false; break;
      case 'car_optional': if (!island.car_need || island.car_need > 3.0) return false; break;
      case 'remote':     if (!island.access || island.access > 2.5)     return false; break;
      case 'budget':     if (!island.afford  || island.afford  < 4.0)   return false; break;
      case 'nightlife':  if (!island.night   || island.night   < 4.0)   return false; break;
      case 'tiny':       if (!island.pop     || island.pop     > 2000)   return false; break;
      case 'drama':      if (!island.drama)                              return false; break;
      case 'hiking':     if (!island.hiking)                             return false; break;
      case 'springs':    if (!island.springs)                            return false; break;
      case 'chora':      if (!island.chora)                              return false; break;
      case 'sailing':    if (!island.sailing)                            return false; break;
      case 'airport':    if (!island.has_airport)                        return false; break;
    }
  }
  return true;
}

function filterIslands() { renderMapMarkers(); }

/* Label of the currently selected rank-by option, emoji stripped. */
function rankModeLabel() {
  const sel = document.getElementById('vibe-select');
  if (!sel || !sel.selectedOptions || !sel.selectedOptions[0]) return '';
  return sel.selectedOptions[0].textContent.replace(/^[^A-Za-z\u0370-\u03FF]+/, '').trim();
}

function updateMapMode(mode) {
  currentMapMode = mode; _mapPicks = [];
  renderMapMarkers();
  const sel = document.getElementById('vibe-select');
  if (sel) sel.classList.toggle('active', mode !== 'overall');
  const lm = document.getElementById('legend-mode');
  if (lm) lm.textContent = rankModeLabel();
  // Brief confirmation toast on the map so the re-rank is unmissable
  const mapEl = document.getElementById('main-map');
  if (mapEl) {
    const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
    const t = document.createElement('div');
    t.className = 'map-mode-toast';
    t.textContent = (isEl ? 'Ταξινόμηση κατά: ' : 'Map re-ranked by: ') + rankModeLabel();
    mapEl.appendChild(t);
    setTimeout(() => t.remove(), 1700);
  }
}

function setupVibeChips() {
  const sel = document.getElementById('vibe-select');
  if (!sel) return;
  sel.addEventListener('change', () => updateMapMode(sel.value));
}

function setupVibeTags() {
  document.querySelectorAll('.vibe-tag').forEach(btn => {
    btn.addEventListener('click', () => toggleVibeTag(btn.dataset.filter));
  });
}

function setupGroupFilter() {
  const sel = document.getElementById('group-select');
  if (!sel) return;
  // Sort by the translated group label, not the English key.
  const groups = [...new Set(ISLANDS.map(i => i.island_group))]
    .sort((a, b) => cmpName(groupName(a), groupName(b)));
  groups.forEach(group => {
    const opt = document.createElement('option');
    opt.value = group;
    opt.textContent = groupName(group);
    sel.appendChild(opt);
  });
  // Divider + airport options
  const divider = document.createElement('option');
  divider.disabled = true;
  divider.textContent = '──────────';
  sel.appendChild(divider);
  const optAir = document.createElement('option');
  optAir.value = '__airport_yes__';
  optAir.textContent = t('filter.withairport');
  optAir.dataset.i18n = 'filter.withairport';
  sel.appendChild(optAir);
  const optNoAir = document.createElement('option');
  optNoAir.value = '__airport_no__';
  optNoAir.textContent = t('filter.withoutairport');
  optNoAir.dataset.i18n = 'filter.withoutairport';
  sel.appendChild(optNoAir);
  sel.addEventListener('change', () => { setRegionFilter(sel.value); });
  // Region chips at the top of the filter sheet (Nov 2026): the dropdown left the bar.
  const vp = document.getElementById('vibe-panel'), tags = document.getElementById('vibe-tags');
  if (vp && tags && !vp.querySelector('.vibe-regions')) {
    const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
    const wrap = document.createElement('div');
    wrap.className = 'vibe-regions-wrap';
    wrap.innerHTML = `<p class="vibe-sec">${isEl ? 'Περιοχή' : 'Region'}</p><div class="vibe-regions">`
      + `<button type="button" class="vibe-region active" data-g="all" aria-pressed="true">${isEl ? 'Όλες' : 'All'}</button>`
      + groups.map(g => `<button type="button" class="vibe-region" data-g="${escapeHtml(g)}" aria-pressed="false">${escapeHtml(groupName(g))}</button>`).join('')
      + `</div><p class="vibe-sec">${isEl ? 'Χαρακτήρας' : 'What the island is like'}</p>`;
    tags.parentNode.insertBefore(wrap, tags);
    wrap.addEventListener('click', e => {
      const b = e.target.closest('.vibe-region'); if (!b) return;
      e.stopPropagation();
      try { track('filter_region', { region: b.dataset.g }); } catch (_) {}
      setRegionFilter(b.dataset.g === (_regionOn() ? currentGroupFilter : '') ? 'all' : b.dataset.g);
    });
  }
}

/* ============================================================
   ISLAND DETAIL PAGE
   Fetches islands/{key}.json — falls back to generic summary
============================================================ */
let currentIslandKey = '';

async function renderIslandPage(key) {
  currentIslandKey = key;
  // The Blueprint box lives in the sidebar (index.html); on phones it is moved into the guide, which is
  // about to be rewritten — put it back first so it isn't destroyed (and drop last island's moved 'Good for').
  { const bx = document.querySelector('#island-guide .blueprint-box'), sb = document.querySelector('.detail-sidebar'); if (bx && sb) sb.prepend(bx); }
  document.querySelectorAll('.detail-sidebar .itin-suited').forEach(n => n.remove());
  // The static island page swaps its readable guide for this view only once
  // data-ready names this island (set below, after the full guide rendered).
  { const vd = document.getElementById('view-detail'); if (vd) vd.dataset.ready = ''; }
  setTimeout(updateShortlistButton, 50);
  const island = ISLANDS_DATA[key];
  if (!island) return;

  // Always tear down any stale mini map from a previous island.
  // The generic-fallback path below conditionally creates a Leaflet instance in
  // #island-mini-map, but the JSON-rich path doesn't — and it returns early
  // before the cleanup. Without this, navigating from a JSON-less island to a
  // JSON-rich one would leave the previous map visible at the top of the page.
  if (miniMapInstance) {
    try { miniMapInstance.remove(); } catch(e) {}
    miniMapInstance = null;
  }
  const miniMapElTop = document.getElementById('island-mini-map');
  if (miniMapElTop) {
    miniMapElTop.innerHTML = '';
    miniMapElTop.style.height = '';
    miniMapElTop.style.display = '';
  }

  document.getElementById('island-name').textContent = islandName(key);
  document.getElementById('island-meta-info').textContent = `${island.island_group} · ${fmtNum(island.area)} km² · Pop. ${fmtNum(island.pop)}`;

  const _isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const compareBtn = document.getElementById('detail-compare-btn');
  if (compareBtn) {
    compareBtn.dataset.islandKey = key;
    // Icon-only glass control on the hero: ⇄ normally, ✓ when already in Compare.
    const inCmp = compareSelection.includes(key) && compareChosen.has(key);
    compareBtn.textContent = inCmp ? '✓' : '⇄';
    compareBtn.title = inCmp ? (_isEl ? 'Στη σύγκριση' : 'In Compare') : (_isEl ? 'Σύγκριση' : 'Compare');
    compareBtn.classList.toggle('saved', inCmp);
  }

  // Blueprint score ring + qualitative verdict
  const _total = (typeof island.total === 'number') ? island.total : null;
  const _ringFill = document.getElementById('blueprint-ring-fill');
  const _ringNum = document.getElementById('blueprint-ring-num');
  const _verdict = document.getElementById('blueprint-verdict');
  const _verdictSub = document.getElementById('blueprint-verdict-sub');
  if (_ringNum) _ringNum.textContent = _total != null ? _total.toFixed(1) : '–';
  if (_ringFill && _total != null) {
    const _C = 2 * Math.PI * 30; // ring circumference (r=30) ≈ 188.5
    _ringFill.style.strokeDashoffset = String(_C * (1 - _total / 5));
    _ringFill.style.stroke = scoreToColor(_total);
  }
  if (_verdict) _verdict.textContent = _total != null ? scoreVerdict(_total) : '';
  if (_verdictSub) _verdictSub.textContent = _isEl ? 'Συνολική βαθμολογία · στα 5' : 'Overall score · out of 5';

  SCORE_DIMS.forEach(dim => {
    // car_need has a special rendering (pill), handled below — skip the stars loop
    if (dim === 'car_need') return;
    const bar = document.getElementById(`star-${dim}`);
    const val = document.getElementById(`val-${dim}`);
    if (bar) { bar.style.width = `${(island[dim] / 5) * 100}%`; bar.style.background = SCORE_COLORS[dim]; }
    if (val) val.textContent = fmt(island[dim]);
  });
  // Car-need pill in sidebar
  const carVal = document.getElementById('val-car');
  if (carVal) {
    carVal.innerHTML = carNeedHtml(island.car_need);
    const carItem = document.getElementById('rating-item-car');
    if (carItem) carItem.title = t('dim.car.hint');
  }
  document.getElementById('stat-area').textContent = `${fmtNum(island.area)} km²`;
  document.getElementById('stat-pop').textContent = fmtNum(island.pop);
  document.getElementById('stat-group').textContent = regionName(key);
  const statDays = document.getElementById('stat-days');
  if (statDays) statDays.textContent = island.days ? daysTxt(island.days) : '—';

  // Trip-cost deep link: prefill the calculator with this island + suggested days
  const costBtn = document.getElementById('detail-cost-btn');
  if (costBtn) {
    const d = Math.max(1, Math.round(island.days || 3));
    // %3A not ':' — a literal colon makes Cloudflare 301 to the encoded form,
    // which showed up as 200+ 'Page with redirect' URLs in Search Console.
    costBtn.href = `${CURRENT_LANG === 'el' ? '/el' : ''}/trip-cost/?i=${key}%3A${d}`;
    costBtn.textContent = d === 1 ? t('detail.tripcost.one') : t('detail.tripcost').replace('{d}', d);
    setCostPillHint(costBtn, key);
  }
  
  // Ferry tickets: the island's own page on Ferryhopper; no button where they have none
  const ferryBtn = document.getElementById('detail-ferry-btn');
  if (ferryBtn) {
    const url = ferryhopperUrl(key);
    if (url) ferryBtn.href = url;
    ferryBtn.style.display = url ? '' : 'none';
  }

  // Rent-a-car affiliate (DiscoverCars). Hidden on car-free / fully walkable islands
  // (car_need 1.0 — Hydra and the small islands where renting makes no sense).
  const carBtn = document.getElementById('detail-car-btn');
  if (carBtn) {
    if ((island.car_need || 0) > 1) {
      carBtn.href = 'https://www.discovercars.com/?a_aid=antaran2';
      carBtn.style.display = '';
    } else {
      carBtn.style.display = 'none';
    }
  }

  const guide = document.getElementById('island-guide');
  if (!guide) return;

  // Show loading state
  guide.innerHTML = `<div class="island-guide-box" style="text-align:center;padding:40px;color:var(--ink-3)">${t('fallback.loading').replace('{NAME}', islandName(key))}</div>`;

  // Try to fetch the island's JSON page data
  try {
    const res = await fetch(`/islands/${key}.json`);
    // Someone clicked another island while this was in flight: the later
    // request owns the page now. Bail before touching the DOM, or a slow Naxos
    // response would land under a Paros heading.
    if (currentIslandKey !== key) return;
    if (res.ok) {
      const data = await res.json();
      if (currentIslandKey !== key) return;
      // Display "Last updated" from the HTTP Last-Modified response header —
      // GitHub Pages sets this from the underlying git commit time, so it
      // reflects when this island's JSON was actually edited.
      try {
        const lm = res.headers.get('Last-Modified');
        if (lm) {
          const lmDate = new Date(lm);
          if (!isNaN(lmDate.getTime())) {
            const lang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
            const label = lang === 'el' ? 'Τελευταία ενημέρωση' : 'Last updated';
            const monthsEl = ['Ιανουαρίου','Φεβρουαρίου','Μαρτίου','Απριλίου','Μαΐου','Ιουνίου',
                              'Ιουλίου','Αυγούστου','Σεπτεμβρίου','Οκτωβρίου','Νοεμβρίου','Δεκεμβρίου'];
            const fmtDate = lang === 'el'
              ? `${lmDate.getDate()} ${monthsEl[lmDate.getMonth()]} ${lmDate.getFullYear()}`
              : lmDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
            const isoDate = lmDate.toISOString().split('T')[0];
            // Insert as a sibling of the meta pill if not already present
            const metaPill = document.getElementById('island-meta-info');
            if (metaPill && !document.getElementById('island-lastupdated')) {
              const stamp = document.createElement('div');
              stamp.id = 'island-lastupdated';
              stamp.className = 'island-lastupdated';
              stamp.innerHTML = `<time datetime="${isoDate}">${label}: <strong>${fmtDate}</strong></time>`;
              metaPill.parentNode.insertBefore(stamp, metaPill.nextSibling);
            }
          }
        }
      } catch(e) { /* non-fatal */ }

      // "Why this score" — turns the ring from an opinion into a decision.
      // Source of truth is why_score.json, folded into the island JSON at build
      // time by tools/review/02_render.py, so this costs no extra request.
      const _whyBox = document.getElementById('blueprint-why');
      if (_whyBox) {
        const _wl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
        const _wtxt = (data.why_score && data.why_score[_wl]) || '';
        _whyBox.textContent = _wtxt;
        _whyBox.hidden = !_wtxt;
      }
      // Provenance. Only islands that carry provenance.visited say anything —
      // absence must never read as "not visited".
      const _prov = document.getElementById('island-visited');
      if (_prov) _prov.remove();
      const _vis = data.provenance && data.provenance.visited;
      if (_vis) {
        const _vl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
        const _stampEl = document.getElementById('island-lastupdated')
                      || document.getElementById('island-meta-info');
        if (_stampEl) {
          const _b = document.createElement('div');
          _b.id = 'island-visited';
          _b.className = 'island-visited';
          _b.innerHTML = '<span class="iv-dot" aria-hidden="true"></span>' + visitedLabel(_vis, _vl);
          _stampEl.parentNode.insertBefore(_b, _stampEl.nextSibling);
        }
      }
      guide.innerHTML = buildIslandPage(data, key);
      try { _compactIslandMobile(guide, key); } catch (e) { console.warn('compact', e); }
      loadHeroPhotos().then(ph => guide.querySelectorAll('.similar-card').forEach(c => {
        const box = c.querySelector('.similar-card-img'), p = ph && ph[c.dataset.k];
        if (box && !box.querySelector('img') && p && p.url) box.insertAdjacentHTML('afterbegin', `<img src="${thumbUrl(p.url)}" alt="" loading="lazy">`);
      })).catch(() => {});
      relocateHeroToSlot(key);
      try { islandOverview(key, data); } catch (e) { console.warn('overview', e); }
      { const vd = document.getElementById('view-detail'); if (vd) vd.dataset.ready = key; }
      // Build after layout settles: the bar measures section heights to decide
      // which ones are real, and a 0-height section would be skipped.
      secnavRetryReset();
      requestAnimationFrame(() => setTimeout(buildSectionNav, 60));
      setTimeout(() => initItineraryMap(data.itinerary.days, data.beaches || []), 80);
      if (data.beaches) setTimeout(() => loadBeachPhotos(data.beaches), 150);
      return;
    }
  } catch(e) {
    // JSON not found — fall through to generic
  }

  // Generic fallback for islands without a JSON file yet
  const miniMapEl = document.getElementById('island-mini-map');
  if (miniMapEl) {
    if (miniMapInstance) { miniMapInstance.remove(); miniMapInstance = null; }
    miniMapEl.style.height = '220px';
    setTimeout(() => {
      miniMapInstance = L.map(miniMapEl, { zoomControl: false, attributionControl: true }).setView([island.lat, island.lng], 9);
      addThemeAwareTiles(miniMapInstance);
      L.marker([island.lat, island.lng]).addTo(miniMapInstance).bindPopup(islandName(island.key)).openPopup();
    }, 50);
  }

  guide.innerHTML = `
    <div class="island-guide-box">
      <h3>${t('fallback.summary')}</h3>
      <p>${islandName(key)} ${t('fallback.scores').replace('{SCORE}', fmt(island.total))}
      ${island.beach >= 4.5 ? t('fallback.beach') : ''}
      ${island.hist >= 4.5 ? t('fallback.hist') : ''}
      ${island.night >= 4.5 ? t('fallback.night') : ''}
      ${island.afford >= 4.2 ? t('fallback.afford_high') : ''}
      ${island.afford <= 1.5 ? t('fallback.afford_low') : ''}
      ${island.access >= 4.5 ? t('fallback.access_high') : ''}
      ${island.access <= 2.0 ? t('fallback.access_low') : ''}
      </p>
      <p style="margin-top:12px;font-size:13px;color:var(--ink-3)">${t('fallback.coming_soon')}</p>
      <p style="margin-top:10px"><a href="#" onclick="window._addCmpNav('${key}')">${t('fallback.compare_link')}</a></p>
    </div>`;
  relocateHeroToSlot(key);
  requestAnimationFrame(() => setTimeout(buildSectionNav, 60));
}

/* Dual score, rendered as two chips rather than a sentence — the solo score
   stays honest and visible, the route score explains what the island really is.
   Clicking scrolls to the full cluster block. */
function clusterNoteHtml(key) {
  const ck = CLUSTER_OF[key];
  if (!ck) return '';
  const c = ISLAND_CLUSTERS[ck];
  const solo = (ISLANDS_DATA[key] || {}).total;
  if (!solo) return '';
  const el = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const cname = el ? (c.name_el || c.name) : c.name;
  return `<button type="button" class="isl-dual" onclick="document.getElementById('cluster-block')?.scrollIntoView({behavior:'smooth',block:'center'})"
      title="${el ? 'Δες τη διαδρομή' : 'See the route'}">
      <span class="isl-dual-chip">
        <b style="color:${scoreToColor(solo)}">${solo.toFixed(1)}</b>
        <i>${el ? 'μόνο του' : 'on its own'}</i>
      </span>
      <span class="isl-dual-arrow">→</span>
      <span class="isl-dual-chip up">
        <b style="color:${scoreToColor(c.score)}">${c.score.toFixed(1)}</b>
        <i>${el ? 'με ' + cname : 'with the ' + cname.replace(/^the /, '')}</i>
      </span>
    </button>`;
}

/* "Part of <cluster>" — the base island plus every sibling, linked and scored,
   each with a line on what it adds. This is what turns three thin pages into
   one route. */
function clusterBlockHtml(key) {
  const ck = CLUSTER_OF[key];
  if (!ck) return '';
  const c = ISLAND_CLUSTERS[ck];
  const el = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const L = p => (el ? '/el' : '') + '/island/' + p + '/';
  const nm = k => islandName(k);
  const cname = el ? (c.name_el || c.name) : c.name;
  const why = (el ? c.why_el : c.why) || '';
  const gw = c.gateway, gwMeta = ISLANDS_DATA[gw] || {};
  const roleOf = k => (c.roles && c.roles[k]) ? (el ? c.roles[k].el : c.roles[k].en) : '';

  const rows = c.members.map(k => {
    const me = k === key, meta = ISLANDS_DATA[k] || {};
    const inner = `
      <span class="cb-score" style="background:${scoreToColor(meta.total || 0)}">${(meta.total || 0).toFixed(1)}</span>
      <span class="cb-text"><b>${nm(k)}${me ? ` <em>${el ? '— εδώ είσαι' : "— you're here"}</em>` : ''}</b>
      <span>${roleOf(k)}</span></span>`;
    return me ? `<div class="cb-row me">${inner}</div>`
              : `<a class="cb-row" href="${L(k)}">${inner}</a>`;
  }).join('');

  const tripKeys = c.members.map(k => k + '%3A' + Math.max(1, Math.round((c.days || 3) / c.members.length))).join(',');
  return `<section class="cluster-block" id="cluster-block">
      <h2 class="cb-title">${el ? 'Μέρος ' + (c.name_el_gen || cname) : 'Part of ' + cname}</h2>
      <p class="cb-why">${why}</p>
      <a class="cb-base" href="${L(gw)}">
        <span class="cb-base-lbl">${el ? 'Βάση' : 'Base'}</span>
        <span class="cb-score" style="background:${scoreToColor(gwMeta.total || 0)}">${(gwMeta.total || 0).toFixed(1)}</span>
        <b>${nm(gw)}</b>
        <span class="cb-days">${daysTxt(c.days)}</span>
      </a>
      <div class="cb-rows">${rows}</div>
      <a class="cb-cta" href="${(el ? '/el' : '')}/trip-cost/?i=${tripKeys}">${el ? '💶 Υπολόγισε αυτή τη διαδρομή' : '💶 Budget this route'}</a>
    </section>`;
}

/* Moves the immersive hero out of #island-guide into the full-width
   #island-hero-slot so it spans both grid columns (photo on top, itinerary +
   Blueprint panel below). If no photo hero was rendered (generic fallback or a
   photo-less island), injects a simple teal banner so the layout stays intact. */
function relocateHeroToSlot(key) {
  const guide = document.getElementById('island-guide');
  const slot = document.getElementById('island-hero-slot');
  if (!slot) return;
  const hero = guide && guide.querySelector('.isl-hero, .itin-hero');
  slot.innerHTML = '';
  if (hero) {
    slot.appendChild(hero);
  } else if (key) {
    const meta = (typeof ISLANDS_DATA !== 'undefined' && ISLANDS_DATA[key]) || {};
    const tag = meta.subtitle ? `<p class="isl-hero-tag">${meta.subtitle}</p>` : '';
    slot.innerHTML = `<div class="itin-hero"><h2 class="itin-title">${islandName(key)}</h2>${tag}</div>`;
  }
}

/* ============================================================
   ISLAND OVERVIEW (Dec 2026)
   One block under the hero: four facts, who it suits, up to three photos.
   Launched 22 Dec 2026. ?look=old shows the previous layout for the browser tab;
   to roll back for everyone: ISLAND_OVERVIEW_ON = false, and OV_HEAD in tools/prerender.py.
============================================================ */
const ISLAND_OVERVIEW_ON = true;
function overviewOn() {
  try {
    const q = new URLSearchParams(location.search).get('look');
    if (q === 'new' || q === 'old') sessionStorage.setItem('ov-look', q);
    const v = q || sessionStorage.getItem('ov-look');
    if (v === 'new') return true;
    if (v === 'old') return false;
  } catch (_) {}
  return ISLAND_OVERVIEW_ON;
}
// English text decides the icon in both languages (the lists run in parallel).
const OV_ICONS = [
  ['👨‍👩‍👧', /famil|child|kids?\b/i], ['🤿', /\bdiv(e|ers|ing)|snorkel/i], ['🏄', /surf|kite/i], ['🧗', /climbers|rock.climb/i],
  ['🥾', /walk|hik|trail|climb|ridge/i], ['⛵', /sail|yacht/i], ['🎶', /nightlife|party|parties|\bbars?\b|clubb/i], ['💞', /couple|honeymoon|romant/i],
  ['♨️', /thermal|hot spring|\bspas?\b/i], ['🏛', /histor|ancient|antiquit|marble|archaeo|castle|medieval|temple|museum|byzantin|myth|ruin/i],
  ['🍷', /\bfood|\beat|wine|tavern|cheese|\bcook/i], ['🏖', /beach|swim|\bsand/i], ['⛪', /pilgrim|church|monaster/i],
  ['🏘', /village|chora|\btown|harbour|mansion|tradition/i], ['🌲', /forest|nature|\bbird|\bpine|turtle|\bseal|landscape|\bcave/i],
  ['🚶', /car-free|without a car|without wheels|on foot/i], ['🚗', /\bdriv/i], ['💶', /budget|cheap|afford/i],
  ['🌿', /quiet|slow|nothing|peace|empt|silen|crowd|remote|alone|solitude|entertained|off-season|disappear/i],
  ['⛴', /day.trip|short|weekend|first|hopp|ferry|flight|athens/i],
];
function ovIcon(lead, full, used) {
  for (const tx of [lead, full]) for (const [ic, re] of OV_ICONS) if (!used.has(ic) && re.test(tx)) { used.add(ic); return ic; }
  return '✨';
}
function ovSplit(x) {
  const m = String(x || '').match(/^(.*?)(?: — |: |; )(.+)$/s);
  if (!m) return [String(x || ''), ''];
  return [m[1], m[2].charAt(0).toUpperCase() + m[2].slice(1).replace(/([^.!?…])$/, '$1.')];
}
/* Three photos that show different sides of the island: its best beach first,
   then a village / castle / nature stop. Each opens in the lightbox with its credit. */
function ovPhotos(data) {
  const out = [], seen = new Set([String(data.hero_photo || '').split('/').pop()]), kinds = new Set(), nm = new Set();
  const isEl = CURRENT_LANG === 'el';
  const add = (o, kind, sub) => {
    const id = String(o.photo || '').split('/').pop(), name = pickLang(o, 'name');
    if (!o.photo || seen.has(id) || nm.has(name)) return false;
    seen.add(id); nm.add(name); kinds.add(kind); out.push({ o, name, sub }); return true;
  };
  const beaches = (data.beaches || []).filter(b => b.photo);
  const stops = ((data.itinerary || {}).days || []).flatMap(d => d.stops || []).filter(x => x.photo && !/departure|arrival/i.test(x.type || '') && !/departure|arrival|dinner|lunch|breakfast|ferry/i.test(x.name || ''));
  const beachSub = b => [pickLang(b, 'type'), /^[~\d.,–\- ]+k?m$/.test(b.length || '') ? b.length : ''].filter(x => x && String(x).length < 28).join(' · ');
  // of two villages, show the one the guide itself talks about
  const talk = [data.intro, data.subtitle, ...((data.suited_for || {}).good || [])].join(' ').toLowerCase();
  const said = x => { const w = String(x.name || '').replace(/^(the|old|agios|agia|panagia|cape|mount)\s+/i, '').split(/[\s,(]+/)[0].toLowerCase(); return w.length > 3 && talk.includes(w) ? 1 : 0; };
  stops.sort((a, b) => said(b) - said(a));
  if (beaches[0]) add(beaches[0], 'beach', beachSub(beaches[0]));
  for (const k of ['village', 'castle', 'monastery', 'ruin', 'nature', 'museum', 'city', 'harbour', 'church', 'viewpoint', 'spa', 'waterfall', 'winery', 'distillery', 'sight']) {
    if (out.length >= 3) break;
    const x = stops.find(q => q.type === k); if (x) add(x, k, '');
  }
  for (const x of stops) { if (out.length >= 3) break; add(x, x.type, ''); }
  for (const b of beaches.slice(1)) { if (out.length >= 3) break; add(b, 'beach', beachSub(b)); }
  return out;
}
/* Months to avoid, split into summer (crowds, heat) and off-season (island shut).
   no: 12 booleans. Mirrored by _wtv_lines() in tools/prerender.py. */
const WTV_FULL = {
  en: ['January','February','March','April','May','June','July','August','September','October','November','December'],
  el: ['Ιανουάριος','Φεβρουάριος','Μάρτιος','Απρίλιος','Μάιος','Ιούνιος','Ιούλιος','Αύγουστος','Σεπτέμβριος','Οκτώβριος','Νοέμβριος','Δεκέμβριος']
};
function wtvAvoid(no, lang, short) {
  const el = lang === 'el', ab = t('months.short').split(','), full = WTV_FULL[el ? 'el' : 'en'];
  const summer = [5, 6, 7, 8].filter(i => no[i]).map(i => (short && el ? full[i].replace(/ς$/, '') : full[i])).join(', ');
  const off = [9, 10, 11, 0, 1, 2, 3, 4].filter(i => no[i]), nm = short ? ab : full;   // Oct → May, so winter is one run
  const winter = !off.length ? '' : off.length === 1 ? nm[off[0]] : nm[off[0]] + '–' + nm[off[off.length - 1]];
  return { summer, winter };
}
function wtvLines(w, lang) {
  const el = lang === 'el', tag = w.months.map(m => (m.tag || 'ok').toLowerCase());
  const has = tag.includes('perfect') ? 'perfect' : 'great', full = WTV_FULL[el ? 'el' : 'en'];
  const best = tag.map((x, i) => (x === has ? full[i] : '')).filter(Boolean).join(', ');
  const no = wtvAvoid(tag.map(x => x === 'avoid'), lang), why = k => (el ? w[k + '_el'] : w[k]) || '';
  const row = (cls, lbl, html) => `<div class="${cls}"><b>${lbl}</b><span>${html}</span></div>`;
  const shut = el ? 'Πολλά είναι κλειστά και τα πλοία λιγότερα.' : 'Much is shut and boats are fewer.';
  const bad = [no.summer && `<strong>${no.summer}.</strong> ${why('avoid')}`, no.winter && `<strong>${no.winter}.</strong> ${shut}`].filter(Boolean).join(' ');
  if (!why('best')) return '';
  return `<div class="wtv-lines">${row('', el ? 'Ιδανικά' : 'Best', `<strong>${best}.</strong> ${why('best')}`)}${bad ? row('av', el ? 'Απόφυγε' : 'Avoid', bad) : ''}</div>`;
}
function ovMonths(key) {
  const g = WTV_TAGS[key] || [], mo = t('months.short').split(','), mx = Math.max(0, ...g);
  if (mx < 2) return null;
  const best = g.map((v, i) => (v === mx ? i : -1)).filter(i => i >= 0), runs = [];
  best.forEach(i => { const r = runs[runs.length - 1]; if (r && r[1] === i - 1) r[1] = i; else runs.push([i, i]); });
  const txt = runs.map(([a, b]) => (b - a >= 2 ? mo[a] + '–' + mo[b] : b > a ? mo[a] + ', ' + mo[b] : mo[a])).join(', ');
  // Summer months to avoid come first; an off-season range only when there is none.
  const avoid = wtvAvoid(g.map(v => v === 0), CURRENT_LANG, true);
  return { txt, avoid: avoid.summer || avoid.winter };
}
function islandOverview(key, data) {
  document.querySelectorAll('.iov').forEach(e => e.remove());
  const on = overviewOn(), view = document.getElementById('view-detail');
  document.documentElement.classList.toggle('ov-new', on);
  if (!on || !view) return;
  const isEl = CURRENT_LANG === 'el', L = (en, el) => (isEl ? el : en);
  const esc = x => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const D = ISLANDS_DATA[key] || {}, sf = data.suited_for || {}, gt = data.getting_there || {};

  // --- facts
  const pills = ((isEl && gt.pills_el && gt.pills_el.length) ? gt.pills_el : gt.pills) || [];
  const strip = x => String(x).replace(/^[^\p{L}\p{N}€]+/u, '').trim();
  const way = pills.find(p => !/^✈/.test(p) && !/^€/.test(p)), price = pills.find(p => /^€/.test(p));
  const carW = ['', t('car.none'), t('car.helpful'), t('car.useful'), t('car.recommended'), t('car.essential')];
  const cn = Math.round(D.car_need || 0), m = ovMonths(key), d = D.days || 0;
  const fact = (to, label, big, small) => `<button type="button" class="iov-f" data-to="${to}"><em>${label}</em><b>${big}</b>${small || ''}</button>`;
  const facts = [
    m ? fact('.wtv-section', '☀️ ' + L('Best months', 'Καλύτεροι μήνες'), m.txt, `<small>${m.avoid ? L('avoid ', 'όχι ') + m.avoid + ' · ' : ''}${L('see why', 'δες γιατί')}</small>`) : '',
    way ? fact('.itin-getting-there', (/^🚗/.test(way) ? '🚗 ' : '⛴ ') + L('Getting there', 'Πώς πας'), esc(strip(way)),
      `<small>${[price ? esc(price) : '', D.has_airport ? L('or fly', 'ή με αεροπλάνο') : ''].filter(Boolean).join(', ') || L('see how', 'δες πώς')}</small>`) : '',
    d ? fact('.itin-route-head, .itin-days', '🗓 ' + L('Stay', 'Διαμονή'), d + ' ' + (d === 1 ? L('day', 'μέρα') : t('common.days')), `<small>${L('see the plan', 'δες το πρόγραμμα')}</small>`) : '',
    cn ? fact('', '🚗 ' + L('Need a car?', 'Αυτοκίνητο;'), carW[cn], `<small>${cn <= 2 ? L('easy on foot or by bus', 'με τα πόδια ή λεωφορείο') : L('rent one', 'νοίκιασε')}</small>`) : '',
  ].join('');

  // --- good for / maybe skip
  const goodL = (isEl ? sf.good_el : sf.good) || [], goodEn = sf.good || [], used = new Set();
  const good = goodL.map((x, i) => {
    const [a, b] = ovSplit(x), [ea] = ovSplit(goodEn[i] || x);
    return `<li><span aria-hidden="true">${ovIcon(ea, goodEn[i] || x, used)}</span><p><b>${esc(a)}</b>${esc(b)}</p></li>`;
  }).join('');
  const skipL = ((isEl ? sf.skip_el : sf.skip) || []).map(x => ovSplit(String(x).replace(/^(If|Αν)\s+/, '')));
  const why = skipL.filter(x => x[1]);
  const skip = skipL.length ? `<div class="iov-skip"><b>${L('Maybe skip it if', 'Σκέψου αλλιώς αν')}</b> ${skipL.map(x => esc(x[0])).join(L(', or if ', ', ή αν '))}.${why.length
    ? ` <details><summary>${L('Why?', 'Γιατί;')}</summary>${why.map(x => `<p>${esc(x[1])}</p>`).join('')}</details>` : ''}</div>` : '';

  // --- photos
  const ph = ovPhotos(data);
  const pics = ph.length ? `<div class="iov-pics n${ph.length}">` + ph.map(x => `<figure>${buildLightboxImg(thumbUrl(x.o.photo).replace('w_500,h_300', 'w_800,h_520').replace(/\/500px-/, '/960px-'), x.name, x.o.photo_credit, 'iov-img', 'onerror="this.parentElement.remove()"')}`
    + `<figcaption>${esc(x.name.replace(/\s*\([^)]*\)\s*$/, ''))}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</figcaption></figure>`).join('') + '</div>' : '';

  const box = document.createElement('section');
  box.className = 'iov'; box.setAttribute('aria-label', L('Overview', 'Επισκόπηση'));
  box.innerHTML = `<div class="iov-facts">${facts}</div><div class="iov-mid${pics ? '' : ' solo'}"><div class="iov-good"><h2>${L('Good for', 'Ιδανικό για')}</h2><ul>${good}</ul>${skip}</div>${pics}</div>`;
  view.querySelector('.detail-hero-wrap').insertAdjacentElement('afterend', box);
  view.querySelectorAll('.itin-suited').forEach(e => { e.hidden = true; });
  box.querySelectorAll('.iov-f').forEach(b => b.addEventListener('click', () => {
    if (!b.dataset.to) { const c = document.getElementById(cn > 2 ? 'detail-car-btn' : 'rating-item-car'); if (cn > 2 && c && c.href) window.open(c.href, '_blank', 'noopener'); else if (c) c.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    const el = [...view.querySelectorAll(b.dataset.to)].find(secnavIsVisible); if (!el) return;
    el.style.scrollMarginTop = (secnavOffset() + 10) + 'px'; el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    try { track('overview_fact', { island: key, to: b.dataset.to }); } catch (_) {}
  }));
}
/* Short qualitative label for the overall score, shown beside the Blueprint
   score ring (e.g. 3.8 → "Very good"). EN/EL. */
/* Provenance stamp: "2025-06" -> "Visited by the author · June 2025".
   Year-only ("2025") is accepted and renders without a month. */
function visitedLabel(v, lang) {
  const MON_EN = ['January','February','March','April','May','June',
                  'July','August','September','October','November','December'];
  const MON_EL = ['Ιανουάριο','Φεβρουάριο','Μάρτιο','Απρίλιο','Μάιο','Ιούνιο',
                  'Ιούλιο','Αύγουστο','Σεπτέμβριο','Οκτώβριο','Νοέμβριο','Δεκέμβριο'];
  const m = String(v).match(/^(\d{4})(?:-(\d{2}))?$/);
  if (!m) return '';
  const year = m[1];
  const mi = m[2] ? parseInt(m[2], 10) - 1 : null;
  const when = (mi != null && mi >= 0 && mi < 12)
    ? (lang === 'el' ? MON_EL[mi] + ' ' + year : MON_EN[mi] + ' ' + year)
    : year;
  return lang === 'el'
    ? 'Το έχω επισκεφθεί · ' + when
    : 'Visited by the author · ' + when;
}
window.visitedLabel = visitedLabel;

function scoreVerdict(s) {
  const el = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  if (s >= 4.5) return el ? 'Κορυφαίο' : 'Exceptional';
  if (s >= 4.0) return el ? 'Εξαιρετικό' : 'Excellent';
  if (s >= 3.5) return el ? 'Πολύ καλό' : 'Very good';
  if (s >= 3.0) return el ? 'Σταθερή επιλογή' : 'Solid choice';
  if (s >= 2.5) return el ? 'Αξιοπρεπές' : 'Decent';
  return el ? 'Εξειδικευμένο' : 'Niche';
}

/* ============================================================
   ISLAND PAGE BUILDER — works with any island's JSON
============================================================ */
/* Phones: fold the long parts of the island guide (Oct 2026). The page measured ~20 screens on
   Naxos, ~40% of it the fully open day-by-day itinerary, which also has its own page. Everything
   stays in the DOM — folded parts open in place. */
/* Desktop: the Blueprint sidebar stays in view. A sidebar taller than the window gets a negative
   offset, so it scrolls with the page until its bottom shows and then holds there. */
function _stickySidebar() {
  const sb = document.querySelector('.detail-sidebar');
  if (!sb) return;
  const set = () => {
    if (!window.matchMedia('(min-width: 861px)').matches) { sb.style.top = ''; return; }
    const hh = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-height')) || 64;
    const sn = document.getElementById('secnav');
    const top0 = hh + (sn ? sn.offsetHeight : 0) + 12;
    sb.style.top = Math.min(top0, window.innerHeight - sb.offsetHeight - 16) + 'px';
  };
  set(); setTimeout(set, 400);
  if (!sb.dataset.sticky) {
    sb.dataset.sticky = '1';
    window.addEventListener('resize', set, { passive: true });
    if (window.ResizeObserver) new ResizeObserver(set).observe(sb);
  }
}
function _compactIslandMobile(root, key) {
  { const pb = document.getElementById('detail-print-btn'), ha = document.querySelector('.detail-hero-actions');
    if (pb && ha && pb.parentNode !== ha) { pb.className = 'glass-btn glass-ic'; ha.appendChild(pb); } }
  try { _stickySidebar(); } catch (_) {}
  if (!root || root.dataset.compact === key) return;
  root.dataset.compact = key;
  const phone = window.matchMedia('(max-width: 840px)').matches;
  const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const L = (en, el) => (isEl ? el : en);
  const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const toggle = (el, on) => { el.classList.toggle('is-folded', !on); el.querySelectorAll('[data-fold-btn]').forEach(b => b.setAttribute('aria-expanded', on ? 'true' : 'false')); };

  // intro: 5 lines + Read more
  const intro = root.querySelector('.itin-island-intro');
  if (intro && !intro.querySelector('.mc-more')) {
    intro.classList.add('mc-clamp');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mc-more'; b.textContent = L('Read more', 'Περισσότερα');
    b.addEventListener('click', () => { intro.classList.remove('mc-clamp'); b.remove(); });
    intro.appendChild(b);
    requestAnimationFrame(() => { const p = intro.querySelector('p'); if (p && p.scrollHeight <= p.clientHeight + 2) { intro.classList.remove('mc-clamp'); b.remove(); } });
  }

  // the top heading names the page, not the itinerary (that title moves to the route head below)
  const secT = root.querySelector('.itin-section-title');
  if (secT && !secT.dataset.glance) {
    secT.dataset.glance = '1';
    const nm = (typeof islandName === 'function') ? islandName(key) : key;
    secT.textContent = L(`${nm} at a glance`, `${nm} με μια ματιά`);
  }

  // itinerary days: 1 open, the rest one line each
  root.querySelectorAll('.itin-day-card').forEach((card, i) => {
    const head = card.querySelector('.itin-day-header');
    if (!head || card.querySelector('.itin-day-sum')) return;
    const names = [...card.querySelectorAll('.itin-stop-name-row')].map(r => (r.firstChild && r.firstChild.textContent || r.textContent).trim()).filter(Boolean);
    const imgs = [...card.querySelectorAll('img.itin-stop-photo')].map(im => im.getAttribute('src')).filter(Boolean).slice(0, 4);
    const sum = document.createElement('div');
    sum.className = 'itin-day-sum';
    const nStops = card.querySelectorAll('.itin-stop').length;
    sum.innerHTML = `<div class="ids-names">${esc(names.slice(0, 4).join(' · '))}${names.length > 4 ? ' …' : ''}</div>`
      + (imgs.length ? `<div class="ids-strip">${imgs.map(s => `<img src="${esc(s)}" alt="" loading="lazy">`).join('')}</div>` : '')
      + `<button type="button" class="ids-btn" data-fold-btn aria-expanded="false">${esc(L(`Show day ${i + 1} schedule · ${nStops} stops`, `Δες το πρόγραμμα της ${i + 1}ης μέρας · ${nStops} στάσεις`))} <span aria-hidden="true">▾</span></button>`;
    head.insertAdjacentElement('afterend', sum);
    // closing button at the end of an open day, so you don't have to scroll back up
    card.insertAdjacentHTML('beforeend', `<button type="button" class="ids-btn ids-hide" data-fold-btn aria-expanded="true">${esc(L('Hide schedule', 'Απόκρυψη προγράμματος'))} <span aria-hidden="true">▴</span></button>`);
    head.setAttribute('data-fold-btn', ''); head.setAttribute('role', 'button'); head.tabIndex = 0;
    head.insertAdjacentHTML('beforeend', '<span class="mc-chev" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></span>');
    const flip = () => { const open = card.classList.contains('is-folded'); toggle(card, open); try { track('itin_day_toggle', { island: key, day: i + 1, open }); } catch (_) {} };
    head.addEventListener('click', e => { if (e.target.closest('a')) return; flip(); });
    head.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
    sum.addEventListener('click', flip);
    card.querySelector('.ids-hide').addEventListener('click', () => { flip(); head.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
    toggle(card, false);   // all days fold: the itinerary reads as a short overview; the map shows every stop
  });
  const days = root.querySelector('#itin-days-container');
  if (days && days.querySelectorAll('.itin-day-card').length > 1 && !root.querySelector('.itin-open-all')) {   // 'Open all' only when there is more than one day
    days.insertAdjacentHTML('beforebegin', `<button type="button" class="itin-open-all">${esc(L('Open all days', 'Άνοιγμα όλων των ημερών'))}</button>`);
    const all = root.querySelector('.itin-open-all');
    all.addEventListener('click', () => {
      const cards = [...days.querySelectorAll('.itin-day-card')];
      const open = cards.some(c => c.classList.contains('is-folded'));
      cards.forEach(c => toggle(c, open));
      all.textContent = open ? L('Close all days', 'Κλείσιμο όλων των ημερών') : L('Open all days', 'Άνοιγμα όλων των ημερών');
      try { track('itin_open_all', { island: key, open }); } catch (_) {}
    });
  }
  if (days && !root.querySelector('.itin-full-link')) {
    days.insertAdjacentHTML('afterend', `<a class="itin-full-link" href="${isEl ? `/el/island/${key}/programma/` : `/island/${key}/itinerary/`}">🗺 ${L('Full itinerary with map', 'Όλο το πρόγραμμα με χάρτη')} →</a>`);
  }

  // Blueprint ratings + who it suits, together
  const suited = root.querySelector('.itin-suited'), box = document.querySelector('.blueprint-box'), side = document.querySelector('.detail-sidebar');
  if (!phone && suited && side) {
    side.appendChild(suited);                       // desktop: under the ratings, next to the intro
  } else if (phone && box) {
    const anchor = suited || root.querySelector('.itin-island-intro');
    if (anchor) anchor.insertAdjacentElement('afterend', box);   // phones: scores on the first screens, not the last
    const stats = box.querySelector('.blueprint-stats'), div = box.querySelector('.blueprint-divider');
    if (stats && !box.querySelector('.bp-more')) {
      stats.hidden = true; if (div) div.hidden = true;
      box.insertAdjacentHTML('beforeend', `<button type="button" class="bp-more" aria-expanded="false">${esc(L('More details', 'Περισσότερα στοιχεία'))} ▾</button>`);
      const mb = box.querySelector('.bp-more');
      mb.addEventListener('click', () => { const open = stats.hidden; stats.hidden = !open; if (div) div.hidden = !open; mb.setAttribute('aria-expanded', open ? 'true' : 'false');
        mb.textContent = (open ? L('Fewer details', 'Λιγότερα στοιχεία') + ' ▴' : L('More details', 'Περισσότερα στοιχεία') + ' ▾'); });
    }
  }

  // a section head between the beaches and the route map (it used to follow the last beach card directly)
  const mw = root.querySelector('.itin-map-wrap');
  if (mw && !root.querySelector('.itin-route-head')) {
    const nd = root.querySelectorAll('.itin-day-card').length;
    const title = nd > 1 ? L(`The ${nd}-day itinerary`, `Το πρόγραμμα ${nd} ημερών`) : L('The one-day itinerary', 'Το πρόγραμμα της μίας μέρας');
    const sub = nd > 1 ? L('Every stop on the map. Pick a day to see just its route, or open a day below for its schedule.',
                           'Όλες οι στάσεις στον χάρτη. Διάλεξε μέρα για να δεις μόνο τη δική της διαδρομή, ή άνοιξε μια μέρα παρακάτω για το πρόγραμμα.')
                       : L('Every stop on the map; open the day below for its schedule.', 'Όλες οι στάσεις στον χάρτη· άνοιξε τη μέρα παρακάτω για το πρόγραμμα.');
    mw.insertAdjacentHTML('beforebegin', `<div class="itin-route-head"><h2 class="itin-route-title">${esc(title)}</h2><p class="itin-route-sub">${esc(sub)}</p></div>`);
    const rh = root.querySelector('.itin-route-head'), rt = rh.querySelector('.itin-route-title');
    const itSub = root.querySelector('.itin-section-sub'), itLink = root.querySelector('.itin-standalone');
    if (itLink) rh.appendChild(itLink);
    if (itSub) { if (itSub.textContent.trim()) rt.insertAdjacentElement('afterend', itSub); else itSub.remove(); }
  }

  // map day filter -> numbered chips on the map (the titles live on the day cards now)
  const filt = root.querySelector('.itin-day-filter'), mapWrap = root.querySelector('.itin-map-wrap');
  // One-day islands: nothing to choose between, so no selector.
  if (filt && filt.querySelectorAll('.itin-day-btn:not([data-day="all"])').length < 2) filt.hidden = true;
  else if (filt && mapWrap && !filt.classList.contains('mc-chips')) {
    filt.classList.add('mc-chips');
    filt.setAttribute('role', 'group'); filt.setAttribute('aria-label', L('Show on the map', 'Δείξε στον χάρτη'));
    filt.querySelectorAll('.itin-day-btn').forEach(b => {
      const full = b.textContent.trim();
      b.title = full; b.setAttribute('aria-label', full);
      const d = b.dataset.day;
      b.innerHTML = d === 'all' ? `<span>${esc(L('All', 'Όλες'))}</span>` : `<span>${esc(d)}</span>`;
      if (d !== 'all') b.style.setProperty('--dc', b.style.borderColor || b.style.color || 'var(--ink-1)');
    });
    filt.insertAdjacentHTML('afterbegin', `<span class="mc-chips-lab" aria-hidden="true">${esc(L('Days:', 'Μέρες:'))}</span>`);
    mapWrap.appendChild(filt);
    if (window.L && window.L.DomEvent) { window.L.DomEvent.disableClickPropagation(filt); window.L.DomEvent.disableScrollPropagation(filt); }
  }

  // desktop: many beaches -> top 3 + "Show all N"
  const bl = root.querySelector('#beach-list');
  if (!phone && bl && bl.children.length > 3 && !root.querySelector('.mc-beach-all')) {
    const n = bl.children.length;
    [...bl.children].slice(3).forEach(c => c.classList.add('mc-beach-x'));
    bl.insertAdjacentHTML('afterend', `<button type="button" class="ids-btn mc-beach-all" aria-expanded="false">${esc(L(`Show all ${n} beaches`, `Δες και τις ${n} παραλίες`))} <span aria-hidden="true">▾</span></button>`);
    const bb = root.querySelector('.mc-beach-all');
    bb.addEventListener('click', () => {
      const open = bb.getAttribute('aria-expanded') !== 'true';
      bl.querySelectorAll('.mc-beach-x').forEach(c => { c.hidden = !open; });
      bb.setAttribute('aria-expanded', open ? 'true' : 'false');
      bb.innerHTML = `${esc(open ? L('Show fewer beaches', 'Λιγότερες παραλίες') : L(`Show all ${n} beaches`, `Δες και τις ${n} παραλίες`))} <span aria-hidden="true">${open ? '▴' : '▾'}</span>`;
      if (!open) bl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      try { track('beaches_show_all', { island: key, open }); } catch (_) {}
    });
    bl.querySelectorAll('.mc-beach-x').forEach(c => { c.hidden = true; });
  }

  // families / audiences and Local & seasonal: one-line teaser
  const fold = (sec, teaser) => {
    const h = sec.querySelector('h2'); if (!h || sec.querySelector('.mc-sum')) return;
    sec.classList.add('mc-fold');
    h.setAttribute('data-fold-btn', ''); h.setAttribute('role', 'button'); h.tabIndex = 0;
    h.insertAdjacentHTML('beforeend', '<span class="mc-chev" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></span>');
    h.insertAdjacentHTML('afterend', `<p class="mc-sum">${esc(teaser)}</p>`);
    const flip = () => toggle(sec, sec.classList.contains('is-folded'));
    h.addEventListener('click', flip);
    h.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
    sec.querySelector('.mc-sum').addEventListener('click', flip);
    toggle(sec, false);
  };
  root.querySelectorAll('.itin-audience').forEach(sec => {
    const p = sec.querySelector('p'); let tx = p ? p.textContent.trim() : '';
    const m = tx.match(/^.{20,140}?[.!;](\s|$)/); tx = m ? m[0].trim() : (tx.length > 120 ? tx.slice(0, 117) + '…' : tx);
    fold(sec, tx);
  });
  const loc = root.querySelector('.local-section');
  if (loc) fold(loc, [...loc.querySelectorAll('.local-heading')].map(h => h.textContent.replace(/^[^\p{L}\p{N}]+/u, '').trim()).join(' · '));
}

function buildIslandPage(data, key) {
  const itin = data.itinerary;

  // Normalize per-day colors to one on-brand ramp (turquoise → terracotta →
  // olive → amber → plum → deep teal) so day buttons, cards, the route lines
  // and markers all share a harmonious sequence instead of ad-hoc JSON colors.
  (itin.days || []).forEach((d, i) => { d.color = DAY_COLOR_RAMP[i % DAY_COLOR_RAMP.length]; });

  const dayBtns = itin.days.map(d =>
    `<button class="itin-day-btn" data-day="${d.day}" onclick="filterItinDay(${d.day})" style="border-color:${d.color};color:${d.color}"><span>${t("detail.day")} ${d.day}: ${pickLang(d, "title")}</span></button>`
  ).join('');

  const dayCards = itin.days.map(d => {
    const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
    const stopArr = d.stops.map((s, i) => {
      const nameHtml = s.wiki
        ? `<a href="${s.wiki}" target="_blank" rel="noopener" class="itin-stop-link">${pickLang(s, "name")}</a>`
        : pickLang(s, "name");
      const timeHtml = s.time ? `<span class="itin-stop-time">${s.time}</span>` : '';
      const hasPhoto = !!s.photo;
      const photoHtml = hasPhoto
        ? `<div class="itin-stop-photo-wrap">${buildLightboxImg(s.photo, s.name, s.photo_credit, 'itin-stop-photo', 'onerror="this.parentElement.style.display=\'none\'"')}${buildPhotoCredit(s.photo_credit)}</div>`
        : '';
      return `<div class="itin-stop${hasPhoto ? ' has-photo' : ''}">
        <div class="itin-stop-num" style="background:${d.color}">${i + 1}</div>
        <div class="itin-stop-content">
          <div class="itin-stop-text">
            <div class="itin-stop-name-row">${nameHtml}${timeHtml}</div>
            ${s.drive ? `<div class="itin-stop-drive">🚗 ${isEl ? (s.drive_el || s.drive) : s.drive}</div>` : ''}
            <div class="itin-stop-desc">${pickLang(s, "desc")}</div>
          </div>
          ${photoHtml}
        </div>
      </div>`;
    });
    // Meal-timing cues placed in the route at each meal's slot (food itself is in the Eat & Drink panel below)
    const _foods = Array.isArray(d.food) ? d.food : (d.food ? [d.food] : []);
    const _cues = _foods.filter(f => f && (f.meal || f.desc)).map(f => {
      const _meal = ((isEl ? f.meal_el : f.meal) || '').toLowerCase();
      const _area = (isEl ? f.area_el : f.area) || '';
      return { idx: f.after ? d.stops.findIndex(x => x.name === f.after) : -1,
        html: `<div class="itin-meal-cue">🍴 ${isEl ? 'Στάση για' : 'Stop for'} ${_meal}${_area ? ' · ' + _area : ''} — ${isEl ? 'δες «Φαγητό & Ποτό» πιο κάτω' : 'see Eat & Drink below'}</div>` };
    });
    _cues.sort((a, b) => b.idx - a.idx).forEach(c => { if (c.idx >= 0) stopArr.splice(c.idx + 1, 0, c.html); else stopArr.push(c.html); });
    const stops = stopArr.join('');
    const driveInfo = d.km ? `<span class="itin-day-meta">${d.km} ${t('common.km')}${d.drive_mins ? ` · ${d.drive_mins} ${t('common.mindrive')}` : ''}</span>` : '';
    let overnightHtml = '';
    if (d.overnight) {
      const overnightText = pickLang(d, 'overnight');
      const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      // Departure-day detection: if the overnight value is "Departure" / "Αναχώρηση"
      // (or starts with those — handles "Αναχώρηση πρωί" etc), render plainly without
      // the "Sleep:" prefix and without a Booking.com link (you can't sleep there
      // that night — you're leaving). Compare in a case- and accent-insensitive way
      // so "αναχώρηση" / "Αναχώρηση" / "ΑΝΑΧΩΡΗΣΗ" all match.
      const normalised = overnightText.trim().toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const isDeparture = normalised.startsWith('departure') ||
                          normalised.startsWith('αναχωρηση') ||  // El after stripping diacritics
                          normalised.startsWith('αναχωρησηs');   // safety net
      if (isDeparture) {
        // Render the bare word, no "Sleep:" prefix, no Booking link.
        const inner = `🌙 ${overnightText}`;
        overnightHtml = `<span class="itin-overnight itin-overnight--departure" style="--dc:${d.color}">${inner}</span>`;
      } else {
        const inner = `🌙 ${t('common.sleep')}: ${overnightText}`;
        if (BOOKING_READY && BOOKING_ENABLED_ISLANDS.has(currentIslandKey)) {
          // Search-URL strategy — Booking.com matches the hotel name to its inventory.
          // Encoding the hotel name + island keeps the search tight.
          const islandName = ISLANDS_DATA[currentIslandKey] ? ISLANDS_DATA[currentIslandKey].name : '';
          const query = encodeURIComponent(`${overnightText} ${islandName}`);
          const href = `https://www.booking.com/searchresults.html?ss=${query}&aid=${BOOKING_AID}`;
          overnightHtml = `<a href="${href}" target="_blank" rel="noopener sponsored" class="itin-overnight itin-overnight--booking" style="--dc:${d.color}" aria-label="${escAttr(t('common.booking_aria'))}">${inner} <span class="itin-overnight-cta">→ ${t('common.book_hotel')}</span></a>`;
        } else {
          overnightHtml = `<span class="itin-overnight" style="--dc:${d.color}">${inner}</span>`;
        }
      }
    }
    // Eat & Drink panel — one row per meal + nightlife, separated from the routed stops.
    let edRows = '';
    _foods.forEach(f => {
      if (!(f && (f.meal || f.desc))) return;
      const meal = (isEl ? f.meal_el : f.meal) || (isEl ? 'Φαγητό' : 'Food');
      const area = (isEl ? f.area_el : f.area) || '';
      const fdesc = (isEl ? f.desc_el : f.desc) || f.desc || '';
      const head = area ? `${meal} · ${area}` : meal;
      edRows += `<div class="ed-row"><span class="ed-icon">🍴</span><div class="ed-text"><div class="ed-head">${head}</div><div class="ed-body">${fdesc}</div></div></div>`;
    });
    const nlText = pickLang(d, 'nightlife');
    if (nlText) {
      const nlTitle = isEl ? 'Νυχτερινή ζωή' : 'Nightlife';
      edRows += `<div class="ed-row"><span class="ed-icon">🍸</span><div class="ed-text"><div class="ed-head">${nlTitle}</div><div class="ed-body">${nlText}</div></div></div>`;
    }
    const eatDrink = edRows ? `<div class="itin-eatdrink"><div class="ed-title">${isEl ? 'Φαγητό & Ποτό' : 'Eat & Drink'}</div>${edRows}</div>` : '';
    return `<div class="itin-day-card" id="itin-day-card-${d.day}">
      <div class="itin-day-header" style="border-left:4px solid ${d.color}">
        <div class="itin-day-header-main">
          <span class="itin-day-label" style="--dc:${d.color}">${t("detail.day")} ${d.day}</span>
          <h3 class="itin-day-title" style="display:inline;margin:0;line-height:inherit">${pickLang(d, "title")}</h3>
          ${driveInfo}
        </div>
        ${overnightHtml}
      </div>
      <div class="itin-stops">${stops}</div>
      ${eatDrink}
    </div>`;
  }).join('');

  const beachCards = (data.beaches || []).map((b, i) => {
    const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const nameHtml = b.wiki
      ? `<a href="${b.wiki}" target="_blank" rel="noopener" class="beach-name-link">${pickLang(b, "name")}</a>`
      : pickLang(b, "name");
    const rating = b.rating || 4;
    // `closed` in the island file: no stars and no wind advice, a label instead
    const closedTxt = CURRENT_LANG === 'el' ? 'Κλειστή' : 'Closed';
    // half stars (Nov 2026): a 3.5 shows three full stars and a half one
    const _starsHtml = r => { const f = Math.floor(r), h = r - f >= 0.5 ? 1 : 0; return '★'.repeat(f) + (h ? '<span class="half">★</span>' : '') + '<span class="off">' + '★'.repeat(5 - f - h) + '</span>'; };
    const photoHtml = b.photo
      ? `<div class="bc-photo">${buildLightboxImg(b.photo, b.name, b.photo_credit, 'beach-photo', 'onerror="this.style.display=\'none\'"')}${buildPhotoCredit(b.photo_credit)}` +
        `<div class="bc-rank">${i + 1}</div>` +
        (b.closed ? `<div class="bc-rate is-closed">${closedTxt}</div></div>` :
        `<div class="bc-rate" title="${t('beach.rating')}: ${rating}/5"><span class="s">${_starsHtml(rating)}</span><span class="n">${rating}/5</span></div></div>`)
      : '';
    // No photo: the rank and the stars have nowhere to sit, so they go in
    // the title row instead - same pill, on ink instead of on the photo.
    const inlineRank = b.photo ? '' : `<span class="bc-rank bc-rank-inline">${i + 1}</span>`;
    const inlineRate = b.photo ? '' : b.closed ? `<span class="bc-rate bc-rate-inline is-closed">${closedTxt}</span>` :
      `<span class="bc-rate bc-rate-inline" title="${t('beach.rating')}: ${rating}/5"><span class="s">${_starsHtml(rating)}</span><span class="n">${rating}/5</span></span>`;
    const [lead, rest] = beachSplitDesc(pickLang(b, "desc"));
    const tag = beachTag(b);
    const w = b.closed ? null : beachWindRule(b);
    const chips = [
      ['⛱', beachChipShort(pickLang(b, "type"), 26), pickLang(b, "type")],
      ['↔', beachLengthChip(pickLang(b, "length")), pickLang(b, "length")],
      ['〰', beachDepthChip(pickLang(b, "depth")), pickLang(b, "depth")]
    ].filter(c => c[1]).map(c => `<span class="bc-chip" title="${esc(c[2])}"><i>${c[0]}</i>${esc(c[1])}</span>`).join('');
    const lv0 = beachLiveVerdict(b, _beachLive);
    const windRow = b.closed ? '' : w
      ? `<span class="bc-chip bc-wind${lv0 && lv0.bad ? ' is-bad' : ''}" data-face="${w.deg}" title="${esc(w.tip)}">${beachCompassSvg(w.deg, _beachLive ? _beachLive.deg : undefined, lv0 ? lv0.force : 0)}<span>${esc(w.text)}<small class="bc-wind-now"${lv0 ? '' : ' hidden'}>${esc(beachNowText(lv0))}</small></span></span>`
      : `<span class="bc-chip" title="${esc(pickLang(b, "facing"))}"><i>➤</i>${esc(beachChipShort(pickLang(b, "facing"), 30))}</span>`;
    const facilities = pickLang(b, "facilities");
    const moreHtml = (rest || facilities || (w && w.boat))
      ? `<p class="bc-rest">${esc(rest)}` +
          (w && w.boat ? `<br><br><b>${esc(t('beach.tag.boat'))}.</b> ${esc(t('beach.boatnote'))}` : '') +
          (facilities ? `<br><br><b>${esc(t('beach.facilities'))}.</b> ${esc(facilities)}` : '') +
        `</p><button type="button" class="bc-more" onclick="toggleBeachMore(this)">${t('beach.more')} ▾</button>`
      : '';
    const beachId = (currentIslandKey + '_' + b.name).replace(/[^a-z0-9]/gi, '_').toLowerCase();
    return `<div class="beach-card" id="${beachId}" data-beach="${beachId}">
      ${photoHtml}
      <div class="bc-body">
        <div class="bc-head">${inlineRank}<h3 class="bc-name">${nameHtml}</h3>${inlineRate}${tag ? `<span class="bc-tag">${esc(tag)}</span>` : ''}</div>
        <p class="bc-lead">${esc(lead)}</p>
        <div class="bc-chips">${b.closed ? '' : `<span class="bc-live-slot">${beachLiveChipHtml(beachLiveVerdict(b, _beachLive))}</span>`}${chips}${windRow}</div>
        ${moreHtml}
      </div>
    </div>`;
  }).join('');

  const introHtml = data.intro ? `<div class="itin-island-intro"><p>${pickLang(data, 'intro')}</p></div>` : '';

  // Characteristic hero photo: first available itinerary-stop photo, else first beach photo.
  // Mirrors find_hero_image() in prerender.py so the SPA matches the static SEO page.
  // A top-level `hero_photo` on the island JSON overrides the auto-pick.
  let _hp = data.hero_photo || null, _hc = null, _hn = '';
  if (!_hp) {
    for (const _d of itin.days) {
      for (const _s of (_d.stops || [])) { if (_s.photo) { _hp = _s.photo; _hc = _s.photo_credit; _hn = pickLang(_s, 'name'); break; } }
      if (_hp) break;
    }
  }
  if (!_hp && Array.isArray(data.beaches)) {
    for (const _b of data.beaches) { if (_b.photo) { _hp = _b.photo; _hc = _b.photo_credit; _hn = pickLang(_b, 'name'); break; } }
  }
  const heroHtml = _hp
    ? `<figure class="island-hero">${buildLightboxImg(_hp, islandName(key) + (_hn ? ' — ' + _hn : ''), _hc, 'island-hero-img', '')}${buildPhotoCredit(_hc)}</figure>`
    : '';
  const gettingThereHtml = buildGettingThereSection(data);
  // Build the "Top Beaches of X" heading. English: simple concatenation.
  // Greek: use the genitive form + the right article (της/του/των) based on
  // grammatical gender so we say "Παραλίες της Λέσβου" / "του Πόρου" /
  // "των Παξών" (plural).
  let beachHeading;
  if (CURRENT_LANG === 'el') {
    const g = data.gender_el || '';
    let article = 'της';
    if (g === 'm' || g === 'n') article = 'του';
    else if (g.startsWith('pl')) article = 'των';
    const genitive = data.name_genitive_el || data.name_el || islandName(currentIslandKey);
    beachHeading = `${t("detail.beaches.title")} ${article} ${genitive}`;
  } else {
    beachHeading = `${t("detail.beaches.title")} ${islandName(currentIslandKey)}`;
  }
  // When `beaches_intro` is present (islands targeting "best beach in X"),
  // override the heading and render the declarative top-pick prose above the
  // beach list. Mirrors the prerender so SPA-rendered view matches what
  // Google indexed.
  const beachesIntroObj = data.beaches_intro || {};
  const beachesIntroText = (CURRENT_LANG === 'el' ? beachesIntroObj.el : beachesIntroObj.en) || '';
  let beachesIntroHtml = '';
  if (beachesIntroText) {
    const escHtml = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    const paras = beachesIntroText.split(/\n\n+/).map(p => p.trim()).filter(Boolean);
    const htmlParas = paras.map(p => {
      const escaped = escHtml(p);
      return `<p>${escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</p>`;
    }).join('');
    beachesIntroHtml = `<div class="itin-beaches-intro">${htmlParas}</div>`;
    // Override the heading to use the target query phrase.
    if (CURRENT_LANG === 'el') {
      beachHeading = `Καλύτερη παραλία — ${data.name_el || islandName(currentIslandKey)}`;
    } else {
      beachHeading = `Best beach in ${islandName(currentIslandKey)}`;
    }
  }
  const _bc = beachIslandCentroid(data);
  const windyHref = _bc ? `https://www.windy.com/?${_bc.lat.toFixed(3)},${_bc.lng.toFixed(3)},9` : 'https://www.windy.com/';
  const beachSection = beachCards ? `
    <div class="itin-beaches-section">
      <div class="itin-beaches-header">
        <h2 class="itin-beaches-title">${beachHeading}</h2>
        <p class="itin-beaches-sub">${t("detail.beaches.sub")} <a class="bc-windy" href="${windyHref}" target="_blank" rel="noopener" onclick="track('wind_map_click',{island:currentIslandKey||''})">${t('beach.wind.map')}</a></p>
      </div>
      ${beachesIntroHtml}
      <div class="bc-windbox">
        <div class="bc-live" id="beach-live" hidden></div>
        <div class="bc-key" title="${t('beach.key.note')}">
          <span class="bc-key-live">${t('beach.key.bft')}</span>
        </div>
      </div>
      <div class="itin-beaches-list" id="beach-list">${beachCards}</div>
    </div>` : '';
  if (beachCards) setTimeout(() => loadBeachLive(data), 0);

  // Immersive hero: the photo carries the island name, score, tagline and quick
  // facts (replaces the old teal banner + separate photo). Falls back gracefully
  // to a plain heading if no photo exists.
  const _meta = (typeof ISLANDS_DATA !== 'undefined' && ISLANDS_DATA[key]) || {};
  const _tag = pickLang(data, 'subtitle') || '';
  const _scoreTxt = (typeof _meta.total === 'number') ? _meta.total.toFixed(1) : '';
  const _grp = _meta.island_group ? regionName(key) : '';
  const _carW = ['', t('car.none'), t('car.helpful'), t('car.useful'), t('car.recommended'), t('car.essential')];
  const _carLbl = _carW[Math.round(_meta.car_need || 0)] || '';
  const _chips = [
    _meta.area ? `<span class="isl-chip">📍 ${fmtNum(_meta.area)} km²</span>` : '',
    _meta.pop ? `<span class="isl-chip">👥 ${fmtNum(_meta.pop)}</span>` : '',
    _meta.days ? `<span class="isl-chip">🗓 ${daysTxt(_meta.days)}</span>` : '',
    _meta.has_airport ? `<span class="isl-chip">✈ ${t('tooltip.hasairport')}</span>` : '',
    _carLbl ? `<span class="isl-chip">🚗 ${_carLbl}</span>` : ''
  ].join('');
  const _cnote = clusterNoteHtml(key);
  const islHero = _hp ? `
      <div class="isl-hero" style="background-image:url('${heroSrc(_hp)}')">
        <div class="isl-hero-scrim"></div>
        <div class="isl-hero-body">
          ${_grp ? `<div class="isl-hero-eyebrow">${_grp}</div>` : ''}
          <div class="isl-hero-nrow"><h1 class="isl-hero-name">${islandName(key)}</h1>${_scoreTxt ? `<span class="isl-hero-score">${_scoreTxt}<small>/5</small></span>` : ''}</div>
          ${_tag ? `<p class="isl-hero-tag">${_tag}</p>` : ''}
          ${_cnote}
          ${_chips ? `<div class="isl-hero-chips">${_chips}</div>` : ''}
        </div>
        ${buildPhotoCredit(_hc)}
      </div>` : `<div class="itin-hero"><h2 class="itin-title">${islandName(key)}</h2>${_tag ? `<p class="itin-subtitle">${_tag}</p>` : ''}</div>`;

  return `
    <div class="itin-wrapper">
      ${islHero}
      <h2 class="itin-section-title">${pickLang(itin, "title")}</h2>
      <p class="itin-standalone"><a href="${CURRENT_LANG === 'el' ? '/el/island/' + key + '/programma/' : '/island/' + key + '/itinerary/'}">${CURRENT_LANG === 'el' ? 'Δες το πρόγραμμα μέρα με τη μέρα σε δική του σελίδα →' : 'Read the day-by-day plan on its own page →'}</a></p>
      <p class="itin-section-sub">${pickLang(itin, "subtitle")}</p>
      ${introHtml}
      ${clusterBlockHtml(key)}
      ${buildSuitedForSection(data)}
      ${buildAudienceSections(data)}
      ${gettingThereHtml}
      ${buildWhenToVisitSection(data)}
      ${/* Beaches sit above the itinerary, not below it. GA4 section_view for
           Sep 2026: the day-by-day itinerary is long enough that only ~26% of
           island-page readers ever reached the beaches block, while beaches are
           what the GSC queries actually ask for ('best beach in <island>').
           Moving it ahead of the day filter puts the answer before the plan. */''}
      ${beachSection}
      <div class="itin-day-filter">
        <button class="itin-day-btn active" data-day="all" onclick="filterItinDay('all')" style="border-color:var(--ink-2);color:var(--ink-1)"><span style="color:inherit">${t("detail.alldays")}</span></button>
        ${dayBtns}
      </div>
      <div class="itin-map-wrap">
        <div id="itin-map"></div>
      </div>
      <div class="itin-days" id="itin-days-container">${dayCards}</div>
      ${buildLocalSection(data)}
      ${buildSimilarIslandsSection(key)}
    </div>`;
}

/* ============================================================================
   COMPACT BEACH CARD + WIND (Sep 2026)
   Replaces the 200px photo band + five stacked label/value rows. Photo sits
   beside the text, the specs become chips, everything past the first
   sentence goes behind "More", and the wind line becomes an instruction:
   a compass with one arrow on the worst direction and the sentence
   "Avoid visiting when the wind blows from the X to Y at N Bft or more".

   The exposed arc is geometry: a beach takes wind from the 90 degrees it
   faces. It is derived from the English `facing` field every beach carries.
   The Beaufort threshold is a judgement (4 Bft open coast, 5 in a bay) and
   the legend says so once.
============================================================================ */
const BEACH_DIRS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
const BEACH_DIRS_EL = ['Β','ΒΒΑ','ΒΑ','ΑΒΑ','Α','ΑΝΑ','ΝΑ','ΝΝΑ','Ν','ΝΝΔ','ΝΔ','ΔΝΔ','Δ','ΔΒΔ','ΒΔ','ΒΒΔ'];
function beachDirAbbr(abbr) { return CURRENT_LANG === 'el' ? (BEACH_DIRS_EL[BEACH_DIRS.indexOf(abbr)] || abbr) : abbr; }
const BEACH_DIR_WORDS = {
  en: { N:'north', NNE:'north-northeast', NE:'northeast', ENE:'east-northeast', E:'east', ESE:'east-southeast',
        SE:'southeast', SSE:'south-southeast', S:'south', SSW:'south-southwest', SW:'southwest', WSW:'west-southwest',
        W:'west', WNW:'west-northwest', NW:'northwest', NNW:'north-northwest' },
  el: { N:'βόρεια', NNE:'βόρεια-βορειοανατολικά', NE:'βορειοανατολικά', ENE:'ανατολικά-βορειοανατολικά', E:'ανατολικά',
        ESE:'ανατολικά-νοτιοανατολικά', SE:'νοτιοανατολικά', SSE:'νότια-νοτιοανατολικά', S:'νότια',
        SSW:'νότια-νοτιοδυτικά', SW:'νοτιοδυτικά', WSW:'δυτικά-νοτιοδυτικά', W:'δυτικά', WNW:'δυτικά-βορειοδυτικά',
        NW:'βορειοδυτικά', NNW:'βόρεια-βορειοδυτικά' }
};
// Standard Beaufort sea descriptions, not invented. Greek names are the
// ones the Hellenic met service and every port authority use.
// Wind STRENGTH has its own palette (blues) so it can never be read as the
// compass's red, which means direction. Text colours are the darker steps
// so they pass contrast on white; the pale swatch is for the key only.
const BEACH_BFT = [
  { en:['Calm','Glassy. Nothing moving.'],                                   el:['Άπνοια','Λάδι. Τίποτα δεν κουνιέται.'],                                  c:'#2E9AB8', sw:'#BFE3EE' },
  { en:['Calm','Barely a ripple.'],                                          el:['Σχεδόν άπνοια','Μόλις που ρυτιδώνει.'],                                  c:'#2E9AB8', sw:'#BFE3EE' },
  { en:['Light','Small wavelets. Perfect swimming.'],                        el:['Ασθενής','Μικρά κυματάκια. Ιδανικά για μπάνιο.'],                        c:'#2E9AB8', sw:'#BFE3EE' },
  { en:['Light','Occasional white crest. Still easy.'],                      el:['Λεπτός','Πού και πού λευκή κορυφή. Ακόμα εύκολα.'],                      c:'#2E9AB8', sw:'#BFE3EE' },
  { en:['Breezy','Regular whitecaps. Loose sand starts to blow.'],           el:['Μέτριος','Τακτικά προβατάκια. Αρχίζει να σηκώνεται άμμος.'],             c:'#1C7FA0', sw:'#4FB3CF' },
  { en:['Fresh','Whitecaps everywhere, spray. Umbrellas start going over.'], el:['Λαμπρός','Προβατάκια παντού, ψεκασμός. Πέφτουν ομπρέλες.'],             c:'#1C7FA0', sw:'#4FB3CF' },
  { en:['Strong','Large waves, constant spray. Small boats stay in port.'],  el:['Ισχυρός','Μεγάλα κύματα, συνεχής ψεκασμός. Οι βάρκες μένουν μέσα.'],    c:'#0B4F66', sw:'#0B6E8A' },
  { en:['Near gale','Sea heaps up, foam blown in streaks. Not a beach day.'],el:['Σφοδρός','Η θάλασσα φουσκώνει, αφρός σε λωρίδες. Όχι μέρα για παραλία.'],c:'#0B4F66', sw:'#0B6E8A' },
  { en:['Gale','Nobody is swimming.'],                                       el:['Θυελλώδης','Κανείς δεν κολυμπάει.'],                                     c:'#0B4F66', sw:'#0B6E8A' }
];
function beachBft(ms) {
  const L = [0.5, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2];
  for (let i = 0; i < L.length; i++) if (ms < L[i]) return i;
  return 8;
}
function beachBftInfo(f) {
  const row = BEACH_BFT[Math.min(Math.max(f, 0), 8)];
  const lang = CURRENT_LANG === 'el' ? 'el' : 'en';
  return { word: row[lang][0], sea: row[lang][1], color: row.c, swatch: row.sw };
}
function beachDirName(deg) { return BEACH_DIRS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]; }
function beachDirWord(abbr) { return (BEACH_DIR_WORDS[CURRENT_LANG === 'el' ? 'el' : 'en'] || BEACH_DIR_WORDS.en)[abbr] || abbr; }

// Bearing from the English `facing` field (always present; the Greek one
// says the same thing in words this parser does not need to know).
function beachBearing(b) {
  const f = String(b.facing || '');
  const m = f.match(/\b(north[- ]?east|north[- ]?west|south[- ]?east|south[- ]?west|north|south|east|west|NE|NW|SE|SW|N|S|E|W)\b/i);
  if (!m) return null;
  const k = m[1].toLowerCase().replace(/[- ]/g, '');
  const map = { north:0, northeast:45, east:90, southeast:135, south:180, southwest:225, west:270, northwest:315,
                n:0, ne:45, e:90, se:135, s:180, sw:225, w:270, nw:315 };
  return (k in map) ? map[k] : null;
}
function beachWindRule(b) {
  const deg = beachBearing(b);
  if (deg === null) return null;
  const f = String(b.facing || '');
  // 'best on calm days' describes the fix, not the shelter: match shelter
  // words only, and let an explicit 'exposed' win.
  const exposed = /exposed|open to|unprotected|windy/i.test(f);
  const sheltered = !exposed && /shelter|protected|in a (bay|cove)|cove|bay/i.test(f);
  const thr = sheltered ? 5 : 4;
  const lo = beachDirName(deg - 45), hi = beachDirName(deg + 45), mid = beachDirName(deg);
  const fill = (s) => s.replace('{lo}', beachDirWord(lo)).replace('{hi}', beachDirWord(hi))
                       .replace('{mid}', beachDirWord(mid)).replace('{n}', String(thr));
  return {
    deg, thr, lo, hi, mid,
    text: fill(t('beach.avoid')),
    tip: fill(t('beach.avoid.tip')),
    boat: /by boat/i.test(f + ' ' + (b.facilities || ''))
  };
}
// The ring is a CONDITION, not a gauge: red = the 90 degrees this beach is
// open to (wind from there makes it rough), grey = not this beach's problem.
// When live wind is known it is drawn as a second, blue arrow flying into
// the beach from where it blows — inside the red arc means choppy today.
// Nothing points unless there is real wind to point.
function beachCompassSvg(deg, wind, force) {
  const pt = (a, r) => { const rad = (a - 90) * Math.PI / 180; return [14 + r * Math.cos(rad), 14 + r * Math.sin(rad)]; };
  const ro = 12.2, ri = 7.6;
  const o1 = pt(deg - 45, ro), o2 = pt(deg + 45, ro), i1 = pt(deg - 45, ri), i2 = pt(deg + 45, ri);
  const arc = `<path d="M${o1[0].toFixed(2)} ${o1[1].toFixed(2)} A${ro} ${ro} 0 0 1 ${o2[0].toFixed(2)} ${o2[1].toFixed(2)} L${i2[0].toFixed(2)} ${i2[1].toFixed(2)} A${ri} ${ri} 0 0 0 ${i1[0].toFixed(2)} ${i1[1].toFixed(2)} Z" fill="#E8522A"/>`;
  let arrow = '';
  if (typeof wind === 'number' && isFinite(wind)) {
    const blue = beachBftInfo(force || 0).swatch;
    arrow = `<g transform="rotate(${wind.toFixed(1)} 14 14)">` +
      `<path d="M14 0.6 L14 8.4" stroke="#fff" stroke-width="3.8" stroke-linecap="round"/>` +
      `<path d="M14 0.6 L14 8.4" stroke="${blue}" stroke-width="2" stroke-linecap="round"/>` +
      `<path d="M10.6 6.6 L14 11.6 L17.4 6.6 Z" fill="#fff"/><path d="M11.5 7.1 L14 10.8 L16.5 7.1 Z" fill="${blue}"/></g>`;
  }
  const n = CURRENT_LANG === 'el' ? 'Β' : 'N';
  return `<svg class="bc-compass" viewBox="0 -4.5 28 32.5" aria-hidden="true">` +
    `<circle cx="14" cy="14" r="9.9" fill="none" stroke="#E4E8ED" stroke-width="4.6"/>` + arc +
    `<circle cx="14" cy="14" r="2.6" fill="#E9C99A" stroke="#B08A55" stroke-width=".8"/>` + arrow +
    `<text x="14" y="-0.4" text-anchor="middle" font-size="5.5" font-weight="800" fill="#1A2332" font-family="sans-serif">${n}</text>` +
    `</svg>`;
}
// Chip text = the value up to its first dash, colon or full stop. Every
// value in the corpus front-loads the answer and qualifies after.
function beachChipShort(v, cap) {
  if (!v) return '';
  let s = String(v).split(/\s*[—:;·]\s*|\.\s|,\s|\s+–\s+/)[0].trim();
  s = s.replace(/-facing$/i, '').replace(/^Fine\s+/i, '').replace(/^Λεπτή\s+/i, '');
  s = s.replace(/\s+(at the foot of|under|framed by|backed by|over|στη βάση|κάτω από)\b.*$/i, '');
  if (s.length > 24) s = s.split(/\s+(and|και)\s+/)[0];
  cap = cap || 26;
  if (s.length > cap) s = s.slice(0, cap - 1).replace(/[\s,]+$/, '') + '…';
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function beachLengthChip(v) {
  // No \b after the unit: without the u flag \b treats Greek letters as
  // non-word characters, so '300 μ.' never matched.
  const m = String(v || '').match(/(\d[\d.,]*)\s*(km|χλμ|metres|meters|m|μ)(?![a-zα-ωά-ώ])/i);
  if (!m) return '';
  const km = /km|χλμ/i.test(m[2]);
  return m[1] + ' ' + (km ? (CURRENT_LANG === 'el' ? 'χλμ' : 'km') : (CURRENT_LANG === 'el' ? 'μ.' : 'm'));
}
function beachDepthChip(v) {
  const s = String(v || '').split(/\s*[—:,;·]\s*|\.\s/)[0].trim();
  if (/^drops?\b|shelves|steep|βαθαίνει απότομα/i.test(s)) return CURRENT_LANG === 'el' ? 'Απότομο βάθος' : 'Steep drop';
  const m = s.match(/^(very\s+)?(shallow|deep|shelving)\b/i);
  if (m) return m[0].charAt(0).toUpperCase() + m[0].slice(1).toLowerCase();
  return beachChipShort(s, 16);
}
function beachTag(b) {
  const f = (b.facilities || '') + ' ' + (b.facing || '');
  if (/only by boat|by boat/i.test(f)) return t('beach.tag.boat');
  if (/rope|ladder/i.test(f)) return t('beach.tag.rope');
  if (/^organised/i.test(b.facilities || '')) return t('beach.tag.org');
  if (/^none\b/i.test(b.facilities || '')) return t('beach.tag.none');
  return '';
}
function beachSplitDesc(d) {
  const parts = String(d || '').split(/(?<=[.!?;])\s+/);
  return [parts[0] || '', parts.slice(1).join(' ')];
}
function toggleBeachMore(btn) {
  const card = btn.closest('.beach-card');
  if (!card) return;
  const open = card.classList.toggle('open');
  btn.innerHTML = open ? `${t('beach.less')} ▴` : `${t('beach.more')} ▾`;
  if (open) track('beach_expand', { island: currentIslandKey || '', beach: card.getAttribute('data-beach') || '' });
}

/* ---- live wind -------------------------------------------------------------
   /api/wind is a Cloudflare Pages Function (functions/api/wind.js) that
   proxies MET Norway with an identifying User-Agent and caches 30 minutes
   at the edge. The client validates the shape, because on a deployment
   without Functions the SPA fallback would answer that URL with HTML.
   Nothing renders until real data arrives: the static rule stands alone. */
let _beachLive = null;
function beachIslandCentroid(data) {
  const pts = (data.beaches || []).filter(b => typeof b.lat === 'number' && typeof b.lng === 'number');
  if (!pts.length) return null;
  const lat = pts.reduce((a, b) => a + b.lat, 0) / pts.length;
  const lng = pts.reduce((a, b) => a + b.lng, 0) / pts.length;
  return { lat: Math.round(lat * 100) / 100, lng: Math.round(lng * 100) / 100 };
}
function beachLiveVerdict(b, live) {
  const w = beachWindRule(b);
  if (!live || !w) return null;
  const diff = Math.abs((((live.deg - w.deg) % 360) + 540) % 360 - 180);
  const onshore = diff <= 45;
  const force = beachBft(live.ms);
  // 45-90 degrees off: a strong wind along the shore still brings waves round, so don't promise flat water.
  const side = !onshore && diff <= 90 && force >= w.thr + 1;
  return { bad: onshore && force >= w.thr, side, onshore, force, thr: w.thr, from: beachDirWord(beachDirName(live.deg)) };
}
// The live line under the rule: force, direction and what it means for this beach.
function beachNowText(v) {
  if (!v) return '';
  return t(v.bad ? 'beach.now.bad' : v.side ? 'beach.now.side' : (v.onshore ? 'beach.now.on' : 'beach.now.off')).replace('{n}', String(v.force)).replace('{from}', v.from);
}
function beachLiveChipHtml(v) {
  if (!v) return '';
  const info = beachBftInfo(v.force);
  const fill = (s) => s.replace('{from}', v.from).replace('{n}', String(v.force)).replace('{word}', info.word.toLowerCase())
                       .replace('{sea}', info.sea).replace('{thr}', String(v.thr));
  const tip = v.bad ? fill(t('beach.live.tip.bad')) : v.side ? fill(t('beach.live.tip.side')) : (v.onshore ? fill(t('beach.live.tip.on')) : fill(t('beach.live.tip.off')));
  return `<span class="bc-chip ${v.bad ? 'now-bad' : v.side ? 'now-side' : 'now-ok'}" title="${tip.replace(/"/g, '&quot;')}"><span class="bc-livedot"></span>${v.bad ? t('beach.live.chop') : v.side ? t('beach.live.side') : t('beach.live.flat')}</span>`;
}
// «στη Μήλο», «στην Αμμουλιανή», «στον Πόρο», «στο Καστελλόριζο», «στους
// Παξούς», «στις Σπέτσες», «στα Κύθηρα» — article by gender, accusative
// name, and the ν before a vowel or κ/π/τ/ξ/ψ.
function elAtIsland(data) {
  const name = data.name_accusative_el || data.name_el || islandName(currentIslandKey);
  const g = data.gender_el || 'f';
  if (g === 'm') return 'στον ' + name;
  if (g === 'n') return 'στο ' + name;
  if (g === 'plm') return 'στους ' + name;
  if (g === 'plf') return 'στις ' + name;
  if (g === 'pln') return 'στα ' + name;
  const first = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').charAt(0).toLowerCase();
  return ('αεηιουωκπτξψ'.includes(first) ? 'στην ' : 'στη ') + name;
}
function renderBeachLive(live, data) {
  const strip = document.getElementById('beach-live');
  if (!strip) return;
  if (!live) { strip.hidden = true; return; }
  const f = beachBft(live.ms), info = beachBftInfo(f), from = beachDirName(live.deg);
  const when = new Date(live.t);
  const hhmm = isNaN(when) ? '' : when.toUTCString().slice(17, 22);
  const title = CURRENT_LANG === 'el'
    ? `Άνεμος ${elAtIsland(data)} τώρα`
    : t('beach.wind.title').replace('{island}', islandName(currentIslandKey));
  strip.innerHTML =
    `<div class="bc-live-arrow" style="transform:rotate(${live.deg + 180}deg);background:${info.swatch}33;color:${info.color}" title="${beachDirWord(from)}">➤</div>` +
    `<div class="bc-live-main"><div class="bc-live-k">${title}</div>` +
      `<div class="bc-live-v" style="color:${info.color}">${beachDirAbbr(from)} <span class="bc-bft-word">${f} Bft · ${info.word}</span> <span class="bc-live-sea">— ${info.sea}</span></div></div>` +
    `<div class="bc-live-src">${hhmm ? t('beach.wind.forecast').replace('{t}', hhmm) + ' · ' : ''}${t('beach.wind.credit')}</div>`;
  strip.hidden = false;
  // Live chips and the compass arrows, in place.
  document.querySelectorAll('#beach-list .beach-card').forEach((card, i) => {
    const b = (data.beaches || [])[i]; if (!b) return;
    const v = beachLiveVerdict(b, live);
    const slot = card.querySelector('.bc-live-slot');
    if (slot) slot.innerHTML = beachLiveChipHtml(v);
    const row = card.querySelector('.bc-wind');
    if (row && row.dataset.face !== undefined) {
      const svg = row.querySelector('.bc-compass');
      if (svg) svg.outerHTML = beachCompassSvg(Number(row.dataset.face), live.deg, f);
      row.classList.toggle('is-bad', !!(v && v.bad));
      const nowNote = row.querySelector('.bc-wind-now');
      if (nowNote) { nowNote.textContent = beachNowText(v); nowNote.hidden = !v; }
    }
  });
  track('wind_live', { island: currentIslandKey || '', bft: f });
}
function loadBeachLive(data) {
  _beachLive = null;
  const c = beachIslandCentroid(data);
  if (!c || !window.fetch) return;
  const key = currentIslandKey || '';
  fetch(`/api/wind?i=${encodeURIComponent(key)}&lat=${c.lat}&lon=${c.lng}`, { headers: { 'Accept': 'application/json' } })
    .then(r => (r.ok && /json/i.test(r.headers.get('content-type') || '')) ? r.json() : null)
    .then(j => {
      if (!j || typeof j.deg !== 'number' || typeof j.ms !== 'number') return;
      if (currentIslandKey !== key) return;   // navigated away meanwhile
      _beachLive = j;
      renderBeachLive(j, data);
    })
    .catch(() => {});
}

/* Renders the "Good for / Skip if" orientation block. Two short lists that
   help a reader self-select before reading the full guide. Only renders if
   data.suited_for is present (rolled out to thinner islands first). */
function buildSuitedForSection(data) {
  const sf = data.suited_for;
  if (!sf) return '';
  const lang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
  const escHtml = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const good = (lang === 'el' ? sf.good_el : sf.good) || [];
  const skip = (lang === 'el' ? sf.skip_el : sf.skip) || [];
  if (!good.length && !skip.length) return '';

  const goodTitle = lang === 'el' ? 'Ιδανικό για' : 'Good for';
  const skipTitle = lang === 'el' ? 'Σκέψου αλλιώς αν' : 'Maybe skip if';

  const li = (items) => items.map(x => `<li>${escHtml(x)}</li>`).join('');

  return `
    <div class="itin-suited">
      <div class="itin-suited-col itin-suited-good">
        <h3 class="itin-suited-title">${goodTitle}</h3>
        <ul>${li(good)}</ul>
      </div>
      <div class="itin-suited-col itin-suited-skip">
        <h3 class="itin-suited-title">${skipTitle}</h3>
        <ul>${li(skip)}</ul>
      </div>
    </div>`;
}

/* Renders audience pitches ("Naxos for families", "Milos for hikers", etc.)
   Mirrors the prerender's audience rendering so the SPA-loaded page matches
   what Google indexes. Each entry in data.audience is keyed by audience name
   ('families', 'couples', 'hikers'...) and contains markdown-light prose in
   'en' and 'el'. **Bold** subheaders become <strong>. */
function buildAudienceSections(data) {
  const audience = data.audience;
  if (!audience || typeof audience !== 'object') return '';

  const lang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
  const escHtml = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Label map — keep in sync with AUDIENCE_LABELS in tools/prerender.py.
  const AUDIENCE_LABELS = {
    families:   ['for families',           'για οικογένειες'],
    couples:    ['for couples',            'για ζευγάρια'],
    hikers:     ['for hikers',             'για πεζοπόρους'],
    solo:       ['for solo travelers',     'για όσους ταξιδεύουν μόνοι'],
    foodies:    ['for foodies',            'για καλοφαγάδες'],
    first_time: ['for first-time visitors','για πρώτη επίσκεψη'],
  };

  const name = (lang === 'el' && data.name_el) ? data.name_el : (data.name || '');

  const blocks = [];
  for (const key of Object.keys(audience)) {
    const entry = audience[key] || {};
    const text = (lang === 'el' ? entry.el : entry.en) || '';
    if (!text) continue;
    const labels = AUDIENCE_LABELS[key] || [key, key];
    const suffix = lang === 'el' ? labels[1] : labels[0];
    const heading = `${name} ${suffix}`;

    const paras = text.split(/\n\n+/).map(p => p.trim()).filter(Boolean);
    const htmlParas = paras.map(p => {
      const escaped = escHtml(p);
      return `<p>${escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</p>`;
    }).join('');

    blocks.push(
      `<section class="itin-audience" data-audience="${escHtml(key)}">
        <h2 class="itin-audience-title">${escHtml(heading)}</h2>
        ${htmlParas}
      </section>`
    );
  }
  return blocks.join('');
}

function buildGettingThereSection(data) {
  const gt = data.getting_there;
  if (!gt || !gt.pills) return '';

  const lang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
  const escHtml = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const title = t('getting_there.title');
  const tipLabel = t('getting_there.tip');
  const showMoreLabel = lang === 'el' ? 'Διαβάστε αναλυτικά →' : 'Read full route →';
  const showLessLabel = lang === 'el' ? '← Σύμπτυξη' : '← Show less';

  const pills = (lang === 'el' ? gt.pills_el : gt.pills) || [];
  const summary = (lang === 'el' ? gt.summary_el : gt.summary) || '';
  const tip = lang === 'el' ? gt.tip_el : gt.tip;

  const pillHtml = pills.length
    ? `<div class="itin-gt-pills">${pills.map(p => `<span class="itin-gt-pill">${escHtml(p)}</span>`).join('')}</div>`
    : '';

  // Detailed long-form content (for islands targeting "how to get to X" search
  // queries). When `getting_there.detailed` is present in the JSON, render the
  // SEO-targeted heading + full prose instead of the short summary + toggle.
  // Mirrors the prerender logic so the SPA view matches what Google sees.
  const detailedObj = gt.detailed || {};
  const detailedText = (lang === 'el' ? detailedObj.el : detailedObj.en) || '';
  if (detailedText) {
    // Markdown-light: blank-line-separated paragraphs, **bold** subheaders.
    const paras = detailedText.split(/\n\n+/).map(p => p.trim()).filter(Boolean);
    const htmlParas = paras.map(p => {
      // Escape first, then unescape the **bold** wrappers and replace with <strong>.
      // Doing it in this order means the user-facing text inside the bold can't
      // inject HTML, but the bold marker itself becomes proper markup.
      const escaped = escHtml(p);
      return `<p>${escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</p>`;
    }).join('');

    // SEO heading: literal target query in EN; gender-aware accusative in EL.
    const name = (lang === 'el' && data.name_el) ? data.name_el : (data.name || '');
    let heading;
    if (lang === 'en') {
      heading = `How to get to ${name}`;
    } else {
      const acc = data.name_accusative_el || name;
      const gender = (data.gender_el || 'f').toLowerCase();
      const prep = { f: 'στη', m: 'στον', n: 'στο', p: 'στα' }[gender] || 'στη';
      heading = `Πώς να πας ${prep} ${acc}`;
    }

    return `
      <section class="itin-getting-there">
        <h2 class="itin-getting-there-title">${escHtml(heading)}</h2>
        ${pillHtml}
        ${htmlParas}
      </section>`;
  }

  // Split the summary into lead (visible) + rest (collapsed). Accumulate
  // sentences into the lead until we have >= 80 chars, so we don't leave
  // a useless stub like "No airport." as the only visible text.
  let leadHtml = '';
  let restHtml = '';
  if (summary) {
    const tokens = summary.split(/([.!?:](?:\s+|$))/);
    const sentences = [];
    let buf = '';
    for (const tok of tokens) {
      buf += tok;
      if (/^[.!?:](\s+|$)/.test(tok)) { sentences.push(buf); buf = ''; }
    }
    if (buf) sentences.push(buf);
    let lead = '';
    let rest = '';
    for (let i = 0; i < sentences.length; i++) {
      if (lead.length >= 80) {
        rest = sentences.slice(i).join('').trim();
        break;
      }
      lead += sentences[i];
    }
    lead = lead.trimEnd();
    // Merge a trivially short "rest" back into the lead — no toggle needed.
    if (rest && rest.length < 60) {
      lead = (lead + ' ' + rest).trim();
      rest = '';
    }
    if (rest) {
      leadHtml = `<p class="itin-gt-summary itin-gt-lead">${escHtml(lead)}</p>`;
      restHtml = `<p class="itin-gt-summary itin-gt-rest">${escHtml(rest)}</p>`;
    } else {
      leadHtml = `<p class="itin-gt-summary itin-gt-lead">${escHtml(lead)}</p>`;
    }
  }
  const tipHtml = tip ? `<p class="itin-gt-tip"><strong>${escHtml(tipLabel)}:</strong> ${escHtml(tip)}</p>` : '';

  if (!pillHtml && !leadHtml) return '';

  // Fold only when the fold hides a real amount (~3 lines); a toggle that reveals one line costs a
  // click for nothing, so short rests and tips are shown in place.
  const hiddenLen = (restHtml ? restHtml.replace(/<[^>]+>/g, '').length : 0) + (tip ? String(tip).length + 10 : 0);
  if (hiddenLen && hiddenLen < 220) { leadHtml += restHtml + tipHtml; restHtml = ''; }
  const hasMore = hiddenLen >= 220;
  const moreBlock = hasMore
    ? `<div class="itin-gt-more" hidden>${restHtml}${tipHtml}</div>
       <button type="button" class="itin-gt-toggle"
               data-show="${escHtml(showMoreLabel)}"
               data-hide="${escHtml(showLessLabel)}"
               aria-expanded="false"
               onclick="toggleGettingThereMore(this)">${escHtml(showMoreLabel)}</button>`
    : '';

  return `
    <section class="itin-getting-there">
      <h2 class="itin-getting-there-title">${escHtml(title)}</h2>
      ${pillHtml}
      ${leadHtml}
      ${moreBlock}
    </section>`;
}

/* Toggle handler for the "Read full route" reveal. Toggles the .itin-gt-more
   block's hidden attribute and swaps the button label. Inline in script.js
   so it's available globally; not exposed via window.* because the onclick
   attribute resolves names from the global scope on click. */
function toggleGettingThereMore(btn) {
  const section = btn.closest('.itin-getting-there');
  if (!section) return;
  const more = section.querySelector('.itin-gt-more');
  if (!more) return;
  const expanded = !more.hasAttribute('hidden');
  if (expanded) {
    more.setAttribute('hidden', '');
    btn.setAttribute('aria-expanded', 'false');
    btn.textContent = btn.dataset.show;
  } else {
    more.removeAttribute('hidden');
    btn.setAttribute('aria-expanded', 'true');
    btn.textContent = btn.dataset.hide;
  }
}

/* ============================================================
   WHEN-TO-VISIT SECTION — 12-month grid + summary paragraph
   Renders only if data.when_to_visit is present.
============================================================ */
/* Photo credit badge — a tiny info dot in the corner that reveals the full
   CC attribution on click. Stops click propagation so it doesn't trigger the
   lightbox underneath. Returns empty string if no credit data present. */
function buildPhotoCredit(credit) {
  if (!credit || typeof credit !== 'object') return '';
  const artist = (credit.artist || '').replace(/"/g, '&quot;');
  const license = (credit.license || '').replace(/"/g, '&quot;');
  if (!artist && !license) return '';
  const pageUrl = credit.page_url || '';
  const text = artist
    ? (license ? `© ${artist} / ${license}` : `© ${artist}`)
    : license;
  const linkedText = pageUrl
    ? `<a href="${pageUrl}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">${text}</a>`
    : text;
  return `<button type="button" class="photo-credit-badge" aria-label="Image credit" onclick="event.stopPropagation();this.classList.toggle('open')">i<span class="photo-credit-text">${linkedText}</span></button>`;
}

/* Build an <img> tag that participates in the lightbox. Embeds credit
   metadata as data-* attributes so the lightbox can read them on click
   without traversing the DOM. */
function buildLightboxImg(src, alt, credit, extraClass, extraAttrs) {
  const safeSrc = (src || '').replace(/"/g, '&quot;');
  const safeAlt = (alt || '').replace(/"/g, '&quot;');
  const c = credit || {};
  const dataAttrs = [
    `data-credit-artist="${(c.artist || '').replace(/"/g, '&quot;')}"`,
    `data-credit-license="${(c.license || '').replace(/"/g, '&quot;')}"`,
    `data-credit-page-url="${(c.page_url || '').replace(/"/g, '&quot;')}"`,
  ].join(' ');
  const cls = `lightbox-img${extraClass ? ' ' + extraClass : ''}`;
  return `<img class="${cls}" src="${safeSrc}" alt="${safeAlt}" loading="lazy" ${dataAttrs}${extraAttrs ? ' ' + extraAttrs : ''}>`;
}

function buildWhenToVisitSection(data) {
  const w = data.when_to_visit;
  if (!w || !Array.isArray(w.months) || w.months.length !== 12) return '';

  const lang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
  const monthNames = lang === 'el'
    ? ['Ιαν','Φεβ','Μάρ','Απρ','Μάι','Ιούν','Ιούλ','Αύγ','Σεπ','Οκτ','Νοέ','Δεκ']
    : ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  // Build the ribbon: 12 colored cells, one per month. The `title` attribute
  // gives native browser tooltips on hover (desktop). Mobile users get the
  // vertical list (.wtv-vertical) instead, where labels are inline.
  // `limited: true` on a month adds the .wtv-limited modifier — visually
  // dims the cell and shows a "Limited service" prefix in the tooltip.
  const limitedLabel = lang === 'el'
    ? 'Περιορισμένη λειτουργία'
    : 'Limited service';
  const ribbonCells = w.months.map((m, i) => {
    const tag = (m.tag || 'ok').toLowerCase();
    const why = pickLang(m, 'why') || '';
    const isLimited = m.limited === true;
    const prefix = isLimited ? `${limitedLabel} — ` : '';
    const safeWhy = (prefix + why).replace(/"/g, '&quot;');
    const cls = `wtv-cell wtv-${tag}${isLimited ? ' wtv-limited' : ''}`;
    return `<div class="${cls}" title="${monthNames[i]} — ${safeWhy}" data-cap="${monthNames[i]} — ${safeWhy}" onclick="wtvShowCap(this)">${monthNames[i]}</div>`;
  }).join('');

  // "Highlights" line above the ribbon. Groups months by tag and renders
  // "Best: Jun, Sep · Great: Jul · Avoid: Oct–May" — the reader's actual
  // question is "when do I come?" and this answers it in one line.
  const monthAbbr = monthNames; // same array
  const tagGroups = { perfect: [], great: [], ok: [], avoid: [] };
  w.months.forEach((m, i) => {
    const tag = (m.tag || 'ok').toLowerCase();
    if (tagGroups[tag]) tagGroups[tag].push(i);
  });
  // Format a list of month indices into "Jun, Sep" or "Oct–May" (range)
  // if they're contiguous (handles year-wrap for avoid months).
  const fmtMonthList = (indices) => {
    if (!indices.length) return '';
    if (indices.length <= 3) {
      return indices.map(i => monthAbbr[i]).join(', ');
    }
    // Try a contiguous run; allow year-wrap (Oct, Nov, Dec, Jan, Feb...)
    const sorted = [...indices].sort((a, b) => a - b);
    // Check wrap: is there a gap in the middle larger than the gap end→start+12?
    let gapStart = -1, maxGap = 0;
    for (let i = 0; i < sorted.length - 1; i++) {
      const g = sorted[i+1] - sorted[i];
      if (g > maxGap) { maxGap = g; gapStart = i; }
    }
    const wrapGap = (12 - sorted[sorted.length-1] - 1) + sorted[0] + 1;
    if (maxGap === 1 && wrapGap > 1) {
      // Contiguous, no wrap: e.g. May–Sep
      return `${monthAbbr[sorted[0]]}–${monthAbbr[sorted[sorted.length-1]]}`;
    }
    if (maxGap > 1 && wrapGap === 1 && sorted.length === (12 - (maxGap - 1))) {
      // Wrap-around contiguous: e.g. Oct–May (everything except Jun–Sep)
      const first = sorted[gapStart + 1];
      const last = sorted[gapStart];
      return `${monthAbbr[first]}–${monthAbbr[last]}`;
    }
    // Fallback: comma list
    return sorted.map(i => monthAbbr[i]).join(', ');
  };
  const tagLabels = lang === 'el'
    ? { perfect: 'Άριστο', great: 'Καλό', ok: 'ΟΚ', avoid: 'Απόφυγε' }
    : { perfect: 'Best', great: 'Great', ok: 'OK', avoid: 'Avoid' };
  const highlightOrder = ['perfect', 'great', 'ok', 'avoid'];
  const highlightHtml = highlightOrder
    .filter(t => tagGroups[t].length)
    .map(t => `<span class="wtv-hl-item wtv-hl-${t}"><strong>${tagLabels[t]}:</strong> ${fmtMonthList(tagGroups[t])}</span>`)
    .join('<span class="wtv-hl-sep">·</span>');

  // Separate line for months with limited services — orthogonal to the
  // good/bad tag. An island can be a "Great" month AND have limited
  // service (shoulder season) OR can be "Avoid" but fully open (peak
  // crowds in August). This line is shown only if any month is flagged.
  const limitedIndices = [];
  w.months.forEach((m, i) => { if (m.limited === true) limitedIndices.push(i); });
  const limitedLine = limitedIndices.length
    ? `<div class="wtv-limited-note"><strong>${limitedLabel}:</strong> ${fmtMonthList(limitedIndices)}</div>`
    : '';

  // The coloured months and the legend already say which months are best; the
  // "Best: … · Great: …" text line repeated it (Oct 2026). Only the limited-service note stays.
  const highlightsBar = limitedLine;

  const summary = pickLang(w, 'summary') || '';
  const summaryHtml = summary ? `<p class="wtv-summary">${summary}</p>` : '';

  const tagsPresent = new Set(w.months.map(m => (m.tag || 'ok').toLowerCase()));
  const legend = highlightOrder
    .filter(t => tagsPresent.has(t))
    .map(t => `<span class="wtv-legend-item"><span class="wtv-legend-swatch wtv-${t}"></span>${tagLabels[t]}</span>`)
    .join('');

  // The 12-cell ribbon is used on ALL screen sizes (the old mobile 12-row
  // list was too verbose). Tapping/clicking a cell shows its caption in the
  // line below the ribbon — the touch equivalent of the desktop tooltip.
  const tapHint = lang === 'el' ? 'Πάτα έναν μήνα για λεπτομέρειες' : 'Tap a month for details';
  return `
    <details class="wtv-section" open>
      <summary class="wtv-title"><h2 style="margin:0;font:inherit;color:inherit">${t('wtv.title')}</h2></summary>
      ${summaryHtml}
      ${wtvLines(w, lang)}
      ${highlightsBar}
      <div class="wtv-ribbon-wrap">
        <div class="wtv-ribbon">
          ${ribbonCells}
        </div>
      </div>
      <div class="wtv-caption"><span class="wtv-caption-hint">${tapHint}</span></div>
      <div class="wtv-legend">${legend}</div>
    </details>`;
}

/* Tap/click handler for when-to-visit ribbon cells: shows the month's
   caption in the .wtv-caption line (mobile-friendly tooltip). */
function wtvShowCap(cell) {
  const section = cell.closest('.wtv-section');
  if (!section) return;
  const cap = section.querySelector('.wtv-caption');
  if (!cap) return;
  section.querySelectorAll('.wtv-cell.wtv-sel').forEach(c => c.classList.remove('wtv-sel'));
  cell.classList.add('wtv-sel');
  cap.textContent = cell.dataset.cap || '';
}

/* ============================================================
   LOCAL & SEASONAL SECTION
   Renders only if specialties / crafts / festivals are present.
============================================================ */
/* ============================================================
   "Islands like this one" — similarity recommendations
   ------------------------------------------------------------
   Computes a weighted distance over scores, character flags,
   group, and rough size. Returns the N closest matches.
   Renders a card grid below the main island content.
============================================================ */
/* ------------------------------------------------------------
   Archetype profile — derives 7 latent vibe scores from raw
   fields. This captures things like "remote outpost", "tiny
   weekend escape", "big working island" that aren't in any
   single field but emerge from combinations.
   Each archetype is 0..1.
   ------------------------------------------------------------ */
function islandArchetypes(x) {
  const pop      = x.pop || 1;
  const area     = x.area || 50;
  const beach    = x.beach || 0;
  const hist     = x.hist || 0;
  const night    = x.night || 0;
  const access   = x.access || 0;
  const drama    = !!x.drama;
  const hiking   = !!x.hiking;
  const chora    = !!x.chora;

  // Remote outpost — hard to reach + small permanent population.
  // Captures: Agios Efstratios, Kastellorizo, Gavdos, Anafi, Psara.
  const remote = Math.max(0, (3 - access)) / 3 * 0.6
               + Math.max(0, (1000 - pop)) / 1000 * 0.4;

  // Tiny weekend escape — small footprint, easy day-trip-able.
  // Captures: Agistri, Ammouliani, Schoinoussa, Therasia, Donousa.
  const tiny = Math.max(0, (40 - area)) / 40 * 0.5
             + Math.max(0, (2500 - pop)) / 2500 * 0.5;

  // Party — high nightlife AND large enough to actually host a scene.
  // Sleepy island with one beach bar shouldn't score as "party".
  const party = (night / 5) * (pop > 5000 ? 1 : pop / 5000);

  // Big working island — substantial population & area, real life beyond tourism.
  // Captures: Lesvos, Chios, Samos, Crete regions, Kefalonia, Rhodes.
  const working = (Math.min(pop / 30000, 1) + Math.min(area / 500, 1)) / 2;

  // Postcard / aesthetic — dramatic landscape, beautiful chora, top beach scores.
  // Captures: Santorini, Folegandros, Anafi, Symi, Sikinos.
  const postcard = (drama ? 0.4 : 0)
                 + beach / 5 * 0.3
                 + (chora ? 0.2 : 0)
                 + Math.max(0, (300 - area)) / 300 * 0.1;

  // Active / nature-driven — hiking flag is the main signal.
  // Captures: Andros, Crete (Chania/Lasithi), Ikaria, Naxos hinterland.
  const active = (hiking ? 0.6 : 0)
               + (drama ? 0.2 : 0)
               + Math.max(0, (3 - night)) / 3 * 0.2;

  // Historic depth — high history score, especially with chora preserved.
  const historic = (hist / 5) * (chora || hist >= 4 ? 1.0 : 0.5);

  return { remote, tiny, party, working, postcard, active, historic };
}

/* ------------------------------------------------------------
   Distance function — archetype-first.
   Primary signal: Euclidean distance over the 7 archetypes,
   weighted up by how strongly the TARGET expresses each one
   (an island that's mostly "remote" cares most about other
   islands' remote score).
   Secondary: small bonuses for same ferry region and proximity.
   ------------------------------------------------------------ */
function similarIslandDistance(target, candidate, targetArc) {
  const a = target;
  const b = candidate;
  const arcA = targetArc;          // pre-computed once per call to findSimilarIslands
  const arcB = islandArchetypes(b);

  // Weighted Euclidean over archetypes
  let arcSum = 0;
  Object.keys(arcA).forEach(k => {
    const gap = arcA[k] - arcB[k];
    const weight = 1.0 + arcA[k] * 1.5;   // 1.0 (target weak in k) → 2.5 (target strong)
    arcSum += gap * gap * weight;
  });
  let d = Math.sqrt(arcSum) * 2.5;

  // Small character-flag mismatch penalty (catches edge cases archetypes miss)
  ['drama', 'hiking', 'chora', 'sailing', 'springs'].forEach(f => {
    if (!!a[f] !== !!b[f]) d += 0.15;
  });

  // Same ferry region — modest bonus (NOT dominant — that was the old bug)
  if (a.island_group && a.island_group === b.island_group) d -= 0.4;

  // Geographic proximity — gentle factor, capped low so it never dominates archetype
  if (a.lat && a.lng && b.lat && b.lng) {
    const dLat = (a.lat - b.lat) * 111;
    const dLng = (a.lng - b.lng) * 111 * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180);
    const km = Math.sqrt(dLat * dLat + dLng * dLng);
    d += Math.min(km / 500, 0.6);   // saturates at 0.6 — purely a tie-breaker
  }

  return d;
}

function findSimilarIslands(key, count = 4) {
  const target = ISLANDS_DATA[key];
  if (!target) return [];
  const targetArc = islandArchetypes(target);
  const scored = Object.keys(ISLANDS_DATA)
    .filter(k => k !== key)
    .map(k => ({ key: k, dist: similarIslandDistance(target, ISLANDS_DATA[k], targetArc) }));
  scored.sort((a, b) => a.dist - b.dist);
  return scored.slice(0, count).map(s => s.key);
}

// Build a short reason tagline highlighting why this island matches
function similarReasonTags(srcKey, dstKey) {
  const a = ISLANDS_DATA[srcKey], b = ISLANDS_DATA[dstKey];
  if (!a || !b) return '';
  const lang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
  const tags = [];

  // Lead with the strongest shared archetype — this is what's actually
  // driving the match in the new algorithm. Threshold of 0.45 means
  // "both score meaningfully on this dimension".
  const arcA = islandArchetypes(a);
  const arcB = islandArchetypes(b);
  const archetypeLabels = {
    remote:   { en: 'remote outpost',     el: 'απομακρυσμένο' },
    tiny:     { en: 'tiny escape',        el: 'μικρό καταφύγιο' },
    party:    { en: 'lively scene',       el: 'ζωντανή σκηνή' },
    working:  { en: 'lived-in island',    el: 'πραγματικό νησί' },
    postcard: { en: 'postcard beauty',    el: 'ομορφιά καρτ-ποστάλ' },
    active:   { en: 'hiking & nature',    el: 'πεζοπορία & φύση' },
    historic: { en: 'rich history',       el: 'πλούσια ιστορία' },
  };
  // Sort archetypes by combined strength (min of the two scores → "shared min")
  const sharedStrength = Object.keys(arcA).map(k => ({
    key: k,
    strength: Math.min(arcA[k], arcB[k])
  })).sort((x, y) => y.strength - x.strength);

  sharedStrength.forEach(s => {
    if (s.strength >= 0.45 && tags.length < 2) {
      tags.push(archetypeLabels[s.key][lang]);
    }
  });

  // Add ferry region if shared — useful logistical info
  if (a.island_group && a.island_group === b.island_group && tags.length < 3) {
    tags.push(t(`group.${a.island_group.toLowerCase().replace(/\s+/g,'')}`) || a.island_group);
  }

  // Shared character flags as additional flavour (only if rare-vibe match)
  const charLabels = {
    drama:   { en: 'dramatic',  el: 'δραματικό' },
    hiking:  { en: 'hiking',    el: 'πεζοπορία' },
    chora:   { en: 'chora',     el: 'χώρα' },
    sailing: { en: 'sailing',   el: 'ιστιοπλοΐα' },
    springs: { en: 'springs',   el: 'ιαματικά' },
  };
  Object.keys(charLabels).forEach(f => {
    if (a[f] && b[f] && tags.length < 3) {
      const label = charLabels[f][lang];
      if (!tags.includes(label)) tags.push(label);
    }
  });

  // Last-resort fallback — "similar size" if nothing else fits
  if (tags.length === 0) {
    const aArea = a.area || 50, bArea = b.area || 50;
    const ratio = Math.max(aArea, bArea) / Math.max(Math.min(aArea, bArea), 1);
    if (ratio < 2.5) {
      const bracket = aArea < 30 ? (lang === 'el' ? 'μικρό νησί' : 'small island')
                    : aArea < 200 ? (lang === 'el' ? 'μεσαίο νησί' : 'mid-sized island')
                    : (lang === 'el' ? 'μεγάλο νησί' : 'large island');
      tags.push(bracket);
    }
  }

  return tags.slice(0, 3).join(' · ');
}

function buildSimilarIslandsSection(key) {
  if (!key || !ISLANDS_DATA[key]) return '';
  const matches = findSimilarIslands(key, 4);
  if (!matches.length) return '';
  const cards = matches.map(matchKey => {
    const m = ISLANDS_DATA[matchKey];
    const reason = similarReasonTags(key, matchKey);
    const score = (m.total || 0).toFixed(1);
    const hero = (typeof HERO_PHOTOS !== 'undefined' && HERO_PHOTOS[matchKey]) || {};
    const href = ((typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? '/el/island/' : '/island/') + matchKey + '/';
    return `<a class="similar-card" data-k="${matchKey}" href="${href}" onclick="if(!(event.metaKey||event.ctrlKey||event.shiftKey)){navigateTo('island','${matchKey}');return false;}">
      <div class="similar-card-img">${hero.url ? `<img src="${thumbUrl(hero.url)}" alt="" loading="lazy">` : ''}<div class="similar-card-score">${scoreHtml(score)}</div></div>
      <div class="similar-card-name">${islandName(matchKey)}</div>
      <div class="similar-card-reason">${reason}</div>
    </a>`;
  }).join('');
  return `<section class="similar-section">
    <h2 class="similar-title">${t('similar.title')}</h2>
    <p class="similar-intro">${t('similar.intro')}</p>
    <div class="similar-grid">${cards}</div>
  </section>`;
}

function buildLocalSection(data) {
  const specs = data.specialties || [];
  const crafts = data.crafts || [];
  const fests = data.festivals || [];
  if (!specs.length && !crafts.length && !fests.length) return '';

  const renderItem = (item) => {
    const name = pickLang(item, 'name') || '';
    const desc = pickLang(item, 'desc') || '';
    const when = pickLang(item, 'when') || '';
    const whenHtml = when ? `<span class="local-when">${when}</span>` : '';
    // Two possible image fields:
    //   item.photo = large landscape (Wikimedia) — renders as banner with credit
    //   item.image = small 80px square thumb (legacy)
    const photo = item.photo || '';
    const image = item.image || '';
    let imageHtml = '';
    let wrapClass = 'local-item';
    if (photo) {
      imageHtml = `<div class="local-item-photo-wrap">${buildLightboxImg(photo, name, item.photo_credit, 'local-item-photo', 'onerror="this.parentElement.parentElement.style.display=\'none\'"')}${buildPhotoCredit(item.photo_credit)}</div>`;
      wrapClass = 'local-item local-item-with-photo';
    } else if (image) {
      imageHtml = `<img class="local-item-image" src="${image}" alt="${name.replace(/"/g, '&quot;')}" loading="lazy" width="80" height="80">`;
      wrapClass = 'local-item local-item-with-image';
    }
    return `
      <div class="${wrapClass}">
        ${imageHtml}
        <div class="local-item-text">
          <div class="local-item-name">${name}${whenHtml}</div>
          ${desc ? `<div class="local-item-desc">${desc}</div>` : ''}
        </div>
      </div>`;
  };

  const block = (title, items, icon) => items.length ? `
    <div class="local-block">
      <h3 class="local-heading"><span class="local-icon">${icon}</span>${title}</h3>
      <div class="local-items">${items.map(renderItem).join('')}</div>
    </div>` : '';

  return `
    <div class="local-section" id="local">
      <h2 class="local-section-title">${t('local.section_title')}</h2>
      ${block(t('local.specialties'), specs, '🍽')}
      ${block(t('local.crafts'), crafts, '🧵')}
      ${block(t('local.festivals'), fests, '🎉')}
      ${FESTIVAL_INDEX[data.key] ? `<p class="local-more"><a href="${(typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? '/el' : ''}/festivals/${data.key}/">${t('local.festivals_all').replace('{n}', FESTIVAL_INDEX[data.key])}</a></p>` : ''}
    </div>`;
}

/* ============================================================
   BEACH PHOTOS — Cloudinary URLs only (fast, no API calls)
============================================================ */
// Legacy commons field support: if a beach has 'commons' but no 'photo',
// hide the placeholder since we no longer fetch from Wikimedia.
async function loadBeachPhotos(beaches) {
  for (let i = 0; i < beaches.length; i++) {
    const b = beaches[i];
    if (b.photo) continue;
    const wrap = document.getElementById(`beach-photo-${i}-wrap`);
    if (wrap) wrap.style.display = 'none';
  }
}

/* ============================================================
   DAY FILTER
============================================================ */
function filterItinDay(day) {
  itinActiveDay = day;
  if (window._itinRegroup) setTimeout(() => window._itinRegroup(), 0);
  // Picking a day opens it if the phone layout had folded it.
  if (day !== 'all') { const c = document.getElementById(`itin-day-card-${day}`); if (c && c.classList.contains('is-folded')) { c.classList.remove('is-folded'); } }
  document.querySelectorAll('.itin-day-btn').forEach(btn => {
    const isActive = String(btn.dataset.day) === String(day);
    btn.classList.toggle('active', isActive);
    // Active state is handled by CSS (.itin-day-btn.active) — no inline override
    btn.style.background = '';
  });
  document.querySelectorAll('.itin-day-card').forEach(card => {
    card.style.display = (day === 'all' || card.id === `itin-day-card-${day}`) ? '' : 'none';
  });
  Object.entries(itinRouteLayers).forEach(([d, layers]) => {
    layers.forEach(l => {
      if (day === 'all' || String(d) === String(day)) l.addTo(itineraryMapInstance);
      else itineraryMapInstance.removeLayer(l);
    });
  });
  Object.entries(itinMarkerLayers).forEach(([d, markers]) => {
    markers.forEach(m => {
      if (day === 'all' || String(d) === String(day)) m.addTo(itineraryMapInstance);
      else itineraryMapInstance.removeLayer(m);
    });
  });
  // Beach markers: only visible on "All days" view (they're island-wide POIs, not per-day)
  itinBeachMarkers.forEach(m => {
    if (day === 'all') m.addTo(itineraryMapInstance);
    else itineraryMapInstance.removeLayer(m);
  });
  if (!itineraryMapInstance) return;
  if (day === 'all') {
    const allKeys = Object.keys(itinRouteLayers);
    if (!allKeys.length) return;
    const allCoords = allKeys.flatMap(d =>
      (itinRouteLayers[d][0]?.getLatLngs() || []).flat()
    );
    if (allCoords.length) itineraryMapInstance.fitBounds(L.latLngBounds(allCoords), { paddingTopLeft: [30, 64], paddingBottomRight: [30, 30] });
  } else {
    const layers = itinRouteLayers[day];
    if (layers && layers[0]) {
      const coords = layers[0].getLatLngs().flat();
      if (coords.length) itineraryMapInstance.fitBounds(L.latLngBounds(coords), { paddingTopLeft: [50, 70], paddingBottomRight: [50, 50] });
    }
  }
}

/* ============================================================
   POI ICONS
============================================================ */
// Full canonical taxonomy of stop types (matches data/migration spec)
const POI_EMOJIS = {
  beach:      '🏖️',
  village:    '🏘',
  harbour:    '⚓',
  city:       '🏙',
  museum:     '🏛️',
  restaurant: '🍽',
  nature:     '🌿',
  castle:     '🏰',
  church:     '⛪',
  viewpoint:  '🔭',
  ruin:       '🏛',
  departure:  '🚢',
  monastery:  '☧',
  arrival:    '🚢',
  spa:        '♨️',
  winery:     '🍷',
  distillery: '🥃',
  waterfall:  '💧',
  airport:    '✈️',
  port:       '⛴️',
};

// Zoom threshold below which markers render as small colored dots (cleaner overview),
// at-or-above renders as full emoji badges.
const POI_EMOJI_ZOOM = 11;

function poiIcon(type, color, mode, dayNum) {
  // mode: 'emoji' | 'dot'  (default 'emoji' for back-compat)
  // dayNum: optional integer (1-N). Renders a small numbered badge at the
  // top-right of the emoji marker so users can see day sequence at a glance.
  // Omitted in dot mode (markers are too small for a readable number).
  if (mode === 'dot') {
    return `<div style="width:10px;height:10px;border-radius:50%;background:${color};border:2px solid white;box-shadow:0 1px 3px rgba(0,0,0,.4)"></div>`;
  }
  const emoji = POI_EMOJIS[type] || '📍';
  // Day-number badge: small white-bordered pill in the day's color at top-right.
  // Positioned absolutely inside the 32×32 marker; uses pointer-events:none so it
  // doesn't intercept clicks meant for the marker itself.
  const badge = (typeof dayNum === 'number' && dayNum > 0)
    ? `<span style="position:absolute;top:-3px;right:-3px;background:${color};color:#fff;font:800 12px/1 system-ui,-apple-system,sans-serif;width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4);pointer-events:none;text-shadow:0 1px 1px rgba(0,0,0,.35);z-index:2;">${dayNum}</span>`
    : '';
  return `<div style="position:relative;font-size:22px;line-height:1;filter:drop-shadow(0 1px 3px rgba(0,0,0,.5));text-align:center;width:32px;height:32px;display:flex;align-items:center;justify-content:center;background:white;border-radius:50%;border:2px solid ${color};box-shadow:0 2px 6px rgba(0,0,0,.25);">${emoji}${badge}</div>`;
}

// Build a divIcon for a stop at the given mode (kept as one helper so the
// marker creation site and the zoom-handler stay in sync on size/anchor).
function poiDivIcon(type, color, mode, dayNum) {
  const isDot = mode === 'dot';
  return L.divIcon({
    className: 'custom-marker',
    html: poiIcon(type, color, mode, dayNum),
    iconSize:   isDot ? [14, 14] : [32, 32],
    iconAnchor: isDot ? [7, 7]   : [16, 16],
  });
}

/* ============================================================
   OSRM ROAD ROUTING
============================================================ */
function itinRoutePieces(ll, boat) {
  // Road route for an itinerary day, split where the trip is really by boat:
  // a stop flagged "by boat", a stop the road router can't reach (snaps >500 m away),
  // or a leg whose road detour is >4x the straight distance (e.g. via the mainland).
  function hav(a, b) {
    var t = Math.PI / 180, dLa = (b[0] - a[0]) * t, dLo = (b[1] - a[1]) * t;
    var x = Math.sin(dLa / 2) * Math.sin(dLa / 2) + Math.cos(a[0] * t) * Math.cos(b[0] * t) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
    return 12742000 * Math.asin(Math.sqrt(x));
  }
  function osrm(pts) {
    if (pts.length < 2) return Promise.resolve(null);
    var q = pts.map(function (p) { return p[1] + ',' + p[0]; }).join(';');
    return fetch('https://router.project-osrm.org/route/v1/driving/' + q + '?overview=full&geometries=geojson')
      .then(function (r) { return r.json(); }).catch(function () { return null; });
  }
  function line(j, pts) {
    return (j && j.routes && j.routes[0]) ? j.routes[0].geometry.coordinates.map(function (c) { return [c[1], c[0]]; }) : pts;
  }
  return osrm(ll).then(function (j) {
    var ok = j && j.routes && j.routes[0] && j.waypoints, sea = [];
    for (var i = 0; i < ll.length - 1; i++) {
      var s = !!(boat && boat[i + 1]);
      if (!s && ok) {
        var leg = j.routes[0].legs[i].distance;
        s = j.waypoints[i].distance > 500 || j.waypoints[i + 1].distance > 500 || leg > 4 * hav(ll[i], ll[i + 1]) + 3000;
      }
      sea.push(s);
    }
    if (sea.indexOf(true) < 0) return [{ c: line(j, ll), sea: false }];
    var out = [], runs = [], run = [ll[0]];
    for (var k = 0; k < sea.length; k++) {
      if (sea[k]) {
        if (run.length > 1) runs.push(run);
        out.push({ c: [ll[k], ll[k + 1]], sea: true });
        run = [ll[k + 1]];
      } else run.push(ll[k + 1]);
    }
    if (run.length > 1) runs.push(run);
    return Promise.all(runs.map(function (r) { return osrm(r).then(function (jj) { return { c: line(jj, r), sea: false }; }); }))
      .then(function (land) { return out.concat(land); });
  });
}

async function fetchOSRMRoute(coords) {
  const coordStr = coords.map(c => `${c[1]},${c[0]}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url);
    const data = await res.json();
    if (data.routes && data.routes[0]) {
      return data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);
    }
  } catch(e) { console.warn('OSRM fallback', e); }
  return coords;
}

/* ============================================================
   ITINERARY MAP INIT — accepts days array from JSON
============================================================ */
// Douglas–Peucker simplification for a [lat,lng] path. The OSRM route has very
// dense vertices; when we offset the line (to separate overlapping days) those
// tiny wiggles make the offset line overshoot and look crooked/lumpy. Thinning
// the path first keeps the road shape but gives clean parallel offsets.
function _perpDistDeg(p, a, b) {
  const x = p[1], y = p[0], x1 = a[1], y1 = a[0], x2 = b[1], y2 = b[0];
  const dx = x2 - x1, dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(x - x1, y - y1);
  let t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}
function simplifyPath(pts, eps) {
  if (!pts || pts.length < 3) return pts || [];
  let dmax = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = _perpDistDeg(pts[i], pts[0], pts[pts.length - 1]);
    if (d > dmax) { dmax = d; idx = i; }
  }
  if (dmax > eps) {
    const left = simplifyPath(pts.slice(0, idx + 1), eps);
    const right = simplifyPath(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [pts[0], pts[pts.length - 1]];
}

async function initItineraryMap(days, beaches = []) {
  const mapEl = document.getElementById('itin-map');
  if (!mapEl) return;
  if (itineraryMapInstance) { itineraryMapInstance.remove(); itineraryMapInstance = null; }
  itinRouteLayers = {};
  itinMarkerLayers = {};

  itineraryMapInstance = L.map(mapEl, { zoomControl: true, attributionControl: true });
  addThemeAwareTiles(itineraryMapInstance, { maxZoom: 16, defaultLayer: 'satellite' });
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(itineraryMapInstance);

  // Stops without coordinates are intentional (a boat onward, a generic
  // 'departure') — they stay in the text itinerary but get no pin, so they
  // must be filtered out of bounds/route/marker maths.
  const hasPin = s => s && s.lat != null && s.lng != null;
  const stopCoords = days.flatMap(d => d.stops.filter(hasPin).map(s => [s.lat, s.lng]));
  const beachCoords = beaches.filter(b => b.lat && b.lng).map(b => [b.lat, b.lng]);
  const allCoords = [...stopCoords, ...beachCoords];
  if (allCoords.length) itineraryMapInstance.fitBounds(L.latLngBounds(allCoords), { paddingTopLeft: [30, 64], paddingBottomRight: [30, 30] });

  for (const day of days) {
    itinRouteLayers[day.day] = [];
    itinMarkerLayers[day.day] = [];

    const pinned = day.stops.filter(hasPin);
    const pieces = await itinRoutePieces(pinned.map(s => [s.lat, s.lng]), pinned.map(s => s.by === 'boat'));
    // Road legs: thin the dense OSRM path (~40m tolerance) so lines stay smooth.
    // Overlapping days are told apart by a staggered dash (restyleItinRoutes), so
    // no geometry is moved off the road. Boat legs: a dotted line across the sea.
    for (const pc of pieces) {
      const pl = pc.sea
        ? L.polyline(pc.c, { color: day.color, weight: 3, opacity: 0.85, dashArray: '1 9', lineCap: 'round' })
        : L.polyline(simplifyPath(pc.c, 0.0004), { color: day.color, weight: 5, opacity: 0.9, lineJoin: 'round' });
      pl._sea = pc.sea;
      pl.addTo(itineraryMapInstance);
      itinRouteLayers[day.day].push(pl);
    }

    day.stops.forEach((stop, i) => {
      if (!hasPin(stop)) return;   // no pin requested for this stop
      // Itinerary popups: pull EL fields when on /el/, fall back to EN if a
      // particular field hasn't been translated for this island yet.
      const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
      const stopName = (isEl && stop.name_el) ? stop.name_el : stop.name;
      const stopDesc = (isEl && stop.desc_el) ? stop.desc_el : stop.desc;
      const nameHtml = stop.wiki
        ? `<a href="${stop.wiki}" target="_blank" rel="noopener" style="color:${day.color};font-weight:700">${stopName}</a>`
        : `<strong>${stopName}</strong>`;
      // Stop-type labels (beach / village / castle / …) translated for popup headers
      const TYPE_LABELS_EL = {
        beach:'Παραλία', village:'Χωριό', harbour:'Λιμάνι', city:'Πόλη',
        restaurant:'Εστιατόριο', museum:'Μουσείο', nature:'Φύση',
        castle:'Κάστρο', church:'Εκκλησία', viewpoint:'Θέα', ruin:'Ερείπια',
        departure:'Αναχώρηση', monastery:'Μοναστήρι', spa:'Ιαματικά',
        arrival:'Άφιξη', winery:'Οινοποιείο', distillery:'Αποστακτήριο',
        waterfall:'Καταρράκτης', airport:'Αεροδρόμιο', port:'Λιμάνι'
      };
      const typeLabel = isEl
        ? (TYPE_LABELS_EL[stop.type] || 'Στάση')
        : (stop.type ? stop.type.charAt(0).toUpperCase() + stop.type.slice(1) : 'Stop');
      const photoLine = stop.photo
        ? `<div style="position:relative;margin-top:8px">${buildLightboxImg(stop.photo, stopName, stop.photo_credit, '', 'style="width:100%;height:120px;object-fit:cover;border-radius:6px;display:block" onerror="this.parentElement.style.display=\'none\'"')}${buildPhotoCredit(stop.photo_credit)}</div>`
        : '';
      const stopType = stop.type || 'village';
      // Icon-only type: arrival/departure describe a day-role, not a place, so
      // resolve their marker to ✈️ vs ⛴️ by the stop name (most island arrivals
      // and departures are by ferry — only real airports get the plane). The
      // popup label still uses stop.type ("Arrival"/"Departure").
      let iconType = stopType;
      if (iconType === 'arrival' || iconType === 'departure') {
        iconType = /airport|αεροδρ|flight/i.test(stop.name || '') ? 'airport' : 'port';
      }
      const initialMode = itineraryMapInstance.getZoom() >= POI_EMOJI_ZOOM ? 'emoji' : 'dot';
      // Badge shows the stop's sequence within its day (1..N), not the day number,
      // so a 5-stop day reads 1·2·3·4·5 in walking order.
      const stopNum = i + 1;
      // Popup-header words ("Day"/"Stop") also switch language
      const dayWord = isEl ? 'Ημέρα' : 'Day';
      const stopWord = isEl ? 'Στάση' : 'Stop';
      const marker = L.marker([stop.lat, stop.lng], { icon: poiDivIcon(iconType, day.color, initialMode, stopNum) })
        .addTo(itineraryMapInstance)
        .bindPopup(`<div style="min-width:200px;font-family:sans-serif"><div style="font-size:10px;font-weight:700;color:${day.color};text-transform:uppercase;letter-spacing:.6px;margin-bottom:5px">${dayWord} ${day.day} · ${stopWord} ${stopNum} · ${typeLabel}</div>${nameHtml}<p style="font-size:12px;color:#555;margin:6px 0 0;line-height:1.55">${stopDesc}</p>${photoLine}</div>`);
      // Stash the metadata on the marker so the zoom handler can re-render the icon
      marker._poiType = iconType;
      marker._poiColor = day.color;
      marker._poiDay = stopNum;
      { const pe = marker.getElement(); if (pe) pe.setAttribute('aria-label', `${dayWord} ${day.day}, ${stopWord} ${stopNum}: ${stopName}`); }
      marker._poiName = stopName; marker._poiDayKey = day.day; marker._poiDayColor = day.color;
      // Bind direct click handler on lightbox images inside this popup once it opens.
      // Document-level delegation can be intercepted by Leaflet's internal handlers,
      // so direct binding is the most reliable path inside popup content.
      marker.on('popupopen', function(ev) {
        const popupNode = ev.popup.getElement();
        if (!popupNode) return;
        popupNode.querySelectorAll('img.lightbox-img').forEach(function(img) {
          if (img.dataset.lightboxBound) return;
          img.dataset.lightboxBound = '1';
          img.addEventListener('click', function(e) {
            e.preventDefault();
            e.stopPropagation();
            if (window.openLightbox) window.openLightbox(img);
          });
        });
      });
      itinMarkerLayers[day.day].push(marker);
    });
  }

  // Beach markers: separate always-visible layer (doesn't belong to any day)
  // Shown when "All days" is active; hidden when a specific day is selected.
  itinBeachMarkers = [];
  const BEACH_COLOR = '#0B8FAC';
  const initialBeachMode = itineraryMapInstance.getZoom() >= POI_EMOJI_ZOOM ? 'emoji' : 'dot';
  beaches.forEach(b => {
    if (!b.lat || !b.lng) return;
    const name = pickLang(b, 'name');
    const desc = pickLang(b, 'desc');
    const type = pickLang(b, 'type');
    const popupHtml = `<div style="min-width:200px;font-family:sans-serif">
      <div style="font-size:10px;font-weight:700;color:${BEACH_COLOR};text-transform:uppercase;letter-spacing:.6px;margin-bottom:5px">${t('detail.beach')}</div>
      <strong>${name}</strong>
      ${type ? `<div style="font-size:11px;color:#777;margin-top:2px">${type}</div>` : ''}
      <p style="font-size:12px;color:#555;margin:6px 0 0;line-height:1.55">${desc}</p>
    </div>`;
    const marker = L.marker([b.lat, b.lng], { icon: poiDivIcon('beach', BEACH_COLOR, initialBeachMode), zIndexOffset: -100 })
      .addTo(itineraryMapInstance)
      .bindPopup(popupHtml);
    marker._poiType = 'beach';
    marker._poiColor = BEACH_COLOR;
    { const pe = marker.getElement(); if (pe) pe.setAttribute('aria-label', String(name).replace(/<[^>]+>/g, '')); }
    marker._poiName = name; marker._isBeach = true;
    itinBeachMarkers.push(marker);
  });

  // Zoom-based icon mode: render dots when zoomed out (less clutter), emojis when zoomed in.
  // Route lines use a fixed pixel weight, so on zoom-out the island shrinks but
  // the lines don't — they read as thick bands (worse with the parallel offsets).
  // Scale both weight and the per-day offset with zoom so lines stay proportional:
  // thin + tightly bundled when zoomed out, thicker + more separated when zoomed in.
  function restyleItinRoutes() {
    const z = itineraryMapInstance.getZoom();
    const weight = Math.max(2, Math.min(5, (z - 6) * 0.65));
    const N = Math.max(1, days.length);
    // Distinguish overlapping days WITHOUT moving the line off the road. Earlier
    // we offset each line perpendicular, but that curls/loops at switchbacks and
    // out-and-back legs. Instead, draw each day dashed at ~50% duty and stagger
    // the phase per day: on a shared road the colors interleave, and a solo road
    // still reads as a clean dashed line. Lines stay exactly on the road.
    const cycle = Math.max(14, weight * 4);
    const dash = `${(cycle / 2).toFixed(1)}, ${(cycle / 2).toFixed(1)}`;
    days.forEach((d, idx) => {
      const dashOffset = ((cycle / N) * idx).toFixed(1);
      (itinRouteLayers[d.day] || []).forEach(pl => {
        if (pl._sea) { pl.setStyle({ weight: Math.max(2, weight - 1) }); return; }   // boat legs keep their dots
        pl.setStyle({ weight, dashArray: dash, dashOffset, lineCap: 'butt' });
      });
    });
  }
  restyleItinRoutes();

  // Only re-render icons when crossing the threshold to avoid thrash on small zoom changes.
  let _lastPoiMode = itineraryMapInstance.getZoom() >= POI_EMOJI_ZOOM ? 'emoji' : 'dot';
  itineraryMapInstance.on('zoomend', () => {
    restyleItinRoutes();
    const mode = itineraryMapInstance.getZoom() >= POI_EMOJI_ZOOM ? 'emoji' : 'dot';
    if (mode === _lastPoiMode) return;
    _lastPoiMode = mode;
    Object.values(itinMarkerLayers).forEach(arr => {
      arr.forEach(m => {
        if (m._poiType) m.setIcon(poiDivIcon(m._poiType, m._poiColor, mode, m._poiDay));
      });
    });
    itinBeachMarkers.forEach(m => {
      // Beaches have no _poiDay (no badge needed) — passing undefined is fine.
      if (m._poiType) m.setIcon(poiDivIcon(m._poiType, m._poiColor, mode, m._poiDay));
    });
  });

  // Overlapping markers -> one pin (Oct 2026). Most days start or end in the main town, so 5-8
  // markers used to pile up there and only the top one could be tapped. Markers closer than about a
  // marker's width merge into a pin with a count, the days' dots and the place name; tapping it lists
  // the stops by day. Recomputed on every zoom; with one day picked the plain markers show.
  const map = itineraryMapInstance;
  let groups = [];
  const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function openMember(m) {
    const p = L.popup({ autoPanPaddingTopLeft: L.point(12, 72) }).setLatLng(m.getLatLng()).setContent(m.getPopup().getContent()).openOn(map);
    m.fire('popupopen', { popup: p });
  }
  function regroup() {
    if (map !== itineraryMapInstance) return;
    groups.forEach(g => map.removeLayer(g)); groups = [];
    const all = itinActiveDay === 'all';
    const dayKeys = Object.keys(itinMarkerLayers);
    const vis = [];
    dayKeys.forEach(d => (itinMarkerLayers[d] || []).forEach(m => { if (all || String(d) === String(itinActiveDay)) { if (!map.hasLayer(m)) m.addTo(map); vis.push(m); } }));
    if (all) itinBeachMarkers.forEach(m => { if (!map.hasLayer(m)) m.addTo(map); vis.push(m); });
    if (!all || vis.length < 2) return;
    const thr = map.getZoom() >= POI_EMOJI_ZOOM ? 26 : 12;
    // a beach that is also a day's stop: the stop's marker stands for it
    for (let i = vis.length - 1; i >= 0; i--) {
      const m = vis[i]; if (!m._isBeach) continue;
      const pb = map.latLngToLayerPoint(m.getLatLng());
      if (vis.some(o => !o._isBeach && map.latLngToLayerPoint(o.getLatLng()).distanceTo(pb) < thr)) { map.removeLayer(m); vis.splice(i, 1); }
    }
    const pts = vis.map(m => map.latLngToLayerPoint(m.getLatLng()));
    const par = vis.map((_, i) => i);
    const find = i => (par[i] === i ? i : (par[i] = find(par[i])));
    for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) if (pts[i].distanceTo(pts[j]) < thr) par[find(i)] = find(j);
    const sets = {};
    vis.forEach((m, i) => (sets[find(i)] = sets[find(i)] || []).push(m));
    Object.values(sets).filter(s => s.length > 1).forEach(mem => {
      mem.forEach(m => map.removeLayer(m));
      const lat = mem.reduce((a, m) => a + m.getLatLng().lat, 0) / mem.length, lng = mem.reduce((a, m) => a + m.getLatLng().lng, 0) / mem.length;
      const cnt = (arr) => arr.reduce((o, k) => (o[k] = (o[k] || 0) + 1, o), {});
      const tc = cnt(mem.map(m => m._poiType)); const type = Object.keys(tc).sort((a, b) => tc[b] - tc[a])[0];
      // 'Dinner in Naxos Town' / 'Back to Molyvos' -> the place itself
      const place = n => String(n || '').replace(/^(dinner|lunch|sleep|overnight|evening|night|sunset|back|return|arrive|arrival|base|stay)\b.*?\b(in|to|at)\s+/i, '')
        .replace(/^(δείπνο|βραδινό|φαγητό|διανυκτέρευση|επιστροφή|βράδυ|ηλιοβασίλεμα|άφιξη)\s+(σε|στη|στην|στο|στον|στα|στις|στους)\s+/i, '');
      const nc = cnt(mem.map(m => place(m._poiName)));
      let label = Object.keys(nc).sort((a, b) => nc[b] - nc[a])[0];
      if (nc[label] < 2) { const t = mem.find(m => /^(city|harbour|port|village)$/.test(m._poiType)); label = t ? place(t._poiName) : ''; }
      const days = [...new Set(mem.filter(m => !m._isBeach).map(m => m._poiDayKey))].sort((a, b) => a - b);
      const col = d => { const m = mem.find(x => x._poiDayKey === d); return m ? m._poiDayColor : '#0B8FAC'; };
      const dots = days.map(d => `<i style="background:${col(d)}">${d}</i>`).join('');
      const html = `<div class="ig-pin">${POI_EMOJIS[type] || '📍'}<span class="ig-n">${mem.length}</span></div>${dots ? `<div class="ig-days">${dots}</div>` : ''}${label ? `<div class="ig-lab">${esc(label)}</div>` : ''}`;
      const g = L.marker([lat, lng], { icon: L.divIcon({ className: 'itin-grp', html, iconSize: [44, 44], iconAnchor: [22, 22] }), zIndexOffset: 500, keyboard: true, title: label || '' }).addTo(map);
      const rows = days.map(d => [isEl ? `Ημέρα ${d}` : `Day ${d}`, col(d), mem.filter(m => !m._isBeach && m._poiDayKey === d).sort((a, b) => a._poiDay - b._poiDay)]);
      const bs = mem.filter(m => m._isBeach); if (bs.length) rows.push([isEl ? 'Παραλίες' : 'Beaches', '#0B8FAC', bs]);
      const order = rows.flatMap(r => r[2]);
      const ndays = days.length;
      const sub = isEl ? `${mem.length} στάσεις${ndays ? ` · ${ndays} ${ndays === 1 ? 'μέρα' : 'μέρες'}` : ''}` : `${mem.length} stops${ndays ? ` · ${ndays} ${ndays === 1 ? 'day' : 'days'}` : ''}`;
      g.bindPopup(`<div class="ig-pop"><div class="ig-h">${POI_EMOJIS[type] || '📍'} ${esc(label || (isEl ? 'Στάσεις εδώ' : 'Stops here'))} <small>${sub}</small></div>`
        + rows.map(([lab, c, ms]) => `<div class="ig-row"><span class="ig-dl" style="color:${c}">${lab}</span><ul>${ms.map(m => `<li><button type="button" data-i="${order.indexOf(m)}">${POI_EMOJIS[m._poiType] || '📍'} ${esc(m._poiName)}</button></li>`).join('')}</ul></div>`).join('')
        + `</div>`, { maxWidth: 280, minWidth: 220, autoPanPaddingTopLeft: L.point(12, 72) });
      g.on('popupopen', ev => {
        const el = ev.popup.getElement(); if (!el) return;
        el.querySelectorAll('button[data-i]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); map.closePopup(); openMember(order[+b.dataset.i]); }));
        try { track('itin_group_open', { island: currentIslandKey || '', n: mem.length }); } catch (_) {}
      });
      groups.push(g);
    });
  }
  window._itinRegroup = regroup;
  map.on('zoomend', regroup);
  map.whenReady(() => setTimeout(regroup, 0));
}

/* ============================================================
   DATA TABLE
============================================================ */
function setupTable() {
  const searchInput = document.getElementById('tableSearchInput');
  if (searchInput) searchInput.addEventListener('input', renderTable);
  const thead = document.querySelector('#islands-table thead');
  if (thead) {
    thead.querySelectorAll('th[data-col]').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.col;
        if (sortState.col === col) sortState.asc = !sortState.asc;
        else { sortState.col = col; sortState.asc = false; }
        renderTable();
      });
    });
  }
  // Restore prior preference for dimension visibility
  if (localStorage.getItem('tableShowDims') === 'true') {
    document.getElementById('islands-table')?.classList.add('show-dims');
    const btn = document.getElementById('toggle-dims-btn');
    if (btn) btn.textContent = t('data.hidedims');
  }
  renderTable();
}

function toggleDimensions() {
  const table = document.getElementById('islands-table');
  if (!table) return;
  if (window.matchMedia('(min-width: 1380px)').matches) return;   // wide screens show scores and stats together
  const isShowing = table.classList.toggle('show-dims');
  const btn = document.getElementById('toggle-dims-btn');
  if (btn) btn.textContent = isShowing ? t('data.hidedims') : t('data.showdims');
  localStorage.setItem('tableShowDims', isShowing);
}
window.toggleDimensions = toggleDimensions;

/* ============================================================
   SHORTLIST — save favourite islands to localStorage
============================================================ */
function getShortlist() {
  try { return JSON.parse(localStorage.getItem('islandShortlist') || '[]'); }
  catch { return []; }
}

function saveShortlist(list) {
  localStorage.setItem('islandShortlist', JSON.stringify(list));
  updateShortlistCount();
}

function isInShortlist(key) {
  return getShortlist().includes(key);
}

function toggleShortlist() {
  if (!currentIslandKey) return;
  const list = getShortlist();
  const idx = list.indexOf(currentIslandKey);
  if (idx >= 0) {
    list.splice(idx, 1);
    track('shortlist_remove', { island: currentIslandKey, size: list.length });
  } else {
    list.push(currentIslandKey);
    track('shortlist_add', { island: currentIslandKey, size: list.length + 1 });
  }
  saveShortlist(list);
  updateShortlistButton();
}

function updateShortlistButton() {
  const btn = document.getElementById('detail-shortlist-btn');
  if (!btn || !currentIslandKey) return;
  const saved = isInShortlist(currentIslandKey);
  const el = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  // Icon-only glass control on the hero: ★ when saved, ☆ otherwise.
  btn.textContent = saved ? '★' : '☆';
  btn.title = saved ? (el ? 'Αποθηκευμένο' : 'Saved') : (el ? 'Αποθήκευση' : 'Save');
  btn.classList.toggle('saved', saved);
}

function updateShortlistCount() {
  const count = getShortlist().length;
  const badge = document.getElementById('shortlist-count');
  if (badge) {
    badge.textContent = count > 0 ? `(${count})` : '';
  }
}

/* "Plan this trip" (Nov 2026): Compare, Shortlist and Quiz hand their islands to Trip cost. */
function planTripUrl(keys, src) {
  const p = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? '/el' : '';
  return p + '/trip-cost/?plan=' + keys.join(',') + '&src=' + src;
}
function planTripBtn(keys, src, en, el) {
  const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  return `<div class="plan-trip-row"><a class="plan-trip-btn" href="${planTripUrl(keys, src)}" onclick="event.stopPropagation();try{track('plan_trip',{src:'${src}',n:${keys.length}})}catch(e){}">🧮 ${isEl ? el : en}</a></div>`;
}

function renderShortlist() {
  const container = document.getElementById('shortlist-container');
  if (!container) return;
  const list = getShortlist();
  
  if (list.length === 0) {
    container.innerHTML = `
      <div class="shortlist-empty">
        <p style="font-size:48px;margin:0 0 16px">☆</p>
        <p><strong>${t('shortlist.empty')}</strong></p>
        <p>${t('shortlist.howto')}</p>
      </div>
    `;
    return;
  }
  
  const cards = list.map(key => {
    const island = ISLANDS_DATA[key];
    if (!island) return '';
    return `
      <div class="shortlist-card" onclick="if(event.target.closest('a')&&(event.metaKey||event.ctrlKey||event.shiftKey))return;event.preventDefault();navigateTo('island','${key}')">
        <div class="shortlist-card-body">
          <h3><a class="name-link" href="${CURRENT_LANG === 'el' ? '/el' : ''}/island/${key}/">${islandName(key)}</a></h3>
          <div class="shortlist-meta">
            <span class="group-tag">${groupName(island.island_group)}</span>
            <span>${island.days ? daysTxt(island.days) : ''}</span>
          </div>
          <div class="shortlist-rating">${starsHtml(island.total)}</div>
          <div class="shortlist-dims">
            ${t('shortlist.dim.beach')} ${fmt(island.beach)} · ${t('shortlist.dim.culture')} ${fmt(island.hist)} · ${t('shortlist.dim.night')} ${fmt(island.night)}
          </div>
          <button class="shortlist-remove" onclick="event.stopPropagation();removeFromShortlist('${key}')">${t('shortlist.remove')}</button>
        </div>
      </div>
    `;
  }).join('');
  
  container.innerHTML = `
    ${planTripBtn(list.filter(k => ISLANDS_DATA[k]), 'shortlist', 'Plan a trip with these', 'Κόστισε ένα ταξίδι με αυτά')}
    <div class="shortlist-grid">${cards}</div>
    <div style="text-align:center;margin-top:24px">
      <button class="shortlist-clear" onclick="clearShortlist()">${t('shortlist.clearall')}</button>
    </div>
  `;
}

function removeFromShortlist(key) {
  const list = getShortlist().filter(k => k !== key);
  saveShortlist(list);
  renderShortlist();
}

function clearShortlist() {
  if (confirm('Remove all saved islands?')) {
    saveShortlist([]);
    renderShortlist();
  }
}

// Expose for inline onclick
window.toggleShortlist = toggleShortlist;
window.removeFromShortlist = removeFromShortlist;
window.clearShortlist = clearShortlist;
window.navigateTo = navigateTo;

/* ============================================================
   BEACH COMMUNITY VOTING — stored in localStorage
============================================================ */
function starsHtml(score) {
  // Legacy name (still called from many places). Now renders a colored number
  // badge instead of star icons. The number is more honest about precision —
  // your data has 0.1 resolution and stars rounded to 0.5 was throwing it away.
  return scoreHtml(score);
}

function scoreHtml(score) {
  // Compact colored badge showing the actual numeric score with 1-decimal precision.
  // Color comes from scoreToColor() — same 4-bucket scale used in tooltips, map markers,
  // and elsewhere, so the visual language is consistent across the site.
  if (score == null || isNaN(score)) return '<span class="score-pill score-empty">—</span>';
  const color = scoreToColor(score);
  return `<span class="score-pill" style="background:${color}" title="${fmt(score)} / 5">${fmt(score)}</span>`;
}

const MAX_AREA = 2641; // Crete (Heraklion prefecture) — largest single entry
const MAX_POP = 664000; // removed Athens but keep scale reasonable — use 200000

function carNeedCompactHtml(score) {
  // Used inside the data table — keep the number visible (users sort by it)
  // but always pair it with the text label so direction is unambiguous.
  if (score == null || isNaN(score)) return '<span style="color:var(--ink-4)">—</span>';
  const cf = carFreeScore(score), n = Math.round(cf);   // shown as car-free, 5 = best
  const keys = ['', 'carfree.1', 'carfree.2', 'carfree.3', 'carfree.4', 'carfree.5'];
  const label = (typeof t === 'function' && keys[n]) ? t(keys[n]) : '';
  const colors = ['', '#C0522A', '#D17A2B', '#A58A3A', '#4CAF50', '#1B5E20'];
  const col = colors[n] || '#888';
  return `<span class="car-compact-pill" style="background:${col}20;color:${col};border:1px solid ${col}40" title="${n}/5">🚗 ${label}</span>`;
}

function carNeedHtml(score) {
  // Used in island detail rating sidebar. Per UX feedback (the bare "1"
  // reads as "bad" since other dims are higher-is-better), this version
  // shows ONLY the text label, no visible number. The numeric score lives
  // in the title attribute for accessibility / power users.
  if (score == null || isNaN(score)) return '<span style="color:var(--ink-4)">—</span>';
  const n = Math.round(score);                       // car_need 1..5
  const cf = Math.round(carFreeScore(score));        // car-free 5..1 (what the user sees)
  const keys = ['', 'carfree.1', 'carfree.2', 'carfree.3', 'carfree.4', 'carfree.5'];
  const label = (typeof t === 'function' && keys[cf]) ? t(keys[cf]) : '';
  const colors = ['', '#C0522A', '#D17A2B', '#A58A3A', '#4CAF50', '#1B5E20'];
  const col = colors[cf] || '#888';
  const scaleHint = (typeof t === 'function') ? t('dim.car.hint') : '';
  const style = `background:${col}20;color:${col};border:1px solid ${col}40`;
  const inner = `<span class="car-need-icon">🚗</span><span class="car-need-label">${label}</span>`;
  // Where a car is actually useful (score > 1), make the pill a link to the
  // car-rental affiliate. Car-free islands (n <= 1) stay a plain pill — renting
  // there makes no sense (matches the hidden Rent-a-car button).
  if (n > 1) {
    const rentHint = (typeof t === 'function') ? t('detail.rentcar') : 'Rent a car';
    return `<a class="car-need-pill car-need-link" href="https://www.discovercars.com/?a_aid=antaran2" target="_blank" rel="noopener sponsored" style="${style};text-decoration:none;cursor:pointer" title="${rentHint} · ${scaleHint} (${cf}/5)">${inner}<span class="car-need-go" aria-hidden="true">↗</span></a>`;
  }
  return `<span class="car-need-pill" style="${style}" title="${scaleHint} (${n}/5)">${inner}</span>`;
}

function barStackedHtml(val, max, color) {
  const pct = Math.min(100, Math.round((val / max) * 100));
  return `<div class="table-bar-stacked"><span class="table-bar-stacked-num">${fmtNum(val)}</span><div class="table-bar-stacked-track"><div class="table-bar-stacked-fill" style="width:${pct}%;background:${color}"></div></div></div>`;
}

function renderTable() {
  const query = _foldName(document.getElementById('tableSearchInput')?.value);
  let list = ISLANDS.filter(i => {
    if (!query) return true;
    return _islandMatch(i.key, query) || i.island_group.toLowerCase().includes(query);
  });
  const col = sortState.col, asc = sortState.asc;
  list.sort((a, b) => {
    // The Island and Group columns display translated text, so collate on that
    // rather than on the English value stored in the record.
    if (col === 'name') {
      const r = cmpName(islandName(a.key), islandName(b.key));
      return asc ? r : -r;
    }
    if (col === 'island_group') {
      const r = cmpName(groupName(a.island_group), groupName(b.island_group));
      return asc ? r : -r;
    }
    const av = a[col], bv = b[col];
    if (typeof av === 'string') {
      const r = cmpName(av, bv);
      return asc ? r : -r;
    }
    return asc ? av - bv : bv - av;
  });
  const countLabel = document.getElementById('table-count-label');
  if (countLabel) countLabel.textContent = `${list.length} ${CURRENT_LANG === 'el' ? 'νησιά' : 'islands'}`;
  const tbody = document.getElementById('islands-table-body');
  if (!tbody) return;
  const _dl = k => String(t(k) || '').replace(/[\s↕]+$/, '').replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, '');
  tbody.innerHTML = list.map(i => `<tr data-key="${i.key}" class="table-row-clickable"><td data-label="${_dl('data.col.island')}" style="font-weight:600"><a class="name-link" href="${CURRENT_LANG === 'el' ? '/el' : ''}/island/${i.key}/">${islandName(i.key)}</a></td><td data-label="${_dl('data.col.group')}" class="td-main"><span class="group-tag">${groupName(i.island_group)}</span></td><td data-label="${_dl('data.col.rating')}" class="td-main">${starsHtml(i.total)}</td><td data-label="${_dl('data.col.beach')}" class="td-dim">${starsHtml(i.beach)}</td><td data-label="${_dl('data.col.culture')}" class="td-dim">${starsHtml(i.hist)}</td><td data-label="${_dl('data.col.night')}" class="td-dim">${starsHtml(i.night)}</td><td data-label="${_dl('data.col.access')}" class="td-dim">${starsHtml(i.access)}</td><td data-label="${_dl('data.col.afford')}" class="td-dim">${starsHtml(i.afford)}</td><td data-label="${_dl('data.col.car')}" class="td-dim td-car" title="${t('dim.car.hint')}">${carNeedCompactHtml(i.car_need)}</td><td data-label="${_dl('data.col.days')}" class="td-main" style="font-weight:600;color:var(--primary)">${i.days ? daysTxt(i.days) : '—'}</td><td data-label="${_dl('data.col.airport')}" class="td-main td-airport">${i.has_airport ? '<span class="airport-yes" title="Commercial airport">✈</span>' : '<span class="airport-no">—</span>'}</td><td data-label="${_dl('data.col.area')}" class="td-main">${barStackedHtml(i.area, 3684, 'var(--primary)')}</td><td data-label="${_dl('data.col.pop')}" class="td-main">${barStackedHtml(i.pop, 305000, 'var(--secondary)')}</td></tr>`).join('');
  tbody.querySelectorAll('.table-row-clickable').forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.closest('a') && (e.metaKey || e.ctrlKey || e.shiftKey)) return;   // new tab
      e.preventDefault(); navigateTo('island', row.dataset.key);
    });
  });
}

/* ============================================================
   COMPARE
============================================================ */
function setupCompare() {
  const selA = document.getElementById('compare-select-a');
  const selB = document.getElementById('compare-select-b');
  if (!selA || !selB) return;
  // Sort by the name that is actually shown, not the English one.
  const sorted = [...ISLANDS].sort((a, b) => cmpName(islandName(a.key), islandName(b.key)));
  sorted.forEach(i => {
    [selA, selB].forEach(sel => {
      const opt = document.createElement('option');
      opt.value = i.key; opt.textContent = islandName(i.key); sel.appendChild(opt);
    });
  });
  // Apply current compareSelection (defaults: mykonos + santorini) to the dropdowns
  if (compareSelection[0]) selA.value = compareSelection[0];
  if (compareSelection[1]) selB.value = compareSelection[1];
  const trackPair = () => {
    const [a, b] = compareSelection;
    if (a && b) track('compare_pair', { pair: [a, b].slice().sort().join('__'), island_a: a, island_b: b });
  };
  // Keep the pair in the URL so refresh, share and back restore what is on screen.
  // replaceState: changing islands shouldn't stack history entries.
  const syncUrl = () => {
    const [a, b] = compareSelection;
    if (!a || !b) return;
    const h = `#compare/${a}-vs-${b}`;
    if (location.hash !== h) { try { history.replaceState(history.state, '', location.pathname + location.search + h); } catch (_) {} }
  };
  selA.addEventListener('change', () => { compareSelection[0] = selA.value || null; compareChosen.add(selA.value); renderCompareView(); trackPair(); syncUrl(); });
  selB.addEventListener('change', () => { compareSelection[1] = selB.value || null; compareChosen.add(selB.value); renderCompareView(); trackPair(); syncUrl(); });
  // No initial render here: showView('compare') renders when the view is
  // actually opened. Rendering at boot pulled vs_verdicts.json (1.2 MB),
  // vs_faqs.json and two island JSONs into a hidden view on every page load.
}

function addToCompare(key) {
  compareChosen.add(key);
  if (compareSelection.includes(key)) return;
  // Always set the clicked island as slot A, and ensure slot B has a default
  // for an immediate chart. If user clicked Rhodes, default the other slot to Chania.
  compareSelection[0] = key;
  if (!compareSelection[1] || compareSelection[1] === key) {
    compareSelection[1] = (key === 'rhodes') ? 'chania' : 'rhodes';
  }
  const selA = document.getElementById('compare-select-a');
  const selB = document.getElementById('compare-select-b');
  if (selA && compareSelection[0]) selA.value = compareSelection[0];
  if (selB && compareSelection[1]) selB.value = compareSelection[1];
}

// Cached vs_verdicts.json + vs_faqs.json data — lazily loaded the first
// time the Compare view is opened. Both share the same key format
// 'a__b' (alphabetical pair). Verdicts contain editorial HTML;
// FAQs contain {q, a} arrays per language and become an accordion below
// the verdict prose.
// Oct 2026: one small file per curated pair (/compare-data/<a>__<b>.json, built by
// tools/build_compare_pages.py) instead of the whole 2.2 MB verdict + FAQ corpus.
// Pairs without curated copy simply 404 → no verdict section.
let _compareRenderSeq = 0;     // bumps on every pair change; late responses for older pairs are dropped
const _pairDataCache = {};
function loadPairData(pairKey) {
  if (!(pairKey in _pairDataCache)) {
    _pairDataCache[pairKey] = fetch('/compare-data/' + pairKey + '.json')
      .then(r => (r.ok ? r.json() : null)).catch(() => null);
  }
  return _pairDataCache[pairKey];
}

// Render the editorial verdict block (if one exists for this pair).
// Called by renderCompareView after the cards have rendered. Also pulls the
// matching FAQ accordion from vs_faqs.json when available, since the FAQ
// is part of the same "verdict + supporting Q&A" section for SEO purposes.
async function renderCompareVerdict(iA, iB, seq) {
  const el = document.getElementById('compare-verdict');
  if (!el) return;
  const sortedPair = [iA.key, iB.key].sort();
  const pairKey = sortedPair[0] + '__' + sortedPair[1];
  const pd = await loadPairData(pairKey);
  if (seq !== undefined && seq !== _compareRenderSeq) return;   // a newer pair is on screen
  const entry = pd && pd.verdict;
  const lang = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? 'el' : 'en';
  const html = entry ? (entry[lang] || entry['en'] || '') : '';
  const faqList = (pd && pd.faqs && pd.faqs[lang]) ? pd.faqs[lang] : [];
  // Nothing curated → hide the section entirely.
  if (!html && !faqList.length) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  const escHtml = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const heading = lang === 'el' ? 'Η ετυμηγορία μας' : 'Our verdict';
  let faqHtml = '';
  if (faqList.length) {
    const faqHeading = lang === 'el' ? 'Συχνές ερωτήσεις' : 'Common questions';
    const items = faqList.map(item =>
      `<details><summary>${escHtml(item.q)}</summary><p>${escHtml(item.a)}</p></details>`
    ).join('');
    faqHtml = `<div class="compare-faq"><h3 class="compare-faq-heading">${faqHeading}</h3>${items}</div>`;
  }
  // keep the prerendered 'Related comparisons' links: re-rendering used to wipe them
  const init = window.__INITIAL_COMPARE_PAIR, related = init && init.slice().sort().join('__') === pairKey ? el.querySelector('.compare-related') : null;
  el.innerHTML = `<h3 class="compare-verdict-heading">${heading}</h3>${html}${faqHtml}`;
  if (related) el.appendChild(related);
  el.style.display = '';
  renderCompareShort(el, entry && entry.en, iA, iB);
}

async function renderCompareView() {
  const keyA = compareSelection[0];
  const keyB = compareSelection[1];
  const iA = keyA && ISLANDS_DATA[keyA] ? { key: keyA, ...ISLANDS_DATA[keyA] } : null;
  const iB = keyB && ISLANDS_DATA[keyB] ? { key: keyB, ...ISLANDS_DATA[keyB] } : null;
  const placeholder = document.getElementById('compare-placeholder');
  const content = document.getElementById('compare-content');
  if (!iA || !iB) {
    if (placeholder) placeholder.style.display = '';
    if (content) content.style.display = 'none';
    return;
  }
  if (placeholder) placeholder.style.display = 'none';
  if (content) content.style.display = '';
  // Each render takes a ticket; whatever resolves after a newer pair was chosen is
  // dropped, so a slow response can't paint the wrong islands (review AB-05).
  const seq = ++_compareRenderSeq;
  renderCompareCards(iA, iB);
  renderCompareVerdict(iA, iB, seq);  // editorial paragraph for curated pairs

  // Fetch full island JSONs for WTV + beach data (non-blocking — render static parts first)
  let jsonA = null, jsonB = null;
  try {
    const [resA, resB] = await Promise.all([
      fetch(`/islands/${keyA}.json`),
      fetch(`/islands/${keyB}.json`)
    ]);
    if (resA.ok) jsonA = await resA.json();
    if (resB.ok) jsonB = await resB.json();
  } catch(e) {}
  if (seq !== _compareRenderSeq) return;   // the visitor picked another pair meanwhile

  renderCompareWTV(iA, iB, jsonA, jsonB);
  fillCompareCardDetails(iA, iB, jsonA, jsonB);
}

function renderCompareWTV(iA, iB, jsonA, jsonB) {
  const el = document.getElementById('compare-wtv');
  if (!el) return;

  const tagsA = WTV_TAGS[iA.key] || [];
  const tagsB = WTV_TAGS[iB.key] || [];
  // Translated month names from i18n
  const monthNames = t('months.short').split(',');
  const tagClass = ['wtv-avoid','wtv-ok','wtv-great','wtv-perfect'];
  const tagLabels = [t('wtv.tag.avoid'), t('wtv.tag.ok'), t('wtv.tag.great'), t('wtv.tag.perfect')];
  const tagLabel = (v) => tagLabels[v] || '';
  const limitedLabel = t('wtv.limited');

  // Get why-text — use EL if in Greek, EN otherwise
  const wtvLangKey = CURRENT_LANG === 'el' ? 'why_el' : 'why';
  const whyA = jsonA && jsonA.when_to_visit && jsonA.when_to_visit.months
    ? jsonA.when_to_visit.months.map(m => m[wtvLangKey] || m.why || '') : [];
  const whyB = jsonB && jsonB.when_to_visit && jsonB.when_to_visit.months
    ? jsonB.when_to_visit.months.map(m => m[wtvLangKey] || m.why || '') : [];

  // Limited-service flags per month — comes from the same JSON we already fetched.
  // Matches the per-island page redesign where `limited:true` dims the cell visually.
  const limitedA = jsonA && jsonA.when_to_visit && jsonA.when_to_visit.months
    ? jsonA.when_to_visit.months.map(m => m.limited === true) : [];
  const limitedB = jsonB && jsonB.when_to_visit && jsonB.when_to_visit.months
    ? jsonB.when_to_visit.months.map(m => m.limited === true) : [];

  const months = monthNames.map((mo, i) => {
    const tA = tagsA[i] !== undefined ? tagsA[i] : 1;
    const tB = tagsB[i] !== undefined ? tagsB[i] : 1;
    const isSweet = tA >= 2 && tB >= 2;
    const isBest  = tA >= 3 && tB >= 3;
    const wA = whyA[i] || '';
    const wB = whyB[i] || '';
    const lA = limitedA[i] === true;
    const lB = limitedB[i] === true;
    // Include 'Limited service —' prefix in tooltip when applicable
    const aTip = `${islandName(iA.key)}: ${lA ? limitedLabel + ' — ' : ''}${tagLabel(tA)}${wA ? ' \u2014 ' + wA : ''}`;
    const bTip = `${islandName(iB.key)}: ${lB ? limitedLabel + ' — ' : ''}${tagLabel(tB)}${wB ? ' \u2014 ' + wB : ''}`;
    const tooltip = `${aTip} | ${bTip}`;
    const cellAClass = `cwtv-cell cwtv-a ${tagClass[tA]}${lA ? ' wtv-limited' : ''}`;
    const cellBClass = `cwtv-cell cwtv-b ${tagClass[tB]}${lB ? ' wtv-limited' : ''}`;
    return `<div class="cwtv-col${isSweet ? ' cwtv-sweet' : ''}${isBest ? ' cwtv-best' : ''}" title="${tooltip.replace(/"/g,"'")}">
      <div class="${cellAClass}"></div>
      <div class="cwtv-month">${mo}</div>
      <div class="${cellBClass}"></div>
    </div>`;
  }).join('');

  // Verdict with translated month names
  const sweetCount = tagsA.filter((tv,i) => tv >= 2 && tagsB[i] >= 2).length;
  const bestCount  = tagsA.filter((tv,i) => tv >= 3 && tagsB[i] >= 3).length;
  let overlapMsg = '';
  if (bestCount > 0) {
    const bestMonths = monthNames.filter((_,i) => tagsA[i] >= 3 && tagsB[i] >= 3).join(', ');
    overlapMsg = `<div class="cwtv-verdict cwtv-verdict-best">${t('compare.wtv_both_perfect').replace('{months}', bestMonths)}</div>`;
  } else if (sweetCount > 0) {
    const sweetMonths = monthNames.filter((_,i) => tagsA[i] >= 2 && tagsB[i] >= 2).join(', ');
    overlapMsg = `<div class="cwtv-verdict">${t('compare.wtv_both_good').replace('{months}', sweetMonths)}</div>`;
  } else {
    overlapMsg = `<div class="cwtv-verdict cwtv-verdict-warn">${t('compare.wtv_no_overlap')}</div>`;
  }

  // phones: 'Crete (Chania)' → 'Chania' in the narrow label column
  const _cwName = n => { const m = String(n).match(/^(.*?)\s*\((.+)\)$/); return m ? `<span class="cw-full">${n}</span><span class="cw-short">${m[2]}</span>` : n; };
  const nameA = islandName(iA.key);
  const nameB = islandName(iB.key);

  // Build the legend — include 'Limited service' indicator only if at least one
  // island actually has a limited month in the selection.
  const anyLimited = limitedA.some(Boolean) || limitedB.some(Boolean);
  const limitedLegendItem = anyLimited
    ? `<span class="cwtv-leg cwtv-leg-limited" aria-hidden="true"></span>${limitedLabel}`
    : '';

  el.innerHTML = `
    <div class="cwtv-legend-row">
      <div class="cwtv-legend">
        <span class="cwtv-leg wtv-perfect"></span>${t('wtv.perfect')}
        <span class="cwtv-leg wtv-great"></span>${t('wtv.great')}
        <span class="cwtv-leg wtv-ok"></span>${t('wtv.ok')}
        <span class="cwtv-leg wtv-avoid"></span>${t('wtv.avoid')}
        ${limitedLegendItem}
      </div>
    </div>
    <div class="cwtv-wrap">
      <div class="cwtv-labels">
        <div class="cwtv-label-a">${_cwName(nameA)}</div>
        <div class="cwtv-label-spacer"></div>
        <div class="cwtv-label-b">${_cwName(nameB)}</div>
      </div>
      <div class="cwtv-grid">${months}</div>
    </div>
    ${overlapMsg}`;
}

/* Card details shared by the compare cards. These used to live inside a
   separate "Character & practicalities" section that repeated both island
   names underneath the cards; they are now rows inside the cards themselves. */
function cmpBeachSummary(island, json) {
  if (!json || !json.beaches || !json.beaches.length) return '';
  const types = new Set();
  const facings = new Set();
  json.beaches.forEach(b => {
    if (b.type) {
      const ty = b.type.toLowerCase();
      if (ty.includes('sand')) types.add('Sandy');
      else if (ty.includes('pebble')) types.add('Pebble');
      else if (ty.includes('rock')) types.add('Rocky');
    }
    if (b.facing) {
      const f = b.facing.toLowerCase();
      // Aug 2026 fix. This used to flag anything containing 'meltemi' OR
      // 'north' as meltemi-exposed, which read "South-facing — protected from
      // the meltemi" and "Northwest-facing — sheltered cove" as exposure: 68
      // beaches carried the label, most of them wrongly. A compass bearing is
      // not a wind claim, and a negated mention is the opposite of one.
      const negated = /(protected|sheltered|shielded)\s+(from|against)/.test(f);
      const windy   = f.includes('exposed') || f.includes('open sea');
      const meltemi = f.includes('meltemi') && windy && !negated;
      if (meltemi) {
        // 'Meltemi-exposed' only makes sense in the Aegean — the Ionian's
        // summer wind is the NW maistros, not the meltemi. The more specific
        // label replaces the generic one rather than sitting beside it.
        facings.add(island.island_group === 'Ionian' && island.key !== 'elafonisos' ? 'NW-breeze exposed' : 'Meltemi-exposed');
      } else if (f.includes('shelter') || negated) {
        facings.add('sheltered');
      } else if (windy) {
        facings.add('exposed');
      }
    }
  });
  // Greek pages showed these words in English (Nov 2026)
  const EL = { 'Sandy': 'Άμμος', 'Pebble': 'Βότσαλο', 'Rocky': 'Βράχια', 'sheltered': 'προστατευμένες', 'exposed': 'εκτεθειμένες',
               'Meltemi-exposed': 'στο μελτέμι', 'NW-breeze exposed': 'στον μαΐστρο' };
  const isEl = typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el';
  const parts = [...types, ...facings].slice(0, 3).map(w => (isEl && EL[w]) || w);
  return parts.length ? `<div class="cmp-beach-summary">🏖 ${parts.join(' · ')}</div>` : '';
}

/* Compare v2 (Dec 2026): photo | mirrored score bars | photo, then a short
   "Choose X if…" pair, then one aligned table. Replaces the radar chart and the
   two info cards. Beach and transport cells land later, from the island JSONs. */
const CMP_ICONS = { beach: '🏖', hist: '🏛', night: '🍷', access: '⛴', afford: '💸' };
const cmpStrip = s => String(s).replace(/^[^\p{L}\p{N}€]+/u, '').trim();
function cmpPhotoUrl(url) {
  const u = thumbUrl(url) || '';
  return u.replace('w_500,h_300', 'w_720,h_640').replace(/\/500px-/, '/960px-');
}
function cmpRow(id, label, a, b) {
  const same = a && a === b;
  return `<tr${id ? ` id="cv-row-${id}"` : ''}${same ? ' class="cv-same"' : ''}><td>${a || '&nbsp;'}</td><th scope="row">${label}</th><td>${b || '&nbsp;'}</td></tr>`;
}
function fillCompareCardDetails(iA, iB, jsonA, jsonB) {
  const L = (en, el) => (CURRENT_LANG === 'el' ? el : en);
  const pills = j => { const g = (j && j.getting_there) || {}; return ((CURRENT_LANG === 'el' && g.pills_el && g.pills_el.length) ? g.pills_el : g.pills) || []; };
  const isAir = p => p.indexOf('✈') === 0;
  const travel = j => pills(j).filter(p => !isAir(p)).map(cmpStrip).join(' · ');
  const air = (i, j) => { if (i.has_airport) return t('common.yes'); const p = pills(j).find(isAir); return p ? cmpStrip(p) : L('No', 'Όχι'); };
  const beach = (i, j) => { const d = document.createElement('div'); d.innerHTML = cmpBeachSummary(i, j); return cmpStrip(d.textContent); };
  const put = (id, label, a, b) => {
    const row = document.getElementById('cv-row-' + id);
    if (!row) return;
    if (!a && !b) { row.remove(); return; }
    row.outerHTML = cmpRow(id, label, a || '—', b || '—');
  };
  put('travel', '⛴ ' + L('Getting there', 'Πώς πας'), travel(jsonA), travel(jsonB));
  put('air', '✈ ' + t('tooltip.hasairport'), air(iA, jsonA), air(iB, jsonB));
  put('beach', '🏖 ' + L('Beaches', 'Παραλίες'), beach(iA, jsonA), beach(iB, jsonB));
}

function renderCompareCards(iA, iB) {
  const container = document.getElementById('compare-cards');
  if (!container) return;
  const L = (en, el) => (CURRENT_LANG === 'el' ? el : en);
  const base = CURRENT_LANG === 'el' ? '/el' : '';
  const side = (island, cls) => {
    const full = islandName(island.key), hero = HERO_PHOTOS[island.key] || {};
    const m = island.island_group === 'Crete' && full.match(/^(.*?)\s*\((.+)\)$/);   // 'Crete (Chania)' → Chania / Crete
    return `<a class="cv-photo ${cls}${hero.url ? '' : ' cv-nophoto'}" href="${base}/island/${island.key}/">`
      + (hero.url ? `<img src="${cmpPhotoUrl(hero.url)}" alt="${full}" onerror="this.remove()">` : '')
      + `<span class="cv-score" title="${L('Overall score', 'Συνολική βαθμολογία')}">${fmt(island.total)}<small>/5</small></span>`
      + `<h2>${m ? m[2] : full}<small>${m ? m[1] : regionName(island.key)}</small></h2></a>`;
  };
  const names = { beach: t('dim.beach'), hist: t('dim.culture'), night: t('dim.night'), access: t('dim.access'), afford: t('dim.afford') };
  // a gap under 0.3 is a tie: both sides stay solid
  const bars = COMPARE_DIMS.map(d => {
    const a = iA[d] || 0, b = iB[d] || 0, gap = Math.round((a - b) * 10) / 10;
    const ca = gap >= 0.3 ? ' win' : gap <= -0.3 ? ' lose' : '', cb = gap <= -0.3 ? ' win' : gap >= 0.3 ? ' lose' : '';
    return `<div class="cv-bar"><em>${CMP_ICONS[d]} ${names[d]}</em><b class="cv-a${ca}">${fmt(a)}</b><span class="cv-tr cv-tl${ca}"><i style="width:${a * 20}%"></i></span>`
      + `<span class="cv-tr cv-trr${cb}"><i style="width:${b * 20}%"></i></span><b class="cv-b${cb}">${fmt(b)}</b></div>`;
  }).join('');
  const carWords = ['', t('car.none'), t('car.helpful'), t('car.useful'), t('car.recommended'), t('car.essential')];
  const car = i => carWords[Math.round(i.car_need || 0)] || '—';
  const days = i => (i.days ? i.days + ' ' + (i.days === 1 ? L('day', 'μέρα') : t('common.days')) : '—');
  const mo = t('months.short').split(',');
  const best = i => { const g = WTV_TAGS[i.key] || [], mx = Math.max(0, ...g); return mx < 2 ? '—' : mo.filter((_, x) => g[x] === mx).join(', '); };
  const tags = i => [i.hiking && t('vibe.hiking'), i.chora && t('vibe.chora'), i.sailing && t('vibe.sailing'), i.springs && t('vibe.springs'), i.drama && t('vibe.drama')].filter(Boolean).join(' · ');
  const size = i => `${fmtNum(i.area)} km² · ${fmtNum(i.pop)} ${L('people', 'κάτοικοι')}`;
  const tA = tags(iA), tB = tags(iB);
  container.innerHTML = `<div class="cv-hero">${side(iA, 'cv-pa')}<div class="cv-mid">${bars}</div>${side(iB, 'cv-pb')}</div>
    <div id="cv-short"></div>
    <table class="cv-rows"><tbody>
      ${cmpRow('', '🚗 ' + t('dim.carneed'), car(iA), car(iB))}
      ${cmpRow('', '🗓 ' + t('tooltip.suggesteddays'), days(iA), days(iB))}
      ${cmpRow('travel', '⛴ ' + L('Getting there', 'Πώς πας'), '', '')}
      ${cmpRow('air', '✈ ' + t('tooltip.hasairport'), '', '')}
      ${cmpRow('', '☀️ ' + L('Best months', 'Καλύτεροι μήνες'), best(iA), best(iB))}
      ${cmpRow('beach', '🏖 ' + L('Beaches', 'Παραλίες'), '', '')}
      ${tA || tB ? cmpRow('', '⭐ ' + L('Known for', 'Ξεχωρίζει για'), tA || '—', tB || '—') : ''}
      ${cmpRow('', '📐 ' + L('Size', 'Μέγεθος'), size(iA), size(iB))}
    </tbody></table>`
    + planTripBtn([iA.key, iB.key], 'compare', 'Plan these 2 as one trip', 'Κόστισε τα 2 ως ένα ταξίδι');
}

/* The verdict's "Choose X if…" columns, put on the same side as each island's
   photo, plus a short version (each bullet's opening sentence) under the bars.
   Column order is read from the English headings: Greek ones are inflected. */
function cmpColsSwapped(enHtml, iA, iB) {
  const m = [...String(enHtml || '').matchAll(/<h4[^>]*>\s*(Choose [^<]*)<\/h4>/g)].map(x => x[1].toLowerCase());
  if (m.length < 2) return false;
  const words = i => { const n = ISLANDS_DATA[i.key].name.toLowerCase(), p = n.match(/\((.+)\)/); return p ? p[1] : n; };
  const a = words(iA), b = words(iB);
  return !m[0].includes(a) && (m[0].includes(b) || m[1].includes(a));
}
function cmpLead(li) {
  return li.textContent.trim().split(/(?<=[.;!])\s| — |: /)[0].replace(/[.;,:]+$/, '').trim();
}
function renderCompareShort(el, enHtml, iA, iB) {
  const cols = el.querySelector('.compare-verdict-cols'), box = document.getElementById('cv-short');
  if (box) box.innerHTML = '';
  if (!cols || cols.children.length !== 2) return;
  if (cmpColsSwapped(enHtml, iA, iB)) cols.appendChild(cols.children[0]);
  if (!box) return;
  const col = (c, cls) => {
    const all = [...c.querySelectorAll('li')].map(cmpLead).filter(Boolean);
    let pick = all.filter(x => x.length <= 75); if (pick.length < 2) pick = all.filter(x => x.length <= 95);
    if (pick.length < 2) return '';
    const ul = document.createElement('ul'); pick.slice(0, 3).forEach(x => { const li = document.createElement('li'); li.textContent = x; ul.appendChild(li); });
    return `<div class="cv-v ${cls}"><h3>${c.querySelector('h4').innerHTML}</h3>${ul.outerHTML}</div>`;
  };
  const a = col(cols.children[0], 'cv-va'), b = col(cols.children[1], 'cv-vb');
  if (!a || !b) return;
  box.innerHTML = `<div class="cv-verd">${a}${b}</div><button type="button" class="cv-full">${CURRENT_LANG === 'el' ? 'Διάβασε όλη την ετυμηγορία' : 'Read the full verdict'} ↓</button>`;
  box.querySelector('.cv-full').addEventListener('click', () => el.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

/* ============================================================
   HOPPING
============================================================ */

/* ============================================================
   FERRY ROUTES MAP — 15 most popular Greek ferry connections
============================================================ */
// Piraeus location (not an island, used as start of many routes)

// Rhodes port (not the island centroid)

// Each route: from, to, frequency (high/med/low), duration, note
// polyline: optional array of keys for multi-stop routes drawn as one line
// ============================================================
//  FERRY PLANNER — graph + Dijkstra pathfinding
//  ~170 island↔island and mainland→island routes for shortest-path queries.
//  See: findFerryRoute(fromKey, toKey) below.
// ============================================================

// Main ferry port coordinates per island. Used for the ferry network map so the
// dots sit at the actual harbour rather than the geographic centroid (matters most
// for big islands like Crete, Rhodes, Naxos where centroid != port).
/* ISLAND_FERRY_PORTS: moved to markets/greece/ferries.json — served via market-data.js. */

// Secondary harbours some routes really use (drawn on the ferry map instead of
// the island's main port). Planner nodes stay the island itself.
/* SIDE_PORTS: moved to markets/greece/ferries.json — served via market-data.js. */

/* FERRY_GRAPH: moved to markets/greece/ferries.json — served via market-data.js. */

// Multi-stop visual polylines for the ferry map. These represent ferries that make
// multiple stops on the same route (e.g. Volos→Skiathos→Skopelos→Alonnisos is one boat).
// The map renderer draws these as a single curved path through all stops; the
// individual edges between consecutive stops are skipped to avoid double-drawing.
// Pathfinding is unaffected — the FERRY_GRAPH still contains all individual edges.
/* FERRY_VISUAL_LINES: moved to markets/greece/ferries.json — served via market-data.js. */

// Direct edges never drawn on the network map (duplicates of another edge).
/* FERRY_MAP_HIDE: moved to markets/greece/ferries.json — served via market-data.js. */

// Helper: returns a Set of "a~b" keys (sorted) for every pair of stops on the
// SAME visual polyline. Used to skip drawing direct edges that would otherwise
// run parallel to a polyline. e.g. if Piraeus → Naxos → Ios → Santorini is a
// visual line, we hide the direct piraeus↔santorini edge so the map shows only
// the multi-stop curve through actual ferry stops.
function buildVisualEdgeSet() {
  const s = new Set();
  FERRY_VISUAL_LINES.forEach(line => {
    for (let i = 0; i < line.stops.length; i++) {
      for (let j = i + 1; j < line.stops.length; j++) {
        const key = [line.stops[i], line.stops[j]].sort().join('~');
        s.add(key);
      }
    }
  });
  return s;
}
const FERRY_VISUAL_EDGE_SET = buildVisualEdgeSet();

/* MAINLAND_PORTS: moved to markets/greece/ferries.json — served via market-data.js. */

// A place's page on Ferryhopper is ferries/greece/<slug>, the slug being our own key unless
// ferries.json (ferryhopper_slugs) gives another one, a full path (has a '/'), or null = no page.
// Checked Dec 2026: an unknown slug there opens a generic list, not an error, so test new ones by eye.
/* FERRYHOPPER_SLUGS: moved to markets/greece/ferries.json — served via market-data.js. */
function ferryhopperPath(path) {
  return `https://www.ferryhopper.com/${CURRENT_LANG === 'el' ? 'el' : 'en'}/${path}`;
}
function ferryhopperUrl(key) {
  const s = key in FERRYHOPPER_SLUGS ? FERRYHOPPER_SLUGS[key] : key;
  return s ? ferryhopperPath(s.includes('/') ? s : `ferries/greece/${s}`) : '';
}
// Planner button: the page of the trip's island end (the destination when both ends are islands).
function ferryhopperRouteUrl(fromKey, toKey) {
  const [first, second] = !ISLANDS_DATA[toKey] && ISLANDS_DATA[fromKey] ? [fromKey, toKey] : [toKey, fromKey];
  return ferryhopperUrl(first) || ferryhopperUrl(second) || ferryhopperPath('');
}

// Build adjacency map for pathfinding (each edge stored with explicit `to`)
function buildFerryAdj() {
  const adj = {};
  FERRY_GRAPH.forEach(e => {
    if (!adj[e.a]) adj[e.a] = [];
    if (!adj[e.b]) adj[e.b] = [];
    // forward: a → b
    adj[e.a].push({ to: e.b, dur: e.dur, freq: e.freq, plo: e.plo, phi: e.phi, note: e.note, note_el: e.note_el });
    // reverse: b → a
    adj[e.b].push({ to: e.a, dur: e.dur, freq: e.freq, plo: e.plo, phi: e.phi, note: e.note, note_el: e.note_el });
  });
  return adj;
}
const FERRY_ADJ = buildFerryAdj();

// Penalty added when a route requires a transfer (in minutes)
// — encourages direct routes; transfer cost reflects waiting at port
const TRANSFER_PENALTY = 90;

// One search serves both the destination list and the chosen route, so the two
// can never disagree (Oct 2026 review: the list used to drop 100 reachable pairs).
// Best arrival per port within FERRY_MAX_HOPS boats, ranked by sailing time plus a
// connection allowance per change of boat. A state is pruned only when another state
// at that port is at least as good on BOTH cost and boats used.
const FERRY_MAX_HOPS = 3;
const _ferrySearchCache = {};
function ferrySearch(fromKey) {
  if (_ferrySearchCache[fromKey]) return _ferrySearchCache[fromKey];
  const arrivals = {};
  if (!FERRY_ADJ[fromKey]) return arrivals;
  const states = {};
  const queue = [{ node: fromKey, cost: 0, path: [], hops: 0 }];
  while (queue.length) {
    queue.sort((x, y) => x.cost - y.cost);
    const cur = queue.shift();
    if (cur.node !== fromKey && !arrivals[cur.node]) arrivals[cur.node] = cur;   // cheapest first
    if (cur.hops >= FERRY_MAX_HOPS) continue;
    const seen = states[cur.node] || (states[cur.node] = []);
    if (seen.some(st => st.hops <= cur.hops && st.cost <= cur.cost)) continue;
    seen.push({ hops: cur.hops, cost: cur.cost });
    for (const edge of FERRY_ADJ[cur.node] || []) {
      if (edge.to === fromKey || cur.path.some(h => h.to === edge.to)) continue;   // no loops
      queue.push({ node: edge.to, cost: cur.cost + edge.dur + (cur.hops > 0 ? TRANSFER_PENALTY : 0),
                   path: [...cur.path, edge], hops: cur.hops + 1 });
    }
  }
  return (_ferrySearchCache[fromKey] = arrivals);
}

// Best route A → B. totalMin = sailing + connection allowance (what the list shows);
// sailMin = time on the water only.
function findFerryRoute(fromKey, toKey) {
  if (!fromKey || !toKey || fromKey === toKey) return null;
  const best = ferrySearch(fromKey)[toKey];
  if (!best) return null;
  const hops = best.path;
  return {
    hops,
    totalMin: best.cost,
    sailMin: hops.reduce((s, h) => s + h.dur, 0),
    transfers: hops.length - 1,
    totalPriceLo: hops.reduce((s, h) => s + h.plo, 0),
    totalPriceHi: hops.reduce((s, h) => s + h.phi, 0),
  };
}

// Format minutes as "Xh Ym" or "Xm"
function formatDuration(min) {
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

// Get display name for a port/island key (handles language)
function portDisplayName(key) {
  if (MAINLAND_PORTS[key]) {
    return CURRENT_LANG === 'el' ? MAINLAND_PORTS[key].name_el : MAINLAND_PORTS[key].name;
  }
  if (ISLANDS_DATA[key]) {
    return islandName(key);
  }
  return key;
}

// All ports (mainland + islands) for the dropdowns
function allFerryPorts() {
  const islands = Object.keys(ISLANDS_DATA).filter(k => FERRY_ADJ[k]);
  const mainland = Object.keys(MAINLAND_PORTS).filter(k => FERRY_ADJ[k]);
  return { mainland, islands };
}

// Every destination the route finder can reach from a port: {key: totalMin}.
function reachableFrom(fromKey) {
  const out = {};
  const arr = ferrySearch(fromKey);
  Object.keys(arr).forEach(k => { out[k] = arr[k].cost; });
  return out;
}

// Render the planner panel (called on demand from the hopping view)
function renderFerryPlanner() {
  const el = document.getElementById('ferry-planner');
  if (!el) return;

  const { mainland, islands } = allFerryPorts();
  const sortedIslands  = islands.map(k => ({ k, name: islandName(k) })).sort((a, b) => cmpName(a.name, b.name));
  const sortedMainland = mainland.map(k => ({ k, name: portDisplayName(k) })).sort((a, b) => cmpName(a.name, b.name));

  // FROM dropdown — full list (mainland + islands)
  const fromOptionsHtml = `<option value="">— ${t('planner.choose')} —</option>` +
    `<optgroup label="${t('planner.mainland')}">${sortedMainland.map(p => `<option value="${p.k}"${p.k === plannerState.from ? ' selected' : ''}>${p.name}</option>`).join('')}</optgroup>` +
    `<optgroup label="${t('planner.islands')}">${sortedIslands.map(p => `<option value="${p.k}"${p.k === plannerState.from ? ' selected' : ''}>${p.name}</option>`).join('')}</optgroup>`;

  el.innerHTML = `
    <div class="planner-card">
      <div class="planner-row">
        <div class="planner-field">
          <label for="planner-from">${t('planner.from')}</label>
          <select id="planner-from" class="planner-select">${fromOptionsHtml}</select>
        </div>
        <div class="planner-arrow" aria-hidden="true">→</div>
        <div class="planner-field">
          <label for="planner-to">${t('planner.to')}</label>
          <select id="planner-to" class="planner-select" disabled>
            <option value="">— ${t('planner.pickfromfirst')} —</option>
          </select>
        </div>
      </div>
      <button id="planner-go" class="planner-go-btn" disabled>${t('planner.find')}</button>
      <div id="planner-result" class="planner-result"></div>
    </div>`;

  document.getElementById('planner-from').addEventListener('change', (e) => {
    plannerState.from = e.target.value;
    plannerState.to = '';
    refreshDestinationDropdown();
    document.getElementById('planner-result').innerHTML = '';
    document.getElementById('planner-book')?.classList.remove('has-route');
  });
  document.getElementById('planner-to').addEventListener('change', (e) => {
    plannerState.to = e.target.value;
    document.getElementById('planner-go').disabled = !plannerState.to;
  });
  document.getElementById('planner-go').addEventListener('click', () => runPlannerSearch());

  if (plannerState.from) refreshDestinationDropdown();
}

// Update the destination dropdown to only show reachable ports, sorted by travel time
function refreshDestinationDropdown() {
  const toSelect = document.getElementById('planner-to');
  const goBtn = document.getElementById('planner-go');
  if (!toSelect) return;

  if (!plannerState.from) {
    toSelect.innerHTML = `<option value="">— ${t('planner.pickfromfirst')} —</option>`;
    toSelect.disabled = true;
    if (goBtn) goBtn.disabled = true;
    return;
  }

  const reachable = reachableFrom(plannerState.from);
  // Sort destinations by total minutes ascending
  const entries = Object.keys(reachable)
    .map(k => ({ k, cost: reachable[k], name: portDisplayName(k) }))
    .sort((a, b) => a.cost - b.cost);

  // Group by mainland vs island, but keep travel-time order within each group
  const mainlandDests = entries.filter(e => MAINLAND_PORTS[e.k]);
  const islandDests   = entries.filter(e => ISLANDS_DATA[e.k]);

  const formatOption = (e) => {
    const multi = (ferrySearch(plannerState.from)[e.k] || {}).hops > 1;
    const durLabel = (multi ? '~' : '') + formatDuration(Math.round(e.cost));
    return `<option value="${e.k}">${e.name} · ${durLabel}</option>`;
  };

  let html = `<option value="">— ${t('planner.choose')} —</option>`;
  if (islandDests.length) {
    html += `<optgroup label="${t('planner.islands')}">${islandDests.map(formatOption).join('')}</optgroup>`;
  }
  if (mainlandDests.length) {
    html += `<optgroup label="${t('planner.mainland')}">${mainlandDests.map(formatOption).join('')}</optgroup>`;
  }
  toSelect.innerHTML = html;
  toSelect.disabled = false;
  if (goBtn) goBtn.disabled = !plannerState.to;
}

const plannerState = { from: '', to: '' };

function runPlannerSearch() {
  const result = document.getElementById('planner-result');
  if (!result) return;
  // once a route is found its own booking link takes over from the generic buttons
  const bookRow = document.getElementById('planner-book');
  if (bookRow) bookRow.classList.remove('has-route');
  if (!plannerState.from || !plannerState.to) {
    result.innerHTML = `<div class="planner-msg">${t('planner.pickboth')}</div>`;
    return;
  }
  if (plannerState.from === plannerState.to) {
    result.innerHTML = `<div class="planner-msg">${t('planner.samepoint')}</div>`;
    return;
  }
  const route = findFerryRoute(plannerState.from, plannerState.to);
  if (!route) {
    result.innerHTML = `<div class="planner-msg planner-msg-warn">${t('planner.noroute')}</div>`;
    return;
  }
  // Render route hops
  const hopsHtml = route.hops.map((h, i) => {
    const fromName = i === 0 ? portDisplayName(plannerState.from) : portDisplayName(route.hops[i - 1].to);
    const toName = portDisplayName(h.to);
    const freqLabel = t(`planner.freq.${h.freq}`);
    return `<div class="planner-hop">
      <div class="planner-hop-route">
        <strong>${fromName}</strong>
        <span class="planner-hop-arrow">⛵</span>
        <strong>${toName}</strong>
      </div>
      <div class="planner-hop-meta">
        <span class="planner-hop-dur">⏱ ${formatDuration(h.dur)}</span>
        <span class="planner-hop-freq planner-freq-${h.freq}">${freqLabel}</span>
        <span class="planner-hop-price">€${h.plo}–${h.phi}</span>
      </div>
      <div class="planner-hop-note">${pickLang(h, 'note')}</div>
    </div>`;
  }).join('');

  const transferText = route.transfers === 0
    ? t('planner.direct')
    : route.transfers === 1
    ? t('planner.onetransfer')
    : `${route.transfers} ${t('planner.transfers')}`;

  result.innerHTML = `
    <div class="planner-summary">
      <div class="planner-summary-stat">
        <span class="planner-stat-num">${route.transfers ? '~' : ''}${formatDuration(route.totalMin)}</span>
        <span class="planner-stat-lbl">${t('planner.totaltime')}</span>
        ${route.transfers ? `<span class="planner-stat-sub">⛵ ${formatDuration(route.sailMin)} ${t('planner.sailing')} + ~${formatDuration(route.totalMin - route.sailMin)} ${t('planner.connections')}</span>` : ''}
      </div>
      <div class="planner-summary-stat">
        <span class="planner-stat-num">${transferText}</span>
        <span class="planner-stat-lbl">${t('planner.routetype')}</span>
      </div>
      <div class="planner-summary-stat">
        <span class="planner-stat-num">€${route.totalPriceLo}–${route.totalPriceHi}</span>
        <span class="planner-stat-lbl">${t('planner.totalprice')}</span>
      </div>
    </div>
    <div class="planner-hops">${hopsHtml}</div>
    <div class="planner-actions">
      <a class="planner-book-btn" href="${ferryhopperRouteUrl(plannerState.from, plannerState.to)}" target="_blank" rel="noopener">
        🚢 ${t('planner.book')}
      </a>
    </div>
    <p class="aff-note">${t('affiliate.note')}</p>
    <div class="planner-disclaimer">${t('planner.disclaimer')}</div>`;
  if (bookRow) bookRow.classList.add('has-route');
}


// Small Cyclades islands (some not in the main islands data - just for the map)
/* EXTRA_PORTS: moved to markets/greece/ferries.json — served via market-data.js. */

// Active frequency filters for the ferry map (set of 'high','med','low')
const FERRY_MAP_FILTERS = new Set(['high', 'med', 'low']);
let ferryMapInstance = null;
let ferryMapLayer = null;       // LayerGroup holding all current routes + markers

// Generate a slightly curved polyline between two points so routes don't all look like
// straight rulers slicing through landmasses. The curve offsets the midpoint
// perpendicular to the line by a small fraction of the distance.
function curvedRouteCoords(fromLat, fromLng, toLat, toLng, segments = 12) {
  // Midpoint
  const mLat = (fromLat + toLat) / 2;
  const mLng = (fromLng + toLng) / 2;
  // Perpendicular offset — small, scales with distance
  const dLat = toLat - fromLat;
  const dLng = toLng - fromLng;
  const dist = Math.sqrt(dLat * dLat + dLng * dLng);
  // Curve magnitude: ~7% of distance, capped
  const curveAmt = Math.min(dist * 0.07, 0.4);
  // Perpendicular vector (normalize and rotate 90°)
  if (dist < 0.01) return [[fromLat, fromLng], [toLat, toLng]];
  const perpLat = -dLng / dist * curveAmt;
  const perpLng =  dLat / dist * curveAmt;
  // Control point (offset midpoint)
  const cLat = mLat + perpLat;
  const cLng = mLng + perpLng;
  // Sample quadratic Bézier between (from, control, to)
  const out = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const u = 1 - t;
    const lat = u * u * fromLat + 2 * u * t * cLat + t * t * toLat;
    const lng = u * u * fromLng + 2 * u * t * cLng + t * t * toLng;
    out.push([lat, lng]);
  }
  return out;
}

function getFerryPortCoords(key) {
  if (MAINLAND_PORTS[key]) return MAINLAND_PORTS[key];
  // Prefer the explicit port coords for islands when available
  if (ISLAND_FERRY_PORTS[key] && ISLANDS_DATA[key]) {
    return { ...ISLANDS_DATA[key], lat: ISLAND_FERRY_PORTS[key].lat, lng: ISLAND_FERRY_PORTS[key].lng };
  }
  if (ISLANDS_DATA[key])   return ISLANDS_DATA[key];
  if (typeof EXTRA_PORTS !== 'undefined' && EXTRA_PORTS[key]) return EXTRA_PORTS[key];
  return null;
}

function _ferryEdge(a, b) {
  return FERRY_GRAPH.find(e => (e.a === a && e.b === b) || (e.a === b && e.b === a));
}
// Where a segment a→b really starts/ends (side harbour if the edge says so).
function ferrySegEnds(a, b) {
  const e = _ferryEdge(a, b);
  let pa = getFerryPortCoords(a), pb = getFerryPortCoords(b), sa = null, sb = null;
  if (e) {
    const atA = e.a === a ? e.ap : e.bp, atB = e.a === a ? e.bp : e.ap;
    if (atA && SIDE_PORTS[atA]) { pa = SIDE_PORTS[atA]; sa = atA; }
    if (atB && SIDE_PORTS[atB]) { pb = SIDE_PORTS[atB]; sb = atB; }
  }
  return { pa, pb, sa, sb };
}
function _kmBetween(p, q) {
  const r = Math.PI / 180, dLat = (q.lat - p.lat) * r, dLng = (q.lng - p.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(p.lat * r) * Math.cos(q.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function ferryPortDisplayName(key) {
  if (SIDE_PORTS[key]) return CURRENT_LANG === 'el' ? SIDE_PORTS[key].name_el : SIDE_PORTS[key].name;
  if (MAINLAND_PORTS[key]) {
    return CURRENT_LANG === 'el' ? MAINLAND_PORTS[key].name_el : MAINLAND_PORTS[key].name;
  }
  if (ISLANDS_DATA[key]) return islandName(key);
  return key;
}

// Sea routes around the islands, precomputed by tools/build_ferry_paths.py.
// Until the file arrives (or if it fails) segments are drawn as gentle curves.
let FERRY_SEA_PATHS = null, _ferrySeaLoading = false;
const _fk = (p, q) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}|${q.lat.toFixed(4)},${q.lng.toFixed(4)}`;
function ferrySeaPath(pa, pb) {
  if (!FERRY_SEA_PATHS) return null;
  const f = FERRY_SEA_PATHS[_fk(pa, pb)];
  if (f) return f;
  const r = FERRY_SEA_PATHS[_fk(pb, pa)];
  return r ? r.slice().reverse() : null;
}

function renderFerryMap() {
  const mapEl = document.getElementById('ferry-map');
  if (!mapEl) return;
  if (!FERRY_SEA_PATHS && !_ferrySeaLoading) {
    _ferrySeaLoading = true;
    fetch('/ferry-paths.json?v=8').then(r => r.ok ? r.json() : null)
      .then(j => { if (j) { FERRY_SEA_PATHS = j; renderFerryMap(); } }).catch(() => {});
  }

  // First time: create map + persistent controls
  if (!mapEl._map) {
    ferryMapInstance = L.map('ferry-map', {
      zoomControl: true, minZoom: 6, maxZoom: 10,
      maxBounds: [[34.5, 19.0], [41.0, 30.0]], maxBoundsViscosity: 0.85
    }).setView([37.5, 25.2], 7);
    mapEl._map = ferryMapInstance;
    addThemeAwareTiles(ferryMapInstance, { maxZoom: 10 });
    // foreign-port names only once there is room for them
    const _zoomClass = () => mapEl.classList.toggle('ferry-zoom-lo', ferryMapInstance.getZoom() < 8);
    ferryMapInstance.on('zoomend', _zoomClass); _zoomClass();
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(ferryMapInstance);

  }

  // Re-draw layer (filter changes call this)
  if (ferryMapLayer) ferryMapLayer.remove();
  ferryMapLayer = L.layerGroup().addTo(ferryMapInstance);

  // Frequency styling — distinct visual tiers
  const _ferryDark = (typeof isDarkTheme === 'function') && isDarkTheme();
  const freqStyle = {
    // One hue; busier routes are higher-contrast (and a touch thicker):
    // dark teal on the light basemap, bright teal on the dark one.
    high: { color: _ferryDark ? '#46D6F2' : '#055A6E', weight: 2.6, opacity: 1,    dashArray: null },
    med:  { color: _ferryDark ? '#3D98AD' : '#5CC3DA', weight: 2.0, opacity: 0.95, dashArray: null },
    low:  { color: _ferryDark ? '#3D98AD' : '#5CC3DA', weight: 1.5, opacity: 0.9,  dashArray: '4 5' },
  };

  // Overview: draw the sequential lines first, then each remaining direct edge
  // (shortest first) only if the lines drawn so far don't already connect its
  // two ends with a short detour — a greedy spanner. Focus mode (a port clicked)
  // still shows every direct connection of that port.
  const drawnPorts = new Set();
  const sidePortsUsed = new Set();
  const net = {};                                    // drawn network for the detour test
  const link = (a, b) => {
    const pa = getFerryPortCoords(a), pb = getFerryPortCoords(b);
    if (!pa || !pb) return;
    const d = _kmBetween(pa, pb);
    (net[a] = net[a] || []).push([b, d]); (net[b] = net[b] || []).push([a, d]);
  };
  const netDist = (from, to, cap) => {
    const dist = { [from]: 0 }, done = new Set(), q = [[0, from]];
    while (q.length) {
      q.sort((x, y) => x[0] - y[0]);
      const [d, n] = q.shift();
      if (done.has(n)) continue;
      if (n === to) return d;
      if (d > cap) return Infinity;
      done.add(n);
      (net[n] || []).forEach(([m, w]) => {
        const nd = d + w;
        if (nd < (dist[m] ?? Infinity)) { dist[m] = nd; q.push([nd, m]); }
      });
    }
    return Infinity;
  };
  const segCoords = (a, b, n, useSides = true) => {
    let { pa, pb, sa, sb } = ferrySegEnds(a, b);
    if (!useSides) { pa = getFerryPortCoords(a); pb = getFerryPortCoords(b); sa = sb = null; }
    if (!pa || !pb) return null;
    if (sa) sidePortsUsed.add(sa); else drawnPorts.add(a);
    if (sb) sidePortsUsed.add(sb); else drawnPorts.add(b);
    return ferrySeaPath(pa, pb) || curvedRouteCoords(pa.lat, pa.lng, pb.lat, pb.lng, n);
  };
  const edgeTooltip = (edge) => {
    const fromName = ferryPortDisplayName(edge.a);
    const toName   = ferryPortDisplayName(edge.b);
    return `<strong>${fromName} ↔ ${toName}</strong><br>` +
      `<span style="font-size:11px;color:var(--ink-3)">⏱ ${formatDuration(edge.dur)} · ${t(`planner.freq.${edge.freq}`)} · €${edge.plo}–${edge.phi}</span><br>` +
      `<span style="font-size:11px;color:var(--ink-3)">${pickLang(edge, 'note')}</span>`;
  };
  const drawEdge = (edge) => {
    const coords = segCoords(edge.a, edge.b, 12);
    if (!coords) return false;
    const style = freqStyle[edge.freq] || freqStyle.low;
    L.polyline(coords, {
      color: style.color,
      weight: FERRY_FOCUS_PORT ? style.weight + 0.6 : style.weight,
      opacity: FERRY_FOCUS_PORT ? Math.min(style.opacity + 0.2, 1) : style.opacity,
      dashArray: style.dashArray,
      smoothFactor: 0.4,
    }).addTo(ferryMapLayer).bindTooltip(edgeTooltip(edge), { sticky: true, opacity: 1, className: 'island-tooltip' });
    return true;
  };

  if (FERRY_FOCUS_PORT) {
    FERRY_GRAPH.forEach(edge => {
      if (!FERRY_MAP_FILTERS.has(edge.freq)) return;
      if (edge.a !== FERRY_FOCUS_PORT && edge.b !== FERRY_FOCUS_PORT) return;
      drawEdge(edge);
    });
  } else {
    const sameBoat = new Map();   // pair -> drawn with side harbours?
    FERRY_VISUAL_LINES.forEach(line => {
      if (!FERRY_MAP_FILTERS.has(line.freq)) return;
      line.stops.forEach((x, i) => line.stops.slice(i + 1).forEach(y => sameBoat.set([x, y].sort().join('~'), !!line.sides)));
      const coords = [];
      for (let i = 0; i < line.stops.length - 1; i++) {
        const seg = segCoords(line.stops[i], line.stops[i + 1], 10, !!line.sides);
        if (!seg) continue;
        const last = coords[coords.length - 1];
        const joined = last && Math.abs(last[0] - seg[0][0]) < 1e-9 && Math.abs(last[1] - seg[0][1]) < 1e-9;
        coords.push(...(joined ? seg.slice(1) : seg));
        link(line.stops[i], line.stops[i + 1]);
      }
      if (coords.length < 2) return;
      const style = freqStyle[line.freq] || freqStyle.low;
      const stopsLabel = line.stops.map(k => ferryPortDisplayName(k)).join(' → ');
      L.polyline(coords, { color: style.color, weight: style.weight + 0.4, opacity: style.opacity, dashArray: style.dashArray, smoothFactor: 0.4 })
        .addTo(ferryMapLayer)
        .bindTooltip(`<strong>${ferryPortDisplayName(line.stops[0])} → ${ferryPortDisplayName(line.stops[line.stops.length - 1])}</strong><br>` +
          `<span style="font-size:11px;color:var(--ink-3)">${stopsLabel}</span>`, { sticky: true, opacity: 1, className: 'island-tooltip' });
    });
    const DETOUR = 1.5;
    FERRY_GRAPH
      .filter(e => FERRY_MAP_FILTERS.has(e.freq) && !FERRY_MAP_HIDE.has([e.a, e.b].sort().join('~')))
      .map(e => { const pa = getFerryPortCoords(e.a), pb = getFerryPortCoords(e.b); return { e, d: pa && pb ? _kmBetween(pa, pb) : Infinity }; })
      .filter(x => x.d < Infinity)
      .sort((x, y) => x.d - y.d)
      .forEach(({ e, d }) => {
        const sbKey = [e.a, e.b].sort().join('~');
        // same boat as a drawn line - unless this edge leaves from a different harbour
        if (sameBoat.has(sbKey) && (!(e.ap || e.bp) || sameBoat.get(sbKey))) return;
        // Routes from a side harbour are a genuinely different crossing: always draw.
        if (!e.ap && !e.bp && netDist(e.a, e.b, d * DETOUR) <= d * DETOUR) return;   // the lines already cover it
        if (drawEdge(e)) link(e.a, e.b);
      });
  }

  // Across the border: island ↔ Albanian / Turkish port. Same line language;
  // the foreign side is a hollow dot that scrolls to the section below.
  if (FERRY_SHOW_INTL && typeof INTERNATIONAL_ROUTES !== 'undefined') {
    const foreignUsed = new Set();
    INTERNATIONAL_ROUTES.forEach(r => {
      if (FERRY_FOCUS_PORT && r.from !== FERRY_FOCUS_PORT) return;   // own chip, not filtered by frequency
      const pa = getFerryPortCoords(r.from), fp = FOREIGN_PORTS[r.to];
      if (!pa || !fp) return;
      const coords = ferrySeaPath(pa, fp) || curvedRouteCoords(pa.lat, pa.lng, fp.lat, fp.lng, 12);
      const style = freqStyle[r.frequency] || freqStyle.low;
      L.polyline(coords, { color: style.color, weight: style.weight, opacity: style.opacity, dashArray: style.dashArray, smoothFactor: 0.4 })
        .addTo(ferryMapLayer)
        .bindTooltip(`<strong>${ferryPortDisplayName(r.from)} ↔ ${pickLang(fp, 'name')}</strong> · ${pickLang(fp, 'country')}<br>` +
          `<span style="font-size:11px;color:var(--ink-3)">⏱ ${pickLang(r, 'duration')} · ${pickLang(r, 'frequency_label')} · ${r.price}</span>`,
          { sticky: true, opacity: 1, className: 'island-tooltip' });
      drawnPorts.add(r.from); foreignUsed.add(r.to);
    });
    foreignUsed.forEach(k => {
      const fp = FOREIGN_PORTS[k];
      const flag = fp.country === 'Albania' ? '🇦🇱' : '🇹🇷';
      const code = fp.country === 'Albania' ? 'AL' : 'TR';
      L.marker([fp.lat, fp.lng], {
        icon: L.divIcon({
          className: 'fp-badge-wrap',
          html: `<span class="fp-badge fp-${code.toLowerCase()}">${code}</span><span class="fp-name${k === 'turgutreis' ? ' fp-name-left' : ''}">${escapeHtml(pickLang(fp, 'name'))}</span>`,
          iconSize: [22, 15], iconAnchor: [11, 8],
        }),
        keyboard: false,
      })
        .addTo(ferryMapLayer)
        .bindTooltip(`<strong>${flag} ${pickLang(fp, 'name')}</strong>, ${pickLang(fp, 'country')}`, { direction: 'top', opacity: 1, className: 'island-tooltip' })
        .on('click', scrollToAcrossBorder);
    });
  }

  // Side harbours actually used by a drawn route: small dots, same colour as islands.
  sidePortsUsed.forEach(k => {
    const sp = SIDE_PORTS[k];
    L.circleMarker([sp.lat, sp.lng], { radius: 3.5, color: '#076880', fillColor: '#0B8FAC', fillOpacity: 0.95, weight: 1.2 })
      .addTo(ferryMapLayer)
      .bindTooltip(`<strong>${ferryPortDisplayName(k)}</strong>`, { direction: 'top', opacity: 1, className: 'island-tooltip' });
  });

  // Port markers — different size/colour for mainland vs island.
  // In focus mode: drawnPorts holds the focused port + its neighbours; also render
  // the rest as faint, smaller dots so users can click to switch focus.
  const allPorts = new Set([...Object.keys(MAINLAND_PORTS), ...Object.keys(ISLANDS_DATA)]);
  const portsToRender = FERRY_FOCUS_PORT
    ? new Set([...drawnPorts, ...[...allPorts].filter(k => FERRY_ADJ[k])])
    : drawnPorts;

  portsToRender.forEach(key => {
    const port = getFerryPortCoords(key);
    if (!port) return;
    const portMeta = MAINLAND_PORTS[key];
    const isMainland = !!portMeta && !portMeta.onIsland;
    const isHub = ['piraeus', 'rafina', 'rhodes', 'heraklion', 'mykonos', 'naxos', 'paros'].includes(key);
    const isFocused = FERRY_FOCUS_PORT === key;
    const isInFocus = drawnPorts.has(key);
    // Faint background dot for non-focus ports when in focus mode
    const faded = FERRY_FOCUS_PORT && !isInFocus;

    const marker = L.circleMarker([port.lat, port.lng], {
      radius: isFocused ? 8 : (faded ? 3 : (isHub ? 6 : (isMainland ? 5 : 4))),
      color: isMainland ? '#E8522A' : '#076880',
      fillColor: isMainland ? '#FF6B6B' : '#0B8FAC',
      fillOpacity: faded ? 0.35 : (isFocused ? 1 : 0.95),
      weight: isFocused ? 2.5 : 1.5,
    }).addTo(ferryMapLayer);
    marker.bindTooltip(`<strong>${ferryPortDisplayName(key)}</strong>`, {
      direction: 'top', opacity: 1, className: 'island-tooltip',
    });
    // Click a port: focus on its direct connections (instead of navigating away).
    // Click the same port again, or any non-adjacent port, to clear focus.
    marker.on('click', () => {
      if (FERRY_FOCUS_PORT === key) {
        FERRY_FOCUS_PORT = null;
      } else {
        FERRY_FOCUS_PORT = key;
      }
      renderFerryMap();
    });
  });

  // If a port is focused, render its callout banner above the map
  updateFerryFocusBanner();
}

let FERRY_FOCUS_PORT = null;
let FERRY_SHOW_INTL = true;   // on by default (Nov 2026); the chip hides them
function toggleFerryIntl() {
  if (FERRY_SHOW_INTL && FERRY_MAP_FILTERS.size === 0) return;   // keep one chip on
  FERRY_SHOW_INTL = !FERRY_SHOW_INTL;
  const b = document.getElementById('ferry-intl-btn');
  if (b) b.classList.toggle('active', FERRY_SHOW_INTL);
  renderFerryMap();
}
window.toggleFerryIntl = toggleFerryIntl;
function scrollToAcrossBorder() {
  if (!FERRY_SHOW_INTL) {
    FERRY_SHOW_INTL = true;
    const b = document.getElementById('ferry-intl-btn');
    if (b) b.classList.add('active');
    setTimeout(() => { try { if (ferryMapInstance) renderFerryMap(); } catch (_) {} }, 120);
  }
  setTimeout(() => {
    const el = document.getElementById('across-border');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 350);
}

function updateFerryFocusBanner() {
  const banner = document.getElementById('ferry-focus-banner');
  if (!banner) return;
  if (!FERRY_FOCUS_PORT) {
    banner.innerHTML = '';
    banner.style.display = 'none';
    return;
  }
  const name = ferryPortDisplayName(FERRY_FOCUS_PORT);
  const isIsland = !!ISLANDS_DATA[FERRY_FOCUS_PORT];
  const directEdges = (FERRY_ADJ[FERRY_FOCUS_PORT] || []).filter(e => FERRY_MAP_FILTERS.has(e.freq));
  const countLabel = directEdges.length === 1
    ? `1 ${t('hopping.focus.one')}`
    : `${directEdges.length} ${t('hopping.focus.many')}`;
  const guideBtn = isIsland
    ? `<button class="ferry-focus-btn" onclick="navigateTo('island', '${FERRY_FOCUS_PORT}')">${t('hopping.focus.guide')}</button>`
    : '';
  const bookUrl = isIsland ? ferryhopperUrl(FERRY_FOCUS_PORT) : '';
  const bookBtn = bookUrl
    ? `<a class="ferry-focus-btn" href="${bookUrl}" target="_blank" rel="noopener">${t('detail.bookferry')}</a>`
    : '';
  banner.innerHTML = `
    <div class="ferry-focus-text">
      <strong>${name}</strong>
      <span class="ferry-focus-count">${countLabel}</span>
    </div>
    <div class="ferry-focus-actions">
      ${bookBtn}
      ${guideBtn}
      <button class="ferry-focus-clear" onclick="clearFerryFocus()">${t('hopping.focus.clear')}</button>
    </div>`;
  banner.style.display = 'flex';
}

function clearFerryFocus() {
  FERRY_FOCUS_PORT = null;
  renderFerryMap();
}

// Toggle a frequency on/off and redraw
function toggleFerryMapFilter(freq) {
  if (FERRY_MAP_FILTERS.has(freq)) {
    // never switch everything off: the border chip counts as a category too
    if (FERRY_MAP_FILTERS.size === 1 && !FERRY_SHOW_INTL) return;
    FERRY_MAP_FILTERS.delete(freq);
  } else {
    FERRY_MAP_FILTERS.add(freq);
  }
  document.querySelectorAll('.ferry-filter-btn[data-freq]').forEach(btn => {
    btn.classList.toggle('active', FERRY_MAP_FILTERS.has(btn.dataset.freq));
  });
  renderFerryMap();
}

/* ============================================================
   SUGGESTED ITINERARIES — curated multi-island routes
============================================================ */
/* ITINERARIES: moved to markets/greece/ferries.json — served via market-data.js. */

function renderItineraries() {
  const container = document.getElementById('hopping-list');
  if (!container) return;
  
  container.innerHTML = ITINERARIES.map((it, idx) => {
    const stopsLine = it.breakdown.map(b => {
      const fromText = pickLang(b, 'from');
      const viaText = pickLang(b, 'via');
      const nightsLabel = b.nights === 1 ? t('hopping.night') : t('hopping.nights');
      return `<div class="itin-leg"><div class="itin-leg-place"><strong>${fromText}</strong> <span class="itin-nights">${b.nights} ${nightsLabel}</span></div><div class="itin-leg-via">${viaText}</div></div>`;
    }).join('');

    const islandKeys = it.stops.filter(s => s !== 'piraeus' && ISLANDS_DATA[s]);
    // Deep-link into /trip-cost/ with this route prefilled (islands + nights).
    // Nights come from the breakdown, matched by island display name; stops
    // without a match (or non-island rows like Athens) fall back sensibly.
    const nightsByKey = {};
    it.breakdown.forEach(b => {
      const k = Object.keys(ISLANDS_DATA).find(k2 => ISLANDS_DATA[k2].name === b.from);
      if (k) nightsByKey[k] = b.nights;
    });
    const costParam = islandKeys.map(k => `${k}%3A${nightsByKey[k] || 2}`).join(',');
    const costHref = `${CURRENT_LANG === 'el' ? '/el' : ''}/trip-cost/?i=${costParam}`;
    const islandLinks = islandKeys.map(k =>
      `<a class="itin-island-link" href="#island/${k}" onclick="event.preventDefault();navigateTo('island','${k}')">${islandName(k)}</a>`
    ).join(' · ');

    return `
      <div class="itin-card">
        <div class="itin-card-header">
          <div>
            <h3 class="itin-title">${pickLang(it, 'title')}</h3>
            <div class="itin-meta">
              <span class="itin-duration">⏱ ${pickLang(it, 'duration')}</span>
              <span class="itin-vibe">${pickLang(it, 'vibe')}</span>
            </div>
          </div>
        </div>
        <p class="itin-desc">${pickLang(it, 'description')}</p>
        <div class="itin-legs">${stopsLine}</div>
        ${islandLinks ? `<div class="itin-links">${t('hopping.visit')} ${islandLinks}</div>` : ''}
        <a class="itin-cost-btn" href="${costHref}">${t('hopping.pricetrip')}</a>
      </div>
    `;
  }).join('');
}

function renderHopping() {
  renderFerryMap();
  renderItineraries();
}

/* ============================================================
   INTERNATIONAL ESCAPES — ferry routes to Turkey & Albania
============================================================ */

// Foreign ports (not in ISLANDS_DATA)
// rating: 1-5 how worth visiting. context: single-sentence insider summary
/* FOREIGN_PORTS: moved to markets/greece/ferries.json — served via market-data.js. */

/* INTERNATIONAL_ROUTES: moved to markets/greece/ferries.json — served via market-data.js. */

function renderInternational() {
  renderInternationalMap();
  renderInternationalList();
}

let internationalMapInstance = null;

function renderInternationalMap() {
  const container = document.getElementById('international-map');
  if (!container) return;

  // Clean up any prior Leaflet instance before re-creating
  if (internationalMapInstance) {
    try { internationalMapInstance.remove(); } catch(e) {}
    internationalMapInstance = null;
  }
  container.innerHTML = '';

  const map = L.map(container, {
    zoomControl: true,
    attributionControl: true,
    minZoom: 6, maxZoom: 10,
  }).setView([38.5, 26.0], 6);
  internationalMapInstance = map;

  if (typeof addThemeAwareTiles === 'function') {
    addThemeAwareTiles(map, { attribution: '© OpenStreetMap · CARTO' });
  } else {
    // Fallback only. light_all is also behind an API key now — Voyager is the
    // one CARTO raster style still served without one.
    L.tileLayer(LIGHT_TILE_URL, {
      subdomains: 'abcd',
      attribution: LIGHT_TILE_ATTRIBUTION,
    }).addTo(map);
  }

  // Frequency → line style
  const STYLES = {
    high: { color: '#0B8FAC', weight: 4, opacity: 0.9 },
    med:  { color: '#FF6B6B', weight: 3, opacity: 0.9 },
    low:  { color: '#C4962A', weight: 2.5, opacity: 0.85, dashArray: '6, 4' },
  };

  // For multi-port islands, use the actual ferry port coordinate (not the island centroid).
  // This matters for large islands where ferries depart from a specific town.
  const PORT_OVERRIDES = {
    'rhodes': { lat: 36.4512, lng: 28.2244 },  // Rhodes Town commercial port (Akandia / Mandraki)
    'lesvos': { lat: 39.1080, lng: 26.5543 },  // Mytilene port
    'symi':   { lat: 36.6167, lng: 27.8394 },  // Yialos port (Symi town)
    'samos':  { lat: 37.754,  lng: 26.977 },   // Vathi (Samos Town) — already the main coord
    'kos':    { lat: 36.8936, lng: 27.2925 },  // Kos Town port
    'chios':  { lat: 38.3696, lng: 26.1356 },  // Chios Town port
    'corfu':  { lat: 39.6270, lng: 19.9212 },  // Corfu New Port
    'kastellorizo': { lat: 36.1455, lng: 29.5928 },
  };

  const portCoord = (key) => {
    const o = PORT_OVERRIDES[key];
    if (o) return [o.lat, o.lng];
    const isl = ISLANDS_DATA[key];
    return isl ? [isl.lat, isl.lng] : null;
  };

  // Draw each route
  INTERNATIONAL_ROUTES.forEach(r => {
    const from = portCoord(r.from);
    const to = FOREIGN_PORTS[r.to];
    if (!from || !to) return;
    const line = L.polyline(
      [from, [to.lat, to.lng]],
      STYLES[r.frequency] || STYLES.med
    ).addTo(map);
    line.bindTooltip(
      `<div style="font-family:sans-serif;font-size:12px;min-width:180px">
        <div style="font-weight:700;color:var(--ink-1)">${islandName(r.from)} ↔ ${pickLang(to, 'name')}</div>
        <div style="color:var(--ink-3);margin-top:2px">${pickLang(r, 'duration')} · ${pickLang(r, 'frequency_label')}</div>
        <div style="color:var(--primary);font-weight:600;margin-top:2px">${r.price}</div>
      </div>`,
      { sticky: true }
    );
  });

  // Greek island markers (clickable → island page)
  const greekPorts = new Set(INTERNATIONAL_ROUTES.map(r => r.from));
  greekPorts.forEach(key => {
    const coord = portCoord(key);
    if (!coord) return;
    const marker = L.circleMarker(coord, {
      radius: 8,
      fillColor: '#0B8FAC',
      color: '#fff',
      weight: 2,
      opacity: 1,
      fillOpacity: 1,
    }).addTo(map);
    marker.bindTooltip(`🇬🇷 ${islandName(key)}`, { permanent: false, direction: 'top' });
    marker.on('click', () => navigateTo('island', key));
  });

  // Foreign port markers (not clickable)
  Object.entries(FOREIGN_PORTS).forEach(([key, port]) => {
    // Only draw ports that appear in routes
    if (!INTERNATIONAL_ROUTES.some(r => r.to === key)) return;
    const flag = port.country === 'Albania' ? '🇦🇱' : '🇹🇷';
    L.circleMarker([port.lat, port.lng], {
      radius: 7,
      fillColor: '#C0522A',
      color: '#fff',
      weight: 2,
      opacity: 1,
      fillOpacity: 1,
    }).bindTooltip(`${flag} ${pickLang(port, 'name')}, ${pickLang(port, 'country')}`, { direction: 'top' }).addTo(map);
  });
}

function renderInternationalList() {
  const container = document.getElementById('international-list');
  if (!container) return;

  // Group routes by country
  const albaniaRoutes = INTERNATIONAL_ROUTES.filter(r => r.country === 'Albania');
  const turkeyRoutes = INTERNATIONAL_ROUTES.filter(r => r.country === 'Turkey');

  const renderRoute = (r) => {
    const from = ISLANDS_DATA[r.from];
    const to = FOREIGN_PORTS[r.to];
    if (!from || !to) return '';
    const flag = r.country === 'Albania' ? '🇦🇱' : '🇹🇷';
    const freqClass = r.frequency === 'high' ? 'freq-high' : r.frequency === 'med' ? 'freq-med' : 'freq-low';
    const rating = to.rating || 0;
    const stars = Array.from({length: 5}, (_, i) =>
      `<span class="intl-star ${i < rating ? 'on' : ''}">★</span>`
    ).join('');
    // The route's own Ferryhopper page (ferries.json); without one, the island's page
    const scheduleUrl = r.ferryhopper ? ferryhopperPath(r.ferryhopper) : ferryhopperUrl(r.from);
    return `
      <div class="intl-route-card">
        <div class="intl-route-header">
          <div class="intl-route-title">
            <span class="intl-flag-from">🇬🇷</span>
            <strong>${islandName(r.from)}</strong>
            <span class="intl-arrow">↔</span>
            <strong>${pickLang(to, 'name')}</strong>
            <span class="intl-flag-to">${flag}</span>
          </div>
          <span class="intl-freq-badge ${freqClass}">${pickLang(r, 'frequency_label')}</span>
        </div>
        <div class="intl-route-meta">
          <span class="intl-meta-item">⏱ ${pickLang(r, 'duration')}</span>
          <span class="intl-meta-item">💶 ${r.price}</span>
          <span class="intl-meta-item">🚢 ${r.operators}</span>
        </div>
        <div class="intl-destination-block">
          <div class="intl-destination-top">
            <span class="intl-destination-label">${pickLang(to, 'name')} — ${t('international.destination.worth')}</span>
            <span class="intl-stars">${stars}</span>
          </div>
          <p class="intl-destination-context">${pickLang(to, 'context')}</p>
        </div>
        <div class="intl-route-footer">
          <p class="intl-route-note">${pickLang(r, 'note')}</p>
          <a class="intl-schedule-btn" href="${scheduleUrl}" target="_blank" rel="noopener">🗓 ${t('international.schedule.btn')}</a>
        </div>
      </div>
    `;
  };

  const albaniaSection = albaniaRoutes.length ? `
    <h3 class="intl-country-heading">🇦🇱 ${t('international.country.albania')}</h3>
    ${albaniaRoutes.map(renderRoute).join('')}
  ` : '';

  const turkeySection = turkeyRoutes.length ? `
    <h3 class="intl-country-heading">🇹🇷 ${t('international.country.turkey')}</h3>
    ${turkeyRoutes.map(renderRoute).join('')}
  ` : '';

  container.innerHTML = albaniaSection + turkeySection;
}

window.renderInternational = renderInternational;

/* ============================================================
   QUIZ
============================================================ */
/* WTV_TAGS: generated into market-data.js from islands/*.json when_to_visit (tools/market.py). */

const QUIZ_QUESTIONS = [
  {
    id: 'party',
    any: "Not sure yet", any_el: "Δεν ξέρω ακόμα",
    question: 'What kind of trip are you planning?',
    question_el: 'Τι είδους ταξίδι σχεδιάζεις;',
    options: ['Solo adventure', 'Couple getaway', 'Family vacation', 'Friend group'],
    options_el: ['Μόνος/-η μου', 'Ζευγάρι', 'Οικογένεια', 'Παρέα φίλων'],
    icons: ['🎒', '💞', '👨‍👩‍👧', '🍻'],
    why: 'Who you are with changes everything — a couple wants a chora at sunset, a family wants a shallow beach and a car.',
    why_el: 'Με ποιον πας αλλάζει τα πάντα — το ζευγάρι θέλει Χώρα με ηλιοβασίλεμα, η οικογένεια ρηχή παραλία και αυτοκίνητο.',
    subs: ['hiking, hostels, ferries on a whim', 'romantic villages, quiet coves', 'sandy beaches, short ferries, a car', 'nightlife, boat days, big tables'],
    subs_el: ['πεζοπορία, hostel, πλοίο της στιγμής', 'ρομαντικά χωριά, ήσυχοι κολπίσκοι', 'αμμουδιές, σύντομα δρομολόγια, αυτοκίνητο', 'νυχτερινή ζωή, βαρκάδες, μεγάλα τραπέζια'],
    photo: 'milos'
  },
  {
    id: 'duration',
    any: "Not decided yet", any_el: "Δεν έχω αποφασίσει",
    question: 'How long have you got?',
    question_el: 'Πόσο χρόνο έχεις;',
    options: ['2–3 days', '4–5 days', 'About a week', '10 days or more'],
    options_el: ['2–3 μέρες', '4–5 μέρες', 'Περίπου μια εβδομάδα', '10 μέρες ή περισσότερες'],
    icons: ['⚡', '🗓', '🌅', '🧳'],
    why: 'A big island needs a week; a two-night trip wants somewhere close to Athens with one ferry.',
    why_el: 'Ένα μεγάλο νησί θέλει μια εβδομάδα· για δύο βράδια θέλεις κάτι κοντά στην Αθήνα με ένα πλοίο.',
    subs: ['one island, near a port', 'one island, or two close ones', 'two or three islands', 'a proper island-hop'],
    subs_el: ['ένα νησί, κοντά σε λιμάνι', 'ένα νησί, ή δύο κοντινά', 'δύο ή τρία νησιά', 'κανονικό island hopping'],
    photo: 'folegandros'
  },
  {
    id: 'priority',
    any: "Doesn't matter, a bit of everything", any_el: "Δεν με νοιάζει, λίγο απ’ όλα",
    question: 'What matters most to you?',
    question_el: 'Τι σε ενδιαφέρει περισσότερο;',
    options: ['Beaches & swimming', 'History & culture', 'Nightlife & food', 'Peace & nature'],
    options_el: ['Παραλίες & μπάνιο', 'Ιστορία & πολιτισμός', 'Νυχτερινή ζωή & φαγητό', 'Ηρεμία & φύση'],
    icons: ['🏖', '🏛', '🍷', '🌿'],
    why: 'Every island is scored on all four. This decides which score counts double.',
    why_el: 'Κάθε νησί βαθμολογείται και στα τέσσερα. Εδώ αποφασίζεις ποια βαθμολογία μετράει διπλά.',
    subs: ['the water is the holiday', 'castles, temples, old towns', 'bars, tavernas, a scene', 'trails, silence, stars'],
    subs_el: ['η θάλασσα είναι οι διακοπές', 'κάστρα, ναοί, παλιές πόλεις', 'μπαρ, ταβέρνες, κόσμος', 'μονοπάτια, ησυχία, αστέρια'],
    photo: 'naxos'
  },
  {
    id: 'budget',
    any: "Doesn't matter, leave budget out of it", any_el: "Δεν με νοιάζει το budget",
    question: 'What is your budget level?',
    question_el: 'Ποιος είναι ο προϋπολογισμός σου;',
    options: ['Budget (backpacker)', 'Mid-range', 'Splurge-ready', 'No limit'],
    options_el: ['Οικονομικό', 'Μεσαίο', 'Άνετος προϋπολογισμός', 'Χωρίς όριο'],
    icons: ['🎒', '🙂', '✨', '🥂'],
    why: 'Rooms on Mykonos cost three times what they do on Ikaria. The score for affordability moves with this.',
    why_el: 'Το δωμάτιο στη Μύκονο κοστίζει τριπλάσια από την Ικαρία. Η βαθμολογία οικονομίας κινείται ανάλογα.',
    subs: ['rooms under €60, tavernas', 'nice rooms, a hire car', 'a boutique hotel, a boat day', 'wherever is best, whatever it costs'],
    subs_el: ['δωμάτια κάτω από €60, ταβέρνες', 'καλά δωμάτια, ενοικίαση αυτοκινήτου', 'boutique ξενοδοχείο, βαρκάδα', 'ό,τι καλύτερο, όσο κι αν κοστίζει'],
    photo: 'skopelos'
  },
  {
    id: 'scene',
    any: "Doesn't matter, either is fine", any_el: "Δεν με νοιάζει, όλα μου κάνουν",
    question: 'Cosmopolitan or quiet?',
    question_el: 'Κοσμοπολίτικο ή ήσυχο;',
    options: ['Cosmopolitan — bars, boutiques, be seen', 'Lively, but not a scene',
              'Local and low-key', 'Solitude — barely anyone'],
    options_el: ['Κοσμοπολίτικο — μπαρ, μπουτίκ, να σε δουν', 'Ζωντανό, χωρίς επίδειξη',
                 'Ήσυχο και ντόπιο', 'Μοναξιά — σχεδόν κανείς'],
    icons: ['🥂', '🎶', '🫒', '🏝'],
    why: 'Nightlife and crowds go together. This is where Mykonos and Anafi part ways.',
    why_el: 'Νυχτερινή ζωή και κόσμος πάνε μαζί. Εδώ χωρίζουν οι δρόμοι Μυκόνου και Ανάφης.',
    subs: ['Mykonos, Paros, Santorini', 'Naxos, Skiathos, Rhodes', 'Sifnos, Kythnos, Lemnos', 'Anafi, Sikinos, Gavdos'],
    subs_el: ['Μύκονος, Πάρος, Σαντορίνη', 'Νάξος, Σκιάθος, Ρόδος', 'Σίφνος, Κύθνος, Λήμνος', 'Ανάφη, Σίκινος, Γαύδος'],
    photo: 'kythira'
  },
  {
    id: 'month',
    any: "Not decided yet", any_el: "Δεν έχω αποφασίσει",
    question: 'When are you travelling?',
    question_el: 'Πότε ταξιδεύεις;',
    // Four seasons rather than twelve months. Nobody picking a Greek island
    // needs March scored separately from February — the island either works in
    // the off season or it doesn't. Each option scores the average of its
    // months' when-to-visit ratings, so a bucket is as accurate as the months
    // inside it.
    options: ['Spring (Apr–May)', 'High summer (Jun–Aug)', 'Early autumn (Sep–Oct)', 'Off season (Nov–Mar)'],
    options_el: ['Άνοιξη (Απρ–Μάι)', 'Καρδιά καλοκαιριού (Ιουν–Αυγ)', 'Αρχές φθινοπώρου (Σεπ–Οκτ)', 'Εκτός σεζόν (Νοε–Μαρ)'],
    icons: ['🌸', '☀️', '🍇', '🌧'],
    why: 'The meltemi, the sea temperature and the ferry timetable all change with the month.',
    why_el: 'Το μελτέμι, η θερμοκρασία της θάλασσας και τα δρομολόγια αλλάζουν με τον μήνα.',
    subs: ['wildflowers, cool sea, empty', 'hot, busy, everything open', 'warm sea, thinner crowds', 'locals only, some ferries stop'],
    subs_el: ['αγριολούλουδα, κρύα θάλασσα, ησυχία', 'ζέστη, κόσμος, όλα ανοιχτά', 'ζεστή θάλασσα, λιγότερος κόσμος', 'μόνο ντόπιοι, λιγότερα δρομολόγια'],
    photo: 'sifnos'
  },
  {
    id: 'transport',
    any: "Doesn't matter, whatever works", any_el: "Δεν με νοιάζει, όπως βολεύει",
    question: 'How are you getting there?',
    question_el: 'Πώς φτάνεις στο νησί;',
    options: ['By car', 'Ferry — up to 5 hours', 'Ferry — any length', 'Fly in'],
    options_el: ['Με το αυτοκίνητό μου', 'Πλοίο — έως 5 ώρες', 'Πλοίο — όσες ώρες κι αν είναι', 'Αεροπλάνο'],
    icons: ['🚗', '⛴', '🛳', '✈️'],
    why: 'Crete is a 9-hour sail from Piraeus but a 50-minute flight. Access is half the decision.',
    why_el: 'Η Κρήτη είναι 9 ώρες πλοίο από τον Πειραιά αλλά 50 λεπτά πτήση. Η πρόσβαση είναι η μισή απόφαση.',
    subs: ['drive to the port, ferry it over', 'Saronic, Cyclades, Sporades', 'anywhere the boats go', 'only islands with an airport'],
    subs_el: ['οδηγάς μέχρι το λιμάνι, το περνάς με το πλοίο', 'Σαρωνικός, Κυκλάδες, Σποράδες', 'όπου πάνε τα πλοία', 'μόνο νησιά με αεροδρόμιο'],
    photo: 'symi'
  },
  {
    id: 'car',
    any: "Not sure yet", any_el: "Δεν ξέρω ακόμα",
    question: 'Will you have a car on the island?',
    question_el: 'Θα έχεις αυτοκίνητο στο νησί;',
    options: ['Yes, I want to rent one', 'No, I prefer walking / public transport'],
    options_el: ['Ναι, θα νοικιάσω', 'Όχι, με τα πόδια ή το λεωφορείο'],
    icons: ['🚗', '🚶'],
    why: 'On Naxos you need one; on Hydra there are none. Some islands only work one way.',
    why_el: 'Στη Νάξο το χρειάζεσαι· στην Ύδρα δεν υπάρχουν. Κάποια νησιά δουλεύουν μόνο με έναν τρόπο.',
    subs: ['bigger islands, remote beaches', 'small islands, one good town'],
    subs_el: ['μεγαλύτερα νησιά, απόμερες παραλίες', 'μικρά νησιά, μία καλή πόλη'],
    photo: 'paros'
  },
];
let quizAnswers = {};
let quizAny = {};      // questions answered with "doesn't matter": no entry in quizAnswers, so they never touch the score
let quizStep = 0;
let quizInitialized = false;
let quizDirection = 1; // 1 = forward, -1 = back

function setupQuizIfNeeded() {
  if (!quizInitialized) { quizInitialized = true; renderQuizStep();
    loadQuizCosts().then(() => { try { quizDecorateOptions(); renderQuizTripBoxOnly(); } catch (_) {} }); }
}

function renderQuizStep() {
  const container = document.getElementById('quiz-container');
  const results = document.getElementById('quiz-results');
  if (!container) return;
  container.style.display = '';
  if (results) results.style.display = 'none';
  const q = QUIZ_QUESTIONS[quizStep];
  const questionText = pickLang(q, 'question');
  const options = (CURRENT_LANG === 'el' && q.options_el) ? q.options_el : q.options;
  const backLabel = t('quiz.back');
  const isMonthPicker = !!q.month_picker;

  // Options HTML — month picker gets a compact 4-col grid
  const subs = (CURRENT_LANG === 'el' && q.subs_el) ? q.subs_el : (q.subs || []);
  const why = pickLang(q, 'why') || '';
  const optionsHtml = isMonthPicker
    ? `<div class="quiz-options quiz-month-grid">${options.map((opt, i) => `<button class="quiz-option quiz-month-btn ${quizAnswers[quizStep] === i ? 'selected' : ''}" data-idx="${i}">${opt}</button>`).join('')}</div>`
    : `<div class="quiz-options">${options.map((opt, i) => `<button class="quiz-option ${quizAnswers[quizStep] === i ? 'selected' : ''}" data-idx="${i}">${q.icons && q.icons[i] ? `<span class="quiz-opt-ic" aria-hidden="true">${q.icons[i]}</span>` : ''}<span class="quiz-opt-tx"><b>${opt}</b>${subs[i] ? `<small>${subs[i]}</small>` : ''}</span></button>`).join('')}</div>`;

  const n = QUIZ_QUESTIONS.length, stepLabel = t('quiz.step').replace('{n}', quizStep + 1).replace('{total}', n);
  container.innerHTML = `<div class="quiz-progress"><span class="quiz-step-label">${stepLabel}</span><span class="quiz-bar"><i style="width:${Math.round((quizStep + 1) / n * 100)}%"></i></span>${QUIZ_QUESTIONS.map((_, i) => `<div class="quiz-dot ${i < quizStep ? 'done' : i === quizStep ? 'current' : ''}"></div>`).join('')}</div><div class="quiz-card quiz-card-entering quiz-card-from-${quizDirection > 0 ? 'right' : 'left'}"><div class="quiz-question">${questionText}</div>${why ? `<p class="quiz-why">${why}</p>` : ''}${optionsHtml}<button type="button" class="quiz-any${quizAny[quizStep] ? ' selected' : ''}"><b>${escapeHtml(pickLang(q, 'any'))}</b> <small>${t('quiz.any')}</small></button><div class="quiz-nav-back">${quizStep > 0 ? `<button class="quiz-back-btn">← ${backLabel}</button>` : ''}</div></div>`;
  setQuizBackdrop(q.photo);
  // Phones: the whole step is one screen — Back/Skip ride on the progress row,
  // the front-runners dock at the bottom (CSS, #view-match.mq-live).
  { const vm = document.getElementById('view-match'); if (vm) { vm.classList.add('mq-live'); vm.classList.remove('mq-res'); } }
  // (Back/Skip used to ride on the progress row on phones; they collided with the bar.
  //  Since Nov 2026 they sit under the answers, as on desktop.)

  // Trigger animation: remove entering class after one frame so transition fires
  requestAnimationFrame(() => {
    const card = container.querySelector('.quiz-card');
    if (card) card.classList.remove('quiz-card-entering');
  });

  container.querySelectorAll('.quiz-option').forEach(btn => {
    btn.addEventListener('click', () => {
      quizAnswers[quizStep] = parseInt(btn.dataset.idx); delete quizAny[quizStep];
      if (quizStep < QUIZ_QUESTIONS.length - 1) {
        quizDirection = 1;
        quizStep++;
        renderQuizStep();
      } else {
        computeQuizResults();
      }
    });
  });
  try { renderQuizLiveBoard(); } catch (e) { console.warn('quizLive', e); }
  try { quizDecorateOptions(); quizSizeBand(); } catch (e) { console.warn('quizV2', e); }

  const backBtn = container.querySelector('.quiz-back-btn');
  if (backBtn) backBtn.addEventListener('click', () => {
    if (quizStep > 0) { quizDirection = -1; quizStep--; renderQuizStep(); }
  });
  // "Doesn't matter" = no answer for this question; the scorer leaves it out.
  container.querySelector('.quiz-any').addEventListener('click', () => {
    delete quizAnswers[quizStep]; quizAny[quizStep] = true;
    if (quizStep < QUIZ_QUESTIONS.length - 1) { quizDirection = 1; quizStep++; renderQuizStep(); }
    else computeQuizResults();
  });
}

/* Full-bleed island photo behind the quiz — one per question, from the same
   hero set the island pages use. Credit links to the island. */
function setQuizBackdrop(key) {
  const bg = document.getElementById('mq-bg');
  if (!bg) return;
  loadHeroPhotos().then(photos => {
    const p = key && photos[key];
    const img = bg.querySelector('.mq-bg-img');
    const credit = document.getElementById('mq-credit');
    if (!p || !p.url || !img) return;
    const next = document.createElement('div');
    next.className = 'mq-bg-img';
    next.style.backgroundImage = `url('${heroSrc(p.url)}')`;
    bg.insertBefore(next, img);
    requestAnimationFrame(() => { next.classList.add('on'); img.classList.remove('on'); });
    setTimeout(() => { if (img.parentNode) img.parentNode.removeChild(img); }, 900);
    if (credit) {
      credit.textContent = '📷 ' + islandName(key);
      credit.href = ((typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? '/el/island/' : '/island/') + key + '/';
    }
  });
}

/* Scores every island from however many answers exist so far.
   Every lookup below already degrades safely when an answer is undefined,
   which is what lets the live leaderboard run from question one. */
/* Peace & nature, 1-5, derived from what the data already knows: the quieter
   the nightlife the better, plus real hiking, dramatic landscape and a small
   population. Anafi/Sikinos/Gavdos land near 5, Mykonos/Ios near 1. */
function natureScore(i) {
  let n = 1.5 + (5 - (i.night || 3)) * 0.45;        // 1.5 (night 5) … 3.3 (night 1)
  if (i.hiking) n += 1.0;
  if (i.drama) n += 0.6;
  if (i.springs) n += 0.3;
  if ((i.pop || 0) < 2000) n += 0.3; else if ((i.pop || 0) < 8000) n += 0.2;
  return Math.round(Math.min(5, Math.max(1, n)) * 10) / 10;
}
/* Hard constraints from the quiz's transport answer. They filter rather than score,
   because the option text promises them: "Fly in" = only islands with an airport;
   "Ferry — up to 5 hours" = only islands within 5 h (sailing + connections) of a
   mainland port. Lefkada and Evia are reached by road and always qualify. */
const QUIZ_ROAD_LINKED = new Set(['lefkada', 'evia-north', 'evia-central', 'evia-south']);
let _ferryFromMainland = null;
function ferryMinutesFromMainland() {
  if (_ferryFromMainland) return _ferryFromMainland;
  const dist = {}, q = [];
  Object.keys(MAINLAND_PORTS).forEach(k => {
    if (!MAINLAND_PORTS[k].onIsland && FERRY_ADJ[k]) { dist[k] = 0; q.push([k, 0]); }
  });
  while (q.length) {
    q.sort((a, b) => a[1] - b[1]);
    const [n, d] = q.shift();
    if (d > dist[n]) continue;
    for (const e of FERRY_ADJ[n] || []) {
      const nd = d + e.dur + (d > 0 ? TRANSFER_PENALTY : 0);
      if (dist[e.to] === undefined || nd < dist[e.to]) { dist[e.to] = nd; q.push([e.to, nd]); }
    }
  }
  return (_ferryFromMainland = dist);
}
function quizEligible(i, transportPref) {
  if (transportPref === 3) return !!i.has_airport;
  if (transportPref === 1) {
    if (QUIZ_ROAD_LINKED.has(i.key)) return true;
    const m = ferryMinutesFromMainland()[i.key];
    return m !== undefined && m <= 300;
  }
  return true;
}

function scoreIslandsFromAnswers(quizAnswers) {
  // Answers are keyed by question id, not by position. Inserting a question
  // used to shift every index in this function and silently rescore the whole
  // quiz; ids make that impossible.
  const A = {};
  QUIZ_QUESTIONS.forEach(function (q, i) {
    if (quizAnswers[i] !== undefined) A[q.id] = quizAnswers[i];
  });

  // Q3 answers: beaches / history / nightlife / peace & nature. The fourth
  // used to map to 'afford' — someone asking for nature was scored on price.
  // 'nature' is a derived 1-5 score (see natureScore) so it can be used like
  // the stored dimensions everywhere below.
  const priorityDims = ['beach', 'hist', 'night', 'nature'];
  const priority = priorityDims[A.priority] || 'total';
  const budgetMod = [2, 0.5, -0.5, -2][A.budget] || 0;
  const scenePref = A.scene;
  const seasonIdx = A.month;
  const transportPref = A.transport;

  // Bucket -> month indices (0 = Jan). The averaging below already divides by
  // months.length, so multi-month buckets need no other change.
  const seasonMonths = { 0: [3, 4], 1: [5, 6, 7], 2: [8, 9], 3: [10, 11, 0, 1, 2] };

  // Trip length in usable days. Anything the island itself asks for beyond this
  // is a mismatch: two days on Crete is not a Crete trip.
  const tripDays = [2.5, 4.5, 7, 12][A.duration];

  const driveOnIslands = new Set(['lefkada','evia-north','evia-central','evia-south',
    'thasos','corfu','kefalonia','zakynthos','salamis','poros','aegina','agistri',
    'spetses','hydra','elafonisos','kythira','ithaca','ammouliani']);

  const scored = ISLANDS.map(i0 => {
    const i = i0.nature == null ? { ...i0, nature: natureScore(i0) } : i0;
    let s = i[priority] * 2.5 + i.total * 1.5;
    if (budgetMod > 0) s += budgetMod * i.afford;
    else if (budgetMod < 0) s += Math.abs(budgetMod) * (5 - i.afford);

    // Q1 trip type.
    const party = A.party;
    if (party === 0) {
      s += i.access * 0.35 + i.night * 0.2;
      if (i.hiking) s += 0.4;
      if (i.car_need >= 4) s -= 0.4;
    } else if (party === 1) {
      if (i.drama) s += 0.6;
      if (i.chora) s += 0.5;
      if (i.night > 4.5) s -= 0.4;
    } else if (party === 2) {
      s += i.access * 0.5;
      if (i.night > 4) s -= 0.5;
    } else if (party === 3) {
      s += i.night * 0.45 + i.afford * 0.2;
    }

    // Trip length. Islands ask for a certain number of days (i.days); going
    // under that means you spend the trip travelling, not being there.
    if (tripDays !== undefined && i.days) {
      const over = i.days - tripDays;
      // 1.1/day let Crete (5 days) survive a 2-3 day trip on its base score
      // alone. Make the shortfall decisive: steeper per day, plus a cliff
      // once the island wants two or more days you do not have.
      if (over > 0) s -= over * 2.0 + (over >= 2 ? 2.5 : 0);
      // Short trips also punish anything slow to reach.
      if (tripDays <= 3) s += (i.access - 3) * 0.5;
      // Long trips on a one-beach island run out of road.
      if (tripDays >= 7 && i.days <= 2) s -= (tripDays >= 12 ? 1.2 : 0.6);
    }

    // Scene: glamour at one end, emptiness at the other. Distinct from raw
    // crowd counts — Crete is busy but not showy, Hydra is small but a scene.
    if (scenePref !== undefined) {
      const glam = (i.night * 0.5) + ((5 - i.afford) * 0.5) + (i.sailing ? 0.8 : 0) + (i.has_airport ? 0.4 : 0);
      const empty = Math.max(0, 4 - Math.log10(i.pop + 1)) + (i.night <= 2 ? 0.6 : 0);
      if (scenePref === 0) s += glam * 1.3;
      else if (scenePref === 1) s += (i.night * 0.3) + (i.chora ? 0.4 : 0);
      else if (scenePref === 2) s += empty * 0.5 - glam * 0.25;
      else if (scenePref === 3) s += empty * 1.6 - glam * 0.5;
    }

    if (seasonIdx !== undefined && WTV_TAGS[i.key]) {
      const tags = WTV_TAGS[i.key];
      const months = seasonMonths[seasonIdx] || [];
      let seasonBonus = 0, avoidCount = 0;
      months.forEach(mi => {
        const tag = tags[mi];
        if (tag === 3) seasonBonus += 1.2;
        else if (tag === 2) seasonBonus += 0.5;
        else if (tag === 0) { seasonBonus -= 1.0; avoidCount++; }
      });
      s += seasonBonus / months.length;
      // A -1 average was not enough to express "shut". Koufonisia is tagged
      // avoid for all five off-season months and still came out #1 for someone
      // travelling in January, because its beach score carried it. An island
      // rated avoid right across the chosen window is not a candidate.
      if (months.length && avoidCount === months.length) s -= 7;
      else if (avoidCount > months.length / 2) s -= 2.5;
    }

    if (transportPref === 0) {
      if (driveOnIslands.has(i.key)) s += 2.0;
      else if (!i.has_airport && i.access < 3) s -= 1.5;
    } else if (transportPref === 1) {
      if (i.access >= 3.0) s += 1.2;
      else if (i.access < 2.0) s -= 1.5;
    } else if (transportPref === 2) {
      // "Ferry — any length" means no constraint, not a taste for long crossings.
    } else if (transportPref === 3) {
      // "Fly in" is a constraint the UI promises, not a preference: an island
      // without an airport used to lose 0.8 and could still make the six.
      if (i.has_airport) s += 1.2;
      else s -= 6;
    }

    if (A.car === 1 && i.car_need) {
      s -= Math.max(0, i.car_need - 2) * 0.8;
    } else if (A.car === 0 && i.car_need) {
      s += Math.min(i.car_need, 5) * 0.1;
    }

    return { ...i, matchScore: s };
  }).filter(i => quizEligible(i, transportPref)).sort((a, b) => b.matchScore - a.matchScore);
  return { scored, A, priority, budgetMod, scenePref, seasonIdx, seasonMonths, transportPref, tripDays };
}

/* ---- Live front-runners -------------------------------------------------
   The quiz used to be a form that told you nothing until the last question.
   This shows the current top five after every answer, with the movement each
   answer caused, so you can see the thing reacting to you. Runs off the same
   scorer as the final results, so what you watch climbing is the real ranking,
   not a decorative animation. */
let quizPrevRanks = null;
let quizSeenKeys = {};   // ever shown on the board this run — a returning island is not 'new'

/* hero-photos.json is fetched without blocking first paint, so the board's
   first render happens while HERO_PHOTOS is still empty and every row shows an
   initial instead of a photo. Nothing re-rendered the board afterwards, so the
   photos only appeared from question two onward. Swap the thumbnails in place
   rather than re-rendering: a full re-render would fire the FLIP animation and
   wipe the movement caption for a change that isn't a change. */
function refreshQuizLiveThumbs() {
  document.querySelectorAll('#quiz-live .ql-row').forEach(function (row) {
    var key = row.dataset.key;
    var hero = HERO_PHOTOS[key] || {};
    var old = row.querySelector('.ql-thumb');
    if (!hero.url || !old || old.tagName === 'IMG') return;
    var img = document.createElement('img');
    img.className = 'ql-thumb';
    img.src = thumbUrl(hero.url);
    img.alt = '';
    img.loading = 'lazy';
    old.replaceWith(img);
  });
}

function renderQuizLiveBoard() {
  const box = document.getElementById('quiz-live');
  if (!box) return;
  const answered = Object.keys(quizAnswers).length;
  const scored = scoreIslandsFromAnswers(quizAnswers).scored.slice(0, 5);

  // FLIP step 1 — where is every row sitting right now?
  const firstTop = {};
  box.querySelectorAll('.ql-row').forEach(function (r) {
    const b = r.getBoundingClientRect(); firstTop[r.dataset.key] = [b.left, b.top];   // 2D: the phone dock is a row
  });

  const rankNow = {};
  scored.forEach(function (isl, i) { rankNow[isl.key] = i; });

  const climbers = [];
  const rows = scored.map(function (isl, idx) {
    const nm = islandName(isl.key);
    const hero = HERO_PHOTOS[isl.key] || {};
    let move = '';
    if (quizPrevRanks) {
      const was = quizPrevRanks[isl.key];
      if (was === undefined) { move = '<span class="ql-move ' + (quizSeenKeys[isl.key] ? 'ql-up">▲' : 'ql-new">' + t('quiz.live.new')) + '</span>'; climbers.push(nm); }
      else if (was > idx) { move = '<span class="ql-move ql-up">▲ ' + (was - idx) + '</span>'; climbers.push(nm); }
      else if (was < idx) { move = '<span class="ql-move ql-down">▼ ' + (idx - was) + '</span>'; }
    }
    const grp = (typeof groupName === 'function' && ISLANDS_DATA[isl.key]) ? groupName(ISLANDS_DATA[isl.key].island_group) : '';
    const thumb = hero.url
      ? '<img class="ql-thumb" src="' + thumbUrl(hero.url) + '" alt="" loading="lazy">'
      : '<span class="ql-thumb ql-nophoto">' + nm.charAt(0) + '</span>';
    return '<li class="ql-row' + (idx === 0 ? ' ql-top' : '') + '" data-key="' + isl.key + '">'
         + '<a class="ql-card" href="' + (CURRENT_LANG === 'el' ? '/el' : '') + '/island/' + isl.key + '/">'
         + '<span class="ql-rank">' + (idx + 1) + '</span>' + thumb
         + '<span class="ql-name">' + nm + (grp ? '<small>' + grp + '</small>' : '') + '</span>'
         + move + '</a>'
         + '</li>';
  }).join('');

  box.hidden = false;
  box.innerHTML = quizTripBox(quizAnswersById(), scoreIslandsFromAnswers(quizAnswers).scored) + '<div class="ql-head">' + t('quiz.live.title')
    + '<small>' + (answered ? t('quiz.live.sub') : t('quiz.live.sub0')) + '</small></div>'
    + '<ol class="ql-list">' + rows + '</ol>'
    + (answered < QUIZ_QUESTIONS.length ? '<div class="ql-foot">' + t('quiz.live.foot') + '</div>' : '');

  // FLIP step 2 — put each row back where it was, then let CSS carry it home.
  box.querySelectorAll('.ql-row').forEach(function (r) {
    const was = firstTop[r.dataset.key];
    if (was === undefined) { r.classList.add('ql-enter'); return; }
    const b = r.getBoundingClientRect(), dx = was[0] - b.left, dy = was[1] - b.top;
    if (!dx && !dy) return;
    r.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    r.style.transition = 'none';
  });
  if (box.querySelector('.ql-row')) box.offsetHeight;   // force a reflow
  box.querySelectorAll('.ql-row').forEach(function (r) {
    r.style.transition = 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)';
    r.style.transform = '';
    r.addEventListener('transitionend', function () { r.style.transition = ''; }, { once: true });
  });

  box.querySelectorAll('.ql-row').forEach(function (r) {
    r.addEventListener('click', function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;   // new tab: let the link work
      e.preventDefault(); navigateTo('island', r.dataset.key);
    });
  });

  renderQuizMovement(climbers, answered);
  quizPrevRanks = rankNow;
  scored.forEach(function (isl) { quizSeenKeys[isl.key] = true; });
}

/* costs.json arrived after the board was drawn: refresh only the trip box. */
function renderQuizTripBoxOnly() {
  const box = document.getElementById('quiz-live'), old = box && box.querySelector('.qz-trip');
  if (!old) return;
  const tmp = document.createElement('div'); tmp.innerHTML = quizTripBox(quizAnswersById(), scoreIslandsFromAnswers(quizAnswers).scored);
  old.replaceWith(tmp.firstChild);
}

/* One plain sentence explaining the reshuffle the answer just caused. */
function renderQuizMovement(climbers, answered) {
  const el = document.getElementById('quiz-movement');
  if (!el) return;
  if (!answered) { el.textContent = ''; el.classList.remove('on'); return; }
  if (!climbers.length) {
    // Some questions (trip length, season) rarely reshuffle the top five —
    // say so, and pulse the board, or the answer looks like it did nothing.
    const box = document.getElementById('quiz-live');
    if (box) { box.classList.remove('ql-hold'); void box.offsetWidth; box.classList.add('ql-hold'); }
    el.textContent = t('quiz.move.none');
    el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
    return;
  }
  const names = climbers.slice(0, 3);
  const list = names.length > 1
    ? names.slice(0, -1).join(', ') + ' ' + t('quiz.move.and') + ' ' + names[names.length - 1]
    : names[0];
  el.textContent = list + ' ' + (names.length > 1 ? t('quiz.move.plural') : t('quiz.move.single'));
  el.classList.remove('on');
  void el.offsetWidth;
  el.classList.add('on');
}

/* ---- Match Me ⇄ Trip cost (Nov 2026) ------------------------------------
   The quiz already asks what Trip cost needs (who, how long, budget, when,
   how you get there, car). These turn the answers into trip settings, cost a
   single island or an island-hop with the calculator's own arithmetic
   (costs.json + the ferry graph, same rules as tools/build_trip_cost.py), and
   build the /trip-cost/ link that opens with everything filled in. Figures
   are the calculator's defaults for those settings: no boat days, no extras. */
const QZ_PAX = [1, 2, 4, 4], QZ_ROOMS = [null, null, 1, null];
const QZ_NIGHTS = [2, 4, 7, 10];
const QZ_TIER = ['budget', 'mid', 'comfort', 'comfort'];
const QZ_MONTH = ['may', 'jul', 'sep', 'oct'];
const QZ_LANDMASS = { chania: 'crete', rethymno: 'crete', heraklion: 'crete', lasithi: 'crete',
  'evia-north': 'evia', 'evia-central': 'evia', 'evia-south': 'evia' };   // keep in step with market.json landmasses
const QZ_LOCAL = { elafonisos: [1, 2], kythira: [12, 18], ammouliani: [3, 5], thasos: [4, 7], samothrace: [12, 18], 'evia-north': [3, 5],
  'evia-central': [0, 0, 9], 'evia-south': [8, 12], lefkada: [0, 0, 37], kea: [10, 16], andros: [18, 28], tinos: [25, 45], skyros: [10, 15],
  lemnos: [23, 45], 'agios-efstratios': [24, 40], salamis: [1, 2], gavdos: [60, 90], antikythera: [19, 33], corfu: [11, 18], paxos: [14, 22],
  erikousa: [19, 34], mathraki: [22, 36], othonoi: [22, 36], kefalonia: [11, 18], zakynthos: [9, 15], ithaca: [14, 22], meganisi: [4, 7], kalamos: [4, 8], kastos: [6, 10] };  // LOCAL_PORTS in build_trip_cost.py: [lo, hi, bus]
// grouped for browsing only: no ferry network with the rest of their group (LOOSE in build_trip_cost.py)
const QZ_LOOSE = { thasos: 1, samothrace: 1, ammouliani: 1, elafonisos: 1, kythira: 1, antikythera: 1 };
const QZ_NO_CAR = { hydra: 1, spetses: 1 };
const QZ_GATES = { Piraeus: { lat: 37.942, lng: 23.646 }, Volos: { lat: 39.362, lng: 22.942 } };
const qzL = (en, el) => (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? el : en;
let QZC = null, _qzCostsP = null;
function loadQuizCosts() {
  if (!_qzCostsP) _qzCostsP = fetch('/costs.json', { cache: 'no-cache' })
    .then(r => r.ok ? r.json() : null).catch(() => null).then(c => (QZC = c));
  return _qzCostsP;
}
function qzHav(a, b) { const R = 6371, d = Math.PI / 180, dLat = (b.lat - a.lat) * d, dLng = (b.lng - a.lng) * d;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * d) * Math.cos(b.lat * d) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
function qzNm(km) { const nm = km / 1.852;
  return [Math.min(85, Math.max(7, Math.round(7 + 0.33 * nm))), Math.min(120, Math.max(12, Math.round(12 + 0.55 * nm)))]; }
const qzMid = f => (f[0] + f[1]) / 2;
const qzRnd = n => n < 100 ? Math.round(n / 5) * 5 : Math.round(n / 10) * 10;
function qzGate(k) { const g = ISLANDS_DATA[k].island_group; return g === 'Sporades' ? QZ_GATES.Volos : g === 'Ionian' ? null : QZ_GATES.Piraeus; }
function qzGraphFare(a, b) {
  if (!FERRY_ADJ[a] || !FERRY_ADJ[b]) return null;
  const direct = FERRY_ADJ[a].find(e => e.to === b);
  if (direct) return [direct.plo, direct.phi];
  const change = k => ISLANDS_DATA[k] ? 8 : 40;   // a change of boat, or one back on the mainland (graphFare in build_trip_cost.py)
  const q = [[a, 0, 0, [a], [0, 0]]];
  while (q.length) {
    q.sort((x, y) => x[1] - y[1]); const [n, c, h, path, f] = q.shift();
    if (n === b) return f;
    if (h >= 3) continue;
    for (const e of FERRY_ADJ[n]) if (!path.includes(e.to)) q.push([e.to, c + (e.plo + e.phi) / 2 + (h ? change(n) : 0), h + 1, path.concat(e.to), [f[0] + e.plo, f[1] + e.phi]]);
  }
  return null;
}
// fare of one leg; 'M' = the mainland start / end (legInfo in the calculator)
function qzLeg(a, b) {
  const D = ISLANDS_DATA;
  if (a === 'M' || b === 'M') {
    const k = a === 'M' ? b : a, lp = QZ_LOCAL[k], g = qzGate(k);
    if (lp) return { f: [lp[0], lp[1]], road: lp[1] === 0, bus: lp[2] || 0 };
    if (!g) return { f: [15, 40] };
    return { f: qzNm(qzHav(g, D[k])) };
  }
  if (QZ_LANDMASS[a] && QZ_LANDMASS[a] === QZ_LANDMASS[b]) return { f: [0, 0], road: true, bus: Math.max(5, Math.round(qzHav(D[a], D[b]) * 1.3 * 0.09)) };
  const gf = qzGraphFare(a, b);
  if (gf) return { f: gf };
  if (D[a].island_group === D[b].island_group && ((!QZ_LOOSE[a] && !QZ_LOOSE[b]) || qzHav(D[a], D[b]) <= 130)) return { f: qzNm(qzHav(D[a], D[b])) };
  const side = k => QZ_LOCAL[k] ? [QZ_LOCAL[k][0], QZ_LOCAL[k][1]] : (qzGate(k) ? qzNm(qzHav(qzGate(k), D[k])) : [15, 40]);
  const fa = side(a), fb = side(b); return { f: [fa[0] + fb[0], fa[1] + fb[1]] };
}
const qzSeas = (tbl, mk) => tbl[mk] !== undefined ? tbl[mk] : Math.min.apply(null, Object.values(tbl));
function qzRoomMult(pax, rooms) {
  const r = rooms ? Math.min(pax, Math.max(Math.ceil(pax / 4), rooms)) : Math.max(1, Math.ceil(pax / 2));
  const q = Math.floor(pax / r), x = pax % r; let m = 0;
  for (let i = 0; i < r; i++) { const n = q + (i < x ? 1 : 0); m += n <= 2 ? 1 : n === 3 ? 1.3 : 1.5; }
  return m;
}
/* Trip settings from the answers (calculator defaults where unanswered). */
function quizSettings(A) {
  return {
    pax: A.party !== undefined ? QZ_PAX[A.party] : 2,
    rooms: A.party !== undefined ? QZ_ROOMS[A.party] : null,
    nights: A.duration !== undefined ? QZ_NIGHTS[A.duration] : null,
    tier: A.budget !== undefined ? QZ_TIER[A.budget] : 'mid',
    month: A.month !== undefined ? QZ_MONTH[A.month] : 'jun',
    own: A.transport === 0, fly: A.transport === 3, hire: A.car === 0,
  };
}
/* Total for a trip [{k, n}] under settings S — the calculator's sum. */
function quizTripTotal(trip, S) {
  const C = QZC; if (!C || !C.islands || !trip.length) return null;
  const M = C._meta, I = C.islands, D = ISLANDS_DATA;
  if (trip.some(t => !I[t.k] || !I[t.k].room)) return null;
  const pax = S.pax, rm = qzRoomMult(pax, S.rooms), mk = S.month;
  const first = trip[0].k, last = trip[trip.length - 1].k;
  const flyIn = S.fly && !S.own && D[first].has_airport, flyOut = S.fly && !S.own && D[last].has_airport;
  const legs = [...(flyIn ? [] : [['M', first]]), ...trip.slice(0, -1).map((t, i) => [t.k, trip[i + 1].k]), ...(flyOut ? [] : [[last, 'M']])];
  let tot = 0;
  legs.forEach(([a, b]) => { const l = qzLeg(a, b); tot += qzMid(l.f) * pax; if (l.road && l.bus && !S.own) tot += l.bus * pax; });
  const flight = k => { const nm = qzHav(QZ_GATES.Piraeus, D[k]) / 1.852; return Math.min(120, Math.max(55, Math.round(55 + 0.15 * nm))); };
  if (flyIn) tot += flight(first) * pax;
  if (flyOut) tot += flight(last) * pax;
  const mealF = S.tier === 'budget' ? M.meal_budget : S.tier === 'comfort' ? M.meal_comfort : 1;
  trip.forEach(t => {
    const c = I[t.k], v = S.hire && !S.own && c.car_day;
    const prem = (!S.own && !v && (D[t.k].car_need || 0) >= 4 && c.car_day) ? M.carless_central_premium : 1;
    tot += c.room[S.tier] * qzSeas(M.season_room, mk) * t.n * prem * rm;
    tot += c.meal_pp_mid * mealF * pax * t.n;
    if (v) { const q = Math.ceil(pax / 5); tot += (c.car_day * qzSeas(M.season_car, mk) + M.fuel_per_day) * t.n * q; }
  });
  if (S.own) {
    const carLegs = [['M', first], ...trip.slice(0, -1).map((t, i) => [t.k, trip[i + 1].k]), [last, 'M']];
    carLegs.forEach(([x, y]) => { if (QZ_NO_CAR[x] || QZ_NO_CAR[y]) return; const f = qzLeg(x, y).f; if (f[1] !== 0) tot += Math.min(130, Math.max(25, qzMid(f) * 2.3)); });
    tot += trip.reduce((a, t) => a + (QZ_NO_CAR[t.k] ? 0 : t.n), 0) * M.fuel_per_day;
  }
  return qzRnd(tot);
}
/* Spend per day on the island itself (room, food, hire car) for the party. */
function quizDayCost(k, S) {
  const C = QZC; if (!C || !C.islands || !C.islands[k] || !C.islands[k].room) return null;
  const M = C._meta, c = C.islands[k], v = S.hire && !S.own && c.car_day;
  const prem = (!S.own && !v && (ISLANDS_DATA[k].car_need || 0) >= 4 && c.car_day) ? M.carless_central_premium : 1;
  const mealF = S.tier === 'budget' ? M.meal_budget : S.tier === 'comfort' ? M.meal_comfort : 1;
  let d = c.room[S.tier] * qzSeas(M.season_room, S.month) * prem * qzRoomMult(S.pax, S.rooms) + c.meal_pp_mid * mealF * S.pax;
  if (v) d += (c.car_day * qzSeas(M.season_car, S.month) + M.fuel_per_day) * Math.ceil(S.pax / 5);
  return qzRnd(d);
}
function quizCostUrl(trip, S) {
  const p = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el') ? '/el' : '';
  const I = (QZC && QZC.islands) || {};
  return p + '/trip-cost/?i=' + trip.map(t => t.k + ':' + t.n + (S.hire && !S.own && I[t.k] && I[t.k].car_day ? ':c' : '')).join(',')
    + '&m=' + S.month + '&pax=' + S.pax + '&tier=' + S.tier + (S.rooms ? '&rooms=' + S.rooms : '')
    + (S.fly ? '&fly=1' : '') + (S.own ? '&veh=own' : '') + '&src=quiz';
}
const qzEur = n => '€' + fmtEur(n);
const qzPpl = n => n === 1 ? qzL('1 person', '1 άτομο') : n + ' ' + qzL('people', 'άτομα');
const qzNts = n => n + ' ' + (n === 1 ? qzL('night', 'νύχτα') : qzL('nights', 'νύχτες'));
const qzFor = n => qzL('for ', 'για ') + (n === 1 ? qzL('1', '1') : n);
/* Nights split across stops by how many days each island asks for (min 2). */
function qzSplit(keys, nights) {
  const w = keys.map(k => ISLANDS_DATA[k].days || 3), sw = w.reduce((a, b) => a + b, 0);
  const n = w.map(x => Math.max(2, Math.round(nights * x / sw)));
  let diff = nights - n.reduce((a, b) => a + b, 0);
  while (diff !== 0) {
    const i = diff > 0 ? n.indexOf(Math.max(...n)) : n.indexOf(Math.max(...n.map((x) => x > 2 ? x : -1)));
    if (i < 0) break; n[i] += diff > 0 ? 1 : -1; diff += diff > 0 ? -1 : 1;
  }
  return n;
}
function qzDirect(a, b) {
  if (QZ_LANDMASS[a] && QZ_LANDMASS[a] === QZ_LANDMASS[b]) return { road: true, dur: 0 };
  const es = (FERRY_ADJ[a] || []).filter(e => e.to === b && e.dur <= 240);
  return es.length ? { dur: Math.min(...es.map(e => e.dur)) } : null;
}
/* Best island-hop from the top of the ranking: stops joined by a direct boat
   (or road on Crete / Evia), 2 stops for a week, up to 3 for ten days. */
function quizChain(scored, nights, S) {
  if (!nights || nights < 6) return null;
  const pool = scored.slice(0, 8), top = pool[0] && pool[0].key;
  if (pool.length < 2) return null;
  const maxStops = nights >= 10 ? 3 : 2, cands = [];
  const val = arr => arr.reduce((a, i) => a + i.matchScore, 0) / arr.length + (arr.some(i => i.key === top) ? 0.6 : 0) + (arr.length === 3 ? 0.3 : 0);
  for (let i = 0; i < pool.length; i++) for (let j = 0; j < pool.length; j++) {
    if (i === j) continue;
    const a = pool[i], b = pool[j];
    if (!qzDirect(a.key, b.key)) continue;
    if (i < j) cands.push([a, b]);
    if (maxStops === 3) for (let m = 0; m < pool.length; m++) {
      if (m === i || m === j || m < i) continue;      // a-b-c and c-b-a are the same trip
      const c = pool[m]; if (qzDirect(b.key, c.key)) cands.push([a, b, c]);
    }
  }
  if (!cands.length) return null;
  cands.sort((x, y) => val(y) - val(x));
  let best = cands[0].map(i => i.key);
  // ferry order: start from the end nearest its mainland port (an airport end first when flying in)
  const startCost = k => (S.fly ? (ISLANDS_DATA[k].has_airport ? 0 : 1e6) : 0) + (qzGate(k) ? qzHav(qzGate(k), ISLANDS_DATA[k]) : 0);
  if (startCost(best[best.length - 1]) < startCost(best[0])) best = best.reverse();
  if (S.fly && !best.some(k => ISLANDS_DATA[k].has_airport)) return null;
  const n = qzSplit(best, nights);
  const trip = best.map((k, i) => ({ k, n: n[i] }));
  const legs = best.slice(0, -1).map((k, i) => qzDirect(k, best[i + 1]));
  return { trip, legs, islands: best.map(k => scored.find(s => s.key === k)) };
}
/* Practical facts for the single-island card: how far, airport, car, days. */
function qzFacts(k, skipCar, skipFerry, skipDays) {
  const i = ISLANDS_DATA[k], out = [];
  const m = (typeof ferryMinutesFromMainland === 'function') ? ferryMinutesFromMainland()[k] : undefined;
  if (QZ_LANDMASS[k] === 'evia' || k === 'lefkada') out.push('🚗 ' + qzL('reached by road', 'οδικώς από την ηπειρωτική'));
  else if (m !== undefined && !skipFerry) out.push('⛴ ' + qzDur(m) + qzL(' from the mainland', ' από την ηπειρωτική'));
  if (i.has_airport) out.push('✈ ' + qzL('airport', 'αεροδρόμιο'));
  if (skipCar) { /* covered by Why it fits / Main compromise */ }
  else if ((i.car_need || 0) >= 4) out.push('🚗 ' + qzL('a car helps a lot', 'το αυτοκίνητο βοηθά πολύ'));
  else if ((i.car_need || 0) <= 2) out.push('🚶 ' + qzL('fine without a car', 'άνετα χωρίς αυτοκίνητο'));
  if (i.days && !skipDays) out.push('🗓 ' + qzL('best with ', 'ιδανικά ') + i.days + qzL(' days', ' μέρες'));
  return out.map(x => `<span>${x}</span>`).join('');
}
const qzDur = m => { const h = Math.floor(m / 60), mm = Math.round(m % 60); return h ? h + 'h' + (mm ? ' ' + mm + 'm' : '') : mm + 'm'; };

/* Answer chips (live box + results subtitle). */
const QZ_CHIP_TODO = { party: ['Who?', 'Ποιοι;'], duration: ['How long?', 'Πόσο;'], priority: ['What matters?', 'Τι μετράει;'],
  budget: ['Budget?', 'Budget;'], scene: ['Vibe?', 'Ατμόσφαιρα;'], month: ['When?', 'Πότε;'], transport: ['Getting there?', 'Πώς πας;'], car: ['Car?', 'Αυτοκίνητο;'] };
function quizChips(A, withTodo) {
  const S = quizSettings(A);
  return QUIZ_QUESTIONS.map(q => {
    const a = A[q.id], ic = q.icons ? q.icons[a] : '';
    if (a === undefined) return withTodo ? `<span class="qz-chip todo">${qzL(...QZ_CHIP_TODO[q.id])}</span>` : '';
    let txt;
    if (q.id === 'party') txt = qzPpl(S.pax);
    else if (q.id === 'duration') txt = qzNts(S.nights);
    else txt = ((CURRENT_LANG === 'el' && q.options_el) ? q.options_el : q.options)[a].split(/\s[—(]/)[0];
    return `<span class="qz-chip">${ic ? ic + ' ' : ''}${txt}</span>`;
  }).join('');
}
/* "Your trip so far": the answers as trip settings, and a rough total for the
   current #1 island that narrows as the answers come in. */
function quizTripBox(A, scored) {
  const S = quizSettings(A), top = scored[0];
  let est = '';
  if (QZC && top && (A.party !== undefined || A.duration !== undefined || A.budget !== undefined)) {
    const n = S.nights || ISLANDS_DATA[top.key].days || 3, tot = quizTripTotal([{ k: top.key, n }], S);
    if (tot) {
      const M = QZC._meta, lo = qzRnd(tot * (M.range_lo || 0.85)), hi = qzRnd(tot * (M.range_hi || 1.25));
      est = `<div class="qz-est"><span>${qzL('Rough estimate', 'Πρόχειρη εκτίμηση')}</span><b>${qzEur(lo)}–${fmtEur(hi)}</b></div>`
        + `<div class="qz-est-s">${qzFor(S.pax)} · ${qzNts(n)} ${qzL('on', 'σε')} ${islandName(top.key)}. ${qzL('Narrows as you answer.', 'Στενεύει όσο απαντάς.')}</div>`
        + `<div class="qz-est-m"><span>🧳 ${qzFor(S.pax)} · ${qzNts(n)} · ${islandName(top.key)}</span><b>${qzEur(lo)}–${fmtEur(hi)}</b></div>`;
    }
  }
  return `<div class="qz-trip"><div class="qz-trip-h">🧳 ${qzL('Your trip so far', 'Το ταξίδι σου ως τώρα')}</div><div class="qz-chips">${quizChips(A, true)}</div>${est}</div>`;
}
function quizAnswersById() {
  const A = {}; QUIZ_QUESTIONS.forEach((q, i) => { if (quizAnswers[i] !== undefined) A[q.id] = quizAnswers[i]; }); return A;
}
/* Real numbers on the options: €/day per person on the budget question,
   how many islands are left on the transport question. */
function quizDecorateOptions() {
  const q = QUIZ_QUESTIONS[quizStep]; if (!q) return;
  const btns = document.querySelectorAll('#quiz-container .quiz-option');
  const put = (i, txt) => { const tx = btns[i] && btns[i].querySelector('.quiz-opt-tx'); if (!tx || !txt) return;
    let em = tx.querySelector('.qz-tag'); if (!em) { em = document.createElement('em'); em.className = 'qz-tag'; tx.appendChild(em); } em.textContent = txt; };
  if (q.id === 'budget' && QZC && QZC.islands) {
    const A = quizAnswersById(), mk = A.month !== undefined ? QZ_MONTH[A.month] : 'jun', M = QZC._meta;
    const pct = (arr, p) => { const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
    const day = tier => Object.values(QZC.islands).filter(c => c.room && c.room[tier]).map(c =>
      c.room[tier] * qzSeas(M.season_room, mk) / 2 + c.meal_pp_mid * (tier === 'budget' ? M.meal_budget : tier === 'comfort' ? M.meal_comfort : 1));
    const pp = qzL(' / day pp', ' /άτομο/μέρα');
    ['budget', 'mid', 'comfort'].forEach((tier, i) => { const d = day(tier); put(i, '≈ ' + qzEur(qzRnd(pct(d, 0.25))) + '–' + fmtEur(qzRnd(pct(d, 0.75))) + pp); });
    const dc = day('comfort'); put(3, qzEur(qzRnd(pct(dc, 0.75))) + '+' + pp);
  }
  if (q.id === 'transport') {
    [1, 3].forEach(t => { const n = ISLANDS.filter(i => quizEligible(i, t)).length; put(t, n + ' ' + qzL('islands', 'νησιά')); });
  }
}
/* Desktop: the island photo is a banner behind the question only; the page
   below it is light. The banner ends just under the headline. */
function quizSizeBand() {
  const vm = document.getElementById('view-match'); if (!vm) return;
  // phones too (Nov 2026): the band ends under the headline, the rest of the screen is light
  const phone = !window.matchMedia('(min-width: 841px)').matches;
  // phones: the 'why' line sits on the photo too, so the band ends under it
  const h = vm.classList.contains('mq-res') ? vm.querySelector('.qz-rhead')
    : ((phone && vm.querySelector('.quiz-why')) || vm.querySelector('.quiz-question'));
  if (!h) return;
  const b = h.getBoundingClientRect().bottom - vm.getBoundingClientRect().top;
  vm.style.setProperty('--mq-band', Math.round(b + (phone ? 14 : 26)) + 'px');
}
window.addEventListener('resize', () => { try { quizSizeBand(); } catch (_) {} });

function computeQuizResults() {
  if (!QZC && !computeQuizResults._w) { computeQuizResults._w = 1; loadQuizCosts().then(() => computeQuizResults()); return; }
  const ctx = scoreIslandsFromAnswers(quizAnswers);
  try { track('quiz_complete', { top_island: (ctx.scored[0] || {}).key || '', answers: Object.keys(quizAnswers).length }); } catch (_) {}
  const { A, priority, budgetMod, scenePref, seasonIdx, seasonMonths, transportPref, tripDays } = ctx;
  const scored = ctx.scored.slice(0, 5);   // five: fits one phone screen, and a shortlist you can act on
  const container = document.getElementById('quiz-container');
  const results = document.getElementById('quiz-results');
  if (!container || !results) return;
  container.style.display = 'none'; results.style.display = '';
  const liveBox = document.getElementById('quiz-live');
  if (liveBox) liveBox.hidden = true;
  const vmR = document.getElementById('view-match');
  if (vmR) { vmR.classList.remove('mq-live'); vmR.classList.add('mq-res'); }
  const mv = document.getElementById('quiz-movement'); if (mv) { mv.textContent = ''; mv.classList.remove('on'); }
  const ctaAff = document.getElementById('cta-affiliate');
  if (ctaAff) {
    ctaAff.style.display = '';
    // Phones: dock the ferry/car buttons under the results (same screen) instead of below the fold.
    if (vmR && window.matchMedia('(max-width: 840px)').matches && ctaAff.parentNode !== vmR) vmR.appendChild(ctaAff);
  }
  const dimLabels = (CURRENT_LANG === 'el')
    ? ['Παραλία', 'Πολιτισμός', 'Νυχτερινή ζωή', 'Ηρεμία και φύση']
    : ['Beach', 'Culture', 'Nightlife', 'Peace & nature'];
  const dimLabel = dimLabels[A.priority] || (CURRENT_LANG === 'el' ? 'Συνολικά' : 'Overall');
  const driveOnSet = new Set(['lefkada','evia-north','evia-central','evia-south',
    'thasos','corfu','kefalonia','zakynthos','salamis','poros','aegina','agistri',
    'spetses','hydra','elafonisos','kythira','ithaca','ammouliani']);
  // Greek needs adjective/noun agreement, so the lead reason is a whole
  // phrase per dimension rather than "Top" + label ("Κορυφαία πολιτισμός").
  const EL_LEAD = {
    0: ['Κορυφαίες παραλίες', 'Πολύ καλές παραλίες'],
    1: ['Πλούσια ιστορία και πολιτισμός', 'Αξιόλογη ιστορία και πολιτισμός'],
    2: ['Έντονη νυχτερινή ζωή', 'Καλή νυχτερινή ζωή'],
    3: ['Απόλυτη ηρεμία και φύση', 'Ήσυχο, με φύση'],
  };
  const leadPhrase = (tier) => (CURRENT_LANG === 'el')
    ? ((EL_LEAD[A.priority] || ['Κορυφαίο συνολικά', 'Πολύ καλό συνολικά'])[tier])
    : `${t(tier === 0 ? 'quiz.why.top' : 'quiz.why.strong')} ${dimLabel.toLowerCase()}`;
  const whyText = (island) => {
    const reasons = [];
    if (island[priority] >= 4.5) reasons.push(`${leadPhrase(0)} (${fmt(island[priority])})`);
    else if (island[priority] >= 3.8) reasons.push(`${leadPhrase(1)} (${fmt(island[priority])})`);
    // Don't restate the dimension the user already picked as their priority:
    // with 'Affordability' chosen this produced "Top affordability (4.5) · Very
    // affordable" on every card. Same trap for nightlife and the scene reason.
    if (budgetMod > 0 && island.afford >= 4 && priority !== 'afford') reasons.push(t('quiz.why.affordable'));
    if (scenePref >= 2 && island.pop < 5000 && priority !== 'nature') reasons.push(t('quiz.why.lowcrowds'));
    if (scenePref === 0 && island.night >= 4.5 && priority !== 'night') reasons.push(t('quiz.why.scene'));
    if (tripDays !== undefined && island.days && island.days <= tripDays) reasons.push(quizFitsTxt(island.days));
    if (seasonIdx !== undefined && WTV_TAGS[island.key]) {
      const months = seasonMonths[seasonIdx] || [];
      const allPerfect = months.every(mi => WTV_TAGS[island.key][mi] === 3);
      if (allPerfect) reasons.push(t('quiz.why.season'));
    }
    if (transportPref === 0 && driveOnSet.has(island.key)) reasons.push(t('quiz.why.transport.car'));
    else if (transportPref === 3 && island.has_airport) reasons.push(t('quiz.why.transport.fly'));
    if (!reasons.length) reasons.push(`${t('quiz.why.overall')} ${fmt(island.total)}`);
    return reasons.slice(0, 2).join(' · ');
  };
  // ---- results v2 (Nov 2026): best single island + best island-hop, both costed ----
  const S = quizSettings(A);
  const all = ctx.scored, topI = scored[0];
  // ---- trade-offs (Dec 2026): every answer checked against the island's data.
  // ok = "Why it fits" lines; bad = mismatches, worst first. Each bad carries a
  // test, so the card can name the best-ranked island that passes it.
  const QZ_SEASON = [['spring', 'την άνοιξη'], ['high summer', 'το κατακαλόκαιρο'], ['early autumn', 'αρχές φθινοπώρου'], ['the off season', 'εκτός σεζόν']];
  const QZ_PRIO = { beach: ['Beaches', 'Οι παραλίες'], hist: ['History', 'Η ιστορία'], night: ['Nightlife', 'Η νυχτερινή ζωή'], nature: ['Peace and nature', 'Η ηρεμία'] };
  const fmMap = (typeof ferryMinutesFromMainland === 'function') ? ferryMinutesFromMainland() : {};
  const qzChecks = (isl) => {
    const k = isl.key, D = ISLANDS_DATA[k] || {}, ok = [], bad = [];
    const road = QUIZ_ROAD_LINKED.has(k), m = fmMap[k];
    if (A.priority !== undefined && isl[priority] !== undefined) {
      const v = isl[priority], P = QZ_PRIO[priority] || ['It', 'Αυτό'];
      if (v >= 4.5) ok.push(`${leadPhrase(0)} (${fmt(v)})`);
      else if (v >= 3.8) ok.push(`${leadPhrase(1)} (${fmt(v)})`);
      else if (v < 3.5) bad.push({ sev: 2, txt: qzL(`${P[0]} are not its strength (${fmt(v)})`, `${P[1]} δεν είναι το δυνατό του σημείο (${fmt(v)})`),
        sub: qzL('It made the list on the other answers.', 'Μπήκε στη λίστα χάρη στις άλλες απαντήσεις.'), short: qzL(`${P[0].toLowerCase()} ${fmt(v)}`, `${P[1].replace(/^(Οι|Η) /, '').toLowerCase()} ${fmt(v)}`),
        need: qzL(`Want the best for ${P[0].toLowerCase()}?`, `Θες το καλύτερο σε αυτό;`), test: s => (s[priority] || 0) >= 4.3 });
    }
    if (A.car === 1) {
      const cn = D.car_need || 0;
      if (cn <= 2) ok.push(qzL('No car needed', 'Άνετα χωρίς αυτοκίνητο'));
      else if (cn >= 4) bad.push({ sev: 3, txt: qzL('a car helps a lot here', 'εδώ το αυτοκίνητο βοηθά πολύ'),
        sub: qzL('Buses cover the main town and a few beaches. We priced a central room so you can walk more.', 'Το λεωφορείο καλύπτει την πόλη και λίγες παραλίες. Υπολογίσαμε δωμάτιο στο κέντρο για να περπατάς περισσότερο.'),
        short: qzL('car helps a lot', 'θέλει αυτοκίνητο'), need: qzL('Must be car-free?', 'Χωρίς αυτοκίνητο οπωσδήποτε;'), test: s => (ISLANDS_DATA[s.key].car_need || 0) <= 2 });
      else bad.push({ sev: 1, txt: qzL('a car helps for the far beaches', 'για τις μακρινές παραλίες βοηθά το αυτοκίνητο'),
        sub: qzL('The town and the nearer beaches work on foot or by bus.', 'Η πόλη και οι κοντινές παραλίες βγαίνουν με τα πόδια ή με λεωφορείο.'),
        short: qzL('car helps for far beaches', 'αυτοκίνητο για μακρινές παραλίες'), need: qzL('Must be car-free?', 'Χωρίς αυτοκίνητο οπωσδήποτε;'), test: s => (ISLANDS_DATA[s.key].car_need || 0) <= 2 });
    }
    if (transportPref === 0 && road) ok.push(t('quiz.why.transport.car'));
    else if (transportPref === 3 && D.has_airport) ok.push(qzL('Has an airport', 'Έχει αεροδρόμιο'));
    else if ((transportPref === 1 || transportPref === 2) && !road && m !== undefined) {
      if (m <= 180) ok.push(qzL(`Only ${qzDur(m)} from the mainland`, `Μόνο ${qzDur(m)} από την ηπειρωτική`));
      else if (m > 300) bad.push({ far: 1, sev: 2, txt: qzL(`the trip there, about ${qzDur(m)} by ferry`, `η διαδρομή, περίπου ${qzDur(m)} με το πλοίο`),
        sub: D.has_airport ? qzL('Or fly in: it has an airport.', 'Ή πέτα: έχει αεροδρόμιο.') : qzL('That is most of a day each way.', 'Σχεδόν μία μέρα για να πας και μία για να γυρίσεις.'),
        short: qzL(`${qzDur(m)} ferry`, `${qzDur(m)} πλοίο`), need: qzL('Shorter trip there?', 'Πιο σύντομη διαδρομή;'),
        test: s => QUIZ_ROAD_LINKED.has(s.key) || (fmMap[s.key] !== undefined && fmMap[s.key] <= 300) });
    }
    const nts = S.nights, dd = D.days || isl.days;
    if (nts && dd) {
      if (dd <= nts) ok.push(quizFitsTxt(dd));
      else if (dd >= nts + 2) bad.push({ stay: 1, sev: 1, txt: qzL(`it deserves ${dd} days; you have ${nts} nights`, `θέλει ${dd} μέρες· έχεις ${nts} νύχτες`),
        sub: qzL('Pick one area and skip the far side.', 'Διάλεξε μία περιοχή και άφησε την άλλη άκρη.'), short: qzL(`best with ${dd} days`, `ιδανικά ${dd} μέρες`),
        need: qzL(`Fits ${nts} nights?`, `Για ${nts} νύχτες;`), test: s => (ISLANDS_DATA[s.key].days || 9) <= nts + 1 });
    }
    if (seasonIdx !== undefined && WTV_TAGS[k]) {
      const ms = seasonMonths[seasonIdx] || [], tg = ms.map(mi => WTV_TAGS[k][mi]), sn = qzL(...QZ_SEASON[seasonIdx]);
      const seasonOk = kk => { const g = (WTV_TAGS[kk] || []); const v = ms.map(mi => g[mi] || 0); return v.length && v.reduce((a, b) => a + b, 0) / v.length >= 2; };
      if (tg.length && tg.every(x => x === 3)) ok.push(qzL(`Ideal in ${sn}`, `Ιδανικό ${sn}`));
      else if (tg.filter(x => x === 0).length > tg.length / 2) bad.push({ sev: 3, txt: qzL(`mostly closed in ${sn}`, `${sn} είναι κυρίως κλειστό`),
        sub: qzL('Many rooms and tavernas shut, and boats run less often.', 'Πολλά δωμάτια και ταβέρνες κλείνουν, και τα πλοία αραιώνουν.'), short: qzL('mostly closed then', 'κλειστό τότε'),
        need: qzL(`Better in ${sn}?`, `Καλύτερο ${sn};`), test: s => seasonOk(s.key) });
      else if (tg.length && tg.every(x => x <= 1)) bad.push({ sev: 2, txt: qzL(`${sn} is past its best here`, `${sn} δεν είναι η καλύτερη εποχή του`),
        sub: qzL('Open, but quieter and cooler than its peak.', 'Ανοιχτό, αλλά πιο ήσυχο και δροσερό από την καλή του εποχή.'), short: qzL('off-peak then', 'όχι η εποχή του'),
        need: qzL(`Better in ${sn}?`, `Καλύτερο ${sn};`), test: s => seasonOk(s.key) });
    }
    if (scenePref >= 2 && isl.night >= 4.5) bad.push({ sev: 1, txt: qzL('busy, lively evenings in season', 'πολύς κόσμος και ζωντανά βράδια τη σεζόν'),
      sub: qzL('Stay outside the main town for quiet nights.', 'Μείνε έξω από την πόλη για ήσυχες νύχτες.'), short: qzL('busy in season', 'πολύς κόσμος'),
      need: qzL('Want it quieter?', 'Θες πιο ήσυχο;'), test: s => s.night < 4 });
    else if (scenePref >= 2 && isl.pop < 5000) ok.push(t('quiz.why.lowcrowds'));
    if (scenePref === 0 && isl.night <= 2.5) bad.push({ sev: 2, txt: qzL('quiet evenings, little nightlife', 'ήσυχα βράδια, λίγη νυχτερινή ζωή'),
      sub: qzL('Tavernas, not bars.', 'Ταβέρνες, όχι μπαρ.'), short: qzL('quiet evenings', 'ήσυχα βράδια'),
      need: qzL('Want a real scene?', 'Θες έντονη ζωή;'), test: s => s.night >= 4 });
    else if (scenePref === 0 && isl.night >= 4.5 && priority !== 'night') ok.push(t('quiz.why.scene'));
    if (A.budget === 0 && isl.afford <= 2) bad.push({ sev: 2, txt: qzL('pricey for a tight budget', 'ακριβό για μικρό budget'),
      sub: qzL('Rooms here cost well above the Greek average.', 'Τα δωμάτια εδώ είναι αρκετά πάνω από τον μέσο όρο.'), short: qzL('pricey', 'ακριβό'),
      need: qzL('Need it cheaper?', 'Θες πιο οικονομικό;'), test: s => s.afford >= 3.5 });
    else if (budgetMod > 0 && isl.afford >= 4 && priority !== 'afford') ok.push(t('quiz.why.affordable'));
    bad.sort((a, b) => b.sev - a.sev);
    return { ok, bad };
  };
  const qzAlt = (k, b) => ctx.scored.find(s => s.key !== k && b.test(s) && !qzChecks(s).bad.some(x => x.sev >= b.sev));
  const qzTotal = k => quizTripTotal([{ k, n: S.nights || ISLANDS_DATA[k].days || 3 }], S);

  const base = CURRENT_LANG === 'el' ? '/el' : '';
  const photo = (k, cls) => { const h = HERO_PHOTOS[k] || {}; return h.url ? `<img class="${cls}" src="${heroSrc(h.url)}" alt="" loading="lazy">` : ''; };
  const grp = k => (typeof groupName === 'function' && ISLANDS_DATA[k]) ? groupName(ISLANDS_DATA[k].island_group) : '';
  const costBox = (trip, extra) => {
    const tot = quizTripTotal(trip, S), nts = trip.reduce((a, t) => a + t.n, 0);
    const how = S.own ? qzL('ferry + your car', 'πλοίο + το αυτοκίνητό σου') : S.fly ? qzL('flights', 'πτήσεις') : qzL('ferries', 'πλοία');
    const sub = `${qzFor(S.pax)} · ${qzNts(nts)} · ${how}${S.hire && !S.own ? ' · ' + qzL('hire car', 'ενοικίαση') : ''}${extra ? ' · ' + extra : ''}`;
    return `<div class="qz-cost"><div>${tot ? `<b>≈ ${qzEur(tot)}</b>` : ''}<small>${sub}</small></div>`
      + `<a class="qz-btn" href="${quizCostUrl(trip, S)}" data-src="${trip.length > 1 ? 'quiz_hop' : 'quiz_single'}">🧮 ${qzL('Cost this trip', 'Κόστισε το ταξίδι')}</a></div>`;
  };
  const topFit = () => {
    const c = qzChecks(topI), b = c.bad[0];
    const fit = c.ok.length ? `<div class="qz-lbl qz-lbl-ok">${qzL('Why it fits', 'Γιατί ταιριάζει')}</div><ul class="qz-fit">${c.ok.slice(0, 3).map(x => `<li>${x}</li>`).join('')}</ul>`
      : `<p class="qz-why">${whyText(topI)}</p>`;
    if (!b) return fit;
    const alt = qzAlt(topI.key, b);
    return fit + `<div class="qz-comp"><b>⚠ ${qzL('Main compromise: ', 'Το βασικό μειονέκτημα: ')}${b.txt}</b>${b.sub}</div>`
      + (alt ? `<a class="qz-must" href="${base}/island/${alt.key}/" data-key="${alt.key}"><span>${b.need}</span><b>${qzL('Best fit: ', 'Καλύτερη επιλογή: ')}${islandName(alt.key)} →</b></a>` : '');
  };
  const singleTrip = [{ k: topI.key, n: S.nights || ISLANDS_DATA[topI.key].days || 3 }];
  const chain = quizChain(all, S.nights, S);
  let cards = `<div class="qz-pick">
      <a class="qz-img" href="${base}/island/${topI.key}/" data-key="${topI.key}">${photo(topI.key, 'qz-ph')}<span class="qz-badge">🏆 ${qzL('Best single island', 'Το καλύτερο ένα νησί')}</span><h3>${islandName(topI.key)}<small>${grp(topI.key)}</small></h3></a>
      <div class="qz-in">${topFit()}<div class="qz-facts">${qzFacts(topI.key, A.car !== undefined, A.transport === 1 || A.transport === 2, A.duration !== undefined)}</div>${costBox(singleTrip)}</div></div>`;
  if (chain) {
    const single = quizTripTotal(singleTrip, S), hopTot = quizTripTotal(chain.trip, S);
    const diff = (single && hopTot) ? hopTot - single : null;
    const diffTxt = diff === null || Math.abs(diff) < 20 ? qzL('about the same as one island', 'περίπου όσο ένα νησί')
      : (diff > 0 ? '+' + qzEur(diff) + qzL(' vs one island', ' από ένα νησί') : qzEur(-diff) + qzL(' less than one island', ' λιγότερα από ένα νησί'));
    const stops = chain.trip.map((t, i) => {
      const leg = chain.legs[i];
      const legH = leg ? `<span class="qz-leg">${leg.road ? '🚗' : '⛴'}<small>${leg.road ? qzL('by road', 'οδικώς') : qzDur(leg.dur)}</small></span>` : '';
      return `<a class="qz-stop" href="${base}/island/${t.k}/" data-key="${t.k}">${islandName(t.k)}<small>${qzNts(t.n)}</small></a>${legH}`;
    }).join('');
    const names = chain.trip.map(t => islandName(t.k));
    const whys = chain.islands.map(i => `<li><b>${islandName(i.key)}</b> · ${whyText(i)}</li>`).join('');
    // worst mismatch per island (nights are split across the hop, so the stay check doesn't apply)
    // A long crossing only counts if every island in the hop is far: otherwise you start from the near one.
    const hopChk = chain.islands.map(i => ({ n: islandName(i.key), bad: qzChecks(i).bad.filter(x => !x.stay && x.sev >= 2) }));
    const allFar = hopChk.every(h => h.bad.some(x => x.far));
    const hopBad = hopChk.map(h => ({ n: h.n, b: h.bad.find(x => allFar || !x.far) })).filter(x => x.b);
    const hopBy = {}; hopBad.forEach(x => { (hopBy[x.b.short] = hopBy[x.b.short] || []).push(x.n); });
    const hopComp = hopBad.length ? `<div class="qz-comp qz-comp-hop"><b>⚠ ${qzL('Main compromise', 'Το βασικό μειονέκτημα')}</b>${Object.keys(hopBy).map(k => `${hopBy[k].join(qzL(' and ', ' και '))}: ${k}`).join(' · ')}</div>` : '';
    cards += `<div class="qz-pick qz-hop">
      <div class="qz-img qz-img2">${chain.trip.slice(0, 2).map(t => `<span>${photo(t.k, 'qz-ph')}</span>`).join('')}<span class="qz-badge hop">⛴ ${qzL('Best island-hop', 'Το καλύτερο island hopping')}</span><h3>${names.join(' + ')}<small>${chain.legs.every(l => l.road) ? qzL('one island, two bases, by road', 'ένα νησί, δύο βάσεις, οδικώς') : qzL('direct boats between them', 'απευθείας πλοία μεταξύ τους')}</small></h3></div>
      <div class="qz-in"><div class="qz-chain">${stops}</div><ul class="qz-whys">${whys}</ul>${hopComp}${costBox(chain.trip, diffTxt)}</div></div>`;
  }
  const runRow = (isl, idx) => {
    const d = qzTotal(isl.key), c = qzChecks(isl), b = c.bad[0];
    const tag = b && b.sev >= 1 ? `<span class="qz-tg am">⚠ ${b.short}</span>` : (() => { const w = whyText(isl), g = c.ok.find(x => !w.includes(x)); return g ? `<span class="qz-tg ok">✓ ${g}</span>` : ''; })();
    return `<div class="qz-rr" data-key="${isl.key}"><span class="qz-rn">${idx + 2}</span>`
      + `<a class="qz-rth" href="${base}/island/${isl.key}/" data-key="${isl.key}">${photo(isl.key, '') || '<i></i>'}</a>`
      + `<a class="qz-rt" href="${base}/island/${isl.key}/" data-key="${isl.key}"><b>${islandName(isl.key)}</b><small>${whyText(isl)}</small>${tag}</a>`
      + `<span class="qz-rd">${d ? `≈ ${qzEur(d)}<small>${qzL('trip total', 'σύνολο ταξιδιού')}</small>` : ''}</span>`
      + `<a class="qz-rc" href="${base}/#compare/${topI.key}-vs-${isl.key}" data-pair="${topI.key},${isl.key}" title="${islandName(isl.key)} vs ${islandName(topI.key)}">${qzL('Compare', 'Σύγκρινε')} →</a></div>`;
  };
  const runPool = carFree => all.filter(s => s.key !== topI.key && (!carFree || (ISLANDS_DATA[s.key].car_need || 0) <= 2)).slice(0, 4);
  const runners = runPool(false).map(runRow).join('');
  const carTog = A.car === 1 ? `<button type="button" class="qz-tog" aria-pressed="false">☐ ${qzL('Only islands without a car', 'Μόνο νησιά χωρίς αυτοκίνητο')}</button>` : '';
  const runBox = `<div class="qz-runners"><div class="qz-rh"><span>${qzL('Also a good match', 'Ταιριάζουν επίσης')}</span>${carTog}</div><div class="qz-rlist">${runners}</div><div class="qz-rnote">${qzL('All prices are trip totals', 'Όλες οι τιμές είναι για όλο το ταξίδι')}: ${qzFor(S.pax)} · ${qzNts(S.nights || 3)}</div></div>`;
  results.innerHTML = `<div class="qz-rhead"><div><div class="quiz-results-title">${t('match.results.title')}</div><div class="qz-chips qz-chips-res">${quizChips(A, false)}</div></div><button class="quiz-retake-btn">↻ ${t('match.retake')}</button></div>
    <div class="qz-grid${chain ? '' : ' qz-one'}">${cards}${chain ? '' : runBox}</div>
    ${chain ? runBox : ''}
    <div class="qz-foot"><button type="button" class="qz-save">⭐ ${qzL('Save all to my shortlist', 'Αποθήκευσέ τα όλα στη λίστα μου')}</button><span>${qzL('Estimates use our typical room, food and fare prices for your month; Trip cost lets you change everything.', 'Οι εκτιμήσεις βασίζονται σε τυπικές τιμές δωματίων, φαγητού και εισιτηρίων για τον μήνα σου· στο Κόστος ταξιδιού αλλάζεις τα πάντα.')}</span></div>`;
  const bindLinks = root => {
    root.querySelectorAll('[data-key]').forEach(a => { if (a.tagName !== 'A') return; a.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
      e.preventDefault(); navigateTo('island', a.dataset.key);
    }); });
    root.querySelectorAll('.qz-rc').forEach(a => a.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
      e.preventDefault(); navigateTo('compare', { pair: a.dataset.pair.split(',') });
    }));
  };
  bindLinks(results);
  const tog = results.querySelector('.qz-tog');
  if (tog) tog.addEventListener('click', () => {
    const on = tog.getAttribute('aria-pressed') !== 'true';
    tog.setAttribute('aria-pressed', on ? 'true' : 'false');
    tog.textContent = (on ? '☑ ' : '☐ ') + qzL('Only islands without a car', 'Μόνο νησιά χωρίς αυτοκίνητο');
    const list = results.querySelector('.qz-rlist'); list.innerHTML = runPool(on).map(runRow).join('');
    bindLinks(list);
    try { track('quiz_carfree_toggle', { on: on ? 1 : 0 }); } catch (_) {}
  });
  results.querySelectorAll('.qz-btn').forEach(a => a.addEventListener('click', () => { try { track('plan_trip', { src: a.dataset.src, n: (a.href.match(/i=([^&]*)/) || ['', ''])[1].split(',').length }); } catch (_) {} }));
  results.querySelector('.qz-save').addEventListener('click', (e) => {
    const sl = getShortlist(); scored.forEach(i => { if (!sl.includes(i.key)) sl.push(i.key); }); saveShortlist(sl);
    try { updateShortlistCount(); } catch (_) {}
    e.currentTarget.textContent = '✓ ' + qzL('Saved to your shortlist', 'Αποθηκεύτηκαν στη λίστα σου'); e.currentTarget.disabled = true;
    try { track('quiz_saved', { n: scored.length }); } catch (_) {}
  });
  quizSizeBand();
  results.querySelector('.quiz-retake-btn').addEventListener('click', () => { quizAnswers = {}; quizAny = {}; quizStep = 0; quizPrevRanks = null; quizSeenKeys = {};
    const cb = document.getElementById('cta-affiliate'); if (cb) cb.style.display = 'none';
    renderQuizStep(); });
}

/* ============================================================
   LIGHTBOX
   Click any <img class="lightbox-img"> to open in a fullscreen
   overlay. Arrow keys / swipe to navigate. Esc / click-outside
   / X to close. Reads CC credit from data-credit-* attributes.
============================================================ */
(function() {
  let overlay = null;
  let imgEl = null;
  let captionEl = null;
  let prevBtn = null;
  let nextBtn = null;
  let closeBtn = null;
  let currentIndex = 0;
  let imageSet = []; // array of <img> nodes that participate in lightbox
  let touchStartX = 0;
  let touchStartY = 0;
  let lastFocused = null;
  let bodyOverflow = '';

  function buildOverlay() {
    overlay = document.createElement('div');
    overlay.className = 'lightbox-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Image viewer');
    overlay.innerHTML = ''
      + '<button class="lightbox-close" aria-label="Close">&times;</button>'
      + '<button class="lightbox-prev" aria-label="Previous image">&#8249;</button>'
      + '<button class="lightbox-next" aria-label="Next image">&#8250;</button>'
      + '<div class="lightbox-content">'
      +   '<img class="lightbox-content-img" alt="">'
      +   '<div class="lightbox-caption"></div>'
      + '</div>';
    document.body.appendChild(overlay);

    imgEl     = overlay.querySelector('.lightbox-content-img');
    captionEl = overlay.querySelector('.lightbox-caption');
    prevBtn   = overlay.querySelector('.lightbox-prev');
    nextBtn   = overlay.querySelector('.lightbox-next');
    closeBtn  = overlay.querySelector('.lightbox-close');

    prevBtn.addEventListener('click',  function(e) { e.stopPropagation(); navigate(-1); });
    nextBtn.addEventListener('click',  function(e) { e.stopPropagation(); navigate(1); });
    closeBtn.addEventListener('click', function(e) { e.stopPropagation(); close(); });
    overlay.addEventListener('click',  function(e) {
      // click-outside-image closes
      if (e.target === overlay || e.target.classList.contains('lightbox-content')) close();
    });

    // Touch / swipe
    overlay.addEventListener('touchstart', function(e) {
      if (e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      }
    }, { passive: true });
    overlay.addEventListener('touchend', function(e) {
      if (touchStartX === 0) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - touchStartX;
      const dy = t.clientY - touchStartY;
      touchStartX = 0;
      // Horizontal swipe > 50px and not too vertical = navigate
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
        navigate(dx > 0 ? -1 : 1);
      }
    }, { passive: true });
  }

  function buildCaption(img) {
    const artist  = img.getAttribute('data-credit-artist')   || '';
    const license = img.getAttribute('data-credit-license')  || '';
    const pageUrl = img.getAttribute('data-credit-page-url') || '';
    if (!artist && !license) return '';
    const text = artist
      ? (license ? '© ' + artist + ' / ' + license : '© ' + artist)
      : license;
    if (pageUrl) {
      return '<a href="' + pageUrl.replace(/"/g, '&quot;')
        + '" target="_blank" rel="noopener noreferrer">' + text + '</a>';
    }
    return text;
  }

  function show(index) {
    if (!imageSet.length) return;
    currentIndex = (index + imageSet.length) % imageSet.length;
    const src = imageSet[currentIndex];
    imgEl.src = src.src;
    imgEl.alt = src.alt || '';
    captionEl.innerHTML = buildCaption(src);
    // Hide nav buttons if only one image
    const single = imageSet.length <= 1;
    prevBtn.style.display = single ? 'none' : '';
    nextBtn.style.display = single ? 'none' : '';
  }

  function navigate(delta) { show(currentIndex + delta); }

  function open(triggerImg) {
    if (!overlay) buildOverlay();
    // Re-collect image set every open — page content may have changed
    imageSet = Array.prototype.slice.call(
      document.querySelectorAll('img.lightbox-img')
    ).filter(function(img) { return img.src && img.offsetParent !== null; });
    // The triggering image might not be in the set if it's inside a popup —
    // include it explicitly at the appropriate index.
    if (imageSet.indexOf(triggerImg) === -1) {
      imageSet = [triggerImg];
      currentIndex = 0;
    } else {
      currentIndex = imageSet.indexOf(triggerImg);
    }
    show(currentIndex);
    overlay.classList.add('lightbox-open');
    lastFocused = document.activeElement;
    closeBtn.focus();
    bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }

  function close() {
    if (!overlay) return;
    overlay.classList.remove('lightbox-open');
    imgEl.src = '';
    document.body.style.overflow = bodyOverflow;
    if (lastFocused && typeof lastFocused.focus === 'function') {
      try { lastFocused.focus(); } catch (e) {}
    }
  }

  // Global delegated click handler — catches clicks on lightbox-img anywhere
  // in the document, INCLUDING inside Leaflet popups. We use the CAPTURE phase
  // (third arg = true) so we receive the click BEFORE any handler down the
  // tree can call e.stopPropagation() — Leaflet does this on popup content
  // to prevent map-click events, which would otherwise stop our delegation.
  document.addEventListener('click', function(e) {
    const target = e.target;
    // Don't open lightbox if the click is on/inside the credit badge —
    // that has its own toggle behaviour.
    if (target && target.closest && target.closest('.photo-credit-badge')) return;
    if (target && target.tagName === 'IMG' && target.classList.contains('lightbox-img')) {
      e.preventDefault();
      e.stopPropagation();
      open(target);
    }
  }, true);

  // Click anywhere outside an open credit badge collapses it.
  document.addEventListener('click', function(e) {
    const t = e.target;
    if (t && t.closest && t.closest('.photo-credit-badge')) return;
    document.querySelectorAll('.photo-credit-badge.open').forEach(function(b) {
      b.classList.remove('open');
    });
  });

  // Keyboard
  document.addEventListener('keydown', function(e) {
    if (!overlay || !overlay.classList.contains('lightbox-open')) return;
    if (e.key === 'Escape')      { e.preventDefault(); close(); }
    else if (e.key === 'ArrowLeft')  { e.preventDefault(); navigate(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); navigate(1); }
  });

  // Expose open() globally so direct-bound handlers (e.g. inside Leaflet popups,
  // where document-level delegation can be unreliable) can trigger the lightbox.
  window.openLightbox = open;
})();

/* ============================================================
   SECTION JUMP-BAR (island pages)

   An island page is 12–15 screens on a phone. Beaches sit around screen 11
   even though the page title leads with them, and there was no way to reach
   anything without scrolling the whole thing. This builds a sticky row of
   chips from the sections that actually rendered — small islands have no
   festivals block, some have no beaches — so it never links to nothing.

   It reads the DOM rather than the island JSON on purpose: whatever is on the
   page is what the bar offers, which means new sections don't need to be
   registered here twice.
============================================================ */
const SECNAV_SECTIONS = [
  { id: 'sec-overview',  sel: '.itin-island-intro',     key: 'secnav.overview'  },
  { id: 'sec-getting',   sel: '.itin-getting-there',    key: 'secnav.getting'   },
  { id: 'sec-when',      sel: '.wtv-section',           key: 'secnav.when'      },
  { id: 'sec-beaches',   sel: '.itin-beaches-section',  key: 'secnav.beaches'   },
  { id: 'sec-itinerary', sel: '.itin-days',             key: 'secnav.itinerary' },
  { id: 'sec-local',     sel: '.local-section',         key: 'secnav.local'     },
  { id: 'sec-similar',   sel: '.similar-section',       key: 'secnav.similar'   },
];

function secnavIsVisible(el) {
  if (!el) return false;
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (getComputedStyle(n).display === 'none') return false;
  }
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 24;
}

// The site header is sticky at top:0, so anchors must land below it or the
// heading ends up hidden underneath. Height changes with viewport width.
function secnavOffset() {
  const hdr = document.querySelector('nav.seo-nav');
  const hdrH = hdr ? hdr.getBoundingClientRect().height : 0;
  const bar = document.getElementById('secnav');
  const barH = bar ? bar.getBoundingClientRect().height : 0;
  return Math.round(hdrH + barH + 8);
}

/* buildSectionNav measures section heights, so it can only run once the island
   HTML has actually been laid out. Rather than guess a delay, every bail-out
   schedules another attempt and the first success cancels the chain. */
let _secnavRetry = 0;
let _secnavTimer = 0;
function secnavRetryReset() {
  _secnavRetry = 0;
  if (_secnavTimer) { clearTimeout(_secnavTimer); _secnavTimer = 0; }
}
function secnavRetryLater() {
  if (_secnavTimer) { clearTimeout(_secnavTimer); _secnavTimer = 0; }
  if (_secnavRetry >= 12) return;
  _secnavRetry++;
  _secnavTimer = setTimeout(buildSectionNav, 150);
}

function buildSectionNav() {
  // .detail-grid lays out: hero, action bar, main, sidebar. The bar belongs
  // after the hero and the Book/Rent buttons — a jump list above the hero would
  // ask the reader to navigate a page they haven't seen yet — and it spans both
  // grid columns so it lines up with the hero rather than the narrow text column.
  const grid = document.querySelector('#view-detail .detail-grid');
  const main = grid && grid.querySelector(':scope > .detail-main');
  if (!grid || !main) { secnavRetryLater(); return; }

  const old = document.getElementById('secnav');
  if (old) { if (old._detach) old._detach(); old.remove(); }

  // Scope to #view-detail and take the first *visible* match: the prerendered
  // #seo-fallback carries a second copy of some of these (a hidden .wtv-section,
  // for one), and querySelector would hand back the hidden one and stop there.
  const pick = (sel) => [...document.querySelectorAll('#view-detail ' + sel)]
    .find(secnavIsVisible) || null;
  const present = SECNAV_SECTIONS
    .map(s => ({ ...s, el: pick(s.sel) }))
    .filter(s => s.el);

  // Two chips is a row of buttons, not navigation — not worth the sticky space.
  // Under three, the sections are probably just not laid out yet — try again
  // shortly rather than leaving the page without its jump list.
  if (present.length < 3) { secnavRetryLater(); return; }
  secnavRetryReset();

  present.forEach(s => { if (!s.el.id) s.el.id = s.id; });

  const bar = document.createElement('nav');
  bar.id = 'secnav';
  bar.className = 'secnav';
  bar.setAttribute('aria-label', CURRENT_LANG === 'el' ? 'Ενότητες σελίδας' : 'Page sections');
  bar.innerHTML = '<div class="secnav-track">' + present.map(s =>
    `<a class="secnav-chip" href="#${s.el.id}" data-target="${s.el.id}">${t(s.key)}</a>`
  ).join('') + '</div>';

  grid.insertBefore(bar, main);
  const hdr = document.querySelector('nav.seo-nav');
  bar.style.top = (hdr ? Math.round(hdr.getBoundingClientRect().height) : 0) + 'px';

  // scrollIntoView + scroll-margin-top rather than window.scrollTo(y): on this
  // layout the scrolling element is <body>, not the window, so manual maths
  // silently did nothing. The browser finds the right scroller either way, and
  // scroll-margin-top keeps the heading clear of the sticky header + this bar.
  const clearance = secnavOffset() + 10;
  present.forEach(s => { s.el.style.scrollMarginTop = clearance + 'px'; });
  bar.querySelectorAll('.secnav-chip').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      const target = document.getElementById(a.dataset.target);
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      history.replaceState(null, '', '#' + a.dataset.target);
    });
  });

  // Highlight whichever section the reader is in. A scroll handler rather than
  // IntersectionObserver: the IO version needs a detection band (rootMargin) that
  // is only ~80px tall on short viewports, so sections shorter than the band can
  // slip through without ever firing. This is O(7) per frame and always correct —
  // the active chip is simply the last section whose top has passed under the bar.
  const marks = present.map(s => s.el);
  // Two sections keep an id of their own (itin-days-container, local), so the
  // DOM id is not a stable analytics name. Report the canonical key instead.
  const SECNAV_NAME = new Map(present.map(s => [s.el, s.id.replace(/^sec-/, '')]));
  let raf = 0, lastActive = null;
  const syncActive = () => {
    raf = 0;
    const line = (window.scrollY || document.documentElement.scrollTop) + secnavOffset() + 40;
    let current = marks[0];
    for (const el of marks) {
      if (el.getBoundingClientRect().top + (window.scrollY || document.documentElement.scrollTop) <= line) current = el;
    }
    if (current === lastActive) return;
    lastActive = current;
    // How far down the page do readers actually get? This is what decides
    // whether beaches should sit above the itinerary.
    if (_seenSectionsFor !== currentIslandKey) { _seenSections = new Set(); _seenSectionsFor = currentIslandKey; }
    if (!_seenSections.has(current.id)) {
      _seenSections.add(current.id);
      track('section_view', { section: SECNAV_NAME.get(current) || current.id, island: currentIslandKey || '', order: _seenSections.size });
    }
    bar.querySelectorAll('.secnav-chip').forEach(a =>
      a.classList.toggle('is-active', a.dataset.target === current.id));
    // Keep the active chip in view on phones, where the row scrolls sideways.
    // Named trackEl, not track: a `const track` here shadows the global
    // track() for the WHOLE block, so the section_view call above it threw
    // a temporal-dead-zone ReferenceError and took the whole bar down.
    const trackEl = bar.querySelector('.secnav-track');
    const chip = bar.querySelector('.secnav-chip.is-active');
    if (chip && trackEl.scrollWidth > trackEl.clientWidth) {
      const c = chip.getBoundingClientRect(), tr = trackEl.getBoundingClientRect();
      if (c.left < tr.left || c.right > tr.right) {
        trackEl.scrollTo({ left: Math.max(0, chip.offsetLeft - 16), behavior: 'smooth' });
      }
    }
  };
  const onScroll = () => { if (!raf) raf = requestAnimationFrame(syncActive); };
  window.addEventListener('scroll', onScroll, { passive: true });
  bar._detach = () => window.removeEventListener('scroll', onScroll);
  syncActive();
}

/* ============================================================
   MOBILE HOME (≤840px) — one screen, no page scroll (Oct 2026).
   The map fills the view. A search button and this month's picks float at
   the top; quiz · ranking · filters · compare sit in a bar at the bottom,
   where the thumb is. Search opens a full-screen island list grouped by
   region — the keyboard only appears if you tap "Type a name".
============================================================ */
function _mhNorm(s) { return _foldName(s); }
/* Island names compare without accents, and ς = σ, so "μηλος" finds Μήλος (Dec 2026). */
function _foldName(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ς/g, 'σ').trim(); }
/* How well an island answers a search: 3 a name in full, 2 a name that starts with it, 1 a name that contains it, 0 no.
   Names: English, Greek, and the other spellings people type (home.json "search": Zante, Thira, Mytilene…). q comes folded. */
function _islandMatch(key, q) {
  const own = [_foldName((ISLANDS_DATA[key] || {}).name), _foldName(typeof ISLAND_NAMES_EL !== 'undefined' ? ISLAND_NAMES_EL[key] : '')];
  const other = q.length > 2 && typeof SEARCH_ALIASES !== 'undefined' && SEARCH_ALIASES[key] ? _foldName(SEARCH_ALIASES[key]).split(' ') : [];
  q = q.replace(/\s+/g, ' ');
  const q2 = q.replace(/ /g, '-');
  if (own.includes(q) || other.includes(q2)) return 3;
  if (own.some(n => n.startsWith(q)) || other.some(n => n.startsWith(q2))) return 2;
  return own.some(n => n.includes(q)) ? 1 : 0;
}
let _whatsOn = null, _whatsOnMonth = 0;   // whats-on.json + month it was read for
let _mhPicks = null;                       // phones: { keys, label, photos, lang } from renderMapRail
let _mhPool = [];                          // every island tagged good this month, best first (picks follow the filters)
const _MH_CAL = '<svg class="ico-cal" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';

/* The three picks, after the active filters (falls back to the month's picks when no
   island tagged for this month passes them). */
function _mhPickKeys() {
  if (!_mhPicks) return [];
  if (typeof activeVibeFilters === 'undefined' || !_filterCount()) return _mhPicks.keys;
  const byKey = {}; ISLANDS.forEach(i => { byKey[i.key] = i; });
  return _mhPool.filter(k => byKey[k] && islandPassesVibeFilters(byKey[k])).slice(0, 3);
}
function _mhRenderPicks() {
  const top = document.getElementById('mh-top');
  const btn = top && top.querySelector('.mh-best'), blk = top && top.querySelector('.mh-pk');
  if (!btn || !blk || !_mhPicks || !_mhPicks.keys.length) return;
  const { photos, lang } = _mhPicks, isEl = lang === 'el', keys = _mhPickKeys();
  const filtered = typeof activeVibeFilters !== 'undefined' && _filterCount() > 0;
  const n = keys.length;
  const nTxt = isEl ? `${n} επιλογές` : `${n} picks`;
  // with filters on, the picks shrink to the slim chip (the filtered map is the focus) and follow the filters
  btn.querySelector('.mh-best-n').textContent = filtered ? (isEl ? `· ${n} με τα φίλτρα` : `· ${n} with your filters`) : '· ' + n;
  top.classList.toggle('mh-filt', filtered);
  btn.hidden = !n;
  blk.hidden = !n;
  blk.querySelector('.mh-pk-n').textContent = nTxt;
  const base = isEl ? '/el/island/' : '/island/';
  blk.querySelector('.mh-pk-g').innerHTML = keys.map(k => {
    const d = ISLANDS_DATA[k]; if (!d) return '';
    const u = photos[k] && photos[k].url ? thumbUrl(photos[k].url) : '';
    return `<a class="mh-pc" href="${base}${k}/" data-k="${k}">${u ? `<img src="${u}" alt="" loading="lazy">` : ''}`
      + `<i style="background:${scoreToColor(d.total)}">${fmt(d.total)}</i>`
      + `<b>${escapeHtml(islandName(k))}<small>${escapeHtml(groupName(d.island_group))}</small></b></a>`;
  }).join('');
  top.classList.toggle('mh-nopicks', !n);
  if (!blk._wired) {
    blk._wired = true;
    blk.querySelector('.mh-pk-h').addEventListener('click', _mhOpenBest);
    blk.addEventListener('click', e => {
      const a = e.target.closest('.mh-pc'); if (!a) return;
      try { track('pick_click', { island: a.dataset.k, placement: 'home_cards' }); } catch (_) {}
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault(); navigateTo('island', a.dataset.k);
    });
    btn.addEventListener('click', () => {
      if (top.classList.contains('mh-filt')) { _mhOpenBest(); return; }
      try { track('picks_unfold', {}); } catch (_) {} _mhFold(false);
    });
  }
}
/* Explore mode: after the first pan/zoom the photos fold into the slim chip and the quiz
   pill becomes a round 🎯, for the rest of the visit; the chip brings the photos back. */
function _mhFold(on) {
  const top = document.getElementById('mh-top'), bar = document.getElementById('mh-bar');
  if (top) top.classList.toggle('mh-folded', on);
  if (bar) bar.classList.toggle('mh-folded', on);
  try { if (on) sessionStorage.setItem('mh-fold', '1'); } catch (_) {}
}

function _mhOpenBest() {
  if (!_mhPicks) return;
  const { label, photos, lang } = _mhPicks, keys = _mhPickKeys();
  const isEl = lang === 'el', tr = (en, el) => (isEl ? el : en);
  const base = isEl ? '/el/island/' : '/island/';
  const m = _whatsOnMonth || (new Date().getMonth() + 1);
  const opener = document.querySelector('#mh-top .mh-pk-h');
  let wrap = document.getElementById('mh-best');
  if (!wrap) { wrap = document.createElement('div'); wrap.id = 'mh-best'; wrap.className = 'mh-sheet-wrap'; document.body.appendChild(wrap); }
  const cards = keys.filter(k => ISLANDS_DATA[k]).map((k, i) => {
    const d = ISLANDS_DATA[k], w = (_whatsOn && _whatsOn[k]) || {};
    const why = w.why && w.why[m] ? w.why[m][isEl ? 1 : 0] : '';
    const tag = (w.perfect || []).includes(m) ? tr('Ideal month', 'Ιδανικός μήνας')
              : (w.great || []).includes(m) ? tr('Great month', 'Πολύ καλός μήνας') : '';
    const u = photos[k] && photos[k].url ? thumbUrl(photos[k].url) : '';
    return `<a class="mh-bc" href="${base}${k}/" data-k="${k}">`
      + `<span class="mh-bc-img">${u ? `<img src="${u}" alt="" loading="lazy">` : ''}<b>${i + 1}</b></span>`
      + `<span class="mh-bc-b"><span class="mh-bc-n">${escapeHtml(islandName(k))}</span>`
      + `<span class="mh-bc-g">${escapeHtml(groupName(d.island_group))} <i style="background:${scoreToColor(d.total)}">${fmt(d.total)}</i></span>`
      + (why || tag ? `<span class="mh-bc-w">${tag ? `<em>${escapeHtml(tag)}</em>` : ''}${tag && why ? ' · ' : ''}${escapeHtml(why)}</span>` : '')
      + `<span class="mh-bc-go">${tr('Open guide →', 'Δες τον οδηγό →')}</span></span></a>`;
  }).join('');
  wrap.innerHTML = `<div class="mh-dim"></div>`
    + `<div class="mh-sheet" role="dialog" aria-modal="true" aria-labelledby="mh-best-h"><div class="mh-grab" aria-hidden="true"></div>`
    + `<div class="mh-sh"><h2 id="mh-best-h">${_MH_CAL} ${escapeHtml(label)}</h2><button type="button" class="mh-x" aria-label="${tr('Close', 'Κλείσιμο')}">✕</button></div>`
    + `<p class="mh-sub">${tr('Picked from each island’s month-by-month guide', 'Από τον οδηγό κάθε νησιού, μήνα-μήνα')}</p>`
    + `<div class="mh-bcs">${cards}</div>`
    + `<div class="mh-sf"><button type="button" class="mh-sf-map">${tr('Show on map', 'Δες στον χάρτη')}</button>`
    + (keys.length > 1 ? `<button type="button" class="mh-sf-cmp">${tr('Compare top 2', 'Σύγκρινε τα 2 πρώτα')}</button>` : '')
    + `</div></div>`;
  wrap.hidden = false; document.body.classList.add('mh-panel-open');
  const close = (refocus = true) => { wrap.hidden = true; document.body.classList.remove('mh-panel-open'); if (refocus && opener) opener.focus(); };
  wrap.querySelector('.mh-x').focus();
  wrap.querySelector('.mh-dim').addEventListener('click', () => close());
  wrap.querySelector('.mh-x').addEventListener('click', () => close());
  wrap.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  wrap.querySelectorAll('.mh-bc').forEach(a => a.addEventListener('click', e => {
    try { track('pick_click', { island: a.dataset.k, placement: 'best_sheet' }); } catch (_) {}
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault(); close(false); navigateTo('island', a.dataset.k);
  }));
  wrap.querySelector('.mh-sf-map').addEventListener('click', () => {
    close(false);
    try { track('best_sheet_map', {}); } catch (_) {}
    if (typeof mapInstance === 'undefined' || !mapInstance) return;
    const ks = _mapPicks = keys.filter(k => ISLANDS_DATA[k]);
    renderMapMarkers();
    mapInstance.fitBounds(window.L.latLngBounds(ks.map(k => [ISLANDS_DATA[k].lat, ISLANDS_DATA[k].lng])),
      { paddingTopLeft: [50, 150], paddingBottomRight: [50, 100], maxZoom: 8 });
  });
  const cmp = wrap.querySelector('.mh-sf-cmp');
  if (cmp) cmp.addEventListener('click', () => {
    close(false);
    try { track('best_sheet_compare', { a: keys[0], b: keys[1] }); } catch (_) {}
    navigateTo('compare', { pair: [keys[0], keys[1]] });
  });
  try { track('best_sheet_open', { n: keys.length }); } catch (_) {}
}

/* ============================================================
   DESKTOP HOME — map first (Nov 2026). Moves the band's parts onto the map:
   panel (title + search + filter row + filter sheet) top-left, picks right,
   quiz pill bottom-left, scale + map/satellite + zoom bottom-right.
============================================================ */
function _dhFold(on) {
  document.body.classList.toggle('dh-folded', on);
  try { if (on) sessionStorage.setItem('dh-fold', '1'); } catch (_) {}
}
function _dhSyncChip() {
  const chip = document.getElementById('dh-chip'), band = document.getElementById('bp-picks');
  if (!chip || !band) return;
  const head = band.querySelector('.bp-picks-head');
  const imgs = [...band.querySelectorAll('.bp-pick img')].slice(0, 4).map(i => `<img src="${i.getAttribute('src')}" alt="">`).join('');
  chip.innerHTML = (head ? head.innerHTML : '') + `<span class="dh-chip-th" aria-hidden="true">${imgs}</span><span class="dh-chip-go" aria-hidden="true">›</span>`;
  chip.hidden = band.hidden;
}
function setupDesktopHome() {
  if (!window.matchMedia('(min-width: 841px)').matches) return;
  const map = document.getElementById('main-map'), hero = document.getElementById('bp-hero');
  if (!map || !hero || document.getElementById('dh-panel')) return;
  const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const L_ = (en, el) => (isEl ? el : en);
  const stop = el => { if (window.L && window.L.DomEvent) { window.L.DomEvent.disableClickPropagation(el); window.L.DomEvent.disableScrollPropagation(el); } };
  document.body.classList.add('dh-on');
  // panel: title, search, filter row, filter sheet
  const panel = document.createElement('div');
  panel.className = 'dh-panel'; panel.id = 'dh-panel';
  const title = hero.querySelector('.bp-hero-title'), sw = hero.querySelector('.bp-hero-search-wrap');
  const ctr = document.getElementById('home-controls'), vp = document.getElementById('vibe-panel');
  if (title) panel.appendChild(title);
  if (sw) panel.appendChild(sw);
  if (ctr) panel.appendChild(ctr);
  if (vp) panel.appendChild(vp);
  map.appendChild(panel); stop(panel);
  // picks on the right + the folded chip
  const band = document.getElementById('bp-picks');
  const side = document.createElement('div');
  side.className = 'dh-side'; side.id = 'dh-side';
  if (band) side.appendChild(band);
  const chip = document.createElement('button');
  chip.type = 'button'; chip.className = 'dh-chip'; chip.id = 'dh-chip'; chip.hidden = true;
  chip.setAttribute('aria-label', L_('Show this month’s picks', 'Δείξε τις επιλογές του μήνα'));
  side.appendChild(chip);
  map.appendChild(side); stop(side);
  chip.addEventListener('click', () => { try { track('picks_unfold', { device: 'desktop' }); } catch (_) {} document.body.classList.remove('dh-folded'); });
  _dhSyncChip();
  // quiz pill
  const qp = document.createElement('button');
  qp.type = 'button'; qp.className = 'dh-qp'; qp.id = 'dh-qp';
  qp.setAttribute('aria-label', L_('Match me: an 8-question island quiz', 'Βρες το νησί σου: quiz 8 ερωτήσεων'));
  qp.innerHTML = `<span aria-hidden="true">🎯</span><span class="dh-qp-t">${L_('Match me', 'Βρες το νησί σου')} <small>· ${L_('2 min', '2 λεπτά')}</small></span>`;
  map.appendChild(qp); stop(qp);
  qp.addEventListener('click', () => { try { track('home_quiz_click', { from: document.body.classList.contains('dh-folded') ? 'desktop_round' : 'desktop_pill' }); } catch (_) {} navigateTo('match'); });
  // bottom-right: scale, map/satellite, zoom
  const br = document.createElement('div');
  br.className = 'dh-br'; br.id = 'dh-br';
  map.appendChild(br); stop(br);
  const lay = document.getElementById('mf-layer-seg');
  const move = () => {
    const sc = map.querySelector('.leaflet-control-scale'), zm = map.querySelector('.leaflet-control-zoom');
    if (sc && sc.parentNode !== br) br.appendChild(sc);
    if (lay && lay.parentNode !== br) br.appendChild(lay);
    if (zm && zm.parentNode !== br) br.appendChild(zm);
  };
  move(); setTimeout(move, 400);
  // explore mode: the first drag or wheel-zoom folds the picks (for the visit)
  let f0 = false; try { f0 = sessionStorage.getItem('dh-fold') === '1'; } catch (_) {}
  if (f0) _dhFold(true);
  const foldNow = () => { if (!document.body.classList.contains('dh-folded')) _dhFold(true); };
  map.addEventListener('wheel', e => { if (!e.target.closest('.dh-panel, .dh-side, .dh-br')) foldNow(); }, { passive: true });
  const hook = () => { if (typeof mapInstance !== 'undefined' && mapInstance) { mapInstance.on('dragstart', foldNow); mapInstance.invalidateSize(); } else setTimeout(hook, 200); };
  hook();
}

function setupMobileHome() {
  if (!window.matchMedia('(max-width: 840px)').matches) return;
  const map = document.getElementById('main-map');
  if (!map || document.getElementById('mh-top')) return;
  const isEl = (typeof CURRENT_LANG !== 'undefined' && CURRENT_LANG === 'el');
  const L = (en, el) => (isEl ? el : en);
  document.body.classList.add('mh-on');

  // ---- top: search button + this month's picks
  // The site's own month names, not the phone's date formatting (some phones
  // printed "17 Oct" here, which read like a random date).
  const month = (t('months.short') || '').split(',')[new Date().getMonth()] || '';
  const top = document.createElement('div');
  top.className = 'mh-top'; top.id = 'mh-top';
  const _nIsl = Object.keys(ISLANDS_DATA).length;
  // Search and filters are one control (Nov 2026): find an island by name, or narrow the map.
  // The quiz moved to a pill at the bottom; it read as the search button here.
  top.innerHTML = `<div class="mh-sbox"><button type="button" class="mh-search" aria-haspopup="dialog" aria-controls="mh-panel">`
    + `<span aria-hidden="true">🔍</span><span class="mh-search-t"><span class="mh-st-l">${L('Search or filter islands', 'Αναζήτηση ή φίλτρα')}</span>`
    + `<small class="mh-f-r"></small></span></button>`
    + `<button type="button" class="mh-filter" aria-haspopup="dialog" aria-controls="vibe-panel"><span class="mh-f-i" aria-hidden="true">⚙</span>`
    + `<b>${L('Filters', 'Φίλτρα')}</b><span class="mh-count" hidden></span></button></div>`
    + `<div class="mh-picks"><div class="mh-pk" hidden><button type="button" class="mh-pk-h" aria-haspopup="dialog" aria-controls="mh-best">`
    + `<span>${_MH_CAL} ${escapeHtml(L('Best in ' + month, 'Κορυφαία ' + month))}</span><small><span class="mh-pk-n"></span> ›</small></button>`
    + `<div class="mh-pk-g"></div></div>`
    + `<button type="button" class="mh-best" hidden>${_MH_CAL}`
    + `<span class="mh-best-t">${escapeHtml(L('Best in ' + month, 'Κορυφαία ' + month))}</span><span class="mh-best-n"></span>`
    + `<span class="mh-best-go" aria-hidden="true">›</span></button></div>`;
  map.appendChild(top);
  _mhRenderPicks();   // if renderMapRail already ran

  // ---- bottom bar: quiz · ranking · filters · compare
  const vs = document.getElementById('vibe-select');
  const bar = document.createElement('div');
  bar.className = 'mh-bar'; bar.id = 'mh-bar';
  bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', L('Map tools', 'Εργαλεία χάρτη'));
  bar.innerHTML = `<button type="button" class="mh-qp" aria-label="${L('Match me: an 8-question island quiz', 'Βρες το νησί σου: quiz 8 ερωτήσεων')}">`
    + `<span aria-hidden="true">🎯</span><span class="mh-qp-t">${L('Match me', 'Βρες το νησί σου')} <small>· ${L('2 min', '2 λεπτά')}</small></span></button>`;
  map.appendChild(bar);
  // These sit inside the Leaflet map: stop touches/clicks/wheel reaching it, otherwise
  // a swipe on the picks row drags the map instead of scrolling the row.
  // (window.L: inside this function L is the language helper.)
  if (window.L && window.L.DomEvent) [top, bar].forEach(el => { window.L.DomEvent.disableClickPropagation(el); window.L.DomEvent.disableScrollPropagation(el); });
  // ---- Filter sheet: "Rank islands by" on top (it used to be an unexplained "Overall ▾" in the bar)
  const vp = document.getElementById('vibe-panel');
  // Overall reads plain; any other ranking keeps its emoji ("Ranked: 🏖️ Beaches") so it's visible at a glance.
  const rankText = () => { const o = vs && vs.selectedOptions[0]; if (!o) return ''; const tx = o.textContent.trim(); return o.value === 'overall' ? tx.replace(/^[^\p{L}\p{N}]+/u, '').trim() : tx; };
  if (vp && vs && !vp.querySelector('.mh-vp-head')) {
    const head = document.createElement('div');
    head.className = 'mh-vp-head';
    head.innerHTML = `<div class="mh-sh"><h2>${L('Filters', 'Φίλτρα')}</h2><button type="button" class="mh-x" aria-label="${L('Close', 'Κλείσιμο')}">✕</button></div>`
      + `<p class="mh-sec">${L('Rank islands by', 'Κατάταξη νησιών κατά')}</p>`
      + `<p class="mh-sub">${L('Sets the order and the pin colours on the map', 'Ορίζει τη σειρά και τα χρώματα στον χάρτη')}</p>`
      + `<div class="mh-seg" role="radiogroup" aria-label="${L('Rank islands by', 'Κατάταξη νησιών κατά')}">`
      + [...vs.options].map(o => `<button type="button" role="radio" data-v="${o.value}" aria-checked="false">${escapeHtml(o.textContent.trim())}</button>`).join('')
      + `</div><p class="mh-sec">${L('Only show islands that are', 'Δείξε μόνο νησιά που είναι')}</p>`;
    vp.insertBefore(head, vp.firstChild);
    head.querySelector('.mh-x').addEventListener('click', e => { e.stopPropagation(); closeVibePanel(); });
    head.querySelector('.mh-seg').addEventListener('click', e => {
      const b = e.target.closest('button[data-v]'); if (!b) return;
      e.stopPropagation();
      vs.value = b.dataset.v; vs.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const foot = vp.querySelector('.vibe-panel-footer');
    if (foot) {
      const done = document.createElement('button');
      done.type = 'button'; done.className = 'mh-done';
      foot.appendChild(done);
      done.addEventListener('click', e => { e.stopPropagation(); closeVibePanel(); });
      const mc = document.getElementById('vibe-match-count');
      const syncDone = () => { const n = mc && (mc.textContent.match(/\d+/) || [])[0]; done.textContent = n ? L(`Show ${n} islands`, `Δείξε ${n} νησιά`) : L('Done', 'Τέλος'); };
      if (mc) new MutationObserver(syncDone).observe(mc, { childList: true, characterData: true, subtree: true });
      syncDone();
    }
  }
  const syncRank = () => {
    top.querySelector('.mh-f-r').textContent = L(`${_nIsl} islands · Ranked: `, `${_nIsl} νησιά · Κατάταξη: `) + rankText();
    if (vp) vp.querySelectorAll('.mh-seg button').forEach(b => b.setAttribute('aria-checked', b.dataset.v === vs.value ? 'true' : 'false'));
  };
  if (vs) { vs.addEventListener('change', syncRank); syncRank(); }
  bar.querySelector('.mh-qp').addEventListener('click', () => { try { track('home_quiz_click', { from: bar.classList.contains('mh-folded') ? 'bottom_round' : 'bottom_pill' }); } catch (_) {} navigateTo('match'); });
  top.querySelector('.mh-filter').addEventListener('click', (e) => { e.stopPropagation(); if (typeof toggleVibePanel === 'function') toggleVibePanel(); });
  const srcCount = document.getElementById('vibe-filter-count'), dstCount = top.querySelector('.mh-count');
  const syncCount = () => { if (!srcCount) return; const n = srcCount.textContent.trim(); dstCount.textContent = n; dstCount.hidden = !n || srcCount.style.display === 'none'; };
  // ---- active filters as removable chips above the Filters pill (one tap to drop one, or all)
  const chips = document.createElement('div');
  chips.className = 'mh-chips'; chips.id = 'mh-chips'; chips.hidden = true;
  chips.setAttribute('aria-label', L('Active filters', 'Ενεργά φίλτρα'));
  top.insertBefore(chips, top.querySelector('.mh-picks'));
  if (window.L && window.L.DomEvent) { window.L.DomEvent.disableClickPropagation(chips); window.L.DomEvent.disableScrollPropagation(chips); }
  const renderChips = () => {
    const act = [...activeVibeFilters];
    const reg = _regionOn() ? `<button type="button" class="mh-chip" data-g="1" aria-label="${escapeHtml(L('Remove filter: ', 'Αφαίρεση φίλτρου: ') + groupName(currentGroupFilter))}">📍 ${escapeHtml(groupName(currentGroupFilter))} <b aria-hidden="true">✕</b></button>` : '';
    const nAll = act.length + (reg ? 1 : 0);
    chips.hidden = !nAll;
    if (!nAll) { chips.innerHTML = ''; return; }
    // "Clear all" leads, so it's on screen even when the chips overflow sideways.
    chips.innerHTML = (nAll > 1 ? `<button type="button" class="mh-chip mh-chip-all">${L('Clear all', 'Καθαρισμός')}</button>` : '') + reg + act.map(f => {
      const tag = document.querySelector(`#vibe-panel .vibe-tag[data-filter="${f}"]`);
      const label = tag ? tag.textContent.trim().replace(/\s+/g, ' ') : f;
      return `<button type="button" class="mh-chip" data-f="${f}" aria-label="${escapeHtml(L('Remove filter: ', 'Αφαίρεση φίλτρου: ') + label)}">${escapeHtml(label)} <b aria-hidden="true">✕</b></button>`;
    }).join('');
  };
  chips.addEventListener('click', e => {
    const b = e.target.closest('.mh-chip'); if (!b) return;
    if (b.classList.contains('mh-chip-all')) { try { track('filter_chip_clear', { n: activeVibeFilters.size }); } catch (_) {} clearVibeFilters(); }
    else if (b.dataset.g) { try { track('filter_chip_remove', { filter: 'region' }); } catch (_) {} setRegionFilter('all'); }
    else { try { track('filter_chip_remove', { filter: b.dataset.f }); } catch (_) {} toggleVibeTag(b.dataset.f); }
    renderChips(); _mhRenderPicks();
  });
  if (srcCount) { new MutationObserver(() => { syncCount(); renderChips(); try { _mhRenderPicks(); } catch (_) {} }).observe(srcCount, { childList: true, characterData: true, subtree: true, attributes: true }); syncCount(); renderChips(); }

  // ---- map style: 🗺 | 🛰 (replaces Leaflet's layers box, which read as a blank white square)
  const lay = document.createElement('div');
  lay.className = 'mh-layer'; lay.id = 'mh-layer';
  lay.setAttribute('role', 'group'); lay.setAttribute('aria-label', L('Map style', 'Στυλ χάρτη'));
  lay.innerHTML = `<button type="button" class="mf-seg is-on" data-layer="map" aria-pressed="true" aria-label="${L('Map', 'Χάρτης')}" title="${L('Map', 'Χάρτης')}">🗺</button>`
    + `<button type="button" class="mf-seg" data-layer="sat" aria-pressed="false" aria-label="${L('Satellite', 'Δορυφόρος')}" title="${L('Satellite', 'Δορυφόρος')}">🛰</button>`;
  bar.appendChild(lay);   // same row as Filters
  if (window.L && window.L.DomEvent) { window.L.DomEvent.disableClickPropagation(lay); window.L.DomEvent.disableScrollPropagation(lay); }
  lay.addEventListener('click', e => { const b = e.target.closest('.mf-seg'); if (b) toggleHomeBaseLayer(b.dataset.layer); });
  setTimeout(() => {   // reflect the layer the map actually started on
    const en = (typeof _activeMapEntries !== 'undefined') ? _activeMapEntries.find(x => x.map === mapInstance) : null;
    if (en) _syncLayerSeg(mapInstance.hasLayer(en.satLayer));
  }, 0);

  // ---- first visit: say what this is (a bare map of numbered circles explained nothing)
  let seen = true;
  try { seen = localStorage.getItem('ab-welcome') === '1'; } catch (_) {}
  const welcome = () => {
    const card = document.createElement('div');
    card.className = 'mh-welcome'; card.id = 'mh-welcome';
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-labelledby', 'mh-welcome-h');
    card.innerHTML = `<button type="button" class="mh-w-x" aria-label="${L('Close', 'Κλείσιμο')}">✕</button>`
      + `<h2 id="mh-welcome-h">${L('Every Greek island, rated.', 'Κάθε ελληνικό νησί, βαθμολογημένο.')}</h2>`
      + `<p>${L('The best-known islands show their score and name. Every small dot is one more island: tap it, or zoom in, to see it.',
               'Τα πιο γνωστά νησιά δείχνουν τον βαθμό και το όνομά τους. Κάθε μικρή κουκκίδα είναι ένα ακόμα νησί: πάτα την ή κάνε ζουμ για να το δεις.')}</p>`
      + `<div class="mh-w-leg"><b style="background:${scoreToColor(4.2)}">4.2</b><span>${L('= score out of 5', '= βαθμός στα 5')}</span><i class="mh-w-dot" style="background:${scoreToColor(4.2)}"></i><span>${L('= another island', '= άλλο νησί')}</span></div>`
      + `<div class="mh-w-btns"><button type="button" class="mh-w-quiz">🎯 ${L('Match me', 'Βρες το νησί σου')}</button>`
      + `<button type="button" class="mh-w-go">${L('Explore the map', 'Εξερεύνησε τον χάρτη')}</button></div>`;
    map.appendChild(card);
    if (window.L && window.L.DomEvent) { window.L.DomEvent.disableClickPropagation(card); window.L.DomEvent.disableScrollPropagation(card); }
    try { track('welcome_shown', {}); } catch (_) {}
    let gone = false;
    const bye = (via) => {
      if (gone) return; gone = true;
      try { localStorage.setItem('ab-welcome', '1'); } catch (_) {}
      try { track('welcome_dismiss', { via }); } catch (_) {}
      card.classList.add('is-out'); setTimeout(() => card.remove(), 200);
    };
    card.querySelector('.mh-w-x').addEventListener('click', () => bye('close'));
    card.querySelector('.mh-w-go').addEventListener('click', () => bye('explore'));
    card.querySelector('.mh-w-quiz').addEventListener('click', () => { bye('quiz'); navigateTo('match'); });
    // Using anything else on the screen means they've got it.
    [top, bar].forEach(el => el.addEventListener('click', () => bye('other'), true));
    setTimeout(() => { if (typeof mapInstance !== 'undefined' && mapInstance) mapInstance.once('dragstart zoomstart', () => bye('map')); }, 800);
  };
  // One card at a time: the cookie question first, then this.
  if (!seen) { if (window.abConsent && abConsent.asking()) document.addEventListener('ab-consent', welcome, { once: true }); else welcome(); }

  // ---- island list panel (no keyboard until "Type a name" is tapped)
  const groups = {};
  Object.keys(ISLANDS_DATA).forEach(k => { const g = ISLANDS_DATA[k].island_group || ''; (groups[g] = groups[g] || []).push(k); });
  const base = isEl ? '/el/island/' : '/island/';
  const elName = k => (typeof ISLAND_NAMES_EL !== 'undefined' && ISLAND_NAMES_EL[k]) || '';
  const panel = document.createElement('div');
  panel.className = 'mh-panel'; panel.id = 'mh-panel'; panel.hidden = true;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', L('All islands', 'Όλα τα νησιά'));
  // 'Search or filter' (Nov 2026): name search + quick filters + ranking in one panel.
  const QF = ['good_now', 'car_free', 'budget', 'remote', 'airport'];
  const tagLabel = f => { const t0 = document.querySelector(`#vibe-panel .vibe-tag[data-filter="${f}"]`); return t0 ? t0.innerHTML.trim() : f; };
  const nMore = document.querySelectorAll('#vibe-panel .vibe-tag').length - QF.length;
  panel.innerHTML = `<div class="mh-ph"><input type="search" class="mh-q" placeholder="${L('Type a name…', 'Γράψε όνομα…')}" aria-label="${L('Type an island name', 'Γράψε όνομα νησιού')}" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false">`
    + `<button type="button" class="mh-x" aria-label="${L('Close', 'Κλείσιμο')}">✕</button></div>`
    + `<div class="mh-scroll"><div class="mh-qh"><span>${L('Quick filters', 'Γρήγορα φίλτρα')}</span><button type="button" class="mh-qclr" hidden>${L('Clear', 'Καθαρισμός')}</button></div>`
    + `<div class="mh-qf">` + QF.map(f => `<button type="button" class="mh-qc" data-f="${f}" aria-pressed="false">${tagLabel(f)}</button>`).join('')
    + (nMore > 0 ? `<button type="button" class="mh-qc mh-qmore">＋ ${nMore} ${L('more', 'ακόμη')}</button>` : '') + `</div>`
    + `<div class="mh-qh"><span>${L('Rank by', 'Κατάταξη κατά')}</span></div>`
    + `<div class="mh-rk" role="radiogroup">` + (vs ? [...vs.options].map(o => `<button type="button" role="radio" data-v="${o.value}">${escapeHtml(o.textContent.trim())}</button>`).join('') : '') + `</div>`
    + `<div class="mh-cnt"><b></b><small></small></div><div class="mh-list"></div></div>`
    + `<div class="mh-pfoot" hidden><button type="button" class="mh-show"></button></div>`;
  document.body.appendChild(panel);
  const q = panel.querySelector('.mh-q'), openBtn = top.querySelector('.mh-search');
  const byKey = {}; ISLANDS.forEach(i => { byKey[i.key] = i; });
  const sub = k => {
    const d = ISLANDS_DATA[k], out = [];
    const m = (typeof ferryMinutesFromMainland === 'function') ? ferryMinutesFromMainland()[k] : undefined;
    if (['lefkada', 'evia-north', 'evia-central', 'evia-south'].includes(k)) out.push(L('by road', 'οδικώς'));
    else if (m !== undefined && m > 0) { const h = Math.floor(m / 60), mm = Math.round(m % 60); out.push('⛴ ' + (h ? h + 'h' + (mm ? ' ' + mm + 'm' : '') : mm + 'm')); }
    if (d.has_airport) out.push('✈');
    if ((d.car_need || 0) <= 2) out.push(L('no car needed', 'χωρίς αυτοκίνητο'));
    else if ((d.car_need || 0) >= 4) out.push(L('car helps', 'θέλει αυτοκίνητο'));
    return out.join(' · ') || groupName(d.island_group);
  };
  const renderList = () => {
    const v = _mhNorm(q.value.trim()), filt = _filterCount() > 0;
    const hits = ISLANDS.filter(i => ISLANDS_DATA[i.key] && islandPassesVibeFilters(i) && (!v || _islandMatch(i.key, v)));
    const gs = {}; hits.forEach(i => { (gs[i.island_group || ''] = gs[i.island_group || ''] || []).push(i); });
    const sc = i => Number(getDisplayScore(i)) || 0;
    const order = Object.keys(gs).sort((a, b) => Math.max(...gs[b].map(sc)) - Math.max(...gs[a].map(sc)));
    panel.querySelector('.mh-list').innerHTML = order.map(g => `<section class="mh-g"><h3>${escapeHtml(groupName(g))}</h3>`
      + gs[g].sort((a, b) => sc(b) - sc(a)).map(i => {
        const h = HERO_PHOTOS[i.key] || {}, u = h.url ? thumbUrl(h.url) : '';
        return `<a class="mh-i" href="${base}${i.key}/" data-k="${i.key}"><span class="mh-ith">${u ? `<img src="${u}" alt="" loading="lazy">` : ''}</span>`
          + `<span class="mh-it"><b>${escapeHtml(islandName(i.key))}</b><small>${escapeHtml(sub(i.key))}</small></span>`
          + `<b class="mh-is" style="background:${scoreToColor(sc(i))}">${fmt(sc(i))}</b></a>`;
      }).join('') + `</section>`).join('')
      || `<p class="mh-none">${L('No island matches. Try removing a filter.', 'Κανένα νησί δεν ταιριάζει. Βγάλε ένα φίλτρο.')}</p>`;
    const n = hits.length;
    panel.querySelector('.mh-cnt b').textContent = (filt || v) ? L(`${n} ${n === 1 ? 'island matches' : 'islands match'}`, `${n} ${n === 1 ? 'νησί ταιριάζει' : 'νησιά ταιριάζουν'}`) : L(`All ${n} islands`, `Όλα τα ${n} νησιά`);
    panel.querySelector('.mh-cnt small').textContent = L('best first', 'τα καλύτερα πρώτα');
    panel.querySelectorAll('.mh-qc[data-f]').forEach(c => { const on = activeVibeFilters.has(c.dataset.f); c.classList.toggle('is-on', on); c.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    const extra = [...activeVibeFilters].filter(f => !QF.includes(f)).length, more = panel.querySelector('.mh-qmore');
    if (more) { more.classList.toggle('is-on', extra > 0); more.textContent = extra ? L(`＋ ${extra} more on`, `＋ ${extra} ακόμη`) : `＋ ${nMore} ${L('more', 'ακόμη')}`; }
    panel.querySelector('.mh-qclr').hidden = !filt;
    panel.querySelectorAll('.mh-rk button').forEach(bn => bn.setAttribute('aria-checked', vs && bn.dataset.v === vs.value ? 'true' : 'false'));
    const ft = panel.querySelector('.mh-pfoot'); ft.hidden = !filt || !n;
    panel.querySelector('.mh-show').textContent = L(`Show ${n} on the map`, `Δείξε ${n} στον χάρτη`);
  };
  const close = () => { panel.hidden = true; document.body.classList.remove('mh-panel-open'); q.blur(); openBtn.focus(); };
  openBtn.addEventListener('click', () => {
    renderList();
    panel.hidden = false; document.body.classList.add('mh-panel-open');
    panel.querySelector('.mh-x').focus();   // a button, so no keyboard pops up
    try { track('home_search_open', {}); } catch (_) {}
  });
  panel.querySelector('.mh-x').addEventListener('click', close);
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  q.addEventListener('input', renderList);
  q.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const f = panel.querySelector('.mh-i'); if (f) { e.preventDefault(); f.click(); } }
  });
  panel.querySelector('.mh-qf').addEventListener('click', e => {
    const c = e.target.closest('.mh-qc'); if (!c) return;
    if (c.classList.contains('mh-qmore')) { close(); try { track('search_more_filters', {}); } catch (_) {} toggleVibePanel(); return; }
    try { track('search_quick_filter', { filter: c.dataset.f, on: !activeVibeFilters.has(c.dataset.f) }); } catch (_) {}
    toggleVibeTag(c.dataset.f); renderList();
  });
  panel.querySelector('.mh-qclr').addEventListener('click', () => { clearVibeFilters(); renderList(); });
  panel.querySelector('.mh-rk').addEventListener('click', e => {
    const bn = e.target.closest('button[data-v]'); if (!bn || !vs) return;
    vs.value = bn.dataset.v; vs.dispatchEvent(new Event('change', { bubbles: true })); renderList();
  });
  panel.querySelector('.mh-show').addEventListener('click', () => {
    try { track('search_show_map', { n: activeVibeFilters.size }); } catch (_) {}
    close(); if (typeof _vibeFit === 'function') setTimeout(_vibeFit, 50);
  });
  panel.querySelector('.mh-list').addEventListener('click', e => {
    const a = e.target.closest('.mh-i'); if (!a) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    try { track('home_search_pick', { island: a.dataset.k, via: q.value.trim() ? 'typed' : (activeVibeFilters.size ? 'filtered' : 'list') }); } catch (_) {}
    panel.hidden = true; document.body.classList.remove('mh-panel-open'); q.value = '';
    navigateTo('island', a.dataset.k);
  });

  // ---- explore mode: fold the photos away on the first pan / pinch (see _mhFold)
  let _fold0 = false; try { _fold0 = sessionStorage.getItem('mh-fold') === '1'; } catch (_) {}
  if (_fold0) _mhFold(true);
  const mapEl = document.getElementById('main-map');
  const foldNow = () => { const tp = document.getElementById('mh-top'); if (tp && !tp.classList.contains('mh-folded')) _mhFold(true); };
  if (mapEl) {
    mapEl.addEventListener('touchstart', e => { if (e.touches.length > 1) foldNow(); }, { passive: true });
    mapEl.addEventListener('wheel', foldNow, { passive: true });
  }
  // ---- the map now owns the whole screen: refit around the floating controls
  // (top: search + the three photo cards; bottom: the quiz pill, so Crete clears it)
  setTimeout(() => {
    if (typeof mapInstance === 'undefined' || !mapInstance) return;
    mapInstance.invalidateSize();
    mapInstance.fitBounds(L_bounds(), { paddingTopLeft: [8, _fold0 ? 104 : 190], paddingBottomRight: [8, 84] });
    // Those bounds leave out the far ends (Kastellorizo). When they fit at this zoom anyway, centre on the whole country.
    const xs = ISLANDS.map(i => mapInstance.project([i.lat, i.lng]).x), x0 = Math.min(...xs), x1 = Math.max(...xs);
    if (x1 - x0 + 30 <= mapInstance.getSize().x) {
      const c = mapInstance.project(mapInstance.getCenter()); c.x = (x0 + x1) / 2 + 4;   // far west a dot, far east a circle
      mapInstance.panTo(mapInstance.unproject(c), { animate: false });
    }
    renderMapMarkers();   // names keep clear of the screen's edges
    mapInstance.on('dragstart', foldNow);
  }, 60);
  function L_bounds() { return window.L.latLngBounds(window.L.latLng(34.6, 19.4), window.L.latLng(41.1, 28.4)); }
}
