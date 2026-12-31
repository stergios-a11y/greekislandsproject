#!/usr/bin/env python3
"""Festival pages, built from festivals.json (the master list).

Produces, EN + EL:
  /festivals/                  hub: highlights per month, island directory, "happening soon"
  /festivals/<month>/          every festival in that month, grouped by day, filterable
  /festivals/<island>/         every festival on that island (islands with >= 3), chronological
  /festivals/ics/<island>.ics  calendar bundle per island
  /festivals/ics/<island>/<slug>.ics   one .ics per festival with an exact date
  /festivals-index.json        {island: count} for the SPA's "all N festivals" link
Also patches sitemap.xml (BEGIN/END FESTIVAL block) and writes Event JSON-LD.

Dates: festivals.json carries structured dates (see tools/festival_schema.md);
tools/feasts.py resolves them for SEASON_YEAR — the year of the next 15 August —
so the whole section rolls over to the coming season automatically.

Run AFTER prerender.py (which regenerates sitemap.xml) and after
build_festival_extras.py (Ikaria article, shared head/nav helpers).
"""
import json
import re
import sys
import unicodedata
from datetime import date, timedelta
from pathlib import Path

import market as _market  # noqa: E402  (tools/ is on sys.path)
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent


def abc(s):
    """Sort key that ignores accents: Άνδρος belongs with Α, not before every other name."""
    return ''.join(c for c in unicodedata.normalize('NFD', s.lower()) if not unicodedata.combining(c)).replace('ς', 'σ')

sys.path.insert(0, str(ROOT / 'tools'))
from feasts import resolve, human_when, MONTHS_EN, MONTHS_EL_NOM, MONTHS_EL_GEN  # noqa: E402
from build_festival_extras import (SITE_URL, esc, page_head, header_nav, FOOTER, MONTHS,  # noqa: E402
                                   slugify)

TODAY = date.today()
# The season we are selling: this year's until 15 August, then next year's.
SEASON_YEAR = TODAY.year if (TODAY.month, TODAY.day) <= (8, 15) else TODAY.year + 1

MONTH_SLUG = {i + 1: m[0] for i, m in enumerate(MONTHS)}
MONTH_ACC_EL = {i + 1: m[3] for i, m in enumerate(MONTHS)}   # "τον Αύγουστο"

TYPES = {
    'panigiri':  ('Panigiri', 'Πανηγύρι'),
    'religious': ('Religious', 'Θρησκευτική'),
    'food':      ('Food & harvest', 'Γαστρονομία'),
    'music':     ('Music', 'Μουσική'),
    'cultural':  ('Arts & culture', 'Πολιτισμός'),
    'carnival':  ('Carnival', 'Αποκριές'),
    'sport':     ('Sport', 'Αθλητική'),
    'other':     ('Other', 'Άλλο'),
}


TYPE_ICON = {'panigiri': '💃', 'religious': '⛪', 'food': '🍷', 'music': '🎻', 'cultural': '🎭',
             'carnival': '🎉', 'sport': '🏃', 'other': '✨'}
MON_TAB_EN = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
MON_TAB_EL = ['ΙΑΝ', 'ΦΕΒ', 'ΜΑΡ', 'ΑΠΡ', 'ΜΑΪ', 'ΙΟΥΝ', 'ΙΟΥΛ', 'ΑΥΓ', 'ΣΕΠ', 'ΟΚΤ', 'ΝΟΕ', 'ΔΕΚ']
MON_SHORT_EL = ['Ιαν', 'Φεβ', 'Μαρ', 'Απρ', 'Μάι', 'Ιούν', 'Ιούλ', 'Αύγ', 'Σεπ', 'Οκτ', 'Νοέ', 'Δεκ']
GROUPS = [('Cyclades', 'Κυκλάδες'), ('Dodecanese', 'Δωδεκάνησα'), ('Ionian', 'Ιόνιο'), ('North Aegean', 'Βόρειο Αιγαίο'),
          ('Saronic', 'Σαρωνικός'), ('Sporades', 'Σποράδες'), ('Crete', 'Κρήτη'), ('Evia', 'Εύβοια')]
FLAG_COLORS = ['#1f5fa8', '#f2c230', '#d9452b', '#ffffff', '#2a9d6f']


def _sag(t, y0, sag):
    return (1 - t) ** 2 * y0 + 2 * (1 - t) * t * (y0 + 2 * sag) + t * t * y0


def bunting_svg(w=1200, n=30, sag=16, y0=4, size=13, cls='fv-bunt'):
    h = y0 + sag + size * 1.4 + 4
    out = [f'<svg class="{cls}" viewBox="0 0 {w} {h:.0f}" preserveAspectRatio="xMidYMin slice" aria-hidden="true">',
           f'<path d="M0,{y0} Q{w / 2},{y0 + 2 * sag} {w},{y0}" fill="none" stroke="#8a7a62" stroke-width="1.2"/>']
    for i in range(n):
        t = (i + .5) / n; x = t * w; y = _sag(t, y0, sag)
        out.append(f'<path d="M{x - size * .55:.1f},{y:.1f}L{x + size * .55:.1f},{y:.1f}L{x:.1f},{y + size * 1.25:.1f}Z" fill="{FLAG_COLORS[i % 5]}" stroke="rgba(0,0,0,.15)" stroke-width=".5"/>')
    return ''.join(out) + '</svg>'


def lights_svg(w=1200, n=24, sag=24, y0=8):
    out = [f'<svg class="fv-lights" viewBox="0 0 {w} {y0 + sag + 18}" preserveAspectRatio="xMidYMin slice" aria-hidden="true">',
           f'<path d="M0,{y0} Q{w / 2},{y0 + 2 * sag} {w},{y0}" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="1"/>']
    for i in range(n):
        t = (i + .5) / n; x = t * w; y = _sag(t, y0, sag) + 4
        out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="7" fill="#ffd27a" opacity=".2"/><circle cx="{x:.1f}" cy="{y:.1f}" r="2.6" fill="#ffe7a8"/>')
    return ''.join(out) + '</svg>'


GEN_EL = {}   # island -> Greek genitive without article ('Μήλου'), from islands/*.json name_genitive_el
_MASC = {'poros', 'kalamos', 'agios-efstratios'}


def gen_with_article(key, name_el):
    """'της Μήλου' / 'του Πόρου' / 'των Κυθήρων' — article inferred from the name."""
    g = GEN_EL.get(key)
    if not g:
        return ''
    if g.endswith(('ων', 'ών')):   # Κυθήρων, but also Παξών, Ψαρών, Σπετσών, Λειψών
        art = 'των'
    elif key in _MASC or name_el.endswith(('ο', 'ι')):
        art = 'του'
    else:
        art = 'της'
    return f'{art} {g}'


def L(lang, en, el):
    return el if lang == 'el' else en


# --------------------------------------------------------------------------- data
def load():
    fests = json.loads((_market.MDIR / 'festivals.json').read_text(encoding='utf-8'))
    names, heroes = {}, {}
    for p in sorted((ROOT / 'islands').glob('*.json')):
        d = json.loads(p.read_text(encoding='utf-8'))
        names[d['key']] = (d.get('name') or d['key'].title(), d.get('name_el') or d.get('name') or d['key'])
        heroes[d['key']] = d.get('hero_photo') or ''
        GEN_EL[d['key']] = d.get('name_genitive_el') or ''
    flat = []
    for isl, lst in fests.items():
        for i, e in enumerate(lst):
            r = resolve(e.get('date'), SEASON_YEAR, e.get('eve'), e.get('duration_days'))
            f = dict(e)
            f['island'] = isl
            f['start'], f['end'], f['months'], f['exact'] = r['start'], r['end'], r['months'], r['exact']
            f['slug'] = slugify(e.get('village', '') + '-' + e.get('name', '')) or f'festival-{i}'
            f['when_en'] = human_when(e.get('date'), SEASON_YEAR, e.get('eve'), e.get('duration_days'), 'en',
                                      e.get('when') or e.get('date', {}).get('approx'))
            f['when_el'] = human_when(e.get('date'), SEASON_YEAR, e.get('eve'), e.get('duration_days'), 'el',
                                      e.get('when_el') or e.get('when') or e.get('date', {}).get('approx'))
            # sort: exact dates by day, approx at the start of their first month
            f['sort'] = (f['start'].toordinal() if f['start'] else date(SEASON_YEAR, f['months'][0], 1).toordinal() - 0.5)
            flat.append(f)
    # unique slugs per island
    seen = {}
    for f in flat:
        k = (f['island'], f['slug'])
        if k in seen:
            seen[k] += 1
            f['slug'] = f"{f['slug']}-{seen[k]}"
        else:
            seen[k] = 1
    flat.sort(key=lambda f: (f['sort'], f['island'], f['name']))
    return flat, names, heroes


# --------------------------------------------------------------------------- pieces
def gcal_link(f, lang, names):
    if not f['start']:
        return ''
    s = f['start'].strftime('%Y%m%d')
    e = (f['end'] + timedelta(days=1)).strftime('%Y%m%d')
    name = f['name_el'] if lang == 'el' and f.get('name_el') else f['name']
    iname = names[f['island']][1 if lang == 'el' else 0]
    loc = ', '.join(x for x in (f.get('village_el') if lang == 'el' else f.get('village'), iname, 'Greece') if x)
    details = f"{SITE_URL}{'/el' if lang == 'el' else ''}/festivals/{f['island']}/"
    return ('https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + quote(name)
            + f'&dates={s}/{e}&location=' + quote(loc) + '&details=' + quote(details))


def type_badge(f, lang):
    t = f.get('type') or 'other'
    lab = TYPES.get(t, TYPES['other'])[1 if lang == 'el' else 0]
    return f'<span class="fv-type fv-type-{esc(t)}"><span aria-hidden="true">{TYPE_ICON.get(t, "✨")}</span> {esc(lab)}</span>'


def card(f, names, lang, show_island=True, heading='h3', id_prefix=''):
    is_el = lang == 'el'
    name = f.get('name_el') if is_el and f.get('name_el') else f['name']
    desc = f.get('desc_el') if is_el and f.get('desc_el') else f.get('desc', '')
    when = f['when_el'] if is_el else f['when_en']
    village = f.get('village_el') if is_el and f.get('village_el') else f.get('village', '')
    iname = names[f['island']][1 if is_el else 0]
    p = '/el' if is_el else ''
    island_line = ''
    if show_island:
        island_line = f'<a class="fv-island" href="{p}/festivals/{f["island"]}/">{esc(iname)}</a>'
    if village and village.lower() in name.lower():
        village = ''   # already in the name ("Panigiri of Agia Marina, Triovasalos")
    village_html = f'<span class="fv-village">{esc(village)}</span>' if village else ''
    date_attrs = ''
    if f['start']:
        date_attrs = f' data-start="{f["start"].isoformat()}" data-end="{f["end"].isoformat()}"'
        if SEASON_YEAR != TODAY.year and 'fixed' in (f.get('date') or {}):
            rn = resolve(f['date'], TODAY.year, f.get('eve'), f.get('duration_days'))
            if rn['start']:
                date_attrs += f' data-start-now="{rn["start"].isoformat()}" data-end-now="{rn["end"].isoformat()}"'
    actions = []
    if f.get('source'):
        actions.append(f'<a class="fv-act fv-src" href="{esc(f["source"])}" target="_blank" rel="noopener nofollow">'
                       f'{L(lang, "source", "πηγή")}</a>')
    unverified = ''
    if f.get('confidence') == 'medium':
        unverified = f'<span class="fv-check" title="{esc(L(lang, "Reported for recent years; confirm locally before travelling", "Από πρόσφατες χρονιές — επιβεβαίωσε τοπικά πριν ταξιδέψεις"))}">{L(lang, "confirm locally", "επιβεβαίωσε τοπικά")}</span>'
    photo = ''
    if f.get('photo'):
        photo = f'<img class="fv-photo" src="{esc(f["photo"])}" alt="{esc(name)}" loading="lazy">'
    tab = ''
    if f['start']:
        tab = (f'<div class="fv-tab" aria-hidden="true"><span>{(MON_TAB_EL if is_el else MON_TAB_EN)[f["start"].month - 1]}</span>'
               f'<b>{f["start"].day}</b></div>')
    return (f'<article class="fv-card" id="{id_prefix}{esc(f["slug"])}" data-island="{f["island"]}" data-type="{esc(f.get("type") or "other")}"'
            f' data-months="{",".join(str(m) for m in f["months"])}"{date_attrs}>'
            f'{photo}<div class="fv-body{" has-tab" if tab else ""}">{tab}'
            f'<div class="fv-top">{island_line}{type_badge(f, lang)}{unverified}</div>'
            f'<{heading} class="fv-name">{esc(name)}</{heading}>'
            f'<p class="fv-when">{esc(when)}{(" · " + village_html) if village_html else ""}</p>'
            f'<p class="fv-desc">{esc(desc)}</p>'
            f'<div class="fv-actions">{"".join(actions)}</div>'
            f'</div></article>')


def event_jsonld(fs, names, lang, heroes):
    events = []
    for f in fs:
        if not f['start']:
            continue
        is_el = lang == 'el'
        iname = names[f['island']][1 if is_el else 0]
        name = f.get('name_el') if is_el and f.get('name_el') else f['name']
        desc = re.sub(r'<[^>]+>', '', f.get('desc_el') if is_el and f.get('desc_el') else f.get('desc', ''))
        village = f.get('village_el') if is_el and f.get('village_el') else f.get('village', '')
        ev = {
            '@context': 'https://schema.org', '@type': 'Event', 'name': name,
            'startDate': f['start'].isoformat(), 'endDate': f['end'].isoformat(),
            'eventStatus': 'https://schema.org/EventScheduled',
            'eventAttendanceMode': 'https://schema.org/OfflineEventAttendanceMode',
            'location': {'@type': 'Place', 'name': f'{village + ", " if village else ""}{iname}, Greece',
                         'address': {'@type': 'PostalAddress', 'addressLocality': village or iname,
                                     'addressRegion': iname, 'addressCountry': 'GR'}},
            'description': desc[:200],
            'url': f"{SITE_URL}{'/el' if is_el else ''}/festivals/{f['island']}/#{f['slug']}",
        }
        img = f.get('photo') or heroes.get(f['island'])
        if img:
            ev['image'] = img
        events.append(ev)
    if not events:
        return ''
    return '<script type="application/ld+json">' + json.dumps(events, ensure_ascii=False, separators=(',', ':')) + '</script>\n'


def breadcrumb_jsonld(lang, crumbs):
    items = [{'@type': 'ListItem', 'position': i + 1, 'name': n, 'item': SITE_URL + u} for i, (n, u) in enumerate(crumbs)]
    return ('<script type="application/ld+json">' + json.dumps(
        {'@context': 'https://schema.org', '@type': 'BreadcrumbList', 'itemListElement': items},
        ensure_ascii=False, separators=(',', ':')) + '</script>\n')


CSS = '''<style>
.fv-page{max-width:1060px;margin:0 auto;padding:26px 22px 60px}
.fv-page h1{font-family:var(--font-display,Georgia),serif;font-size:34px;line-height:1.15;margin:0 0 8px;text-wrap:balance}
.fv-lede{color:var(--ink-2,#2E3D50);font-size:16px;line-height:1.6;max-width:760px;margin:0 0 18px}
.fv-stats{display:flex;flex-wrap:wrap;gap:8px 18px;font-size:13px;color:var(--ink-3,#637080);margin:0 0 22px}
.fv-stats b{color:var(--ink,#1A2332);font-size:15px}
.fv-strip{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 22px}
.fv-strip a{font-size:13px;font-weight:700;color:var(--primary-dark,#076880);text-decoration:none;background:var(--primary-pale,#E8F7FB);border-radius:999px;padding:6px 12px;white-space:nowrap}
.fv-strip a.on{background:#0A7F9A;color:#fff}
.fv-strip a small{font-weight:600;opacity:.75;margin-left:3px}
.fv-controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 20px;position:sticky;top:0;z-index:5;background:var(--surface,#FFFBF5);padding:10px 0;border-bottom:1px solid var(--border,#EAE4DC)}
.fv-controls select,.fv-controls input{font:inherit;font-size:14px;padding:8px 12px;border:1px solid var(--border-2,#D8CEC2);border-radius:10px;background:var(--white,#fff);color:inherit}
.fv-controls input{flex:1;min-width:150px}
.fv-chips{display:flex;flex-wrap:wrap;gap:6px}
.fv-chip{cursor:pointer;font-size:12.5px;font-weight:700;border:1px solid var(--border-2,#D8CEC2);background:var(--white,#fff);color:var(--ink-2,#2E3D50);border-radius:999px;padding:5px 11px}
.fv-chip.on{background:var(--ink,#1A2332);color:var(--white,#fff);border-color:var(--ink,#1A2332)}
.fv-clear{cursor:pointer;border:none;background:none;color:var(--primary-dark,#076880);font-weight:700;font-size:13px;padding:8px}
.fv-count{font-size:13px;color:var(--ink-3,#637080);margin-left:auto}
.fv-section{margin:0 0 36px}
.fv-section>h2{font-family:var(--font-display,Georgia),serif;font-size:24px;margin:0 0 4px;padding-bottom:6px;border-bottom:2px solid var(--primary,#0B8FAC);display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
#fv-all{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px;margin:14px 0 26px}#fv-all[hidden]{display:none}
#fv-all p{grid-column:1/-1;margin:4px 0;color:var(--ink-3,#637080);font-size:13.5px}
.fv-hit{display:block;background:var(--white,#fff);border:1px solid var(--border,#EAE4DC);border-radius:12px;padding:11px 14px;text-decoration:none;color:inherit}
.fv-hit:hover{border-color:var(--primary,#0B8FAC)}.fv-hit small{display:block;font-size:12px;font-weight:800;color:var(--primary-dark,#076880)}
.fv-hit b{display:block;font:800 15px/1.35 var(--font-ui,sans-serif)}.fv-hit span{font-size:13px;color:var(--ink-3,#637080)}
.fv-section>h2 small{font-size:14px;font-weight:600;color:var(--ink-3,#637080)}
.fv-section>h2 a.fv-more{margin-left:auto;font-size:13.5px;color:var(--primary-dark,#076880);text-decoration:none;font-weight:700}
.fv-day{font-size:13px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--ink-3,#637080);margin:18px 0 8px}
.fv-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
.fv-card{display:flex;flex-direction:column;background:var(--white,#fff);border:1px solid var(--border,#EAE4DC);border-radius:12px;overflow:hidden}
.fv-card.is-hidden,.fv-section.is-hidden,.fv-day.is-hidden{display:none!important}
.fv-photo{width:100%;height:150px;object-fit:cover}
.fv-body{padding:14px 16px 12px;display:flex;flex-direction:column;gap:4px;flex:1}
.fv-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:11.5px}
.fv-island{font-weight:800;color:var(--primary-dark,#076880);text-decoration:none;text-transform:uppercase;letter-spacing:.05em}
.fv-type{font-weight:700;border-radius:999px;padding:2px 8px;background:var(--ink-5,#E4E8ED);color:var(--ink-2,#2E3D50)}
.fv-type-panigiri{background:var(--warm-pale,#FDEDE7);color:#B4432F}
.fv-type-religious{background:var(--primary-pale,#E8F7FB);color:var(--primary-dark,#076880)}
.fv-type-food{background:var(--secondary-pale,#E8F6F1);color:#2F7A4E}
.fv-type-carnival{background:#F3E8FA;color:#6B3FA0}
.fv-type-music,.fv-type-cultural{background:#FFF3D6;color:#8A5A00}
.fv-check{font-weight:700;color:var(--ink-3,#637080);border-bottom:1px dotted currentColor;cursor:help}
.fv-name{font-family:var(--font-ui,Georgia),serif;font-size:18px;line-height:1.25;margin:2px 0 0}
.fv-when{font-size:13.5px;font-weight:800;color:#C6421F;margin:0}
.fv-village{font-weight:600;color:var(--ink-3,#637080)}
.fv-desc{font-size:14px;line-height:1.55;color:var(--ink-2,#2E3D50);margin:2px 0 0}
.fv-actions{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:auto;padding-top:10px;font-size:12.5px}
.fv-act{font-weight:700;color:var(--primary-dark,#076880);text-decoration:none}
.fv-src{color:var(--ink-3,#637080);font-weight:600}
.fv-soon{margin:0 0 34px}
.fv-tag{display:inline-block;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:#fff;background:var(--primary,#0B8FAC);border-radius:999px;padding:2px 9px}
.fv-tag.next{background:var(--ink-3,#637080)}
.fv-dir{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px}
.fv-dir a{display:flex;justify-content:space-between;gap:8px;padding:10px 12px;border:1px solid var(--border,#EAE4DC);border-radius:10px;background:var(--white,#fff);text-decoration:none;color:var(--ink,#1A2332);font-weight:700;font-size:14px}
.fv-dir a span{color:var(--ink-3,#637080);font-weight:600}
.fv-note{font-size:13.5px;color:var(--ink-3,#637080);line-height:1.55;max-width:760px;margin:26px 0 0;padding-top:14px;border-top:1px dashed var(--border-2,#D8CEC2)}
.fv-cta{display:inline-block;font-size:13px;font-weight:800;color:var(--primary-dark,#076880);text-decoration:none;background:var(--primary-pale,#E8F7FB);border-radius:999px;padding:7px 14px;margin:0 8px 8px 0}
.fv-noresults{display:none;padding:24px;text-align:center;color:var(--ink-3,#637080)}
.fv-pick{background:var(--primary-pale,#E8F7FB);border:1px solid var(--primary-light,#C8EEF5);border-radius:14px;padding:18px 20px;margin:0 0 26px}
.fv-pick label{display:block;font-family:var(--font-ui,Georgia),serif;font-size:22px;font-weight:700;margin:0 0 10px}
.fv-pick-row{display:flex;gap:8px;flex-wrap:wrap}
.fv-pick select{flex:1;min-width:220px;font:inherit;font-size:16px;padding:10px 12px;border:1px solid var(--border-2,#D8CEC2);border-radius:10px;background:var(--white,#fff);color:inherit}
.fv-pick button{font:inherit;font-size:15px;font-weight:800;padding:10px 18px;border:none;border-radius:10px;background:var(--primary,#0B8FAC);color:#fff;cursor:pointer}
.fv-pick-hint{margin:8px 0 0;font-size:13px;color:var(--ink-3,#637080)}
html.dark .fv-pick{background:#0A2A35;border-color:#1E3244}
.fv-nearby-list{margin:0;padding:0 0 0 18px;font-size:15px;line-height:1.7}
.fv-nearby-list a{font-weight:800;color:var(--primary-dark,#076880);text-decoration:none}
.fv-cal{width:100%;border-collapse:collapse;font-size:14px;margin:0 0 24px}
.fv-cal td{padding:8px 10px 8px 0;border-bottom:1px dashed var(--border-2,#D8CEC2);vertical-align:top}
.fv-focus{background:#fff;border:1px solid var(--border,#EAE4DC);border-top:4px solid #E8522A;border-radius:16px;padding:16px 20px 8px;margin:0 0 24px}
.fv-focus h2{margin:0 0 8px}.fv-focus h2+ul{margin-top:0}
.fv-focus p,.fv-focus li{font-size:15.5px;line-height:1.6;color:var(--ink,#1A2332)}
.fv-focus p{margin:0 0 12px}.fv-focus ul{margin:0 0 14px;padding-left:20px}.fv-focus li{margin:4px 0}
.fv-focus .fv-cal{font-size:15px;margin-bottom:14px}.fv-peak td{background:#FEF2EE}.fv-peak td:first-child{padding-left:8px}
@media(max-width:600px){.fv-focus{padding:14px 14px 6px}.fv-focus .fv-cal td{display:block;width:auto;border-bottom:0;padding:0}.fv-focus .fv-cal td:first-child{width:auto;padding-top:9px}.fv-focus .fv-cal td:last-child{padding-bottom:9px;border-bottom:1px dashed var(--border-2,#D8CEC2)}.fv-focus .fv-peak td{padding-left:9px!important;padding-right:9px}}
html.dark .fv-focus{background:#1F2530;border-color:#2E3644;border-top-color:#F07050}html.dark .fv-focus p,html.dark .fv-focus li{color:#E4E9EE}html.dark .fv-peak td{background:#3A2620}
.fv-cal td:first-child{white-space:nowrap;font-weight:800;color:#C6421F;width:150px}
.fv-cal a{color:inherit;text-decoration:none;font-weight:700}
/* panigiri flavour (Oct 2026) */
.fv-hero{position:relative;margin:-26px -22px 30px;padding:0 22px 30px;color:#fff;text-align:center;overflow:hidden;border-radius:0 0 22px 22px;
  background:linear-gradient(180deg,rgba(7,40,52,.88) 0%,rgba(7,40,52,.6) 38%,rgba(12,52,66,.72) 70%,rgba(12,52,66,.92) 100%),
  url('https://res.cloudinary.com/dothbs5hs/image/upload/w_1600,c_limit,q_auto,f_auto/v1793460729/%CF%80%CE%B1%CE%BD%CE%B7%CE%B3%CF%85%CF%81%CE%B9_3_uz24mh.png') center 40%/cover,#0C3442}
@media(max-width:600px){.fv-hero{background-image:linear-gradient(180deg,rgba(7,40,52,.88) 0%,rgba(7,40,52,.66) 38%,rgba(12,52,66,.78) 70%,rgba(12,52,66,.94) 100%),
  url('https://res.cloudinary.com/dothbs5hs/image/upload/w_800,c_limit,q_auto,f_auto/v1793460729/%CF%80%CE%B1%CE%BD%CE%B7%CE%B3%CF%85%CF%81%CE%B9_3_uz24mh.png')}}
.fv-hero h1,.fv-hero .fv-hero-t,.fv-hero .fv-lede{text-shadow:0 2px 12px rgba(0,0,0,.55)}
.fv-hero svg{display:block;width:calc(100% + 44px);margin:0 -22px;height:auto}
.fv-hero .fv-bunt{margin-top:-30px}
.fv-hero .fv-hero-t{font:800 12px/1.4 var(--font-ui,sans-serif);letter-spacing:.16em;text-transform:uppercase;color:#FCDDD3;margin:6px 0 6px}
.fv-page .fv-hero h1{color:#fff;font-family:var(--font-display,Georgia),serif;font-size:40px;font-weight:700;line-height:1.1;margin:0 0 10px;text-wrap:balance}
.fv-hero .fv-lede{color:rgba(255,255,255,.9);margin:0 auto 16px;max-width:660px}
.fv-hero .fv-stats{justify-content:center;gap:8px;color:rgba(255,255,255,.88);margin:0 0 18px}
.fv-hero .fv-stats span{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);border-radius:999px;padding:5px 12px}
.fv-hero .fv-stats b{color:#FCDDD3}
.fv-hero .fv-pick{max-width:600px;margin:0 auto;background:#fff;border:0;border-radius:16px;padding:14px 16px;box-shadow:0 8px 28px rgba(0,0,0,.35);text-align:left;color:var(--ink,#1A2332)}
.fv-hero .fv-pick label{font-size:18px}
.fv-hero .fv-pick button{background:var(--warm,#E8522A)}
html.dark .fv-hero .fv-pick{background:#1F2530;color:#E8EDF2}
.fv-bars{display:flex;align-items:flex-end;gap:8px;height:150px;padding:0 2px;border-bottom:2px solid var(--border,#EAE4DC);margin:14px 0 30px}
.fv-bars>*{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;text-decoration:none;color:var(--ink-3,#637080);position:relative}
.fv-bars i{display:block;width:100%;border-radius:8px 8px 3px 3px;background:var(--warm,#E8522A);opacity:.55;transition:opacity .15s}
.fv-bars a:hover i{opacity:.8}
.fv-bars b{font-size:12px;font-weight:700;margin-bottom:3px}
.fv-bars em{position:absolute;bottom:-24px;font-style:normal;font-size:12.5px;font-weight:800;color:var(--ink,#1A2332);padding:0 6px;border-radius:8px}
.fv-bars .pk i{background:var(--warm-dark,#C6421F);opacity:1} .fv-bars .pk b{color:var(--warm-dark,#C6421F);font-weight:800}
.fv-bars .now em{background:var(--primary,#0B8FAC);color:#fff}
.fv-section>.fv-bunt{display:block;width:100%;height:auto;max-height:30px;margin:4px 0 0;opacity:.9}
.fv-groups{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:4px 28px}
.fv-group h3{margin:12px 0 6px;font:800 11.5px var(--font-ui,sans-serif);letter-spacing:.12em;text-transform:uppercase;color:var(--ink-3,#637080)}
.fv-group div{display:flex;flex-wrap:wrap;gap:6px}
.fv-group a{display:inline-flex;align-items:baseline;gap:5px;background:var(--white,#fff);border:1px solid var(--border,#EAE4DC);border-radius:999px;padding:4px 12px;font-weight:700;color:var(--ink,#1A2332);text-decoration:none}
.fv-group a:hover{border-color:var(--warm,#E8522A)}
.fv-group a small{color:var(--warm-dark,#C6421F);font-size:11px;font-weight:800}
.fv-what{position:relative;overflow:hidden;background:linear-gradient(135deg,var(--primary-dark,#076880) 0%,#0C3442 100%);color:#fff;border-radius:18px;padding:0 26px 22px;margin:0 0 36px}
.fv-what svg{display:block;width:calc(100% + 52px);margin:0 -26px 6px;height:auto}
.fv-what h2{font-family:var(--font-display,Georgia),serif;font-size:22px;margin:0 0 8px;color:#fff}
.fv-what p{margin:0 0 8px;font-size:15.5px;line-height:1.6;color:rgba(255,255,255,.88);max-width:820px}
.fv-what a{color:var(--primary-light,#C8EEF5);font-weight:800}
.fv-body.has-tab{display:grid;grid-template-columns:50px minmax(0,1fr);grid-template-rows:auto auto auto 1fr auto;column-gap:12px;row-gap:4px}
.fv-body.has-tab>*:not(.fv-tab){grid-column:2}
.fv-tab{grid-column:1;grid-row:1/span 4;align-self:start;border:1px solid var(--border,#EAE4DC);border-radius:10px;overflow:hidden;text-align:center;background:var(--white,#fff)}
.fv-tab span{display:block;background:#D94A22;color:#fff;font:800 10px/1.6 var(--font-ui,sans-serif);letter-spacing:.06em}
.fv-tab b{display:block;font-family:var(--font-display,Georgia),serif;font-size:24px;line-height:1.3;color:var(--ink,#1A2332)}
html.dark .fv-tab{background:#1F2530;border-color:#2C3542} html.dark .fv-tab b{color:#E8EDF2}
html.dark .fv-group a{background:#1F2530;border-color:#2C3542;color:#E8EDF2}
@media(max-width:600px){.fv-hero{margin:-18px -14px 24px;padding:0 14px 22px}.fv-hero svg{width:calc(100% + 28px);margin:0 -14px}.fv-hero .fv-bunt{margin-top:-22px}
  .fv-page .fv-hero h1{font-size:29px}.fv-bars{gap:3px;height:130px}.fv-bars b{font-size:10px}.fv-bars em{font-size:10.5px;padding:0 3px}
  .fv-groups{grid-template-columns:1fr}.fv-what{padding:0 18px 18px}.fv-what svg{width:calc(100% + 36px);margin:0 -18px 6px}}
@media(max-width:700px){.fv-controls{position:static}}
@media(max-width:600px){.fv-page{padding:18px 14px 44px}.fv-page h1{font-size:27px}.fv-grid{grid-template-columns:1fr}.fv-cal td:first-child{width:110px}}
html.dark .fv-type-panigiri{background:#3A2320;color:#E8877A}
html.dark .fv-type-food{background:#1D3327;color:#7CC496}
html.dark .fv-type-carnival{background:#2A1F3A;color:#C9A6F0}
html.dark .fv-type-music,html.dark .fv-type-cultural{background:#372F16;color:#D9BB4A}
html.dark .fv-when,html.dark .fv-cal td:first-child{color:#F07050}
</style>'''

FILTER_JS = r'''<script>
(function(){
  var q=function(s,r){return (r||document).querySelector(s)},qa=function(s,r){return [].slice.call((r||document).querySelectorAll(s))};
  var cards=qa('.fv-card'),islSel=q('#fv-island'),typeChips=qa('.fv-chip'),search=q('#fv-q'),clearBtn=q('#fv-clear'),countEl=q('#fv-count'),noRes=q('#fv-noresults');
  var type='';
  function fold(t){return String(t||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\u03c2/g,'\u03c3').trim()}
  // Hub: only ~80 cards are on the page, so any filter searches the full list instead.
  var all=q('#fv-all'),rows=null,wait=false;
  function esc(t){return String(t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;')}
  function hub(){
    var s=fold(search?search.value:''),on=!!(s||type),secs=qa('.fv-section[data-auto]');
    if(!on){all.hidden=true;secs.forEach(function(x){x.classList.remove('is-hidden')});if(noRes)noRes.style.display='none';if(countEl)countEl.textContent=total;return}
    if(!rows){if(!wait){wait=true;fetch(all.getAttribute('data-src')).then(function(r){return r.json()}).then(function(j){
        rows=j.map(function(r){return {r:r,h:fold(r.slice(3,9).join(' '))}});hub()}).catch(function(){all=null;apply()})}return}
    var el=all.getAttribute('data-el')==='1'?1:0,words=s.split(/\s+/).filter(Boolean),hit=rows.filter(function(x){return (!type||x.r[2]===type)&&words.every(function(w){return x.h.indexOf(w)>-1})});
    secs.forEach(function(x){x.classList.add('is-hidden')});
    all.innerHTML=hit.slice(0,60).map(function(x){var r=x.r,v=r[7+el],nm=r[5+el];if(v&&nm.toLowerCase().indexOf(v.toLowerCase())>-1)v='';
      return '<a class="fv-hit" href="'+(el?'/el':'')+'/festivals/'+r[0]+'/#'+esc(r[1])+'"><small>'+esc(r[3+el])+'</small><b>'+esc(nm)+'</b><span>'+esc(r[9+el])+(v?' · '+esc(v):'')+'</span></a>'}).join('')
      +(hit.length>60?'<p>+'+(hit.length-60)+' '+all.getAttribute('data-more')+'</p>':'');
    all.hidden=!hit.length;if(countEl)countEl.textContent=hit.length;if(noRes)noRes.style.display=hit.length?'none':'block';
  }
  var total=countEl?countEl.textContent:'';
  function apply(){
    if(all)return hub();
    var isl=islSel?islSel.value:'',s=fold(search?search.value:''),n=0;
    cards.forEach(function(c){
      var ok=(!isl||c.getAttribute('data-island')===isl)&&(!type||c.getAttribute('data-type')===type)&&(!s||fold(c.textContent).indexOf(s)>-1);
      c.classList.toggle('is-hidden',!ok);if(ok)n++;
    });
    qa('.fv-day').forEach(function(d){var el=d.nextElementSibling;d.classList.toggle('is-hidden',!el||!qa('.fv-card:not(.is-hidden)',el).length)});
    qa('.fv-section[data-auto]').forEach(function(sec){sec.classList.toggle('is-hidden',!qa('.fv-card:not(.is-hidden)',sec).length)});
    if(countEl)countEl.textContent=n;
    if(noRes)noRes.style.display=n?'none':'block';
  }
  if(islSel)islSel.addEventListener('change',apply);
  if(search)search.addEventListener('input',apply);
  typeChips.forEach(function(ch){ch.addEventListener('click',function(){var v=ch.getAttribute('data-type');type=(type===v)?'':v;typeChips.forEach(function(x){x.classList.toggle('on',x.getAttribute('data-type')===type)});apply();})});
  if(clearBtn)clearBtn.addEventListener('click',function(){if(islSel)islSel.value='';if(search)search.value='';type='';typeChips.forEach(function(x){x.classList.remove('on')});apply();});
  // Happening now & soon: real dates, 21-day window, plus a "next up" tail.
  var soon=q('#fv-soon'),soonGrid=q('#fv-soon-grid');
  if(soon&&soonGrid){
    var now=new Date();now.setHours(0,0,0,0);var lim=new Date(now.getTime()+21*864e5);var list=[];
    cards.forEach(function(c){[['data-start','data-end'],['data-start-now','data-end-now']].forEach(function(k){var s=c.getAttribute(k[0]),e=c.getAttribute(k[1]);if(!s)return;var sd=new Date(s+'T00:00:00'),ed=new Date(e+'T00:00:00');if(ed>=now&&sd<=lim)list.push([sd,c]);});});
    list.sort(function(a,b){return a[0]-b[0]});
    list.slice(0,9).forEach(function(p){var cl=p[1].cloneNode(true);cl.classList.remove('is-hidden');cl.removeAttribute('id');var t=document.createElement('span');t.className='fv-tag'+(p[0]<=now?'':' next');t.textContent=p[0]<=now?soon.getAttribute('data-now'):soon.getAttribute('data-next');cl.querySelector('.fv-top').appendChild(t);soonGrid.appendChild(cl);});
    if(soonGrid.children.length)soon.hidden=false;
  }
  var mb=q('.fv-bars [data-m="'+(new Date().getMonth()+1)+'"]');if(mb)mb.classList.add('now');
  var pick=q('#fv-pick'),go=q('#fv-pick-go');
  if(pick){var jump=function(){if(!pick.value)return;
    try{if(typeof gtag==='function')gtag('event','festival_island_pick',{island:pick.value.replace(/.*\/festivals\/([^/]+)\/.*/,'$1')});}catch(e){}
    location.href=pick.value;};pick.addEventListener('change',jump);if(go)go.addEventListener('click',jump);}
  var h=location.hash&&document.getElementById(location.hash.slice(1));if(h)h.style.outline='2px solid var(--primary,#0B8FAC)';
})();
</script>'''


def controls(lang, fs, names, with_island=True):
    is_el = lang == 'el'
    islands = sorted({f['island'] for f in fs}, key=lambda k: abc(names[k][1 if is_el else 0]))
    types = [t for t in TYPES if any((f.get('type') or 'other') == t for f in fs)]
    sel = ''
    if with_island and len(islands) > 1:
        opts = ''.join(f'<option value="{k}">{esc(names[k][1 if is_el else 0])}</option>' for k in islands)
        sel = (f'<select id="fv-island" aria-label="{L(lang, "Island", "Νησί")}"><option value="">'
               f'{L(lang, "Island: all", "Νησί: όλα")}</option>{opts}</select>')
    chips = ''.join(f'<button type="button" class="fv-chip" data-type="{t}">{esc(TYPES[t][1 if is_el else 0])}</button>' for t in types)
    return (f'<div class="fv-controls">{sel}'
            f'<input id="fv-q" type="search" placeholder="{L(lang, "Search an island, village or saint…", "Ψάξε νησί, χωριό ή άγιο…")}">'
            f'<div class="fv-chips">{chips}</div>'
            f'<button type="button" class="fv-clear" id="fv-clear">{L(lang, "Clear", "Καθαρισμός")}</button>'
            f'<span class="fv-count"><span id="fv-count">{len(fs)}</span> {L(lang, "shown", "εμφανίζονται")}</span></div>'
            f'<p class="fv-noresults" id="fv-noresults">{L(lang, "Nothing matches these filters.", "Τίποτα δεν ταιριάζει με τα φίλτρα.")}</p>')


def load_hops():
    """Neighbours you can realistically visit for an evening panigiri and get
    back from: from the market's ferry graph, only links under an hour with
    several sailings a day. One boat a day ('daily') does not count — there is
    no way home after the dancing."""
    hops = {}
    for e in _market.ferries().get('graph', []):
        a, b, dur, freq, note = e['a'], e['b'], e['dur'], e['freq'], e.get('note')
        if note is None:
            continue
        dur = int(dur)
        if freq != 'high' or dur > 60 or not re.search(r'multiple|every|frequent|hourly|shuttle|30 ?min|\d\+?/day|per day|several', note, re.I):
            continue
        hops.setdefault(a, []).append((b, dur, note))
        hops.setdefault(b, []).append((a, dur, note))
    return hops


def nearby_block(k, lang, per_island, names, hops):
    is_el = lang == 'el'
    p = '/el' if is_el else ''
    items = []
    for other, dur, note in sorted(hops.get(k, []), key=lambda x: x[1]):
        if other not in per_island:
            continue
        n = len(per_island[other])
        nm = esc(names[other][1 if is_el else 0])
        freq = esc(note) if not is_el else 'πολλά δρομολόγια τη μέρα'
        items.append(f'<li><a href="{p}/festivals/{other}/">{nm}</a> — {dur} {L(lang, "min by ferry", "λεπτά με το πλοίο")}, {freq} · '
                     f'{n} {L(lang, "festival" if n == 1 else "festivals", "γιορτή" if n == 1 else "γιορτές")}</li>')
    if not items:
        return ''
    return (f'<section class="fv-section fv-nearby"><h2>{L(lang, "Close enough for an evening", "Αρκετά κοντά για ένα βράδυ")}</h2>'
            f'<p class="fv-lede">{L(lang, "Islands with a frequent ferry under an hour away — a panigiri there is a realistic night out. Always check the last boat back; it is usually before the dancing ends.", "Νησιά με συχνό πλοίο κάτω από μία ώρα — ένα πανηγύρι εκεί είναι ρεαλιστική βραδινή έξοδος. Δες πάντα το τελευταίο πλοίο επιστροφής· συνήθως φεύγει πριν τελειώσει ο χορός.")}</p>'
            f'<ul class="fv-nearby-list">{"".join(items)}</ul></section>')


def island_picker(lang, per_island, names):
    """The first question on the hub: which island are you going to? Picking one
    goes straight to /festivals/<island>/ — people plan around the island they
    booked, not around festivals scattered across Greece."""
    is_el = lang == 'el'
    p = '/el' if is_el else ''
    keys = sorted(per_island, key=lambda k: abc(names[k][1 if is_el else 0]))
    opts = ''.join(f'<option value="{p}/festivals/{k}/">{esc(names[k][1 if is_el else 0])} ({len(per_island[k])})</option>' for k in keys)
    return (f'<section class="fv-pick"><label for="fv-pick">{L(lang, "Which island are you going to?", "Σε ποιο νησί πας;")}</label>'
            f'<div class="fv-pick-row"><select id="fv-pick"><option value="">{L(lang, "Choose an island…", "Διάλεξε νησί…")}</option>{opts}</select>'
            f'<button type="button" id="fv-pick-go">{L(lang, "Show its festivals", "Δες τις γιορτές του")}</button></div>'
            f'<p class="fv-pick-hint">{L(lang, "Every feast, panigiri and festival on that island for " + str(SEASON_YEAR) + ", by date.", "Κάθε πανηγύρι και γιορτή στο νησί για το " + str(SEASON_YEAR) + ", με ημερομηνία.")}</p></section>')


def soon_block(lang):
    return (f'<section class="fv-section fv-soon" id="fv-soon" hidden data-now="{L(lang, "Now", "Τώρα")}" data-next="{L(lang, "Next up", "Έρχεται")}">'
            f'<h2>{L(lang, "Happening now &amp; soon", "Τώρα &amp; προσεχώς")}</h2><div class="fv-grid" id="fv-soon-grid"></div></section>')


def month_strip(lang, counts, active=None, hub=False):
    p = '/el/festivals/' if lang == 'el' else '/festivals/'
    out = []
    for m in range(1, 13):
        n = counts.get(m, 0)
        if not n:
            continue
        lab = MONTHS_EL_NOM[m - 1] if lang == 'el' else MONTHS_EN[m - 1]
        cls = ' class="on"' if active == m else ''
        out.append(f'<a{cls} href="{p}{MONTH_SLUG[m]}/">{lab}<small>{n}</small></a>')
    if not hub:
        out.append(f'<a href="{p}">{L(lang, "All festivals →", "Όλες οι γιορτές →")}</a>')
    return '<nav class="fv-strip" aria-label="months">' + ''.join(out) + '</nav>'


def note(lang):
    return ('<p class="fv-note">' + L(lang,
        f'Dates are resolved for {SEASON_YEAR}: fixed saint\'s days as they fall, movable feasts computed from Orthodox Easter '
        f'({SEASON_YEAR}: {resolve({"movable": "easter"}, SEASON_YEAR)["start"].strftime("%-d %B")}). Panigiria are usually held on the eve '
        'of the saint\'s day, and a village occasionally shifts one to the nearest weekend — where an entry says "confirm locally", '
        'the date comes from recent years\' announcements rather than an official calendar. If you know better, the feedback button exists for exactly this.',
        f'Οι ημερομηνίες είναι υπολογισμένες για το {SEASON_YEAR}: οι σταθερές γιορτές όπως πέφτουν, οι κινητές από το ορθόδοξο Πάσχα '
        f'({SEASON_YEAR}: {resolve({"movable": "easter"}, SEASON_YEAR)["start"].day} {["Απριλίου","Μαΐου"][resolve({"movable": "easter"}, SEASON_YEAR)["start"].month-4]}). '
        'Τα πανηγύρια γίνονται συνήθως την παραμονή, και πού και πού ένα χωριό το μεταφέρει στο κοντινό Σαββατοκύριακο — όπου γράφει «επιβεβαίωσε τοπικά», '
        'η ημερομηνία προέρχεται από ανακοινώσεις προηγούμενων χρόνων και όχι από επίσημο ημερολόγιο. Αν ξέρεις καλύτερα, το κουμπί feedback υπάρχει ακριβώς γι\' αυτό.')
        + '</p>')


def write(path_rel, html):
    out = ROOT / path_rel.strip('/') / 'index.html'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding='utf-8')


def footer(lang, en_path, el_path):
    is_el = lang == 'el'
    return (FOOTER.replace('{lang_link}', en_path if is_el else el_path)
            .replace('{lang_label}', 'English' if is_el else 'Ελληνικά')
            .replace('{privacy}', '/el/privacy/' if is_el else '/privacy/')
            .replace('{privacy_label}', 'Απόρρητο' if is_el else 'Privacy')
            .replace('{credits}', '/el/credits/' if is_el else '/credits/')
            .replace('{credits_label}', 'Πηγές φωτογραφιών' if is_el else 'Photo credits'))


def year_bars(lang, counts):
    p = '/el/festivals/' if lang == 'el' else '/festivals/'
    mx = max(counts.values()) if counts else 1
    out = []
    for m in range(1, 13):
        n = counts.get(m, 0)
        lab = MON_SHORT_EL[m - 1] if lang == 'el' else MONTHS_EN[m - 1][:3]
        cls = ' class="pk"' if n == mx else ''
        bar = f'<b>{n or ""}</b><i style="height:{max(3, round(n / mx * 120))}px"></i><em>{lab}</em>'
        title = (MONTHS_EL_NOM[m - 1] if lang == 'el' else MONTHS_EN[m - 1]) + f': {n}'
        out.append(f'<a{cls} data-m="{m}" href="{p}{MONTH_SLUG[m]}/" title="{title}">{bar}</a>' if n
                   else f'<span data-m="{m}">{bar}</span>')
    return '<nav class="fv-bars" aria-label="months">' + ''.join(out) + '</nav>'


def island_groups(lang, per_island, names):
    is_el = lang == 'el'
    p = '/el' if is_el else ''
    dest = _market.destinations()
    by = {}
    for k in per_island:
        by.setdefault((dest.get(k) or {}).get('island_group') or 'Other', []).append(k)
    out = []
    for g, g_el in GROUPS + [(x, x) for x in sorted(by) if x not in dict(GROUPS)]:
        ks = sorted(by.get(g, []), key=lambda k: abc(names[k][1 if is_el else 0]))
        if not ks:
            continue
        chips = ''.join(f'<a href="{p}/festivals/{k}/" style="font-size:{13 + min(len(per_island[k]), 25) * .2:.1f}px">'
                        f'{esc(names[k][1 if is_el else 0])}<small>{len(per_island[k])}</small></a>' for k in ks)
        out.append(f'<div class="fv-group"><h3>{g_el if is_el else g}</h3><div>{chips}</div></div>')
    return '<div class="fv-groups">' + ''.join(out) + '</div>'


def what_panel(lang):
    p = '/el' if lang == 'el' else ''
    return ('<section class="fv-what">' + lights_svg(n=20, sag=14) + '<h2>' + L(lang, 'What to expect', 'Τι να περιμένεις') + '</h2><p>' + L(lang,
        'Most of these are <b>panigiria</b>: a village keeping its saint\'s day. Vespers at the church in the evening, then long tables in the square, '
        'goat or fish, local wine, violin and lute until the sun comes up. Nobody checks whether you are from the village; sit down, order, dance when the circle opens.',
        'Τα περισσότερα είναι <b>πανηγύρια</b>: ένα χωριό γιορτάζει τον άγιό του. Εσπερινός στην εκκλησία το βράδυ, μετά μεγάλα τραπέζια στην πλατεία, '
        'κατσίκι ή ψάρι, ντόπιο κρασί, βιολί και λαούτο ως το ξημέρωμα. Κανείς δεν ρωτάει αν είσαι από το χωριό· κάτσε, παράγγειλε, μπες στον χορό όταν ανοίξει ο κύκλος.')
        + '</p><p>' + L(lang,
        'The rest have no saint attached: wine, ouzo, fish and harvest festivals, carnival, music and theatre nights. Same long tables, often bigger crowds. '
        f'For the full picture, read <a href="{p}/festivals/ikaria-panigiria/">the panigiria of Ikaria</a>.',
        'Οι υπόλοιπες γιορτές δεν έχουν άγιο: γιορτές κρασιού, ούζου, ψαριού και σοδειάς, αποκριές, βραδιές μουσικής και θεάτρου. Τα ίδια μεγάλα τραπέζια, συχνά με περισσότερο κόσμο. '
        f'Για όλη την εικόνα, διάβασε <a href="{p}/festivals/ikaria-panigiria/">τα πανηγύρια της Ικαρίας</a>.') + '</p></section>')


# --------------------------------------------------------------------------- carnival
def is_carnival(f):
    dt = f.get('date') or {}
    return dt.get('movable') == 'easter' and -75 <= dt.get('offset', 0) <= -48


def _off(o):
    return resolve({'movable': 'easter', 'offset': o}, SEASON_YEAR)['start']


def _dm(d, lang, wd=False):
    s = f'{d.day} {(MONTHS_EL_GEN if lang == "el" else MONTHS_EN)[d.month - 1]}'
    if wd:
        s = (['Δευ', 'Τρί', 'Τετ', 'Πέμ', 'Παρ', 'Σάβ', 'Κυρ'][d.weekday()] if lang == 'el' else d.strftime('%a')) + ' ' + s
    return s


def _span(a, b, lang):
    mon = MONTHS_EL_GEN if lang == 'el' else MONTHS_EN
    return f'{a.day}–{b.day} {mon[b.month - 1]}' if a.month == b.month else f'{_dm(a, lang)} – {_dm(b, lang)}'


_FOCUS = json.loads((_market.MDIR / 'festival_focus.json').read_text(encoding='utf-8')) if (_market.MDIR / 'festival_focus.json').exists() else {}


def focus(k, lang):
    """Carnival title/section for an island page, until Clean Monday has passed."""
    c = _FOCUS.get(k)
    if not c or TODAY > _off(-48):
        return None
    v = dict(y=SEASON_YEAR, d=_dm(_off(c['peak']), lang), span=_span(_off(-50), _off(-48), lang))
    t = {x: c[x][lang].format(**v) for x in ('title', 'desc', 'h1', 'h2', 'intro')}
    rows = ''.join(f'<tr{" class=fv-peak" if r[0] == c["peak"] else ""}><td>{_dm(_off(r[0]), lang, True)}</td><td>{r[2 if lang == "el" else 1]}</td></tr>' for r in c['rows'])
    t['html'] = (f'<section class="fv-focus" id="carnival"><h2>🎭 {t["h2"]}</h2><p>{t["intro"]}</p><table class="fv-cal">{rows}</table>'
                 f'<ul>{"".join(f"<li>{x}</li>" for x in c["tips"][lang])}</ul></section>')
    return t


def carnival_cta(lang):
    return (f'<a class="fv-cta" href="{"/el" if lang == "el" else ""}/festivals/carnival/">'
            + L(lang, f'🎭 Carnival {SEASON_YEAR} on the islands →', f'🎭 Αποκριά {SEASON_YEAR} στα νησιά →') + '</a>')


def build_carnival(flat, names, heroes):
    fs = [f for f in flat if is_carnival(f)]
    en_path, el_path = '/festivals/carnival/', '/el/festivals/carnival/'
    y, n_isl = SEASON_YEAR, len({f['island'] for f in fs})
    for lang in _market.langs():
        is_el = lang == 'el'
        p = '/el' if is_el else ''
        last, cm, tri, tsi = _off(-49), _off(-48), _off(-70), _off(-59)
        if is_el:
            title = f'Αποκριά {y} στα νησιά: Ρέθυμνο, Σκύρος, Κέρκυρα, Νάξος'
            desc = f'Πού να πας Αποκριά {y}: {len(fs)} καρναβάλια και έθιμα σε {n_isl} νησιά με ημερομηνίες. Τσικνοπέμπτη {_dm(tsi, lang)}, Καθαρά Δευτέρα {_dm(cm, lang)}.'
            h1 = f'Αποκριά {y} στα ελληνικά νησιά'
            lede = f'{len(fs)} καρναβάλια και έθιμα σε {n_isl} νησιά. Τα περισσότερα πέφτουν στο τελευταίο Σαββατοκύριακο, {_span(_off(-50), cm, lang)}.'
        else:
            title = f'Greek Island Carnivals {y}: Dates for Rethymno, Skyros, Corfu'
            desc = f'Where to go for Greek carnival (Apokries) in {y}: {len(fs)} parades and customs on {n_isl} islands, with dates. Smoky Thursday {_dm(tsi, lang)}, Clean Monday {_dm(cm, lang)}.'
            h1 = f'Greek island carnivals, {y}'
            lede = f'{len(fs)} carnivals and masked customs on {n_isl} islands. Most fall on the last weekend, {_span(_off(-50), cm, lang)}.'
        keyd = [(tri, L(lang, 'Carnival season opens (Triodion)', 'Ανοίγει το Τριώδιο')),
                (tsi, L(lang, 'Tsiknopempti (Smoky Thursday): grills in every street', 'Τσικνοπέμπτη: ψησταριές σε κάθε δρόμο')),
                (last, L(lang, 'Last carnival Sunday: the big parades', 'Τελευταία Κυριακή της Αποκριάς: οι μεγάλες παρελάσεις')),
                (cm, L(lang, 'Clean Monday: public holiday, kites, Lenten food, village customs', 'Καθαρά Δευτέρα: αργία, χαρταετοί, νηστίσιμα, έθιμα στα χωριά'))]
        have = {}
        for f in fs:
            have.setdefault(f['island'], f'{f["island"]}-{f["slug"]}')
        picks = [('rethymno', 'The biggest party', 'Το μεγαλύτερο γλέντι', 'floats, a night parade and more than 10,000 people in costume', 'άρματα, νυχτερινή παρέλαση και πάνω από 10.000 μασκαράδες'),
                 ('skyros', 'The strangest and oldest', 'Το πιο αρχέγονο', 'goatskins, bells and masks in the lanes of Chora', 'προβιές, κουδούνια και μάσκες στα σοκάκια της Χώρας'),
                 ('corfu', 'The most elegant', 'Το πιο κομψό', 'Venetian masks in the old town, gossip from the windows', 'βενετσιάνικες μάσκες στην παλιά πόλη, κουτσομπολιό από τα παράθυρα'),
                 ('naxos', 'Best for village-hopping', 'Για γύρο στα χωριά', 'a different custom in every village over three days', 'άλλο έθιμο σε κάθε χωριό μέσα σε τρεις μέρες'),
                 ('lesvos', 'The sharpest satire', 'Η πιο δυνατή σάτιρα', 'rhymed verses in the lanes of Agiasos', 'έμμετροι στίχοι στα σοκάκια της Αγιάσου'),
                 ('hydra', 'Easiest from Athens, no car', 'Πιο εύκολο από Αθήνα, χωρίς αυτοκίνητο', 'a costume walk from the harbour to Kamini', 'μασκαρεμένη βόλτα από το λιμάνι ως το Καμίνι')]
        pk = ''.join(f'<li><b>{pel if is_el else pen}: <a href="#{have[k]}">{esc(names[k][1 if is_el else 0])}</a></b>, {tel if is_el else ten}.</li>'
                     for k, pen, pel, ten, tel in picks if k in have)
        cards = ''.join(card(f, names, lang, heading='h2', id_prefix=f['island'] + '-') for f in fs)
        rows = ''.join(f'<tr><td>{esc(f["when_el"] if is_el else f["when_en"])}</td><td><a href="#{f["island"]}-{f["slug"]}">{esc(f.get("name_el") if is_el and f.get("name_el") else f["name"])}</a>'
                       f' <span class="fv-village">· {esc(names[f["island"]][1 if is_el else 0])}</span></td></tr>' for f in fs)
        body = (f'<main class="fv-page"><h1>{h1}</h1><p class="fv-lede">{lede}</p>'
                f'<section class="fv-focus"><h2>{L(lang, "Key dates", "Βασικές ημερομηνίες")}</h2><table class="fv-cal">' + ''.join(f'<tr><td>{_dm(d_, lang, True)}</td><td>{t_}</td></tr>' for d_, t_ in keyd) + '</table>'
                f'<h2>{L(lang, "Which one is for you?", "Ποιο σου ταιριάζει;")}</h2><ul>{pk}</ul>'
                + '<p>' + L(lang, 'Ferries run less often in winter, so check the boat before you book the room. Programmes are usually published in January; times quoted from 2026 can change.',
                            'Τον χειμώνα τα πλοία είναι πιο αραιά: δες πρώτα το δρομολόγιο και μετά κλείσε δωμάτιο. Τα προγράμματα βγαίνουν συνήθως τον Ιανουάριο· οι ώρες του 2026 μπορεί να αλλάξουν.') + '</p></section>'
                f'<table class="fv-cal">{rows}</table><div class="fv-grid">{cards}</div>' + note(lang)
                + f'<p style="margin-top:18px"><a class="fv-cta" href="{p}/festivals/">{L(lang, "← All island festivals", "← Όλες οι γιορτές των νησιών")}</a></p></main>')
        html = (page_head(title, desc, en_path, el_path, lang)
                .replace('</head>', CSS + breadcrumb_jsonld(lang, [(L(lang, 'Home', 'Αρχική'), p + '/'), (L(lang, 'Festivals', 'Γιορτές'), p + '/festivals/'), (L(lang, 'Carnival', 'Αποκριά'), p + '/festivals/carnival/')])
                         + event_jsonld(fs, names, lang, heroes) + '</head>')
                + header_nav(lang, en_path if is_el else el_path) + body + footer(lang, en_path, el_path))
        write(f'{p}/festivals/carnival/', html)
    return [(en_path, el_path)]


# --------------------------------------------------------------------------- pages
def build_hub(flat, names, heroes):
    pairs = [('/festivals/', '/el/festivals/')]
    counts = {}
    for f in flat:
        counts[f['months'][0]] = counts.get(f['months'][0], 0) + 1
    per_island = {}
    for f in flat:
        per_island.setdefault(f['island'], []).append(f)
    exact = sum(1 for f in flat if f['exact'])
    for lang in _market.langs():
        is_el = lang == 'el'
        n = len(flat)
        if is_el:
            title = f'Πανηγύρια Νησιών {SEASON_YEAR}: {n} Γιορτές ανά Χωριό & Ημερομηνία'
            desc = (f'{n} πανηγύρια και γιορτές σε {len(per_island)} ελληνικά νησιά για το {SEASON_YEAR}, με χωριό, ημερομηνία και τι γίνεται. '
                    'Ανά μήνα, ανά νησί, ανά χωριό.')
            h1 = f'Πανηγύρια & γιορτές στα νησιά, {SEASON_YEAR}'
            hero_t = 'Πού χορεύει το νησί απόψε'
            lede = (f'{n} πανηγύρια, λιτανείες και γιορτές κρασιού, ούζου, φαγητού και μουσικής σε {len(per_island)} νησιά — με το χωριό και την ημερομηνία, '
                    'όχι «κάπου τον Αύγουστο».')
        else:
            title = f'Greek Island Festivals {SEASON_YEAR}: {n} Panigiria by Village & Date'
            desc = (f'{n} panigiria and festivals on {len(per_island)} Greek islands for {SEASON_YEAR} — village, date and what actually happens. '
                    'By month, by island, by village.')
            h1 = f'Greek island festivals &amp; panigiria, {SEASON_YEAR}'
            hero_t = 'Where the island dances tonight'
            lede = (f'{n} saint\'s-day panigiria, processions, and wine, ouzo, food and music festivals across {len(per_island)} islands — '
                    'with the village and the date, not "sometime in August".')
        p = '/el' if is_el else ''
        # highlights per month: verified first, then high confidence, cap 8
        sections = []
        for m in range(1, 13):
            mf = [f for f in flat if f['months'][0] == m]
            if not mf:
                continue
            ranked = sorted(mf, key=lambda f: (not f.get('verified'), f.get('confidence') != 'high', f['sort']))
            pick = sorted(ranked[:8], key=lambda f: f['sort'])
            lab = MONTHS_EL_NOM[m - 1] if is_el else MONTHS_EN[m - 1]
            more = (f'<a class="fv-more" href="{p}/festivals/{MONTH_SLUG[m]}/">'
                    + L(lang, f'All {len(mf)} in {lab} →', f'Όλες οι {len(mf)} {MONTH_ACC_EL[m]} →') + '</a>') if len(mf) > len(pick) else ''
            sections.append(f'<section class="fv-section" id="m{m}" data-auto><h2>{lab} <small>{len(mf)}</small>{more}</h2>'
                            f'<div class="fv-grid">{"".join(card(f, names, lang) for f in pick)}</div></section>')
        # island directory
        dir_items = []
        for k in sorted(per_island, key=lambda k: abc(names[k][1 if is_el else 0])):
            cnt = len(per_island[k])
            nm = esc(names[k][1 if is_el else 0])
            dir_items.append(f'<a href="{p}/festivals/{k}/">{nm}<span>{cnt}</span></a>')
        directory = (f'<section class="fv-section" id="islands"><h2>{L(lang, "By island", "Ανά νησί")} <small>{len(per_island)}</small></h2>'
                     f'{island_groups(lang, per_island, names)}</section>')
        ikaria = (carnival_cta(lang) + f'<a class="fv-cta" href="{p}/festivals/ikaria-panigiria/">{L(lang, "The panigiria of Ikaria — the long read →", "Τα πανηγύρια της Ικαρίας — το μεγάλο άρθρο →")}</a>'
                  f'<a class="fv-cta" href="{p}/festivals/august/">{L(lang, "August: " + str(counts.get(8, 0)) + " feasts →", "Αύγουστος: " + str(counts.get(8, 0)) + " πανηγύρια →")}</a>')
        stats = (f'<div class="fv-stats"><span><b>{n}</b> {L(lang, "festivals", "γιορτές")}</span><span><b>{len(per_island)}</b> {L(lang, "islands", "νησιά")}</span>'
                 f'<span><b>{exact}</b> {L(lang, "with exact dates", "με ακριβή ημερομηνία")}</span><span><b>{sum(1 for f in flat if (f.get("type") or "") == "panigiri")}</b> {L(lang, "village panigiria", "πανηγύρια χωριών")}</span></div>')
        picker = island_picker(lang, per_island, names)
        hero = (f'<section class="fv-hero">{lights_svg()}{bunting_svg()}<p class="fv-hero-t">{hero_t}</p><h1>{h1}</h1>'
                f'<p class="fv-lede">{lede}</p>{stats}{picker}</section>')
        body = (f'<main class="fv-page">{hero}'
                + f'<section class="fv-section" id="bymonth"><h2>{L(lang, "The year in festivals", "Η χρονιά σε γιορτές")}</h2>'
                + year_bars(lang, counts) + ikaria + '</section>'
                + directory
                + what_panel(lang)
                + soon_block(lang)
                + controls(lang, flat, names, with_island=False)
                + f'<div id="fv-all" data-src="/festivals-search.json" data-el="{1 if is_el else 0}" data-more="{L(lang, "more — add a word to narrow it down", "ακόμα — πρόσθεσε μια λέξη για να τα περιορίσεις")}" hidden></div>'
                + ''.join(sections) + note(lang) + '</main>')
        top = [f for f in flat if f.get('verified') and f['exact']]
        html = (page_head(title, desc, '/festivals/', '/el/festivals/', lang)
                .replace('</head>', CSS + breadcrumb_jsonld(lang, [(L(lang, 'Home', 'Αρχική'), p + '/'), (L(lang, 'Festivals', 'Γιορτές'), p + '/festivals/')])
                         + event_jsonld(top, names, lang, heroes) + '</head>')
                + header_nav(lang, '/festivals/' if is_el else '/el/festivals/')
                + body + FILTER_JS + footer(lang, '/festivals/', '/el/festivals/'))
        write(f'{p}/festivals/', html)
    return pairs


def build_months(flat, names, heroes):
    pairs = []
    counts = {}
    for f in flat:
        counts[f['months'][0]] = counts.get(f['months'][0], 0) + 1
    for m in range(1, 13):
        mf = [f for f in flat if m in f['months']]
        if not mf:
            continue
        slug = MONTH_SLUG[m]
        en_path, el_path = f'/festivals/{slug}/', f'/el/festivals/{slug}/'
        pairs.append((en_path, el_path))
        for lang in _market.langs():
            is_el = lang == 'el'
            p = '/el' if is_el else ''
            lab = MONTHS_EL_NOM[m - 1] if is_el else MONTHS_EN[m - 1]
            n = len(mf)
            n_isl = len({f['island'] for f in mf})
            if is_el:
                title = f'Πανηγύρια {MONTHS_EL_GEN[m - 1]} {SEASON_YEAR}: {n} γιορτές σε {n_isl} νησιά'
                desc = f'Όλα τα πανηγύρια και οι γιορτές στα ελληνικά νησιά {MONTH_ACC_EL[m]} {SEASON_YEAR}: ημερομηνία, χωριό, νησί και τι να περιμένεις. {n} καταχωρήσεις, ανά ημέρα.'
                h1 = f'Πανηγύρια &amp; γιορτές {MONTH_ACC_EL[m]} {SEASON_YEAR}'
                lede = f'{n} γιορτές σε {n_isl} νησιά, ανά ημέρα. Οι κινητές γιορτές είναι υπολογισμένες για το {SEASON_YEAR}.'
            else:
                title = f'Greek Island Festivals in {lab} {SEASON_YEAR}: {n} Dates on {n_isl} Islands'
                desc = f'Every panigiri and festival on the Greek islands in {lab} {SEASON_YEAR} — date, village, island and what to expect. {n} entries, day by day.'
                h1 = f'Greek island festivals in {lab} {SEASON_YEAR}'
                lede = f'{n} festivals on {n_isl} islands, day by day. Movable feasts are computed for {SEASON_YEAR}.'
            # group by day
            parts = []
            cur = None
            for f in sorted(mf, key=lambda f: (f['sort'], f['island'])):
                if f['start'] and f['start'].month == m:
                    key = f['start']
                    daylab = (f'{key.day} {lab}' if not is_el else f'{key.day} {MONTHS_EL_GEN[m - 1]}') + ' · ' + (key.strftime('%A') if not is_el else
                             ['Δευτέρα', 'Τρίτη', 'Τετάρτη', 'Πέμπτη', 'Παρασκευή', 'Σάββατο', 'Κυριακή'][key.weekday()])
                elif f['start']:
                    key = 'spill'
                    daylab = L(lang, f'Continues from {MONTHS_EN[f["start"].month - 1]}', f'Συνεχίζεται από {MONTHS_EL_NOM[f["start"].month - 1]}')
                else:
                    key = 'approx'
                    daylab = L(lang, 'Date announced each year', 'Ημερομηνία ανακοινώνεται κάθε χρόνο')
                if key != cur:
                    if cur is not None:
                        parts.append('</div>')
                    parts.append(f'<h2 class="fv-day">{esc(daylab)}</h2><div class="fv-grid">')
                    cur = key
                parts.append(card(f, names, lang, id_prefix=f['island'] + '-'))   # month pages mix islands: slugs alone can collide
            if cur is not None:
                parts.append('</div>')
            ics = ''
            body = (f'<main class="fv-page"><h1>{h1}</h1><p class="fv-lede">{lede}</p>'
                    + (carnival_cta(lang) if any(is_carnival(f) for f in mf) else '')
                    + month_strip(lang, counts, active=m) + ics + controls(lang, mf, names)
                    + ''.join(parts) + note(lang) + '</main>')
            html = (page_head(title, desc, en_path, el_path, lang)
                    .replace('</head>', CSS + breadcrumb_jsonld(lang, [(L(lang, 'Home', 'Αρχική'), p + '/'), (L(lang, 'Festivals', 'Γιορτές'), p + '/festivals/'), (lab, p + en_path)])
                             + event_jsonld(mf, names, lang, heroes) + '</head>')
                    + header_nav(lang, en_path if is_el else el_path)
                    + body + FILTER_JS + footer(lang, en_path, el_path))
            write(f'{p}{en_path}', html)
    return pairs


def _tbl_village(f, is_el):
    v = f.get('village_el') if is_el and f.get('village_el') else f.get('village', '')
    nm = f.get('name_el') if is_el and f.get('name_el') else f['name']
    if not v or v.lower() in nm.lower():
        return ''
    return f' <span class="fv-village">· {esc(v)}</span>'


def build_islands(flat, names, heroes):
    pairs = []
    per = {}
    HOPS = load_hops()
    for f in flat:
        per.setdefault(f['island'], []).append(f)
    for k, fs in per.items():
        # Every island with at least one festival gets a page, so the hub's
        # island directory always leads somewhere. Under 3 entries is thin:
        # noindex,follow and kept out of the sitemap.
        thin = len(fs) < 3
        en_path, el_path = f'/festivals/{k}/', f'/el/festivals/{k}/'
        if not thin:
            pairs.append((en_path, el_path))
        exact = [f for f in fs if f['exact']]
        months = sorted({f['months'][0] for f in fs})
        villages = sorted({f.get('village') for f in fs if f.get('village')})
        for lang in _market.langs():
            is_el = lang == 'el'
            p = '/el' if is_el else ''
            nm = names[k][1 if is_el else 0]
            n = len(fs)
            span = (MONTHS_EL_NOM[months[0] - 1] if is_el else MONTHS_EN[months[0] - 1]) + ('–' + (MONTHS_EL_NOM[months[-1] - 1] if is_el else MONTHS_EN[months[-1] - 1]) if len(months) > 1 else '')
            big = max(fs, key=lambda f: ((f.get('date') or {}).get('fixed') == '08-15', f.get('verified', False),
                                         f.get('type') == 'panigiri', f.get('confidence') == 'high', len(f.get('desc', ''))))
            if is_el:
                gen = GEN_EL.get(k) or ''
                title = (f'Πανηγύρια {gen} {SEASON_YEAR}: {n} {"γιορτή με ημερομηνία & χωριό" if n == 1 else "γιορτές με ημερομηνίες & χωριά"}' if gen
                         else f'Πανηγύρια & γιορτές — {nm} {SEASON_YEAR}: {"ημερομηνία & χωριό" if n == 1 else f"{n} με ημερομηνίες & χωριά"}')
                desc = (f'Όλα τα πανηγύρια και οι γιορτές {gen_with_article(k, nm) or ("στο νησί " + nm)} για το {SEASON_YEAR}: {n} {"καταχώρηση" if n == 1 else "καταχωρήσεις"} με ημερομηνία, '
                        f'χωριό και τι γίνεται, {span}.')
                h1 = f'Πανηγύρια &amp; γιορτές: {esc(nm)} {SEASON_YEAR}'
                lede = (f'Μία γιορτή, {span}: {esc(big.get("name_el") or big["name"])} ({esc(big["when_el"])}).' + ('' if 'approx' in (big.get('date') or {}) else f' Η ημερομηνία είναι υπολογισμένη για το {SEASON_YEAR}.') if n == 1 else
                        f'{n} πανηγύρια και γιορτές, {span}' + (f', σε {len(villages)} χωριά' if len(villages) > 1 else '') +
                        f'. Το μεγάλο: {esc(big.get("name_el") or big["name"])} ({esc(big["when_el"])}). Οι ημερομηνίες είναι υπολογισμένες για το {SEASON_YEAR}.')
            else:
                title = f'{nm} Festivals {SEASON_YEAR}: {n} {"Panigiri with Date & Village" if n == 1 else "Panigiria with Dates & Villages"}'
                desc = f'Every panigiri and festival on {nm} in {SEASON_YEAR}: {n} {"entry" if n == 1 else "entries"} with date, village and what happens, {span}.'
                h1 = f'{esc(nm)} festivals &amp; panigiria, {SEASON_YEAR}'
                lede = (f'One feast, {span}: {esc(big["name"])} ({esc(big["when_en"])}).' + ('' if 'approx' in (big.get('date') or {}) else f' The date is computed for {SEASON_YEAR}.') if n == 1 else
                        f'{n} feasts and festivals, {span}' + (f', across {len(villages)} villages' if len(villages) > 1 else '') +
                        f'. The big one: {esc(big["name"])} ({esc(big["when_en"])}). Dates are computed for {SEASON_YEAR}.')
            fc = focus(k, lang)
            if fc:
                title, desc, h1 = fc['title'], fc['desc'], fc['h1']
            # calendar table (exact only), then full cards
            rows = ''.join(f'<tr><td>{esc(f["when_el"] if is_el else f["when_en"])}</td><td><a href="#{f["slug"]}">{esc((f.get("name_el") if is_el and f.get("name_el") else f["name"]))}</a>'
                           + _tbl_village(f, is_el) + '</td></tr>'
                           for f in sorted(exact, key=lambda f: f['sort']))
            table = f'<table class="fv-cal">{rows}</table>' if rows else ''
            ctas = (f'<a class="fv-cta" href="{p}/island/{k}/">{L(lang, "Full " + nm + " guide →", "Ο πλήρης οδηγός →")}</a>'
                    f'<a class="fv-cta" href="{p}/trip-cost/?i={k}%3A4&m=aug">{L(lang, "What would the trip cost? →", "Πόσο κοστίζει το ταξίδι; →")}</a>')
            if k == 'ikaria':
                ctas += f'<a class="fv-cta" href="{p}/festivals/ikaria-panigiria/">{L(lang, "How an Ikarian panigiri works →", "Πώς λειτουργεί ένα ικαριώτικο πανηγύρι →")}</a>'
            if any(is_carnival(f) for f in fs):
                ctas += carnival_cta(lang)
            cards = ''.join(card(f, names, lang, show_island=False, heading='h2') for f in sorted(fs, key=lambda f: f['sort']))
            body = (f'<main class="fv-page"><h1>{h1}</h1>{fc["html"] if fc else ""}<p class="fv-lede">{lede}</p>{ctas}{table}'
                    + soon_block(lang) + controls(lang, fs, names, with_island=False)
                    + f'<div class="fv-grid">{cards}</div>' + nearby_block(k, lang, per, names, HOPS) + note(lang)
                    + f'<p style="margin-top:18px"><a class="fv-cta" href="{p}/festivals/">{L(lang, "← All island festivals", "← Όλες οι γιορτές των νησιών")}</a></p></main>')
            html = (page_head(title, desc, en_path, el_path, lang)
                    .replace('</head>', ('<meta name="robots" content="noindex,follow">\n' if thin else '')
                             + CSS + breadcrumb_jsonld(lang, [(L(lang, 'Home', 'Αρχική'), p + '/'), (L(lang, 'Festivals', 'Γιορτές'), p + '/festivals/'), (nm, p + en_path)])
                             + event_jsonld(fs, names, lang, heroes) + '</head>')
                    + header_nav(lang, en_path if is_el else el_path)
                    + body + FILTER_JS + footer(lang, en_path, el_path))
            write(f'{p}{en_path}', html)
    return pairs, {k: len(v) for k, v in per.items()}


# --------------------------------------------------------------------------- ics
def _ics_escape(s):
    return (s or '').replace('\\', '\\\\').replace(';', '\\;').replace(',', '\\,').replace('\n', '\\n')


def vevent(f, names, year_shift=0):
    if not f['start']:
        return ''
    s = f['start']; e = f['end'] + timedelta(days=1)
    if year_shift:
        r = resolve(f['date'], SEASON_YEAR + year_shift, f.get('eve'), f.get('duration_days'))
        if not r['start']:
            return ''
        s, e = r['start'], r['end'] + timedelta(days=1)
    iname = names[f['island']][0]
    loc = ', '.join(x for x in (f.get('village'), iname, 'Greece') if x)
    desc = re.sub(r'<[^>]+>', '', f.get('desc', '')) + f"\n\n{SITE_URL}/festivals/{f['island']}/#{f['slug']}"
    uid = f"{f['island']}-{f['slug']}-{s.year}@aegeanblueprint.com"
    return ('BEGIN:VEVENT\r\n'
            f'UID:{uid}\r\n'
            f'DTSTAMP:{TODAY.strftime("%Y%m%d")}T000000Z\r\n'
            f'DTSTART;VALUE=DATE:{s.strftime("%Y%m%d")}\r\n'
            f'DTEND;VALUE=DATE:{e.strftime("%Y%m%d")}\r\n'
            f'SUMMARY:{_ics_escape(f["name"])}\r\n'
            f'LOCATION:{_ics_escape(loc)}\r\n'
            f'DESCRIPTION:{_ics_escape(desc)}\r\n'
            f'URL:{SITE_URL}/festivals/{f["island"]}/#{f["slug"]}\r\n'
            'END:VEVENT\r\n')


def ics_file(events_text, name):
    return ('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Aegean Blueprint//Festivals//EN\r\nCALSCALE:GREGORIAN\r\n'
            f'X-WR-CALNAME:{_ics_escape(name)}\r\n' + events_text + 'END:VCALENDAR\r\n')


def build_ics(flat, names):
    base = ROOT / 'festivals' / 'ics'
    base.mkdir(parents=True, exist_ok=True)
    n = 0
    per, per_month = {}, {}
    for f in flat:
        if not f['start']:
            continue
        per.setdefault(f['island'], []).append(f)
        per_month.setdefault(f['start'].month, []).append(f)
        d = base / f['island']
        d.mkdir(exist_ok=True)
        (d / f"{f['slug']}.ics").write_text(ics_file(vevent(f, names), f['name']), encoding='utf-8')
        n += 1
    for k, fs in per.items():
        # this season + next, so a subscriber's calendar doesn't go blank on 1 September
        body = ''.join(vevent(f, names) + vevent(f, names, 1) for f in fs)
        (base / f'{k}.ics').write_text(ics_file(body, f'{names[k][0]} festivals — Aegean Blueprint'), encoding='utf-8')
    for m, fs in per_month.items():
        body = ''.join(vevent(f, names) for f in fs)
        (base / f'month-{MONTH_SLUG[m]}.ics').write_text(ics_file(body, f'Greek island festivals — {MONTHS_EN[m - 1]} {SEASON_YEAR}'), encoding='utf-8')
    return n


# --------------------------------------------------------------------------- sitemap
def patch_sitemap(pairs):
    sm_path = ROOT / 'sitemap.xml'
    sm = sm_path.read_text(encoding='utf-8')
    START, END = '<!-- BEGIN AUTO-GENERATED FESTIVAL PAGES -->', '<!-- END AUTO-GENERATED FESTIVAL PAGES -->'
    today = TODAY.isoformat()
    blocks = []
    for en, el in pairs:
        if en == '/festivals/':
            continue   # prerender already lists the hub
        pr = '0.7' if en.count('/') == 3 else '0.6'
        alts = _market.hreflang(dict(en=SITE_URL + en, el=SITE_URL + el), kind='xhtml', sep='')
        for path in _market.per_lang(dict(en=en, el=el)):
            blocks.append(f'  <url><loc>{SITE_URL}{path}</loc><lastmod>{today}</lastmod><priority>{pr}</priority>'
                          f'{alts}</url>')
    block = START + '\n' + '\n'.join(blocks) + '\n  ' + END
    # Drop any stale copies of these URLs (older builders appended month hubs at the end).
    ours = {SITE_URL + path for en, el in pairs for path in _market.per_lang(dict(en=en, el=el)) if en != '/festivals/'}
    def _keep(m):
        loc = re.search(r'<loc>(.*?)</loc>', m.group(0))
        return '' if (loc and loc.group(1) in ours) else m.group(0)
    if START in sm:
        head, rest = sm.split(START, 1)
        tail = rest.split(END, 1)[1]
        sm = re.sub(r'\s*<url>.*?</url>', _keep, head, flags=re.DOTALL) + START + rest.split(START, 1)[-1][:0] + END + re.sub(r'\s*<url>.*?</url>', _keep, tail, flags=re.DOTALL)
    else:
        sm = re.sub(r'\s*<url>.*?</url>', _keep, sm, flags=re.DOTALL)
    if START in sm:
        sm = re.sub(re.escape(START) + r'.*?' + re.escape(END), block, sm, count=1, flags=re.DOTALL)
    else:
        sm = sm.replace('</urlset>', '  ' + block + '\n</urlset>')
    sm_path.write_text(sm, encoding='utf-8')
    return len(blocks)


def main():
    flat, names, heroes = load()
    pairs = build_hub(flat, names, heroes)
    pairs += build_months(flat, names, heroes)
    pairs += build_carnival(flat, names, heroes)
    ip, counts = build_islands(flat, names, heroes)
    pairs += ip
    n_ics = 0   # .ics export dropped (Sep 2026): nobody used it and it added 3 MB to every deploy
    # every festival in both languages, for the search box on the hub (it only shows ~80 cards)
    rows = [[f['island'], f['slug'], f.get('type') or 'other', names[f['island']][0], names[f['island']][1],
             f['name'], f.get('name_el') or f['name'], f.get('village') or '', f.get('village_el') or f.get('village') or '',
             f['when_en'], f['when_el']] for f in flat]
    (ROOT / 'festivals-search.json').write_text(json.dumps(rows, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    (ROOT / 'festivals-index.json').write_text(json.dumps(counts, separators=(',', ':')), encoding='utf-8')
    n_sm = patch_sitemap(pairs)
    print(f'✓ Festivals: {len(flat)} festivals, season {SEASON_YEAR}; {len(pairs)} page pairs, {len(ip)} island pages, {n_ics} .ics, {n_sm} sitemap entries')


if __name__ == '__main__':
    sys.exit(main())
