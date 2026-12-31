#!/usr/bin/env python3
"""Build the /trip-cost/ and /el/trip-cost/ pages — the trip cost calculator.

Data sources:
  - costs.json            room/meal/car/boat values per island + pricing rules (_meta)
  - markets/<market>/destinations.json: lat/lng, island_group, car_need, has_airport
  - islands/*.json        name_el + hero_photo (thumbnails)

Ferry fares are estimated from real inter-island distances (haversine),
calibrated against known economy fares (Piraeus-Paros EUR36-60, Paros-Naxos
EUR9-15, Piraeus-Santorini EUR40-75). Cross-group legs are priced via the
mainland. This gives honest bands, not quotes.

Run AFTER tools/build_costs.py (needs a fresh costs.json).
"""
import json
import re
import sys
from datetime import date as _date
from pathlib import Path

import market as _market  # noqa: E402  (tools/ is on sys.path)
import shell  # noqa: E402

# Footer copyright. Was the literal "2026" — which would have disagreed with
# the auto-rolling year in every page title from 1 January onward.
_COPY_YEAR = _date.today().year

ROOT = Path(__file__).resolve().parent.parent

# Asset versions are read from index.html at build time. They used to be
# hard-coded here with a "keep in sync with index.html" comment, and drifted six
# versions behind — which shipped stale CSS to every page this script writes.
def _asset_versions():
    try:
        idx = (ROOT / 'index.html').read_text(encoding='utf-8')
        st = re.search(r'style\.css\?v=(\d+)', idx)
        sc = re.search(r'script\.js\?v=(\d+)', idx)
        return (int(st.group(1)) if st else 1), (int(sc.group(1)) if sc else 1)
    except Exception:
        return 1, 1


STYLE_V, SCRIPT_V = _asset_versions()

SITE_URL = _market.config()['brand']['site_url']

# Shared with the ferry planner: real routes and their fares, mainland port names, and which
# destinations are regions of one landmass (joined by road, never by ferry).
FERRY_EDGES = [[e['a'], e['b'], e['plo'], e['phi']] for e in _market.ferries().get('graph', [])]
PORT_NAMES = {k: [v['name'], v.get('name_el') or v['name']] for k, v in _market.ferries().get('mainland_ports', {}).items()}
LANDMASS = {k: lm for lm, keys in _market.config().get('landmasses', {}).items() for k in keys}


# ---------------------------------------------------------------- data


def parse_islands_data():
    """Destination fields from markets/<market>/destinations.json."""
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import market
    out = {}
    for key, d in market.destinations().items():
        def f(name, cast=float):
            v = d.get(name)
            return cast(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None
        out[key] = {
            'name': d.get('name') or key.title(),
            'lat': f('lat'), 'lng': f('lng'),
            'car_need': f('car_need') or 0,
            'air': d.get('has_airport') is True,
            'group': d.get('island_group', ''),
            'beach': f('beach') or 0, 'hist': f('hist') or 0, 'night': f('night') or 0,
            'access': f('access') or 0, 'total': f('total') or 0,
            'days': f('days', int) or 3,
        }
    return out


def thumb(url):
    """Hero URL -> small card thumbnail (replaces any existing Cloudinary transform)."""
    if not url:
        return ''
    if '/image/upload/' in url:
        return re.sub(r'/image/upload/(?:[a-zA-Z]+_[^/]+/)?',
                      '/image/upload/w_300,h_240,c_fill,g_auto,e_improve:outdoor,e_vibrance:20,e_sharpen:60,q_auto,f_auto/', url, count=1)
    return url  # non-Cloudinary (e.g. Wikimedia) — use as-is


def build_dataset():
    costs = json.loads((ROOT / 'costs.json').read_text(encoding='utf-8'))
    meta, cost_islands = costs['_meta'], costs['islands']
    heroes = json.loads((ROOT / 'hero-photos.json').read_text(encoding='utf-8'))
    geo = parse_islands_data()
    data = {}
    for key, c in cost_islands.items():
        g = geo.get(key)
        if not g:
            print(f'  ! {key}: in costs.json but not in ISLANDS_DATA — skipped')
            continue
        ij = json.loads((ROOT / 'islands' / f'{key}.json').read_text(encoding='utf-8'))
        boat = c.get('boat')
        if boat:
            # try to find a Greek title for the boat day among the itinerary days
            name_el = None
            for d in (ij.get('itinerary', {}) or {}).get('days', []):
                if d.get('title') == boat['name'] and d.get('title_el'):
                    name_el = d['title_el']
            boat = {'n': boat['name'], 'nel': name_el or boat['name'], 'pp': boat['pp']}
        data[key] = {
            'n': g['name'],
            'nel': ij.get('name_el') or g['name'],
            'acc': ij.get('name_accusative_el') or ij.get('name_el') or g['name'],   # πλοίο προς Πάρο
            'al': _market.home().get('search', {}).get(key, ''),
            'img': thumb(ij.get('hero_photo') or (heroes.get(key) or {}).get('url') or ''),
            'lat': g['lat'], 'lng': g['lng'],
            'g': g['group'], 'cn': g['car_need'], 'air': g['air'],
            'days': int(g.get('days') or 3),
            'room': c['room'], 'meal': c['meal_pp_mid'], 'car': c['car_day'],
            'boat': boat,
            'b': g['beach'], 'tot': g['total'],
        }
    return meta, data


# ---------------------------------------------------------------- strings

STR = {
    'en': {
        'lang': 'en', 'base': '/', 'other': '/el/trip-cost/', 'lang_label': 'EL',
        'title': 'Greek Island Trip Cost: Ferries, Rooms, Car, Food',
        'desc': 'Build your island route and get an honest cost estimate: ferry fares, room prices by month, car hire, food — for all 88 Greek islands. No fake precision.',
        'h1': 'What will your island trip cost?',
        'sub': 'An honest estimate for your route — real ferry distances, typical room and taverna prices, no fake precision. Adjust anything below and it updates.',
        'your_trip': '🗺 Your trip', 'your_trip_s': 'tap ✕ to remove an island',
        'settings': '⚙️ Trip settings', 'lbl_month': 'Month', 'lbl_trav': 'Travellers', 'lbl_style': 'Style',
        'exact_link': '📅 Exact dates instead ▾', 'exact_close': '📅 Month only ▴',
        'lbl_gt': 'Getting there',
        'gt_ferry': '⛴ Ferry', 'gt_ferry_s': 'passenger fares from the mainland ports',
        'gt_fly': '✈ Fly where possible', 'gt_fly_s': 'airport islands get the flight fare, the rest stay on the ferry · no car option',
        'gt_fly_off': 'no airport on your first or last island — ferry only',
        'own_car': '🚗 Bringing my own car', 'own_car_s': '— vehicle fare on every ferry leg, no hire car',
        'skip_tr': 'Transport already booked — leave ferries and flights out of the total',
        'not_counted': 'not counted',
        'lbl_around': 'Get around', 'veh_walk': '🚶 Walk', 'veh_scoot': '🛵 Scooter', 'veh_hire': '🚗 Hire car', 'veh_ownc': '🚙 Own car', 'veh_ownc_t': 'Bring my own car on the ferry — applies to the whole trip',
        'when_who': 'When & who', 'travellers': 'Travellers',
        's1': 'When do you leave?', 's1_s': 'exact start date — prices and ferry legs follow it',
        's2': 'How many of you?', 's3': 'What kind of trip?',
        's4': 'Where do you start?', 's4_s': 'pick your first island',
        's5': 'Add another island', 's5_s': 'ones that fit this route',
        's6': 'Extras', 's6_s': 'own car on the ferries, non-EU add-ons',
        'unsure': 'Not sure yet — pick a month',
        'arrive_q': 'How will you get there?',
        'near_none': 'Remove a stop to reach a different region.',
        'add_more': '⛴ Add another island', 'add_more_s': 'ferry legs and totals appear automatically',
        'which_island': 'Island', 'change_island': 'change',
        'row_nights': 'Nights', 'row_when': 'When',
        'advanced': 'More options', 'adv_s': 'arrival, vehicle, exact dates',
        'veh_default': 'Vehicle (applies to every island)',
        'fly_off': 'No airport on your first or last island — ferry only.',
        'one_hint': 'Pricing one island. Switch to island hopping to add ferry legs between stops.',
        'noneu': '🌍 Travelling from outside the EU', 'noneu_small': '(adds eSIM & insurance)',
        'step_when': '1 · When & who', 'step_how': '2 · Getting there & around', 'step_comfort': '3 · Comfort',
        'arrive_by': 'Arrive & leave by',
        'arr_ferry': '🛳 Ferry', 'arr_ferry_s': 'from the mainland ports',
        'arr_fly': '✈ Plane', 'arr_fly_s': 'where there’s an airport',
        'around': 'Getting around the islands',
        'veh_own': '🚙 My own car', 'veh_own_s': 'ferried from the mainland',
        'veh_rentcar': '🚗 Rent a car', 'veh_rentmoto': '🛵 Rent a scooter', 'veh_none2': '🚶 No vehicle',
        'li_carferry': 'Car on ferries', 'carferry_s': 'vehicle fee ×',
        'comfort': 'Comfort',
        'tier_budget': 'Budget', 'tier_budget_s': 'rooms & gyros',
        'tier_mid': 'Mid-range', 'tier_mid_s': 'nice room, taverna dinners',
        'tier_comfort': 'Comfort', 'tier_comfort_s': 'boutique, no counting',
        'months': {'apr': 'April', 'may': 'May', 'jun': 'June', 'jul': 'July', 'aug': 'August', 'sep': 'September', 'oct': 'October'},
        'add_island': 'Add an island:', 'add_ph': 'Choose an island…',
        'add_far': 'Islands far from this route are hidden — remove a stop to change region.',
        'empty_trip': 'Your route is empty — add an island below to start.',
        'departure': 'departure', 'back_to': 'back to', 'ferry_to': 'ferry to',
        'via_mainland': 'via mainland — no direct ferry likely', 'fly_hint': '✈ flying is often cheaper',
        'ionian_gate': 'nearest mainland port (drive or KTEL bus from Athens)', 'far_port': 'drive or KTEL bus from Athens',
        'nights': 'nights', 'night': 'night', 'car': '🚗 car', 'boat_day': '⛵ boat day',
        'rooms_per_night': 'rooms', 'per_night': '/night',
        'carless_note': 'No car on {n} (car-reliant) — we price a central room so you can walk to things (+{p}%).',
        'estimate': 'Your trip estimate',
        'li_ferries': 'Ferries', 'li_legs': 'legs', 'li_pax': 'pax', 'book_ferry': 'Book on Ferryhopper →',
        'from_port': 'from', 'ionian_gate_s': 'local mainland port',
        'li_rooms': 'Rooms', 'central': '(central)', 'rooms_word': 'rooms (two per room)', 'by_road': 'by road', 'road_to': 'By road to', 'road_note': 'same island — drive or KTEL bus', 'li_bus': 'Buses', 'via': 'via', 'est_fare': 'estimate', 'no_car_note': 'Visitors\' cars are not allowed on {isl} — park at the mainland port; no vehicle fare or fuel counted here.',
        'li_car': 'Car', 'days': 'days', 'book_car': 'Compare on Discover Cars →',
        'li_vehicle': 'Vehicle hire', 'li_flights': 'Domestic flights', 'total_fly': 'Total (excl. int’l flights)',
        'veh_none': 'On foot / bus', 'veh_moto': 'Scooter / ATV', 'veh_car': 'Car',
        'li_fuel': 'Fuel', 'li_boat': 'Boat days', 'boat_rec': 'our recommended trips',
        'li_food': 'Food & drink', 'food_s': 'pp/day', 'li_esim': 'eSIM — Greece data', 'esim_s': '10GB plan', 'book_esim': 'Get eSIM →',
        'li_insurance': 'Travel insurance', 'ins_days': 'days',
        'total': 'Total (excl. flights)', 'pp': 'per person',
        'cta_ferry': '🚢 Book ferries', 'cta_car': '🚗 Get the car',
        'aff_note': 'Affiliate links — they support this guide and cost you nothing.',
        'assume': '<b>How we estimate:</b> economy ferry fares from real route distances · room prices for a decent double in {month} · breakfast, a light lunch, coffee and a taverna dinner with wine per day · car only where you toggled it. Museums, sunbeds and cocktails are yours.',
        'honest': 'Every figure is a typical price, not a quote — expect real prices roughly ±20% either side, set by ferry companies and hotels, not us. Book early for July–August; ferries sell out.',
        'guide': 'guide →',
        'remove': 'Remove',
        'exact_dates': '📅 Exact dates', 'dates_opt': 'optional — sharpens prices per month and fills in booking links',
        'book_room': 'book rooms →',
        'swaps_title': '💡 Smart swaps', 'swaps_sub': 'Same region, better value — based on this site\u2019s scores and your current settings.',
        'swap_save': 'save', 'swap_more': 'spend', 'swap_apply': 'Swap', 'swap_instead': 'instead of',
        'swap_overall': 'overall', 'swap_beach': 'beaches',
        'footer_privacy': 'Privacy', 'footer_mission': 'About', 'footer_lang': 'Ελληνικά',
        'nav': [('/#compare', 'Compare'), ('/#match', 'Match Me'), ('/trip-cost/', 'Trip cost', True),
                ('/#hopping', 'Ferries & Hopping'), ('/festivals/', 'Festivals'),
                ('/#data', 'Islands Data'), ('/#mission', 'About'), ('/#shortlist', '⭐ My Shortlist')],
    },
    'el': {
        'lang': 'el', 'base': '/el/', 'other': '/trip-cost/', 'lang_label': 'EN',
        'title': 'Κόστος Ταξιδιού στα Νησιά: Πλοία, Δωμάτια, Αυτοκίνητο',
        'desc': 'Φτιάξε τη διαδρομή σου και δες μια ειλικρινή εκτίμηση κόστους: εισιτήρια πλοίων, δωμάτια ανά μήνα, ενοικίαση αυτοκινήτου, φαγητό — και για τα 88 νησιά.',
        'h1': 'Πόσο θα κοστίσει το ταξίδι σου στα νησιά;',
        'sub': 'Μια ειλικρινής εκτίμηση για τη διαδρομή σου — πραγματικές αποστάσεις πλοίων, τυπικές τιμές δωματίων και ταβέρνας, χωρίς ψεύτικη ακρίβεια. Άλλαξε ό,τι θέλεις παρακάτω και ενημερώνεται.',
        'your_trip': '🗺 Το ταξίδι σου', 'your_trip_s': 'πάτα ✕ για να αφαιρέσεις νησί',
        'settings': '⚙️ Ρυθμίσεις ταξιδιού', 'lbl_month': 'Μήνας', 'lbl_trav': 'Ταξιδιώτες', 'lbl_style': 'Στυλ',
        'exact_link': '📅 Ακριβείς ημερομηνίες ▾', 'exact_close': '📅 Μόνο μήνας ▴',
        'lbl_gt': 'Πώς πας',
        'gt_ferry': '⛴ Πλοίο', 'gt_ferry_s': 'εισιτήρια επιβατών από τα λιμάνια της στεριάς',
        'gt_fly': '✈ Αεροπορικώς όπου γίνεται', 'gt_fly_s': 'τα νησιά με αεροδρόμιο χρεώνονται πτήση, τα υπόλοιπα πλοίο · χωρίς επιλογή αυτοκινήτου',
        'gt_fly_off': 'χωρίς αεροδρόμιο στο πρώτο ή στο τελευταίο νησί — μόνο πλοίο',
        'own_car': '🚗 Φέρνω το αυτοκίνητό μου', 'own_car_s': '— ναύλος οχήματος σε κάθε σκέλος, χωρίς ενοικίαση',
        'skip_tr': 'Έχω ήδη εισιτήρια — άφησε πλοία και πτήσεις εκτός συνόλου',
        'not_counted': 'δεν μετράει',
        'lbl_around': 'Μετακίνηση', 'veh_walk': '🚶 Πεζός', 'veh_scoot': '🛵 Σκούτερ', 'veh_hire': '🚗 Ενοικίαση', 'veh_ownc': '🚙 Δικό μου', 'veh_ownc_t': 'Φέρνω το αυτοκίνητό μου με το πλοίο — ισχύει για όλο το ταξίδι',
        'when_who': 'Πότε & ποιοι', 'travellers': 'Ταξιδιώτες',
        's1': 'Πότε φεύγεις;', 's1_s': 'ακριβής ημερομηνία — οι τιμές και τα δρομολόγια την ακολουθούν',
        's2': 'Πόσοι είστε;', 's3': 'Τι είδους ταξίδι;',
        's4': 'Από πού ξεκινάς;', 's4_s': 'διάλεξε το πρώτο σου νησί',
        's5': 'Πρόσθεσε κι άλλο νησί', 's5_s': 'αυτά που ταιριάζουν στη διαδρομή',
        's6': 'Έξτρα', 's6_s': 'δικό σου αυτοκίνητο στα πλοία, επιλογές εκτός ΕΕ',
        'unsure': 'Δεν ξέρω ακόμα — διάλεξε μήνα',
        'arrive_q': 'Πώς θα πας;',
        'near_none': 'Αφαίρεσε στάση για να πας σε άλλη περιοχή.',
        'add_more': '⛴ Πρόσθεσε κι άλλο νησί', 'add_more_s': 'τα ακτοπλοϊκά και τα σύνολα εμφανίζονται αυτόματα',
        'which_island': 'Νησί', 'change_island': 'αλλαγή',
        'row_nights': 'Νύχτες', 'row_when': 'Πότε',
        'advanced': 'Περισσότερες επιλογές', 'adv_s': 'άφιξη, όχημα, ακριβείς ημερομηνίες',
        'veh_default': 'Όχημα (ισχύει για κάθε νησί)',
        'fly_off': 'Δεν υπάρχει αεροδρόμιο στο πρώτο ή στο τελευταίο νησί — μόνο πλοίο.',
        'one_hint': 'Υπολογισμός για ένα νησί. Άλλαξε σε νησοπορία για να προσθέσεις ακτοπλοϊκά μεταξύ στάσεων.',
        'noneu': '🌍 Ταξιδεύεις από χώρα εκτός ΕΕ', 'noneu_small': '(προσθέτει eSIM & ασφάλεια)',
        'step_when': '1 · Πότε & ποιοι', 'step_how': '2 · Μετάβαση & μετακίνηση', 'step_comfort': '3 · Άνεση',
        'arrive_by': 'Άφιξη & αναχώρηση με',
        'arr_ferry': '🛳 Πλοίο', 'arr_ferry_s': 'από τα λιμάνια της στεριάς',
        'arr_fly': '✈ Αεροπλάνο', 'arr_fly_s': 'όπου υπάρχει αεροδρόμιο',
        'around': 'Μετακίνηση στα νησιά',
        'veh_own': '🚙 Το αυτοκίνητό μου', 'veh_own_s': 'με το πλοίο από τη στεριά',
        'veh_rentcar': '🚗 Ενοικίαση αυτοκινήτου', 'veh_rentmoto': '🛵 Ενοικίαση μηχανακιού', 'veh_none2': '🚶 Χωρίς όχημα',
        'li_carferry': 'Αυτοκίνητο στα πλοία', 'carferry_s': 'ναύλος οχήματος ×',
        'comfort': 'Άνεση',
        'tier_budget': 'Οικονομικά', 'tier_budget_s': 'δωμάτια & γύρος',
        'tier_mid': 'Μεσαία', 'tier_mid_s': 'καλό δωμάτιο, ταβέρνες',
        'tier_comfort': 'Άνετα', 'tier_comfort_s': 'boutique, χωρίς μέτρημα',
        'months': {'apr': 'Απρίλιος', 'may': 'Μάιος', 'jun': 'Ιούνιος', 'jul': 'Ιούλιος', 'aug': 'Αύγουστος', 'sep': 'Σεπτέμβριος', 'oct': 'Οκτώβριος'},
        'add_island': 'Πρόσθεσε νησί:', 'add_ph': 'Διάλεξε νησί…',
        'add_far': 'Νησιά μακριά από τη διαδρομή σου κρύβονται — αφαίρεσε στάση για να αλλάξεις περιοχή.',
        'empty_trip': 'Η διαδρομή σου είναι άδεια — πρόσθεσε ένα νησί για να ξεκινήσεις.',
        'departure': 'αναχώρηση', 'back_to': 'επιστροφή:', 'ferry_to': 'πλοίο προς',
        'via_mainland': 'μέσω στεριάς — μάλλον χωρίς απευθείας πλοίο', 'fly_hint': '✈ συχνά συμφέρει αεροπορικώς',
        'ionian_gate': 'κοντινότερο λιμάνι στεριάς (οδικώς / ΚΤΕΛ από Αθήνα)', 'far_port': 'οδικώς ή ΚΤΕΛ από Αθήνα',
        'nights': 'νύχτες', 'night': 'νύχτα', 'car': '🚗 αυτοκίνητο', 'boat_day': '⛵ ημέρα σκάφους',
        'rooms_per_night': 'δωμάτια', 'per_night': '/νύχτα',
        'carless_note': 'Χωρίς αυτοκίνητο στη {n} (το χρειάζεται) — υπολογίζουμε κεντρικό δωμάτιο για να πηγαίνεις παντού με τα πόδια (+{p}%).',
        'estimate': 'Η εκτίμηση του ταξιδιού σου',
        'li_ferries': 'Πλοία', 'li_legs': 'διαδρομές', 'li_pax': 'άτομα', 'book_ferry': 'Κράτηση στο Ferryhopper →',
        'from_port': 'από', 'ionian_gate_s': 'τοπικό λιμάνι στεριάς',
        'li_rooms': 'Δωμάτια', 'central': '(κεντρικό)', 'rooms_word': 'δωμάτια (δύο ανά δωμάτιο)', 'by_road': 'οδικώς', 'road_to': 'Οδικώς προς', 'road_note': 'ίδιο νησί — με αυτοκίνητο ή ΚΤΕΛ', 'li_bus': 'Λεωφορεία', 'via': 'μέσω', 'est_fare': 'εκτίμηση', 'no_car_note': '{isl}: δεν επιτρέπονται αυτοκίνητα επισκεπτών — παρκάρεις στο λιμάνι της στεριάς· δεν υπολογίζεται ναύλος οχήματος ή καύσιμα εδώ.',
        'li_car': 'Αυτοκίνητο', 'days': 'μέρες', 'book_car': 'Σύγκριση στο Discover Cars →',
        'li_vehicle': 'Ενοικίαση οχήματος', 'li_flights': 'Πτήσεις εσωτερικού', 'total_fly': 'Σύνολο (χωρίς διεθνείς πτήσεις)',
        'veh_none': 'Πεζή / λεωφορείο', 'veh_moto': 'Μηχανάκι / ATV', 'veh_car': 'Αυτοκίνητο',
        'li_fuel': 'Καύσιμα', 'li_boat': 'Ημέρες σκάφους', 'boat_rec': 'οι προτεινόμενες εκδρομές μας',
        'li_food': 'Φαγητό & ποτό', 'food_s': 'ανά άτομο/μέρα', 'li_esim': 'eSIM — δεδομένα Ελλάδα', 'esim_s': 'πακέτο 10GB', 'book_esim': 'Πάρε eSIM →',
        'li_insurance': 'Ταξιδιωτική ασφάλεια', 'ins_days': 'μέρες',
        'total': 'Σύνολο (χωρίς αεροπορικά)', 'pp': 'ανά άτομο',
        'cta_ferry': '🚢 Κράτηση πλοίων', 'cta_car': '🚗 Κλείσε αυτοκίνητο',
        'aff_note': 'Affiliate σύνδεσμοι — στηρίζουν αυτόν τον οδηγό χωρίς κόστος για εσένα.',
        'assume': '<b>Πώς υπολογίζουμε:</b> οικονομικά ναύλα από πραγματικές αποστάσεις · τιμές για ένα καλό δίκλινο τον {month} · πρωινό, ελαφρύ μεσημεριανό, καφές και βραδινό σε ταβέρνα με κρασί τη μέρα · αυτοκίνητο μόνο όπου το ενεργοποίησες. Μουσεία, ξαπλώστρες και κοκτέιλ δικά σου.',
        'honest': 'Κάθε ποσό είναι τυπική τιμή, όχι προσφορά — οι πραγματικές τιμές κινούνται περίπου ±20%, και τις ορίζουν ακτοπλοϊκές και ξενοδοχεία, όχι εμείς. Για Ιούλιο–Αύγουστο κλείσε νωρίς· τα πλοία εξαντλούνται.',
        'guide': 'οδηγός →',
        'remove': 'Αφαίρεση',
        'exact_dates': '📅 Ακριβείς ημερομηνίες', 'dates_opt': 'προαιρετικό — ακριβέστερες τιμές ανά μήνα και έτοιμοι σύνδεσμοι κράτησης',
        'book_room': 'κράτηση δωματίων →',
        'swaps_title': '💡 Έξυπνες εναλλαγές', 'swaps_sub': 'Ίδια περιοχή, καλύτερη σχέση — βάσει των βαθμολογιών του site και των επιλογών σου.',
        'swap_save': 'κερδίζεις', 'swap_more': 'επιπλέον', 'swap_apply': 'Αλλαγή', 'swap_instead': 'αντί για',
        'swap_overall': 'συνολικά', 'swap_beach': 'παραλίες',
        'footer_privacy': 'Απόρρητο', 'footer_mission': 'Σχετικά', 'footer_lang': 'English',
        'nav': [('/el/#compare', 'Σύγκριση'), ('/el/#match', 'Βρες το Νησί σου'), ('/el/trip-cost/', 'Κόστος', True),
                ('/el/#hopping', 'Πλοία & Νησοπορία'), ('/el/festivals/', 'Γιορτές'),
                ('/el/#data', 'Στοιχεία Νησιών'), ('/el/#mission', 'Σχετικά'), ('/el/#shortlist', '⭐ Η Λίστα μου')],
    },
}



# ---------------------------------------------------------------- page

NEW_STR = {
    'en': {'more_opts': 'More options', 'gt_booked': 'Already booked', 'gt_ferry_c': '⛴ Ferry', 'gt_fly_c': '✈ Fly',
           'own_sw': '🚙 I\'m bringing my own car on the ferries', 'start_h': 'Where are you going?',
           'start_p': 'Add your first island, or start from a ready-made trip and change it.',
           'rooms_l': '🛏 Rooms on Booking.com', 'see_prices': 'see prices →', 'guide_l': '📖 {isl} guide', 'open_l': 'open →',
           'cyc_t': 'Tap to change: on foot, scooter or car', 'row_t': 'Tap for boat day, rooms and the guide',
           'trip_k': 'Your trip', 'boat_avail': 'boat day', 'x_h': 'Add to the estimate', 'plan_sep': '{isl}: a separate trip, no ferry links it to this route.', 'plan_other': 'Cost that trip instead →', 'save_isl': '⭐ Save these islands', 'saved_isl': '✓ Saved to your shortlist', 'sec_trip': 'Your trip', 'sec_trip_s': 'everything here changes the budget', 'sec_isl': 'Islands', 'sec_isl_s': 'tap an island for boat day, rooms and the guide', 'sec_bud': 'Your budget', 'lbl_rooms': 'Rooms', 'lbl_extras': 'Extras', 'x_esim_c': '📶 eSIM', 'x_ins_c': '🛡 Travel insurance', 'incl_fuel': 'incl. fuel', 'p1w': 'person', 'pNw': 'people', 'r1w': 'room', 'rNw': 'rooms', 'triple': 'triple', 'quad': 'quad', 'auto_r': 'two per room', 'eu_roam': 'EU phones work in Greece at no extra charge (EU roaming)', 'lbl_when': 'When', 'w_month': 'Month', 'w_date': 'Start date', 'd_hint': '→ {n} nights, back {d}', 'pax_hint': 'two people share a room', 'gt_car_c': '🚗 Ferry + my car', 'gt_bus': '🚌 Bus', 'gt_mycar': '🚗 My car', 'fast_note': 'fast boats where they run: ~{x}', 'x_esim': '📶 eSIM for Greece', 'x_esim_s': '€18 pp · only for non-EU phones', 'x_ins': '🛡 Travel insurance', 'x_ins_s': 'about €3 pp a day', 'leg_travel': 'Ferries & transport',
           'p1': 'Cyclades classic', 'p2': 'Small Cyclades', 'p3': 'Easy Saronic', 'p4': 'Dodecanese',
           'mshort': {'apr': 'Apr', 'may': 'May', 'jun': 'Jun', 'jul': 'Jul', 'aug': 'Aug', 'sep': 'Sep', 'oct': 'Oct'}},
    'el': {'more_opts': 'Περισσότερα', 'gt_booked': 'Έχω εισιτήρια', 'gt_ferry_c': '⛴ Πλοίο', 'gt_fly_c': '✈ Αεροπλάνο',
           'own_sw': '🚙 Φέρνω το αυτοκίνητό μου με το πλοίο', 'start_h': 'Πού πας;',
           'start_p': 'Πρόσθεσε το πρώτο νησί, ή ξεκίνα από ένα έτοιμο ταξίδι και άλλαξέ το.',
           'rooms_l': '🛏 Δωμάτια στο Booking.com', 'see_prices': 'δες τιμές →', 'guide_l': '📖 Οδηγός: {isl}', 'open_l': 'άνοιγμα →',
           'cyc_t': 'Πάτα για αλλαγή: πεζός, σκούτερ ή αυτοκίνητο', 'row_t': 'Πάτα για ημέρα σκάφους, δωμάτια και οδηγό',
           'trip_k': 'Το ταξίδι σου', 'boat_avail': 'ημέρα σκάφους', 'x_h': 'Πρόσθεσε στην εκτίμηση', 'plan_sep': '{isl}: ξεχωριστό ταξίδι, δεν συνδέεται ακτοπλοϊκά με αυτή τη διαδρομή.', 'plan_other': 'Υπολόγισε εκείνο το ταξίδι →', 'save_isl': '⭐ Αποθήκευσε αυτά τα νησιά', 'saved_isl': '✓ Αποθηκεύτηκαν στη λίστα σου', 'sec_trip': 'Το ταξίδι σου', 'sec_trip_s': 'ό,τι αλλάζεις εδώ αλλάζει τον προϋπολογισμό', 'sec_isl': 'Νησιά', 'sec_isl_s': 'πάτα ένα νησί για ημέρα σκάφους, δωμάτια και οδηγό', 'sec_bud': 'Ο προϋπολογισμός σου', 'lbl_rooms': 'Δωμάτια', 'lbl_extras': 'Επιπλέον', 'x_esim_c': '📶 eSIM', 'x_ins_c': '🛡 Ταξιδιωτική ασφάλεια', 'incl_fuel': 'μαζί με καύσιμα', 'p1w': 'άτομο', 'pNw': 'άτομα', 'r1w': 'δωμάτιο', 'rNw': 'δωμάτια', 'triple': 'τρίκλινο', 'quad': 'τετράκλινο', 'auto_r': 'δύο ανά δωμάτιο', 'eu_roam': 'Τα κινητά από χώρες της ΕΕ λειτουργούν στην Ελλάδα χωρίς επιπλέον χρέωση (περιαγωγή ΕΕ)', 'lbl_when': 'Πότε', 'w_month': 'Μήνας', 'w_date': 'Ημερομηνία', 'd_hint': '→ {n} νύχτες, επιστροφή {d}', 'pax_hint': 'δύο άτομα ανά δωμάτιο', 'gt_car_c': '🚗 Πλοίο + το αυτοκίνητό μου', 'gt_bus': '🚌 Λεωφορείο', 'gt_mycar': '🚗 Με το αυτοκίνητο', 'fast_note': 'με ταχύπλοα όπου υπάρχουν: ~{x}', 'x_esim': '📶 eSIM για την Ελλάδα', 'x_esim_s': '€18 ανά άτομο · μόνο για κινητά εκτός ΕΕ', 'x_ins': '🛡 Ταξιδιωτική ασφάλεια', 'x_ins_s': 'περίπου €3 ανά άτομο τη μέρα', 'leg_travel': 'Πλοία & μετακινήσεις',
           'p1': 'Κυκλάδες, η κλασική', 'p2': 'Μικρές Κυκλάδες', 'p3': 'Εύκολος Σαρωνικός', 'p4': 'Δωδεκάνησα',
           'mshort': {'apr': 'Απρ', 'may': 'Μάι', 'jun': 'Ιούν', 'jul': 'Ιούλ', 'aug': 'Αύγ', 'sep': 'Σεπ', 'oct': 'Οκτ'}},
}


def render_page(lang, meta, data):
    t = {**STR[lang], **NEW_STR[lang]}
    is_el = lang == 'el'
    url = f'{SITE_URL}/el/trip-cost/' if is_el else f'{SITE_URL}/trip-cost/'
    url_en, url_el = f'{SITE_URL}/trip-cost/', f'{SITE_URL}/el/trip-cost/'

    active_attr = ' class="active"'
    nav_html = '\n      '.join(
        f'<a href="{item[0]}"{active_attr if len(item) > 2 else ""}>{item[1]}</a>'
        for item in t['nav']
    )
    months_html = ''.join(
        f'<button type="button" class="tc-chip{" on" if m == "jun" else ""}" data-m="{m}" aria-pressed="{"true" if m == "jun" else "false"}">{name}</button>'
        for m, name in t['mshort'].items()
    )

    # strings needed inside JS
    js_t = {k: t[k] for k in (
        'departure', 'back_to', 'ferry_to', 'via_mainland', 'fly_hint', 'ionian_gate', 'far_port',
        'nights', 'night', 'car', 'boat_day', 'rooms_per_night', 'per_night', 'carless_note',
        'estimate', 'li_ferries', 'li_legs', 'li_pax', 'book_ferry', 'li_rooms', 'central', 'rooms_word', 'by_road', 'no_car_note', 'road_to', 'road_note', 'li_bus', 'via', 'est_fare',
        'li_car', 'days', 'book_car', 'li_fuel', 'li_boat', 'boat_rec', 'li_food', 'food_s',
        'li_esim', 'esim_s', 'book_esim', 'li_insurance', 'ins_days', 'total', 'pp',
        'cta_ferry', 'cta_car', 'aff_note',
        'li_vehicle', 'li_flights', 'total_fly', 'veh_none', 'veh_moto', 'veh_car', 'add_far', 'from_port', 'ionian_gate_s',
        'li_carferry', 'carferry_s', 'li_legs', 'empty_trip',
        'assume', 'honest', 'guide', 'remove', 'book_room',
        'swaps_title', 'swaps_sub', 'swap_save', 'swap_more', 'swap_apply', 'swap_instead', 'swap_overall', 'swap_beach',
        'tier_budget', 'tier_mid', 'tier_comfort',
        'not_counted', 'veh_walk', 'veh_scoot', 'veh_hire', 'veh_ownc', 'veh_ownc_t', 'lbl_around', 'gt_fly_off', 'gt_fly_s', 'exact_link', 'exact_close',
    )}
    js_t['months'] = t['months']
    for _k in ('more_opts', 'gt_booked', 'start_h', 'start_p', 'rooms_l', 'see_prices', 'guide_l', 'open_l', 'cyc_t', 'row_t',
               'trip_k', 'boat_avail', 'leg_travel', 'x_h', 'eu_roam', 'plan_sep', 'plan_other', 'save_isl', 'saved_isl', 'incl_fuel', 'p1w', 'pNw', 'r1w', 'rNw', 'triple', 'quad', 'auto_r', 'lbl_when', 'w_month', 'w_date', 'd_hint', 'gt_car_c', 'gt_ferry_c', 'gt_bus', 'gt_mycar', 'fast_note', 'x_esim', 'x_esim_s', 'x_ins', 'x_ins_s', 'p1', 'p2', 'p3', 'p4', 'gt_fly_off'):
        js_t[_k] = t[_k]

    schema = json.dumps({
        '@context': 'https://schema.org', '@type': 'WebApplication',
        'name': 'Greek Island Budget Planner' if not is_el else 'Κόστος Ταξιδιού στα Ελληνικά Νησιά',
        'url': url, 'applicationCategory': 'TravelApplication',
        'operatingSystem': 'Web',
        'offers': {'@type': 'Offer', 'price': '0', 'priceCurrency': 'EUR'},
    }, ensure_ascii=False)

    shell_head = shell.page_head(t['title'], t['desc'], {'en': url_en, 'el': url_el}, lang, STYLE_V,
                                 og_title=t['h1'], og_image=SITE_URL + '/og/naxos.jpg',
                                 extra=f'<script type="application/ld+json">{schema}</script>', close=False)
    return f'''{shell_head}
<style>
.tc-page{{max-width:1120px;margin:0 auto;padding:0 22px 60px;font-family:'Nunito Sans',sans-serif}}
/* Dark theme: cards and chips on the site's dark surfaces. --card-bg was never
   defined, so every var(--card-bg,#fff) fell back to white under light text. */
html.dark .tc-page,html.dark .tc-stick{{--card-bg:#1F2530;--line:rgba(255,255,255,.12);--card:#1F2530}}
html.dark .tc-num{{color:#062A33}}
html.dark .tc-chip,html.dark .tc-gopt,html.dark .tc-search{{border-color:rgba(255,255,255,.14)}}
html.dark .tc-chip.on,html.dark .tc-gopt.on{{border-color:#22C0E0;background:rgba(34,192,224,.12);color:#EEF2F5}}
html.dark .tc-step,html.dark .tc-seg,html.dark .tc-assume,html.dark .tc-addbtn{{background:rgba(255,255,255,.07)}}
html.dark .tc-step button,html.dark .tc-seg button.on{{background:#283040;color:#60D8F0;box-shadow:none}}
html.dark .tc-seg button{{color:#8898A8}}html.dark .tc-seg button.on{{color:#60D8F0}}
html.dark .tc-n button{{border-color:rgba(255,255,255,.14);background:#283040;color:#60D8F0}}
html.dark .tc-sw .s{{background:rgba(255,255,255,.18)}}
html.dark .tc-li{{border-bottom-color:rgba(255,255,255,.1)}}
html.dark .tc-addbtn{{border-color:#22C0E0;color:#60D8F0}}
html.dark .tc-own{{background:rgba(255,255,255,.08);color:#60D8F0}}
html.dark .tc-sug button:hover,html.dark .tc-sug button:focus-visible{{background:#283040}}
html.dark .tc-cta.c{{background:#0B8FAC}}
html.dark .tc-vlbl>small,html.dark .tc-subl{{color:#8898A8}}
html.dark .tc-cn a,html.dark .tc-cs a,html.dark .tc-assume summary,html.dark .tc-exact,html.dark .tc-swap-b{{color:#60D8F0}}
html.dark .tc-swap-b{{border-color:#60D8F0}}
.tc-head{{margin:30px 0 6px}}
.tc-head h1{{font-family:'Alegreya',serif;font-weight:800;font-size:34px;margin:0}}
.tc-head p{{color:var(--ink-3,#637080);font-size:14.5px;margin-top:6px;max-width:680px}}
.tc-grid{{display:grid;grid-template-columns:1fr 380px;gap:24px;margin-top:22px;align-items:start}}
.tc-ctrl{{background:var(--card-bg,#fff);border-radius:16px;box-shadow:0 4px 18px rgba(26,35,50,.09);padding:16px 18px;margin-bottom:14px}}
.tc-subl{{font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--ink-4,#687482);margin:0 0 8px}}
.tc-ctrl h3{{font-family:'Nunito',sans-serif;font-weight:800;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-3,#637080);margin:0 0 10px}}
.tc-chips{{display:flex;gap:8px;flex-wrap:wrap}}
.tc-chip{{border:1.5px solid rgba(26,35,50,.13);background:var(--card-bg,#fff);border-radius:14px;padding:7px 15px;font-weight:700;font-size:13px;cursor:pointer;color:var(--ink-2,#2E3D50);user-select:none}}
.tc-chip small{{font-weight:600;color:var(--ink-3,#637080)}}
.tc-chip.on{{border-color:#0B8FAC;background:rgba(200,238,245,.55);color:#076880}}
.tc-trav{{display:flex;align-items:center;gap:14px}}
.tc-step{{display:flex;align-items:center;gap:10px;background:rgba(232,247,251,.9);border-radius:999px;padding:4px}}
.tc-step button{{width:30px;height:30px;border:0;border-radius:50%;background:#fff;font-weight:800;font-size:16px;cursor:pointer;color:#076880;box-shadow:0 1px 4px rgba(26,35,50,.15)}}
.tc-step span{{font-weight:800;font-size:15px;min-width:20px;text-align:center;color:var(--ink-1,#1A2332)}}
.tc-sw{{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:700;color:var(--ink-3,#637080);cursor:pointer;user-select:none}}
.tc-sw .s{{width:34px;height:20px;border-radius:999px;background:rgba(26,35,50,.15);position:relative;transition:background .15s;flex-shrink:0}}
.tc-sw .s::after{{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .15s}}
.tc-sw.on .s{{background:#0B8FAC}}
.tc-sw.on .s::after{{left:16px}}
.tc-seg{{display:inline-flex;background:rgba(232,247,251,.9);border-radius:999px;padding:3px;gap:2px}}
.tc-seg button{{border:0;background:transparent;font-size:14px;padding:4px 10px;border-radius:999px;cursor:pointer;opacity:.55}}
.tc-seg button.on{{background:#fff;opacity:1;box-shadow:0 1px 4px rgba(26,35,50,.2)}}
.tc-swaps-box{{background:linear-gradient(180deg,rgba(7,104,128,.05),transparent);border:1px solid var(--line,#E4EBF0);border-radius:14px;padding:14px 16px;margin:14px 0}}
.tc-swap{{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 0;border-top:1px dashed var(--line,#E4EBF0)}}
.tc-swap:first-of-type{{border-top:none}}
.tc-swap-t{{flex:1 1 150px;font-size:14px}}
.tc-swap-t small{{color:var(--ink-4,#687482);font-weight:600}}
.tc-swap-d{{font-size:13px;white-space:nowrap}}
.tc-swap-b{{border:1.5px solid #076880;background:transparent;color:#076880;font:inherit;font-size:13px;font-weight:700;padding:6px 12px;border-radius:9px;cursor:pointer}}
.tc-swap-b:hover{{background:#076880;color:#fff}}
.tc-leg{{display:flex;align-items:center;gap:10px;padding:8px 4px;color:var(--ink-3,#637080);font-size:13px;font-weight:700}}
.tc-leg .l{{flex:0 0 26px;text-align:center;font-size:16px}}
.tc-leg .fp{{margin-left:auto;font-weight:800;color:var(--ink-2,#2E3D50);white-space:nowrap}}
.tc-leg .hint{{font-weight:600;font-size:11px;color:#C6421F}}
.tc-card{{display:flex;gap:14px;background:var(--card-bg,#fff);border-radius:16px;box-shadow:0 4px 18px rgba(26,35,50,.09);padding:12px;align-items:center}}
.tc-card img{{width:92px;height:72px;object-fit:cover;border-radius:10px;flex-shrink:0;background:#dde8ec}}
.tc-cb{{flex:1;min-width:0}}
.tc-cn{{font-family:'Alegreya',serif;font-weight:700;font-size:19px;color:var(--ink-1,#1A2332)}}
.tc-cn a{{font-family:'Nunito Sans',sans-serif;font-size:11.5px;font-weight:700;color:#0B8FAC;text-decoration:none;margin-left:8px}}
.tc-cs{{font-size:12px;color:var(--ink-3,#637080);margin-top:1px}}
.tc-cc{{display:flex;gap:14px;align-items:center;margin-top:8px;flex-wrap:wrap}}
.tc-n{{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;color:var(--ink-2,#2E3D50)}}
.tc-n button{{width:24px;height:24px;border:1.5px solid #C8EEF5;background:var(--card-bg,#fff);border-radius:50%;cursor:pointer;font-weight:800;color:#076880}}
.tc-warn{{font-size:11.5px;color:#C6421F;margin-top:6px;font-weight:700}}
.tc-x{{border:0;background:transparent;color:var(--ink-4,#687482);font-size:17px;cursor:pointer;align-self:flex-start}}
.tc-add{{display:flex;gap:8px;align-items:center;margin:10px 0 0 40px;flex-wrap:wrap;position:relative}}
.tc-add>span{{font-size:12.5px;font-weight:800;color:var(--ink-3,#637080)}}
.tc-addbtn{{border:1.5px dashed #0B8FAC;background:rgba(232,247,251,.9);color:#076880;border-radius:999px;padding:6px 14px;font-weight:800;font-size:12.5px;cursor:pointer}}
.tc-search{{border:1.5px solid rgba(26,35,50,.15);border-radius:999px;padding:7px 14px;font-size:13px;font-family:inherit;min-width:170px;background:var(--card-bg,#fff);color:var(--ink-1,#1A2332)}}
.tc-sug{{position:absolute;top:100%;left:0;margin-top:6px;background:var(--card-bg,#fff);border-radius:12px;box-shadow:0 10px 30px rgba(26,35,50,.25);z-index:50;min-width:230px;max-height:260px;overflow:auto;display:none}}
.tc-sug div,.tc-sug button{{display:block;width:100%;text-align:left;background:none;border:0;font:inherit;padding:9px 14px;font-size:13.5px;font-weight:700;cursor:pointer;color:var(--ink-1,#1A2332)}}
.tc-sug button:hover,.tc-sug button:focus-visible{{background:rgba(200,238,245,.5)}}
.tc-chip,.tc-sw{{font-family:inherit;line-height:inherit}}
button.tc-sw{{background:none;border:0;padding:0;text-align:left}}
.tc-sum{{background:var(--card-bg,#fff);border-radius:18px;box-shadow:0 10px 34px rgba(26,35,50,.14);padding:20px;position:sticky;top:16px}}
.tc-sum h2{{font-family:'Alegreya',serif;font-weight:800;font-size:21px;margin:0 0 2px;color:var(--ink-1,#1A2332)}}
.tc-ss{{font-size:12px;color:var(--ink-3,#637080);margin-bottom:14px}}
.tc-li{{display:grid;grid-template-columns:22px 1fr 96px;column-gap:8px;align-items:start;padding:9px 0;border-bottom:1px dashed rgba(26,35,50,.12);font-size:13.5px}}
.tc-li .lbl{{color:var(--ink-2,#2E3D50);font-weight:600;min-width:0}}
.tc-li .lbl small{{display:block;color:var(--ink-4,#687482);font-size:11px;font-weight:600;overflow:hidden;text-overflow:ellipsis}}
.tc-li .amt{{font-weight:800;white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums;color:var(--ink-1,#1A2332)}}
.tc-li .bk{{grid-column:2/4;justify-self:end;margin-top:5px;font-size:11px;font-weight:800;color:#C6421F;white-space:nowrap;text-decoration:none;background:#FEF2EE;padding:3px 9px;border-radius:999px}}
.tc-tot{{display:flex;align-items:baseline;margin-top:14px}}
.tc-tot .t1{{font-family:'Nunito',sans-serif;font-weight:800;font-size:15px;color:var(--ink-1,#1A2332)}}
.tc-tot .amt{{margin-left:auto;font-family:'Nunito',sans-serif;font-weight:800;font-size:24px;color:#076880}}
.tc-pp{{text-align:right;font-size:12px;color:var(--ink-3,#637080);margin-top:2px}}
.tc-assume{{margin-top:14px;background:rgba(232,247,251,.9);border-radius:12px;padding:11px 13px;font-size:11.5px;color:var(--ink-2,#2E3D50);line-height:1.55}}
.tc-assume b{{color:#076880}}
.tc-honest{{margin-top:10px;font-size:11px;color:var(--ink-4,#687482);font-style:italic;line-height:1.5}}
.tc-ctas{{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}}
.tc-ctas .aff-note{{flex-basis:100%;width:100%;margin:6px 0 0;font-size:.72rem;line-height:1.35;text-align:center;color:#8a939f}}
.tc-ctas .aff-note a{{color:inherit;text-decoration:underline}}
.tc-cta{{flex:1;text-align:center;border-radius:12px;padding:11px 8px;font-family:'Nunito',sans-serif;font-weight:800;font-size:13.5px;text-decoration:none}}
.tc-cta.f{{background:#E8522A;color:#fff}}
.tc-cta.c{{background:#0B8FAC;color:#fff}}
@media(max-width:900px){{.tc-grid{{grid-template-columns:1fr}}.tc-sum{{position:static}}.tc-add{{margin-left:0}}}}
/* Sep 2026: on phones the total sat below five cards and two ferry rows.
   A fixed bar keeps the answer on screen while the controls are used. */
.tc-stick{{display:none;position:fixed;left:0;right:0;bottom:0;z-index:900;background:var(--card-bg,#fff);
  border-top:1px solid var(--border,#EAE4DC);box-shadow:0 -6px 24px rgba(26,35,50,.12);padding:10px 16px calc(10px + env(safe-area-inset-bottom));
  align-items:center;gap:12px;text-decoration:none;box-sizing:border-box;width:100%;max-width:100vw}}
.tc-stick>span:first-child{{min-width:0;flex:1 1 auto}}
.tc-stick .go{{flex:0 0 auto}}
.tc-stick .k{{font-family:'Nunito',sans-serif;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--ink-4,#687482)}}
.tc-stick .v{{font-family:'Nunito',sans-serif;font-weight:800;font-size:22px;color:#076880;line-height:1.1}}
.tc-stick .s{{font-size:12px;color:var(--ink-3,#637080)}}
.tc-stick .go{{margin-left:auto;font-family:'Nunito',sans-serif;font-weight:800;font-size:13px;color:#fff;background:#0B8FAC;border-radius:999px;padding:9px 14px;white-space:nowrap}}
@media(max-width:900px){{.tc-stick.on{{display:flex}} .tc-stick.on.seen{{display:none}} body{{padding-bottom:84px}}}}
.seo-footer{{font-size:13px;color:var(--ink-3,#637080)}}
.seo-footer a{{color:#0B8FAC;text-decoration:none}}
.tc-h{{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;font-size:15px!important;letter-spacing:0!important;text-transform:none!important;color:var(--ink-1,#1A2332)!important}}
.tc-h small{{margin-left:auto;font-size:12px;font-weight:600;color:var(--ink-4,#687482)}}
.tc-addrow{{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px;position:relative}}
.tc-grid>div{{min-width:0}}
.tc-addrow .tc-f-isl{{flex:1 1 200px;max-width:100%}}
.tc-srow-top{{gap:18px 26px;align-items:flex-start}}
.tc-daterow{{margin-top:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}}
.tc-date[hidden]{{display:none}}
.tc-gtwrap{{margin-top:16px;padding-top:14px;border-top:1px dashed var(--line,#E4EBF0)}}
.tc-gt{{display:flex;flex-direction:column;gap:8px}}
.tc-gopt{{display:block;border:1.5px solid rgba(26,35,50,.13);border-radius:12px;padding:10px 12px;background:var(--card-bg,#fff);font-size:13.5px;color:var(--ink-2,#2E3D50);cursor:pointer}}
.tc-gopt.on{{border-color:#0B8FAC;background:rgba(200,238,245,.35)}}
.tc-gopt input{{accent-color:#0B8FAC;margin-right:4px}}
.tc-gopt small{{display:block;margin:3px 0 0 22px;color:var(--ink-4,#687482);font-size:12px;font-weight:600}}
.tc-gopt.off{{opacity:.55}}
.tc-seg button{{font-size:12.5px;font-weight:700;padding:5px 10px;color:var(--ink-3,#637080)}}
.tc-seg button.on{{color:#076880}}
.tc-vlbl{{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;max-width:100%}}
.tc-vlbl .tc-seg{{flex-wrap:wrap;border-radius:14px;max-width:100%}}
@media(max-width:480px){{.tc-card{{flex-wrap:wrap}}.tc-card img{{width:64px;height:64px}}.tc-vlbl{{display:flex;width:100%}}.tc-vlbl .tc-seg{{display:grid;grid-template-columns:1fr 1fr;width:100%}}.tc-seg button{{padding:6px 8px;font-size:12px;text-align:center}}}}
.tc-vlbl>small{{font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--ink-4,#687482)}}
.tc-li.nc .amt{{text-decoration:line-through;color:var(--ink-4,#687482)}}
.tc-nocar{{display:block;width:100%;font-size:12px;font-weight:700;color:#C6421F;margin:2px 0 4px}}
.tc-li.nc .lbl small b{{color:#C6421F;font-weight:800}}
.tc-tot{{margin-top:0;margin-bottom:2px}}
.tc-pp{{margin-bottom:12px}}
.tc-srow{{display:flex;gap:14px;align-items:center;flex-wrap:wrap}}
.tc-date{{font:inherit;font-size:15px;font-weight:700;padding:10px 12px;border:1.5px solid var(--line,#DFE6EC);border-radius:12px;background:var(--card,#fff);color:inherit}}
.tc-link{{font:inherit;font-size:13.5px;font-weight:700;color:#0B8FAC;background:none;border:0;cursor:pointer;text-decoration:underline;padding:0}}
.tc-f-isl{{position:relative;max-width:340px}}
.tc-f-isl .tc-search{{width:100%}}
#tc-isug,#tc-sug{{position:absolute;top:100%;left:0;right:0;z-index:30}}
.tc-note{{margin-top:8px;font-size:12.5px;color:var(--ink-4,#687482)}}
.tc-advbody{{padding:2px 0 4px}}
.tc-advrow{{display:flex;gap:22px;flex-wrap:wrap;align-items:center;margin-top:16px}}

/* ---- Oct 2026 redesign ---- */
.tc-bar{{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;background:var(--card-bg,#fff);border:1px solid var(--border,#EAE4DC);border-radius:16px;padding:10px 14px;margin:18px 0 0;box-shadow:0 2px 10px rgba(26,35,50,.05)}}
.tc-g{{display:flex;align-items:center;gap:6px}}
.tc-g>small{{font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-3,#637080);margin-right:2px}}
.tc-bar .tc-chips{{gap:5px;flex-wrap:nowrap}}
.tc-bar .tc-chip{{border-radius:999px;padding:5px 11px;font-size:13px;white-space:nowrap}}
.tc-bar .tc-chip.on{{background:var(--ink,#1A2332);border-color:var(--ink,#1A2332);color:#fff}}
.tc-bar .tc-chip.off{{opacity:.45;cursor:not-allowed}}
.tc-bar .tc-step{{padding:2px;gap:8px}}.tc-bar .tc-step button{{width:26px;height:26px;font-size:15px}}
.tc-morebtn{{margin-left:auto;font:inherit;font-size:13px;font-weight:800;color:var(--primary-dark,#076880);background:none;border:0;cursor:pointer;padding:4px 2px;white-space:nowrap}}
.tc-more{{flex-basis:100%;display:flex;flex-wrap:wrap;gap:12px 26px;align-items:center;padding-top:10px;border-top:1px dashed var(--border,#EAE4DC)}}
.tc-more[hidden]{{display:none}}

.tc-set{{background:var(--card-bg,#fff);border:1px solid var(--border,#EAE4DC);border-radius:16px;padding:4px 18px;margin:18px 0 0;box-shadow:0 2px 10px rgba(26,35,50,.05)}}
.tc-q{{display:grid;grid-template-columns:150px minmax(0,1fr);align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--border,#EAE4DC)}}
.tc-q:first-child{{border-top:0}}
.tc-q>b{{font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-3,#637080)}}
.tc-c{{display:flex;flex-wrap:wrap;gap:6px;align-items:center}}
.tc-set .tc-chips{{gap:6px}}
.tc-set .tc-chip{{border-radius:999px;padding:6px 12px;font-size:13px;white-space:nowrap}}
.tc-set .tc-chip.on{{background:var(--ink,#1A2332);border-color:var(--ink,#1A2332);color:#fff}}
.tc-set .tc-chip.off{{opacity:.45;cursor:not-allowed}}
.tc-set .tc-chip[hidden]{{display:none}}
#tc-tiers .tc-chip{{border-radius:12px;text-align:left;padding:6px 14px}}
#tc-tiers .tc-chip small{{display:block;font-size:11px;font-weight:600;color:var(--ink-3,#637080);line-height:1.25}}
#tc-tiers .tc-chip.on small{{color:#cfd6de}}
.tc-set .tc-step{{padding:3px;gap:10px}}.tc-set .tc-step button{{width:26px;height:26px;font-size:15px}}
.tc-hint{{font-size:12.5px;color:var(--ink-3,#637080);margin-left:4px}}
.tc-seg2{{display:inline-flex;background:var(--primary-pale,#E8F7FB);border-radius:999px;padding:3px;margin-right:4px}}
.tc-seg2 button{{border:0;background:none;font:inherit;font-size:12.5px;font-weight:700;color:var(--ink-3,#637080);padding:4px 11px;border-radius:999px;cursor:pointer;white-space:nowrap}}
.tc-seg2 button.on{{background:var(--card-bg,#fff);color:var(--primary-dark,#076880);box-shadow:0 1px 4px rgba(26,35,50,.2)}}
.tc-when .tc-date{{font-size:13.5px;padding:6px 10px}}
#tc-months[hidden],.tc-when .tc-date[hidden]{{display:none!important}}

.tc-sec{{display:flex;align-items:center;gap:10px;margin:22px 0 8px;flex-wrap:wrap}}
.tc-sec>b{{font-family:'Alegreya',serif;font-size:21px;color:var(--ink-1,#1A2332)}}
.tc-sec>small{{font-size:12.5px;color:var(--ink-3,#637080)}}
.tc-side .tc-sec,.tc-grid>div>.tc-sec:first-child{{margin-top:0}}
.tc-grid>div>.tc-set+.tc-sec{{margin-top:22px}}
.tc-grid .tc-set .tc-chip{{padding:6px 10px}}
.tc-set{{margin-top:0}}
.tc-num{{width:22px;height:22px;border-radius:50%;background:var(--primary,#0B8FAC);color:#fff;font:800 12px/22px var(--font-ui,sans-serif);text-align:center;font-style:normal;display:inline-block;letter-spacing:0;margin-right:8px;flex:none}}
.tc-q>b{{display:flex;align-items:center}}
.tc-rl{{font-size:12.5px;font-weight:700;color:var(--ink-2,#2E3D50);margin:0 2px 0 12px}}
.tc-tg{{display:inline-flex;align-items:center;gap:7px}}
.tc-tg>i{{width:26px;height:15px;border-radius:8px;background:#d5dbe0;position:relative;display:inline-block;flex:none}}
.tc-tg>i:after{{content:"";position:absolute;left:2px;top:2px;width:11px;height:11px;border-radius:50%;background:#fff;transition:left .15s}}
.tc-tg.on>i{{background:#2ec4e6}}.tc-tg.on>i:after{{left:13px}}
.tc-set .tc-tg small{{font-size:11px;font-weight:600;color:var(--ink-3,#637080);margin-left:2px}}
.tc-set .tc-tg.on small{{color:#cfd6de}}
.tc-sum{{padding:0!important;overflow:hidden;box-shadow:0 10px 30px rgba(7,104,128,.18)!important}}
.tc-bh{{background:linear-gradient(135deg,#076880,#0C3442);color:#fff;padding:16px 20px 18px}}
.tc-bh .tc-k{{color:#bfe8f2}}
.tc-bh .tc-big{{color:#fff}}
.tc-bh .tc-pp2{{color:#d6eef4;margin:0}}.tc-bh .tc-pp2 small{{color:#a9d6e2}}
.tc-bb{{padding:6px 20px 18px}}
.tc-li .tr{{grid-column:2/4;display:flex;align-items:center;gap:8px;margin-top:5px}}
.tc-li .tr i{{display:block;height:6px;border-radius:3px;min-width:4px}}
.tc-li .tr em{{font-style:normal;font-size:11.5px;font-weight:800;color:var(--ink-3,#637080);white-space:nowrap}}
html.dark .tc-bh{{background:linear-gradient(135deg,#0C4556,#0A2530)}}
@media(max-width:640px){{.tc-rl{{margin-left:6px}}.tc-set .tc-tg small{{display:none}}.tc-sec>small{{display:none}}}}

html.dark .tc-set{{background:#1F2530;border-color:rgba(255,255,255,.12)}}
html.dark .tc-q{{border-top-color:rgba(255,255,255,.08)}}
html.dark .tc-set .tc-chip.on{{background:#EEF2F5;color:#1A2332;border-color:#EEF2F5}}
html.dark #tc-tiers .tc-chip.on small{{color:#3a4656}}
html.dark .tc-seg2{{background:rgba(255,255,255,.07)}}html.dark .tc-seg2 button.on{{background:#283040;color:#60D8F0}}
@media(max-width:640px){{
  .tc-set{{padding:2px 14px}}
  .tc-q{{grid-template-columns:1fr;gap:6px}}
  #tc-tiers .tc-chip small{{display:none}}
  .tc-hint{{display:none}}
  .tc-when{{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}}.tc-when::-webkit-scrollbar{{display:none}}
  .tc-when .tc-chips{{flex-wrap:nowrap}}
}}

.tc-xtra{{display:grid;gap:8px;margin:14px 0 4px;padding:12px;border-radius:12px;background:var(--surface,#FFFBF5);border:1px solid var(--border,#EAE4DC)}}
.tc-xtra .tc-sw{{color:var(--ink-1,#1A2332);font-size:13.5px;align-items:flex-start}}
.tc-xtra .tc-sw .s{{margin-top:2px}}
.tc-xtra .tc-sw small{{display:block;font-weight:600;font-size:11.5px;color:var(--ink-4,#687482)}}
html.dark .tc-xtra{{background:#1A2029;border-color:rgba(255,255,255,.1)}}
html.dark .tc-xtra .tc-sw{{color:#EEF2F5}}
.tc-grid{{margin-top:18px}}
.tc-side{{position:sticky;top:16px}}.tc-side .tc-sum{{position:static}}
.tc-trip{{padding:6px 0 12px}}
.tc-trip .tc-leg{{padding:7px 16px}}
.tc-row{{display:flex;align-items:center;gap:12px;padding:10px 16px;border-top:1px solid var(--border,#EAE4DC);border-bottom:1px solid var(--border,#EAE4DC);background:var(--card-bg,#fff)}}
.tc-rh{{display:flex;align-items:center;gap:12px;flex:1;min-width:0;cursor:pointer}}
.tc-rh img,.tc-rh .ph{{width:46px;height:46px;border-radius:10px;object-fit:cover;flex:none;background:#dde8ec;display:block}}
.tc-rn{{min-width:0}}.tc-rn b{{display:block;font-family:'Alegreya',serif;font-size:18px;line-height:1.15;color:var(--ink-1,#1A2332)}}
.tc-rn small{{display:block;font-size:12px;color:var(--ink-3,#637080);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
.tc-rn small i{{font-style:normal;color:var(--primary,#0B8FAC);font-weight:700}}
.tc-rn .chev{{color:var(--ink-4,#687482);font-size:11px;margin-left:5px;display:inline-block;transition:transform .15s;font-family:sans-serif}}
.tc-row.open .tc-rn .chev{{transform:rotate(180deg)}}
.tc-row .tc-n{{gap:6px;white-space:nowrap}}
.tc-row .tc-n b{{font-size:14px;color:var(--ink-1,#1A2332);min-width:14px;text-align:center}}
.tc-vc{{border:1px solid var(--border-2,#D8CEC2);background:var(--card-bg,#fff);border-radius:999px;padding:5px 10px;font:inherit;font-size:12.5px;font-weight:700;cursor:pointer;white-space:nowrap;color:var(--ink-2,#2E3D50)}}
.tc-vc:disabled{{cursor:default;opacity:.8}}
.tc-exp{{background:var(--primary-pale,#E8F7FB);padding:10px 16px 12px 74px;display:grid;gap:7px;font-size:13px;border-bottom:1px solid var(--border,#EAE4DC)}}
.tc-exp>div{{display:flex;align-items:center;gap:8px;flex-wrap:wrap}}
.tc-exp a{{margin-left:auto;font-weight:800;color:var(--primary-dark,#076880);text-decoration:none}}
.tc-exp .tc-sw{{color:var(--ink-2,#2E3D50);font-size:13px}}
.tc-exp .amt{{margin-left:auto;font-weight:800}}
.tc-trip .tc-warn{{padding:0 16px 8px 74px;margin:6px 0 0}}
.tc-trip .tc-addrow{{padding:4px 16px 0;margin-top:10px}}
.tc-plan{{display:flex;gap:8px 12px;align-items:center;flex-wrap:wrap;background:#FFF6E0;border-bottom:1px solid #F0DFB0;padding:10px 16px;font-size:13.5px;margin:-6px 0 4px}}
.tc-plan a{{font-weight:800;color:var(--primary-dark,#076880);text-decoration:none;white-space:nowrap}}
.tc-saverow{{display:flex;justify-content:flex-end;padding:10px 16px 0}}
.tc-savebtn{{font:inherit;font-size:13px;font-weight:800;color:var(--primary-dark,#076880);background:var(--card-bg,#fff);border:1.5px solid var(--primary,#0B8FAC);border-radius:10px;padding:6px 12px;cursor:pointer}}
html.dark .tc-plan{{background:#2E2814;border-color:#4A4020}}
.tc-k{{font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-3,#637080)}}
.tc-big{{font-family:'Alegreya',serif;font-weight:800;font-size:44px;line-height:1.05;color:var(--ink-1,#1A2332);margin:4px 0 2px}}
.tc-pp2{{font-size:13px;color:var(--ink-3,#637080);margin-bottom:12px}}
.tc-stk{{display:flex;height:10px;border-radius:5px;overflow:hidden;margin:0 0 10px;background:var(--border,#EAE4DC)}}
.tc-stk i{{display:block;height:100%}}
.tc-leg2{{display:flex;flex-wrap:wrap;gap:4px 12px;margin:-2px 0 10px;font-size:12px;color:var(--ink-3,#637080)}}
.tc-leg2 span{{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}}
.tc-leg2 i{{width:9px;height:9px;border-radius:50%;display:inline-block}}
.tc-leg2 b{{color:var(--ink-1,#1A2332);font-weight:800}}
html.dark .tc-leg2 b{{color:#EEF2F5}}
#tc-swaps .tc-swaps-box{{background:var(--card-bg,#fff);margin:14px 0 0;box-shadow:0 4px 18px rgba(26,35,50,.06)}}
.tc-start{{padding:18px 16px 6px}}
.tc-start h3{{font-family:'Alegreya',serif;font-size:22px;margin:0 0 4px;text-transform:none;letter-spacing:0;color:var(--ink-1,#1A2332)}}
.tc-start p{{margin:0 0 12px;color:var(--ink-3,#637080);font-size:13.5px}}
.tc-pres{{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}}
.tc-pre{{border:1px solid var(--border,#EAE4DC);border-radius:12px;overflow:hidden;background:var(--card-bg,#fff);cursor:pointer;text-align:left;padding:0;font:inherit;color:inherit}}
.tc-pre:hover{{border-color:var(--primary,#0B8FAC)}}
.tc-pre img,.tc-pre .ph{{display:block;width:100%;height:70px;object-fit:cover;background:#dde8ec}}
.tc-pre span{{display:block;padding:8px 10px;font-size:12px;color:var(--ink-3,#637080)}}
.tc-pre b{{display:block;font-size:13.5px;color:var(--ink-1,#1A2332)}}
html.dark .tc-bar,html.dark .tc-row,html.dark .tc-vc,html.dark .tc-pre{{background:#1F2530;border-color:rgba(255,255,255,.12)}}
html.dark .tc-bar .tc-chip.on{{background:#EEF2F5;color:#1A2332;border-color:#EEF2F5}}
html.dark .tc-exp{{background:#16303A}}
html.dark .tc-big{{color:#EEF2F5}}
@media(max-width:900px){{.tc-side{{position:static}}}}
@media(max-width:640px){{
  .tc-bar{{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:8px 10px;gap:12px}}
  .tc-bar::-webkit-scrollbar{{display:none}}
  .tc-g>small{{display:none}}
  .tc-more{{flex-basis:auto;border:0;padding:0;flex-wrap:nowrap}}
  .tc-row{{gap:8px;padding:10px 12px}}.tc-rh{{gap:9px}}.tc-rh img,.tc-rh .ph{{width:40px;height:40px}}
  .tc-row .tc-nl{{display:none}}
  .tc-vc .vl{{display:none}}
  .tc-exp{{padding-left:12px}}.tc-trip .tc-warn{{padding-left:12px}}
  .tc-trip .tc-leg{{padding:7px 12px;font-size:12.5px}}.tc-trip .tc-leg small,.tc-trip .tc-leg .hint{{display:none}}.tc-trip .tc-addrow{{padding:4px 12px 0}}
}}
</style>
</head>
{shell.site_header(lang, t['other'], active='tripcost')}

<main class="tc-page">
  <div class="tc-head">
    <h1>{t['h1']}</h1>
    <p>{t['sub']}</p>
  </div>

  <div class="tc-grid">
    <div>
  <div class="tc-sec"><b>{t['sec_trip']}</b><small>{t['sec_trip_s']}</small></div>
  <div class="tc-set" id="tc-bar">
    <div class="tc-q"><b><i class="tc-num">1</i>{t['lbl_trav']}</b><div class="tc-c"><div class="tc-step"><button type="button" id="tc-pax-minus" aria-label="{'Λιγότεροι ταξιδιώτες' if lang == 'el' else 'Fewer travellers'}">−</button><span id="tc-pax" aria-live="polite">2</span><button type="button" id="tc-pax-plus" aria-label="{'Περισσότεροι ταξιδιώτες' if lang == 'el' else 'More travellers'}">+</button></div><span class="tc-rl">{t['lbl_rooms']}</span><div class="tc-step"><button type="button" id="tc-rm-minus" aria-label="−">−</button><span id="tc-rooms" aria-live="polite">1</span><button type="button" id="tc-rm-plus" aria-label="+">+</button></div><span class="tc-hint" id="tc-rhint"></span></div></div>
    <div class="tc-q"><b><i class="tc-num">2</i>{t['lbl_style']}</b><div class="tc-c tc-chips" id="tc-tiers"><button type="button" class="tc-chip" data-t="budget">{t['tier_budget']}<small>{t['tier_budget_s']}</small></button><button type="button" class="tc-chip on" data-t="mid">{t['tier_mid']}<small>{t['tier_mid_s']}</small></button><button type="button" class="tc-chip" data-t="comfort">{t['tier_comfort']}<small>{t['tier_comfort_s']}</small></button></div></div>
    <div class="tc-q"><b><i class="tc-num">3</i>{t['lbl_when']}</b><div class="tc-c tc-when"><span class="tc-seg2" id="tc-when"><button type="button" data-w="m" class="on">{t['w_month']}</button><button type="button" data-w="d">{t['w_date']}</button></span><div class="tc-chips" id="tc-months">{months_html}</div><input type="date" id="tc-date" class="tc-date" hidden><span class="tc-hint" id="tc-dhint"></span></div></div>
    <div class="tc-q"><b><i class="tc-num">4</i>{t['lbl_gt']}</b><div class="tc-c tc-chips" id="tc-gt"><button type="button" class="tc-chip on" data-gt="ferry" title="{t['gt_ferry_s']}">{t['gt_ferry_c']}</button><button type="button" class="tc-chip" data-gt="car">{t['gt_car_c']}</button><button type="button" class="tc-chip" data-gt="fly" title="{t['gt_fly_s']}">{t['gt_fly_c']}</button><button type="button" class="tc-chip" data-gt="skip" title="{t['skip_tr']}">{t['gt_booked']}</button></div></div>
    <div class="tc-q"><b><i class="tc-num">5</i>{t['lbl_extras']}</b><div class="tc-c tc-chips" id="tc-extras"><button type="button" class="tc-chip tc-tg" data-x="esim" role="switch" aria-checked="false"><i aria-hidden="true"></i>{t['x_esim_c']}<small>{t['x_esim_s']}</small></button><button type="button" class="tc-chip tc-tg" data-x="ins" role="switch" aria-checked="false"><i aria-hidden="true"></i>{t['x_ins_c']}<small>{t['x_ins_s']}</small></button></div></div>
  </div>
      <div class="tc-sec"><i class="tc-num">6</i><b>{t['sec_isl']}</b><small>{t['sec_isl_s']}</small></div>
      <section class="tc-ctrl tc-trip">
        <div id="tc-route"></div>
        <div class="tc-addrow" id="tc-addrow">
          <div class="tc-f tc-f-isl">
            <input class="tc-search" id="tc-search" placeholder="＋ {t['add_ph']}" autocomplete="off">
            <div class="tc-sug" id="tc-sug"></div>
          </div>
          <span id="tc-quick"></span>
        </div>
        <div class="tc-saverow"><button type="button" class="tc-savebtn" id="tc-save">{t['save_isl']}</button></div>
      </section>
      <div id="tc-swaps"></div>
    </div>
    <div class="tc-side">
      <div class="tc-sec"><b>{t['sec_bud']}</b></div>
      <div class="tc-sum" id="tc-summary"></div>
    </div>
    <a class="tc-stick" id="tc-stick" href="#tc-summary"><span><span class="k">{'Your estimate' if lang == 'en' else 'Η εκτίμησή σου'}</span><br><span class="v" id="tc-stick-v"></span> <span class="s" id="tc-stick-s"></span></span><span class="go">{'Breakdown ↓' if lang == 'en' else 'Ανάλυση ↓'}</span></a>
  </div>
</main>

{shell.static_footer(lang, url_el if not is_el else url_en, _COPY_YEAR)}

<script>

// ---------------- data (generated by tools/build_trip_cost.py) ----------------
const LANG={json.dumps(lang)};
const T={json.dumps(js_t, ensure_ascii=False)};
const CFG={json.dumps({k: meta[k] for k in ('season_room', 'season_car', 'range_lo', 'range_hi', 'meal_budget', 'meal_comfort', 'carless_central_premium', 'fuel_per_day', 'moto_factor')})};
const ISL={json.dumps(data, ensure_ascii=False, separators=(',', ':'))};
const QUICK=['santorini','milos','ios','folegandros','sifnos'];
const PRESETS=[{{n:'p1',t:[['naxos',4],['paros',3],['santorini',3]]}},{{n:'p2',t:[['naxos',3],['koufonisia',3],['iraklia',3]]}},
  {{n:'p3',t:[['aegina',2],['poros',2],['hydra',2]]}},{{n:'p4',t:[['rhodes',4],['symi',2],['kos',4]]}}].filter(p=>p.t.every(x=>ISL[x[0]]));
const OPEN=new Set();
const FG={json.dumps(FERRY_EDGES)};
const PORTN={json.dumps(PORT_NAMES, ensure_ascii=False)};
const LANDMASS={json.dumps(LANDMASS)};
const GATES={{'Piraeus':{{lat:37.942,lng:23.646,en:'Piraeus (Athens)',el:'Πειραιάς (Αθήνα)'}},'Volos':{{lat:39.362,lng:22.942,en:'Volos / Ag. Konstantinos',el:'Βόλος / Αγ. Κωνσταντίνος'}}}};

// ---------------- model ----------------
const iname=k=>LANG==='el'?(ISL[k].nel||ISL[k].n):ISL[k].n;
const toName=k=>LANG==='el'?ISL[k].acc:ISL[k].n;
function haversine(a,b){{const R=6371,d=Math.PI/180;const dLat=(b.lat-a.lat)*d,dLng=(b.lng-a.lng)*d;
  const h=Math.sin(dLat/2)**2+Math.cos(a.lat*d)*Math.cos(b.lat*d)*Math.sin(dLng/2)**2;return 2*R*Math.asin(Math.sqrt(h));}}
function nmFare(km){{const nm=km/1.852;
  return [Math.min(85,Math.max(7,Math.round(7+0.33*nm))),Math.min(120,Math.max(12,Math.round(12+0.55*nm)))];}}
// Islands reached from their own mainland port, not Piraeus or Volos. Before
// this (Sep 2026) Ammouliani was charged a Piraeus-distance fare of ~€45 pp
// for what is a 15-minute, €3.50 crossing from Tripiti. Typical economy
// passenger fares, one way, per person.
const LOCAL_PORTS={{
  'elafonisos':  {{f:[1,2],   en:'Pounta (Laconia)',               el:'Πούντα (Λακωνία)'}},
  'kythira':     {{f:[12,18], en:'Neapoli (Laconia)',              el:'Νεάπολη (Λακωνία)'}},
  'ammouliani':  {{f:[3,5],   en:'Tripiti (Halkidiki)',            el:'Τρυπητή (Χαλκιδική)'}},
  'thasos':      {{f:[4,7],   en:'Keramoti (Kavala)',              el:'Κεραμωτή (Καβάλα)'}},
  'samothrace':  {{f:[12,18], en:'Alexandroupoli',                 el:'Αλεξανδρούπολη'}},
  'evia-north':  {{f:[3,5],   en:'Arkitsa → Aidipsos',             el:'Αρκίτσα → Αιδηψός'}},
  'evia-central':{{f:[0,0],bus:9,   en:'by road (Chalkida bridge)',      el:'οδικώς (γέφυρα Χαλκίδας)'}},
  'evia-south':  {{f:[8,12],  en:'Rafina → Marmari',               el:'Ραφήνα → Μαρμάρι'}},
  'lefkada':     {{f:[0,0],bus:37,   en:'by road (Lefkada causeway)',     el:'οδικώς (πλωτή γέφυρα Λευκάδας)'}},
  // Dec 2026: these used to be priced and labelled as Piraeus or Volos sailings.
  // fly:1 = keep the 'flying is often cheaper' hint (a long way by boat, has an airport).
  'kea':         {{f:[10,16], en:'Lavrio',                         el:'Λαύριο'}},
  'andros':      {{f:[18,28], en:'Rafina',                         el:'Ραφήνα'}},
  'tinos':       {{f:[25,45], en:'Rafina',                         el:'Ραφήνα'}},
  'skyros':      {{f:[10,15], en:'Kymi (Evia)',                    el:'Κύμη (Εύβοια)'}},
  'lemnos':      {{f:[23,45], fly:1, en:'Lavrio',                  el:'Λαύριο'}},
  'agios-efstratios':{{f:[24,40], en:'Lavrio',                     el:'Λαύριο'}},
  'salamis':     {{f:[1,2],   en:'Perama (Athens)',                el:'Πέραμα (Αθήνα)'}},
  'gavdos':      {{f:[60,90], en:'Piraeus, via Chania and Chora Sfakion (bus included)', el:'Πειραιάς, μέσω Χανίων και Χώρας Σφακίων (μαζί με το λεωφορείο)'}},
  // The Ionian had one flat €15–40 'nearest port' fare. far:1 adds 'drive or KTEL bus from Athens'.
  'antikythera': {{f:[19,33], en:'Neapoli (Laconia), via Kythira', el:'Νεάπολη (Λακωνία), μέσω Κυθήρων'}},
  'corfu':       {{f:[11,18], far:1, en:'Igoumenitsa',             el:'Ηγουμενίτσα'}},
  'paxos':       {{f:[14,22], far:1, en:'Igoumenitsa',             el:'Ηγουμενίτσα'}},
  'erikousa':    {{f:[19,34], far:1, en:'Igoumenitsa, via Corfu',  el:'Ηγουμενίτσα, μέσω Κέρκυρας'}},
  'mathraki':    {{f:[22,36], far:1, en:'Igoumenitsa, via Corfu',  el:'Ηγουμενίτσα, μέσω Κέρκυρας'}},
  'othonoi':     {{f:[22,36], far:1, en:'Igoumenitsa, via Corfu',  el:'Ηγουμενίτσα, μέσω Κέρκυρας'}},
  'kefalonia':   {{f:[11,18], far:1, en:'Kyllini',                 el:'Κυλλήνη'}},
  'zakynthos':   {{f:[9,15],  far:1, en:'Kyllini',                 el:'Κυλλήνη'}},
  'ithaca':      {{f:[14,22], far:1, en:'Patras',                  el:'Πάτρα'}},
  'meganisi':    {{f:[4,7],   far:1, en:'Nydri, Lefkada',          el:'Νυδρί Λευκάδας'}},
  'kalamos':     {{f:[4,8],   far:1, en:'Mytikas',                 el:'Μύτικας'}},
  'kastos':      {{f:[6,10],  far:1, en:'Mytikas',                 el:'Μύτικας'}}
}};
// A leg whose fare is zero is a road link (bridge/causeway): no ferry, no car
// deck, no vehicle fee. Islands that do not admit visitors' cars: your car
// stays at the mainland port, so no car-ferry fee for legs into them and no
// fuel for the nights there.
const isRoad=f=>!!f&&f[1]===0;
const NO_CAR={{hydra:1,spetses:1}};
// Grouped with a region for browsing, but without a ferry network to the rest of it.
const LOOSE=new Set(['thasos','samothrace','ammouliani','elafonisos','kythira','antikythera']);
const sameArea=(a,b)=>ISL[a].g===ISL[b].g&&((!LOOSE.has(a)&&!LOOSE.has(b))||haversine(ISL[a],ISL[b])<=130);
const GNAME={json.dumps({'Cyclades': 'Κυκλάδες', 'Dodecanese': 'Δωδεκάνησα', 'Saronic': 'Σαρωνικός', 'Sporades': 'Σποράδες', 'Ionian': 'Ιόνιο', 'North Aegean': 'Βόρειο Αιγαίο', 'Crete': 'Κρήτη', 'Evia': 'Εύβοια'} if lang == 'el' else {}, ensure_ascii=False)};
function gateOf(k){{const g=ISL[k].g;
  if(g==='Sporades')return GATES.Volos;
  if(g==='Ionian')return null; // local mainland port, priced flat
  return GATES.Piraeus;}}
// Ferry graph shared with the planner: the direct boat when there is one, otherwise the cheapest
// path (≤3 boats), counting €8 for each change of boat and €40 for a change back on the mainland.
// Without that, Paros to Santorini was sent via Folegandros to save €3. Same rule in script.js (qzGraphFare).
const change=n=>ISL[n]?8:40;
const FADJ={{}};FG.forEach(([a,b,lo,hi])=>{{(FADJ[a]=FADJ[a]||[]).push([b,lo,hi]);(FADJ[b]=FADJ[b]||[]).push([a,lo,hi]);}});
const pname=k=>ISL[k]?iname(k):(PORTN[k]?PORTN[k][LANG==='el'?1:0]:k);
function graphFare(a,b){{
  if(!FADJ[a]||!FADJ[b])return null;
  const d=FADJ[a].find(e=>e[0]===b);if(d)return{{f:[d[1],d[2]],via:null}};
  const q=[[a,0,0,[a],[0,0]]];
  while(q.length){{q.sort((x,y)=>x[1]-y[1]);const [n,c,h,path,f]=q.shift();
    if(n===b){{const via=path.slice(1,-1).map(pname);return{{f:f,via:via.length?via.join(', '):null}};}}
    if(h>=3)continue;
    for(const [to,lo,hi] of FADJ[n]){{if(!path.includes(to))q.push([to,c+(lo+hi)/2+(h?change(n):0),h+1,path.concat(to),[f[0]+lo,f[1]+hi]]);}}
  }}
  return null;
}}
// Regions of one landmass (Crete, Evia) are joined by road: KTEL bus estimate per person.
const busFare=(a,b)=>Math.max(5,Math.round(haversine(ISL[a],ISL[b])*1.3*0.09));
// fare between two points of the trip; 'M' = mainland start/end
function legInfo(a,b){{
  const isl=a==='M'?b:a, other=a==='M'?a:b;
  if(a==='M'||b==='M'){{
    const k=a==='M'?b:a, lp=LOCAL_PORTS[k], gate=gateOf(k);
    if(lp)return{{f:lp.f,label:lp[LANG]+(lp.far?' ('+T.far_port+')':''),fly:!!(lp.fly&&ISL[k].air),road:isRoad(lp.f),bus:lp.bus||0}};
    if(!gate)return{{f:[15,40],label:T.ionian_gate,fly:false}};
    const f=nmFare(haversine(gate,ISL[k]));
    const fly=ISL[k].air&&f[1]>=60;
    return{{f:f,label:gate[LANG],fly:fly}};
  }}
  if(LANDMASS[a]&&LANDMASS[a]===LANDMASS[b])return{{f:[0,0],road:true,bus:busFare(a,b),label:T.road_note,fly:false}};
  const gf=graphFare(a,b);
  if(gf)return{{f:gf.f,label:gf.via?T.via+' '+gf.via:null,fly:!!(ISL[a].air&&ISL[b].air&&gf.f[1]>=60)}};
  // No modelled route: distance-based estimate, labelled as such.
  if(sameArea(a,b)){{return{{f:nmFare(haversine(ISL[a],ISL[b])),label:T.est_fare,fly:false}};}}
  // cross-group: via mainland = two legs
  const ga=gateOf(a),gb=gateOf(b);
  const fa=LOCAL_PORTS[a]?LOCAL_PORTS[a].f:(ga?nmFare(haversine(ga,ISL[a])):[15,40]);
  const fb=LOCAL_PORTS[b]?LOCAL_PORTS[b].f:(gb?nmFare(haversine(gb,ISL[b])):[15,40]);
  const f=[fa[0]+fb[0],fa[1]+fb[1]];
  return{{f:f,label:T.via_mainland,fly:(ISL[a].air&&ISL[b].air)}};
}}
// Explicit combination rules, then the generic group/distance rule.
const COMPAT_W={{kythira:['antikythera','elafonisos'],antikythera:['kythira','elafonisos'],elafonisos:['kythira','antikythera'],ammouliani:['thasos','samothrace']}};
function pairOK(a,b){{
  if(COMPAT_W[a]||COMPAT_W[b]){{
    if(COMPAT_W[a]&&!COMPAT_W[a].includes(b))return false;
    if(COMPAT_W[b]&&!COMPAT_W[b].includes(a))return false;
    return true; // whitelisted pairs are allowed regardless of distance
  }}
  const ga=ISL[a].g,gb=ISL[b].g;
  if((ga==='Saronic')!==(gb==='Saronic'))return false;              // Saronic only with Saronic
  const es=g=>g==='Sporades'||g==='Evia';
  if(es(ga)!==es(gb))return false;                                  // Evia+Sporades: closed cluster
  return sameArea(a,b)||haversine(ISL[a],ISL[b])<=130;
}}
function nearTrip(k){{if(!state.trip.length)return true;return state.trip.every(t=>pairOK(t.k,k));}}
function flightFare(k){{const nm=haversine(GATES.Piraeus,ISL[k])/1.852;return Math.min(120,Math.max(55,Math.round(55+0.15*nm)));}}
const eur=n=>'€'+Math.round(n).toLocaleString(LANG==='el'?'el-GR':'en-GB');
const rnd=n=>n<100?Math.round(n/5)*5:Math.round(n/10)*10;
const mid=f=>(f[0]+f[1])/2;
// Own car on the ferry: vehicle fee ≈ 2.3× the passenger fare, clamped to
// real-world car-deck pricing (short hop ≥ €25, long haul ≤ €130).
const carFee=f=>isRoad(f)?0:Math.min(130,Math.max(25,mid(f)*2.3));
const PP=LANG==='el'?'/άτομο':' pp';
// one leg, per person: whole euros under €20 (rounding to fives turned a €1.50 crossing into €0)
const fareTxt=f=>isRoad(f)?'🚗 '+T.by_road:'€'+(mid(f)<20?Math.round(mid(f)):rnd(mid(f)))+PP;
// ---- exact dates (optional): per-island check-in/out derived from nights ----
const MKEYS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const isoD=d=>{{const p=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate());}};
const seas=(tbl,mk)=>tbl[mk]!==undefined?tbl[mk]:Math.min.apply(null,Object.values(tbl)); // off-season months price like the cheapest listed month
function tripStart(){{if(!state.date)return null;const d=new Date(state.date+'T12:00:00');return isNaN(d)?null:d;}}
function legDates(i){{const d0=tripStart();if(d0===null||!state.trip[i])return null;let off=0;for(let j=0;j<i;j++)off+=state.trip[j].n;
  const a=new Date(d0);a.setDate(a.getDate()+off);const b=new Date(a);b.setDate(b.getDate()+state.trip[i].n);return[a,b];}}
function monthAt(i){{const ld=legDates(i);return ld?MKEYS[ld[0].getMonth()]:state.month;}}
// Average season factor over the actual nights of stop i (exact dates), else the chosen month's.
function seasAt(tbl,i){{const ld=legDates(i);if(!ld)return seas(tbl,monthAt(i));
  let s=0,n=0;const d=new Date(ld[0]);while(d<ld[1]){{s+=seas(tbl,MKEYS[d.getMonth()]);n++;d.setDate(d.getDate()+1);}}
  return n?s/n:seas(tbl,monthAt(i));}}
// Vehicles needed for the party: a scooter carries 2, a car 5.
const vehQty=v=>v==='m'?Math.ceil(state.pax/2):Math.ceil(state.pax/5);
const fmtD=d=>d.toLocaleDateString(LANG==='el'?'el-GR':'en-GB',{{day:'numeric',month:'short'}});
function bookUrl(i){{const t=state.trip[i];let u='https://www.booking.com/searchresults.html?ss='+encodeURIComponent(ISL[t.k].n+', Greece')+'&group_adults='+state.pax+'&no_rooms='+roomsFor(state.pax)+'&group_children=0';
  const ld=legDates(i);if(ld)u+='&checkin='+isoD(ld[0])+'&checkout='+isoD(ld[1]);return u;}}
// ---- smart swaps: on-island spend (rooms+food+vehicle) for a candidate at a stop ----
function stayCost(k,i,v){{const isl=ISL[k],n=state.trip[i].n;
  const rn=isl.room[state.tier]*seasAt(CFG.season_room,i);
  const mult=(!state.own&&!v&&isl.cn>=4&&isl.car)?CFG.carless_central_premium:1;
  let c=rn*n*mult*roomMult() + mealDay(k)*state.pax*n;
  if(!state.own&&v&&isl.car){{const q=vehQty(v);c+=isl.car*seasAt(CFG.season_car,i)*(v==='m'?(CFG.moto_factor||0.55):1)*n*q;
    c+=(v==='m'?Math.round(CFG.fuel_per_day*0.4):CFG.fuel_per_day)*n*q;}}
  return c;}}
function fitsExcept(i,k){{return state.trip.every((t,j)=>j===i||pairOK(t.k,k));}}

// ---------------- state ----------------
let PLAN_LEFT=[];
let state={{month:'jun',date:null,pax:2,tier:'mid',esim:false,ins:false,fly:false,own:false,skip:false,trip:[]}};
// URL params: ?i=milos:4:c:b,ios:3&m=aug&pax=2&tier=mid
(function(){{
  const q=new URLSearchParams(location.search);
  try{{const saved=localStorage.getItem('tc-state');if(saved&&!q.get('i')){{state=JSON.parse(saved);}}}}catch(e){{}}
  if(q.get('plan')){{
    const keys=[...new Set(q.get('plan').split(','))].filter(k=>ISL[k]);
    // groups that can be one ferry trip; cost the biggest, note the rest
    const groups=[];keys.forEach(k=>{{const g=groups.find(g=>g.every(x=>pairOK(x,k)));g?g.push(k):groups.push([k]);}});
    groups.sort((a,b)=>b.length-a.length);
    const pick=groups[0]||[];PLAN_LEFT=groups.slice(1).flat();
    // ferry order: start nearest the mainland port, then the nearest next island
    const gate=k=>gateOf(k)||ISL[k];const left=pick.slice(),ord=[];
    if(left.length){{left.sort((a,b)=>haversine(gate(a),ISL[a])-haversine(gate(b),ISL[b]));ord.push(left.shift());
      while(left.length){{const c=ord[ord.length-1];left.sort((a,b)=>haversine(ISL[c],ISL[a])-haversine(ISL[c],ISL[b]));ord.push(left.shift());}}}}
    state.trip=ord.map(k=>({{k,n:Math.min(14,Math.max(1,ISL[k].days||3)),v:'',b:false}}));
  }}
  if(q.get('i')){{
    const trip=q.get('i').split(',').map(s=>{{const p=s.split(':');
      return ISL[p[0]]?{{k:p[0],n:Math.min(14,Math.max(1,parseInt(p[1])||3)),v:p.includes('c')?'c':(p.includes('m')?'m':''),b:p.includes('b')}}:null;}}).filter(Boolean);
    if(trip.length){{state.trip=trip;}}
  }}
  if(q.get('m')&&CFG.season_room[q.get('m')])state.month=q.get('m');
  if(q.get('pax'))state.pax=Math.min(8,Math.max(1,parseInt(q.get('pax'))||2));
  if(q.get('rooms'))state.rooms=Math.min(8,Math.max(1,parseInt(q.get('rooms'))||0))||null;
  if(['budget','mid','comfort'].includes(q.get('tier')))state.tier=q.get('tier');
  if(state.date&&!/^\d{{4}}-\d{{2}}-\d{{2}}$/.test(state.date))state.date=null;
  if(/^\d{{4}}-\d{{2}}-\d{{2}}$/.test(q.get('d')||''))state.date=q.get('d');
  if(q.get('noneu')==='1'||state.nonEU){{state.esim=true;state.ins=true;}}delete state.nonEU;
  if(q.get('esim')==='1')state.esim=true;if(q.get('ins')==='1')state.ins=true;
  {{const ts=tripStart();if(!ts||ts<new Date(Date.now()-864e5))state.date=null;
   else{{const mk=MKEYS[ts.getMonth()];if(CFG.season_room[mk])state.month=mk;}}}}
  if(!CFG.season_room[state.month])state.month='jun';
  state.trip=(state.trip||[]).filter(t=>ISL[t.k]);
  if(q.get('fly')==='1')state.fly=true;
  if(q.get('veh')==='own'){{state.own=true;state.fly=false;}}
  if(q.get('skip')==='1')state.skip=true;
  state.fly=!!state.fly;state.own=!!state.own;state.skip=!!state.skip;if(state.own)state.fly=false;
  delete state.step;
  state.trip.forEach(t=>{{if(t.v===undefined)t.v=t.c?'c':'';delete t.c;}});
}})();
let DMODE=!!state.date;
function sync(){{
  try{{localStorage.setItem('tc-state',JSON.stringify(state));}}catch(e){{}}
  const i=state.trip.map(t=>t.k+':'+t.n+(t.v?':'+t.v:'')+(t.b?':b':'')).join(',');
  history.replaceState(null,'','?i='+i+'&m='+state.month+'&pax='+state.pax+'&tier='+state.tier+(state.fly?'&fly=1':'')+(state.own?'&veh=own':'')+(state.skip?'&skip=1':'')+(state.rooms?'&rooms='+state.rooms:'')+(state.esim?'&esim=1':'')+(state.ins?'&ins=1':'')+(state.date?'&d='+state.date:''));
  // One trip_cost_run per finished estimate (debounced): which islands people
  // actually price, for how long, in which month, at which tier.
  try{{clearTimeout(window._tcEv);window._tcEv=setTimeout(function(){{
    if(typeof gtag!=='function'||!state.trip.length)return;
    gtag('event','trip_cost_run',{{islands:state.trip.map(t=>t.k).join(','),
      nights:state.trip.reduce((a,t)=>a+(t.n||0),0),stops:state.trip.length,
      month:state.month,tier:state.tier,pax:state.pax}});}},1200);}}catch(e){{}}
}}

// per-tier room price for an island in the selected month
function roomNight(k,i){{return ISL[k].room[state.tier]*(i===undefined?seas(CFG.season_room,state.month):seasAt(CFG.season_room,i));}}
// Two travellers per double room; 3 pax = 2 rooms, 8 pax = 4. Applied to the
// rooms line, smart swaps and the Booking link (no_rooms) alike.
function roomsFor(p){{return roomsN();}}
// Rooms follow two-per-room until the visitor sets them (1 to 4 people a room).
function roomsAuto(){{return Math.max(1,Math.ceil(state.pax/2));}}
function roomsN(){{const lo=Math.ceil(state.pax/4),hi=state.pax;return state.rooms?Math.min(hi,Math.max(lo,state.rooms)):roomsAuto();}}
function occs(){{const r=roomsN(),q=Math.floor(state.pax/r),x=state.pax%r;return Array.from({{length:r}},(_,i)=>q+(i<x?1:0));}}
// price of the party's rooms in double-room units: a triple ~1.3, a quad ~1.5 of a double
function roomMult(){{return occs().reduce((a,n)=>a+(n<=2?1:n===3?1.3:1.5),0);}}
const pw=n=>n===1?T.p1w:T.pNw, rw=n=>n===1?T.r1w:T.rNw;
function roomDesc(){{const o=occs(),mx=Math.max(...o);const kind=mx===3?T.triple:mx===4?T.quad:'';
  return `${{o.length}} ${{rw(o.length)}}, ${{state.pax}} ${{pw(state.pax)}}${{kind?' ('+kind+')':''}}`;}}
function mealDay(k){{const m=ISL[k].meal;return state.tier==='budget'?m*CFG.meal_budget:state.tier==='comfort'?m*CFG.meal_comfort:m;}}

// ---------------- render ----------------
function render(){{
  document.getElementById('tc-pax').textContent=state.pax;
  {{const r=roomsN();document.getElementById('tc-rooms').textContent=r;
   document.getElementById('tc-rhint').textContent=state.rooms&&r!==roomsAuto()?roomDesc():T.auto_r;
   document.querySelectorAll('#tc-extras .tc-tg').forEach(b=>{{const on=!!state[b.dataset.x];b.classList.toggle('on',on);b.setAttribute('aria-checked',String(on));}});}}
  const _di=document.getElementById('tc-date');if(_di&&_di.value!==(state.date||''))_di.value=state.date||'';
  {{const dm=DMODE||!!state.date;
   document.querySelectorAll('#tc-when button').forEach(b=>b.classList.toggle('on',(b.dataset.w==='d')===dm));
   document.getElementById('tc-months').hidden=dm;if(_di)_di.hidden=!dm;
   if(!dm)document.getElementById('tc-dhint').textContent='';}}
  document.querySelectorAll('#tc-months .tc-chip').forEach(c=>c.classList.toggle('on',c.dataset.m===state.month));
  document.querySelectorAll('#tc-tiers .tc-chip').forEach(c=>c.classList.toggle('on',c.dataset.t===state.tier));
  {{const f0=state.trip[0],l0=state.trip[state.trip.length-1];
   const canFly=!!(state.trip.length&&(ISL[f0.k].air||ISL[l0.k].air));
   const cur=state.skip?'skip':(state.own?'car':(state.fly?'fly':'ferry'));
   const roadTrip=!!(state.trip.length&&LOCAL_PORTS[f0.k]&&isRoad(LOCAL_PORTS[f0.k].f)&&LOCAL_PORTS[l0.k]&&isRoad(LOCAL_PORTS[l0.k].f));
   document.querySelectorAll('#tc-gt .tc-chip').forEach(o=>{{o.classList.toggle('on',o.dataset.gt===cur);
     if(o.dataset.gt==='ferry')o.textContent=roadTrip?T.gt_bus:T.gt_ferry_c;
     if(o.dataset.gt==='car')o.textContent=roadTrip?T.gt_mycar:T.gt_car_c;
     if(o.dataset.gt==='fly'){{o.hidden=roadTrip;o.classList.toggle('off',!canFly);o.title=canFly?T.gt_fly_s:T.gt_fly_off;}}}});}}
  const sR=CFG.season_room[state.month],sC=CFG.season_car[state.month];
  let h='';
  if(!state.trip.length){{
    const img=k=>ISL[k]&&ISL[k].img?`<img src="${{ISL[k].img}}" alt="" loading="lazy">`:'<i class="ph"></i>';
    document.getElementById('tc-route').innerHTML=`<div class="tc-start"><h3>${{T.start_h}}</h3><p>${{T.start_p}}</p><div class="tc-pres">`+
      PRESETS.map((p,j)=>`<button type="button" class="tc-pre" data-preset="${{j}}">${{img(p.t[1][0])}}<span><b>${{T[p.n]}}</b>${{p.t.map(x=>iname(x[0])).join(' · ')}} · ${{p.t.reduce((a,x)=>a+x[1],0)}} ${{T.nights}}</span></button>`).join('')+`</div></div>`;
    document.getElementById('tc-quick').innerHTML='';
    document.getElementById('tc-summary').innerHTML=`<div class="tc-k">${{T.estimate}}</div><div class="tc-pp2" style="margin-top:6px">${{T.empty_trip}}</div>`;
    {{const st=document.getElementById('tc-stick');if(st)st.classList.remove('on');}}
    renderSwaps();sync();return;
  }}
  const first=state.trip[0].k,last=state.trip[state.trip.length-1].k;
  const flyIn=state.fly&&!state.own&&ISL[first].air,flyOut=state.fly&&!state.own&&ISL[last].air;
  if(flyIn){{
    h+=`<div class="tc-leg"><span class="l">✈</span> ${{GATES.Piraeus[LANG].replace(/\s*\(.*\)/,'')}} (ATH) — ${{T.departure}}<span class="fp">€${{rnd(flightFare(first))}}${{PP}}</span></div>`;
  }}else{{
    const dep=legInfo('M',first);
    h+=`<div class="tc-leg"><span class="l">🛳</span> ${{dep.label||''}} — ${{T.departure}} ${{(dep.fly&&!state.own)?'<span class="hint">'+T.fly_hint+'</span>':''}}<span class="fp">${{(dep.road&&!state.own&&dep.bus)?'🚌 €'+dep.bus+PP:fareTxt(dep.f)}}${{(state.own&&carFee(dep.f)&&!NO_CAR[first])?' + 🚗 €'+Math.round(carFee(dep.f)):''}}</span></div>`;
  }}
  state.trip.forEach((t,i)=>{{
    const isl=ISL[t.k],rn=roomNight(t.k,i),ld=legDates(i);
    const guide=(LANG==='el'?'/el':'')+'/island/'+t.k+'/';
    const open=OPEN.has(t.k);
    const vlab={{'':T.veh_walk,m:T.veh_scoot,c:T.veh_hire}}[t.v||''];
    const sp=x=>[x.split(' ')[0],x.split(' ').slice(1).join(' ')];
    const vbtn=isl.car?(state.own?`<button type="button" class="tc-vc" disabled title="${{T.veh_ownc_t}}">${{sp(T.veh_ownc)[0]}}<span class="vl"> ${{sp(T.veh_ownc)[1]}}</span></button>`
      :`<button type="button" class="tc-vc" data-a="vc" data-i="${{i}}" title="${{T.cyc_t}}">${{sp(vlab)[0]}}<span class="vl"> ${{sp(vlab)[1]}}</span></button>`):'';
    h+=`<div class="tc-row${{open?' open':''}}">
      <div class="tc-rh" data-a="tog" data-i="${{i}}" role="button" tabindex="0" aria-expanded="${{open}}" title="${{T.row_t}}">
        ${{isl.img?`<img src="${{isl.img}}" alt="" loading="lazy">`:'<i class="ph"></i>'}}
        <div class="tc-rn"><b>${{iname(t.k)}}<span class="chev" aria-hidden="true">▾</span></b><small>${{eur(rnd(rn*roomMult()))}}${{T.per_night}}${{ld?' · '+fmtD(ld[0])+' – '+fmtD(ld[1]):''}}${{isl.boat?' · <i>'+(t.b?'✓ ':'⛵ ')+T.boat_avail+'</i>':''}}</small></div>
      </div>
      <span class="tc-n"><button type="button" data-a="n-" data-i="${{i}}" aria-label="${{(LANG==='el'?'Μία νύχτα λιγότερη: ':'One night fewer: ')+iname(t.k)}}">−</button><b>${{t.n}}</b><span class="tc-nl">${{t.n===1?T.night:T.nights}}</span><button type="button" data-a="n+" data-i="${{i}}" aria-label="${{(LANG==='el'?'Μία νύχτα ακόμα: ':'One more night: ')+iname(t.k)}}">+</button></span>
      ${{vbtn}}
      <button class="tc-x" data-a="rm" data-i="${{i}}" title="${{T.remove}}">✕</button>
    </div>`;
    if(open){{h+=`<div class="tc-exp">
      ${{isl.boat?`<div><button type="button" role="switch" aria-checked="${{t.b?'true':'false'}}" class="tc-sw ${{t.b?'on':''}}" data-a="boat" data-i="${{i}}"><span class="s" aria-hidden="true"></span> ${{LANG==='el'?(isl.boat.nel||T.boat_day):(isl.boat.n||T.boat_day)}}</button><span class="amt">€${{isl.boat.pp}}${{PP}}</span></div>`:''}}
      <div>${{T.rooms_l}}<a href="${{bookUrl(i)}}" target="_blank" rel="noopener sponsored">${{T.see_prices}}</a></div>
      <div>${{T.guide_l.replace('{{isl}}',iname(t.k))}}<a href="${{guide}}">${{T.open_l}}</a></div></div>`;}}
    if(state.own&&NO_CAR[t.k])h+=`<div class="tc-warn">🚫 ${{T.no_car_note.replace('{{isl}}',iname(t.k))}}</div>`;
    if(!state.own&&!t.v&&isl.cn>=4&&isl.car)h+=`<div class="tc-warn">${{T.carless_note.replace('{{n}}',iname(t.k)).replace('{{p}}',Math.round((CFG.carless_central_premium-1)*100))}}</div>`;
    const next=state.trip[i+1];
    if(next){{const li=legInfo(t.k,next.k);
      h+=li.road?`<div class="tc-leg"><span class="l">🚗</span> ${{T.road_to}} ${{toName(next.k)}} <small>(${{li.label}})</small><span class="fp">${{state.own?T.by_road:'🚌 €'+li.bus+PP}}</span></div>`:`<div class="tc-leg"><span class="l">⛴</span> ${{T.ferry_to}} ${{toName(next.k)}}${{li.label?' <small>('+li.label+')</small>':''}} ${{(li.fly&&!state.own)?'<span class="hint">'+T.fly_hint+'</span>':''}}<span class="fp">${{fareTxt(li.f)}}${{(state.own&&carFee(li.f)&&!NO_CAR[next.k]&&!NO_CAR[t.k])?' + 🚗 €'+Math.round(carFee(li.f)):''}}</span></div>`;}}
  }});
  if(flyOut){{
    h+=`<div class="tc-leg"><span class="l">✈</span> ${{T.back_to}} ${{GATES.Piraeus[LANG].replace(/\s*\(.*\)/,'')}} (ATH)<span class="fp">€${{rnd(flightFare(last))}}${{PP}}</span></div>`;
  }}else{{
    const ret=legInfo(last,'M');
    h+=`<div class="tc-leg"><span class="l">🛳</span> ${{T.back_to}} ${{ret.label||''}}<span class="fp">${{(ret.road&&!state.own&&ret.bus)?'🚌 €'+ret.bus+PP:fareTxt(ret.f)}}${{(state.own&&carFee(ret.f)&&!NO_CAR[last])?' + 🚗 €'+Math.round(carFee(ret.f)):''}}</span></div>`;
  }}
  if(PLAN_LEFT.length){{const nm=PLAN_LEFT.map(iname).join(', ');
    h=`<div class="tc-plan">ℹ️ <span>${{T.plan_sep.replace('{{isl}}','<b>'+nm+'</b>')}}</span><a href="?plan=${{PLAN_LEFT.join(',')}}">${{T.plan_other}}</a></div>`+h;}}
  document.getElementById('tc-route').innerHTML=h;
  renderSwaps();

  // quick-add buttons
  const inTrip=k=>state.trip.some(t=>t.k===k);
  const quickKeys=state.trip.length
    ?Object.keys(ISL).filter(k=>!inTrip(k)&&nearTrip(k))
      .sort((a,b)=>Math.min(...state.trip.map(t=>haversine(ISL[t.k],ISL[a])))-Math.min(...state.trip.map(t=>haversine(ISL[t.k],ISL[b])))).slice(0,3)
    :['santorini','milos','naxos'];
  document.getElementById('tc-quick').innerHTML=quickKeys
    .map(k=>`<button class="tc-addbtn" data-add="${{k}}">+ ${{iname(k)}}</button>`).join(' ');

  // ---------------- totals (single typical figures) ----------------
  const nightsTotal=state.trip.reduce((a,t)=>a+t.n,0);
  let tot=0,li='',csumAll=0;
  const GRP={{'⛴':'tr','🚌':'tr','✈':'tr','🛏':'rooms','🚗':'car','⛽':'fuel','🚙':'car','⛵':'boat','🍴':'food','📶':'x','🛡':'x'}};
  const line=(ic,lbl,small,amt,book,url,nc)=>`<div class="tc-li${{nc?' nc':''}}"${{nc?'':` data-amt="${{amt}}" data-g="${{GRP[ic]||ic}}"`}}><span>${{ic}}</span><span class="lbl">${{lbl}}<small>${{nc?'<b>'+T.not_counted+'</b> · ':''}}${{small}}</small></span><span class="amt">${{eur(rnd(amt))}}</span>${{book?`<a class="bk" href="${{url}}" target="_blank" rel="noopener sponsored">${{book}}</a>`:''}}</div>`;
  const SK=state.skip;  // transport already booked: keep the lines, leave them out of the total
  // ferries
  let fsum=0;const legs=[...(flyIn?[]:[['M',first]]),...state.trip.slice(0,-1).map((t,i)=>[t.k,state.trip[i+1].k]),...(flyOut?[]:[[last,'M']])];
  legs.forEach(([a,b])=>{{fsum+=mid(legInfo(a,b).f)*state.pax;}});
  if(legs.length){{
    const portOf=k=>{{if(LOCAL_PORTS[k])return LOCAL_PORTS[k][LANG];const g=gateOf(k);return g?g[LANG]:T.ionian_gate_s;}};
    const ports=[...new Set(legs.filter(([a,b])=>(a==='M'||b==='M')&&!legInfo(a,b).road).map(([a,b])=>portOf(a==='M'?b:a)))];
    const portsTxt=ports.length?`${{T.from_port}} ${{ports.join(' & ')}} · `:'';
    let fast=0;legs.forEach(([a,b])=>{{const l=legInfo(a,b);if(l.road)return;const m=mid(l.f);fast+=(m>=20?m*1.8:m)*state.pax;}});
    const fastTxt=(fast-fsum>=20)?'<br>⚡ '+T.fast_note.replace('{{x}}',eur(rnd(fast))):'';
    if(fsum>0){{li+=line('⛴',T.li_ferries,`${{portsTxt}}${{legs.filter(([a,b])=>!legInfo(a,b).road).length}} ${{T.li_legs}} × ${{state.pax}} ${{pw(state.pax)}}${{fastTxt}}`,fsum,null,null,SK);if(!SK)tot+=fsum;}}}}
  {{const rl=legs.filter(([a,b])=>{{const l=legInfo(a,b);return l.road&&l.bus;}});
   if(rl.length&&!state.own){{const bs=rl.reduce((x,[a,b])=>x+legInfo(a,b).bus,0)*state.pax;
     li+=line('🚌',T.li_bus,`${{rl.length}} ${{T.li_legs}} × ${{state.pax}} ${{pw(state.pax)}}`,bs,null,null,SK);if(!SK)tot+=bs;}}}}
  if(flyIn||flyOut){{const fl=((flyIn?flightFare(first):0)+(flyOut?flightFare(last):0))*state.pax;
    li+=line('✈',T.li_flights,`${{(flyIn?1:0)+(flyOut?1:0)}} × ${{state.pax}} ${{pw(state.pax)}}`,fl,null,null,SK);if(!SK)tot+=fl;}}
  // rooms
  let rsum=0;
  state.trip.forEach((t,i)=>{{const rn=roomNight(t.k,i);
    const mult=(!state.own&&!t.v&&ISL[t.k].cn>=4&&ISL[t.k].car)?CFG.carless_central_premium:1;
    rsum+=rn*t.n*mult*roomMult();}});
  li+=line('🛏',`${{T.li_rooms}} — ${{nightsTotal}} ${{T.nights}}`,roomDesc()+' · '+state.trip.map(t=>`${{iname(t.k)}} ${{t.n}}${{(!state.own&&!t.v&&ISL[t.k].cn>=4&&ISL[t.k].car)?' '+T.central:''}}`).join(' · '),rsum,null,null);
  tot+=rsum;
  // car + fuel
  if(state.own){{
    // Your own car rides every ferry leg. Vehicle fee ≈ 2.3× the passenger fare,
    // clamped to real-world car-deck pricing (short hop ≥ €25, long haul ≤ €130).
    const carLegs=[['M',first],...state.trip.slice(0,-1).map((t,i)=>[t.k,state.trip[i+1].k]),[last,'M']];
    const paidLegs=carLegs.filter(([x,y])=>!NO_CAR[x]&&!NO_CAR[y]&&carFee(legInfo(x,y).f)>0);
    const cfSum=paidLegs.reduce((a,[x,y])=>a+carFee(legInfo(x,y).f),0);
    if(paidLegs.length){{li+=line('🚙',T.li_carferry,`${{T.carferry_s}} ${{paidLegs.length}} ${{T.li_legs}}`,cfSum,null,null,SK);if(!SK)tot+=cfSum;}}
    const fuelNights=state.trip.reduce((a,t)=>a+(NO_CAR[t.k]?0:t.n),0);
    const fuel=fuelNights*CFG.fuel_per_day;
    if(fuel){{li+=line('⛽',T.li_fuel,`€${{CFG.fuel_per_day}}/${{LANG==='el'?'μέρα':'day'}} × ${{fuelNights}} ${{T.days}}`,fuel,null);tot+=fuel;}}
  }}else{{
  csumAll=0;let csum=0,cd=0,fuelSum=0;
  state.trip.forEach((t,i)=>{{if(t.v&&ISL[t.k].car){{const q=vehQty(t.v);csum+=ISL[t.k].car*seasAt(CFG.season_car,i)*(t.v==='m'?(CFG.moto_factor||0.55):1)*t.n*q;cd+=t.n;
    fuelSum+=(t.v==='m'?Math.round(CFG.fuel_per_day*0.4):CFG.fuel_per_day)*t.n*q;}}}});
  csumAll=csum+fuelSum;
  if(cd){{li+=line('🚗',`${{T.li_vehicle}} — ${{cd}} ${{T.days}}`,state.trip.filter(t=>t.v&&ISL[t.k].car).map(t=>iname(t.k)+' '+(vehQty(t.v)>1?vehQty(t.v)+'× ':'')+(t.v==='m'?'🛵':'🚗')).join(' · '),csum,null,null);tot+=csum;
    li+=line('⛽',T.li_fuel,`🚗 €${{CFG.fuel_per_day}} · 🛵 €${{Math.round(CFG.fuel_per_day*0.4)}} /${{LANG==='el'?'μέρα':'day'}}`,fuelSum,null);tot+=fuelSum;}}
  }}
  // boat days
  let bsum=0,boats=[];
  state.trip.forEach(t=>{{const b=ISL[t.k].boat;if(b&&t.b){{bsum+=b.pp*state.pax;boats.push(LANG==='el'?b.nel:b.n);}}}});
  if(boats.length){{li+=line('⛵',T.li_boat,boats.join(' · ')+' — '+T.boat_rec,bsum,null);tot+=bsum;}}
  // food
  let msum=0;
  state.trip.forEach(t=>{{msum+=mealDay(t.k)*state.pax*t.n;}});
  li+=line('🍴',T.li_food,`${{state.trip.length>1?'≈ ':''}}${{eur(Math.round(msum/(state.pax*nightsTotal)))}} ${{T.food_s}}`,msum,null);
  tot+=msum;
  // non-EU extras
  if(state.esim){{const esim=state.pax*18;li+=line('📶',T.li_esim,`${{state.pax}}× ${{T.esim_s}}<br>${{T.eu_roam}}`,esim,T.book_esim,'https://yesim.tech/country/greece/');tot+=esim;}}
  if(state.ins){{const ins=state.pax*(nightsTotal+1)*3;li+=line('🛡',T.li_insurance,`${{state.pax}}× ${{nightsTotal+1}} ${{T.ins_days}}`,ins,null);tot+=ins;}}

  const _ts=tripStart();let whenTxt=T.months[state.month];
  if(_ts){{const _e=new Date(_ts);_e.setDate(_e.getDate()+nightsTotal);whenTxt=fmtD(_ts)+' – '+fmtD(_e);
    document.getElementById('tc-dhint').textContent=T.d_hint.replace('{{n}}',nightsTotal).replace('{{d}}',fmtD(_e));}}
  else if(DMODE)document.getElementById('tc-dhint').textContent='';
  document.getElementById('tc-summary').innerHTML=`
    <div class="tc-bh"><div class="tc-k">${{nightsTotal}} ${{T.nights}} · ${{state.pax}} ${{pw(state.pax)}} · ${{roomsN()}} ${{rw(roomsN())}} · ${{whenTxt}}</div>
    <div class="tc-big">${{eur(rnd(tot))}}</div>
    <div class="tc-pp2">${{eur(rnd(tot/state.pax))}} ${{T.pp}} · ${{({{budget:T.tier_budget,mid:T.tier_mid,comfort:T.tier_comfort}})[state.tier]}}<br><small>${{state.fly?T.total_fly:T.total}}</small></div></div>
    <div class="tc-bb">${{li}}
    <div class="tc-ctas">
      <a class="tc-cta f" href="https://www.ferryhopper.com/${{LANG==='el'?'el/':'en/'}}" target="_blank" rel="noopener sponsored">${{T.cta_ferry}}</a>
      <a class="tc-cta c" href="https://www.discovercars.com/?a_aid=antaran2" target="_blank" rel="noopener sponsored">${{T.cta_car}}</a>
      <p class="aff-note"><a href="${{LANG==='el'?'/el/privacy/#affiliate':'/privacy/#affiliate'}}">${{T.aff_note}}</a></p>
    </div>
    <details class="tc-assume"><summary style="cursor:pointer;font-weight:800;color:#076880">${{T.assume.split('</b>')[0].replace('<b>','')}}</summary><div style="margin-top:6px">${{(T.assume.split('</b>')[1]||'').replace('{{month}}',T.months[state.month])}}</div><div class="tc-honest">${{T.honest}}</div></details></div>`;
  {{const COL={{rooms:'#0B8FAC',food:'#E8522A',tr:'#3D8B6F',car:'#C98A00',fuel:'#E3B04B',boat:'#8A7AA0',x:'#7A8794'}};
   const ls=[...document.querySelectorAll('#tc-summary .tc-li[data-amt]')],sum={{}},cnt={{}};
   ls.forEach(l=>{{const g=l.dataset.g;sum[g]=(sum[g]||0)+(+l.dataset.amt);cnt[g]=(cnt[g]||0)+1;}});
   const seen=new Set();ls.forEach(l=>{{const g=l.dataset.g;if(seen.has(g)||!tot)return;seen.add(g);
     const pc=Math.round(sum[g]/tot*100);
     l.insertAdjacentHTML('beforeend',`<div class="tr"><i style="width:${{Math.max(2,pc)}}%;background:${{COL[g]||'#7A8794'}}"></i><em>${{pc}}%</em></div>`);}});}}
  {{const st=document.getElementById('tc-stick');if(st){{st.classList.add('on');
    // Hide the bar while the full estimate itself is on screen.
    if(!window._tcIO&&window.IntersectionObserver){{window._tcIO=new IntersectionObserver(es=>{{es.forEach(e=>st.classList.toggle('seen',e.isIntersecting));}},{{threshold:0.15}});window._tcIO.observe(document.getElementById('tc-summary'));}}
    document.getElementById('tc-stick-v').textContent=eur(rnd(tot));
    document.getElementById('tc-stick-s').textContent=`${{state.pax}} ${{pw(state.pax)}} · ${{nightsTotal}} ${{T.nights}}`;}}}}
  sync();
}}

function renderSwaps(){{
  const box=document.getElementById('tc-swaps');if(!box)return;
  if(!state.trip.length){{box.innerHTML='';return;}}
  const inTrip=k=>state.trip.some(t=>t.k===k);
  const byStop={{}};
  state.trip.forEach((cur,i)=>{{
    if(i===0)return; // first island is the user's anchor choice — never suggest swapping it
    const v0=cur.v,curStay=stayCost(cur.k,i,v0),curTot=ISL[cur.k].tot,curB=ISL[cur.k].b;
    let save=null,up=null;
    Object.keys(ISL).forEach(k=>{{
      if(inTrip(k)||ISL[k].g!==ISL[cur.k].g||!fitsExcept(i,k))return;
      const v=(v0&&ISL[k].car)?v0:'';
      const dM=Math.round(stayCost(k,i,v)-curStay),dT=+(ISL[k].tot-curTot).toFixed(1),dB=+(ISL[k].b-curB).toFixed(1);
      if(dM<=-60&&dT>=-0.4){{if(!save||dM<save.dM)save={{i,k,dM,dT,dB,kind:'save',score:-dM}};}}
      if(dT>=0.2&&dM<=150){{if(!up||dT>up.dT||(dT===up.dT&&dM<up.dM))up={{i,k,dM,dT,dB,kind:'up',score:dT*250-Math.max(0,dM)}};}}
    }});
    const best=[save,up].filter(Boolean).sort((a,b)=>b.score-a.score)[0];
    if(best)byStop[i]=best;
  }});
  const sug=Object.values(byStop).sort((a,b)=>b.score-a.score).slice(0,3);
  if(!sug.length){{box.innerHTML='';return;}}
  const chips=sug.map(s=>{{
    const money=s.dM<0
      ?`<b style="color:#2E7D32">${{T.swap_save}} ${{eur(Math.abs(s.dM))}}</b>`
      :`<b style="color:#B26A00">+${{eur(s.dM)}}</b>`;
    const parts=[money];
    if(Math.abs(s.dT)>=0.1)parts.push(`⭐ ${{T.swap_overall}} ${{s.dT>0?'+':''}}${{s.dT.toFixed(1)}}`);
    if(Math.abs(s.dB)>=0.3)parts.push(`🏖 ${{T.swap_beach}} ${{s.dB>0?'+':''}}${{s.dB.toFixed(1)}}`);
    return `<div class="tc-swap">
      <span class="tc-swap-t"><b>${{iname(s.k)}}</b> <small>${{T.swap_instead}} ${{iname(state.trip[s.i].k)}}</small></span>
      <span class="tc-swap-d">${{parts.join(' · ')}}</span>
      <button class="tc-swap-b" data-swap="${{s.i}}:${{s.k}}">${{T.swap_apply}} ⇄</button>
    </div>`;
  }}).join('');
  box.innerHTML=`<div class="tc-ctrl tc-swaps-box">
    <h3 style="margin-bottom:2px">${{T.swaps_title}}</h3>
    <div style="font-size:12.5px;color:var(--ink-4,#687482);margin-bottom:10px">${{T.swaps_sub}}</div>
    ${{chips}}</div>`;
}}

// ---------------- events ----------------
document.getElementById('tc-months').addEventListener('click',e=>{{const c=e.target.closest('.tc-chip');if(c){{state.month=c.dataset.m;state.date=null;render();}}}});
document.getElementById('tc-when').addEventListener('click',e=>{{const b=e.target.closest('[data-w]');if(!b)return;
  DMODE=b.dataset.w==='d';if(!DMODE)state.date=null;render();
  if(DMODE){{const d=document.getElementById('tc-date');try{{d.showPicker&&d.showPicker();}}catch(_){{}}d.focus();}}}});
document.getElementById('tc-date').addEventListener('change',e=>{{const v=e.target.value;
  state.date=/^\d{{4}}-\d{{2}}-\d{{2}}$/.test(v)?v:null;
  const ts=tripStart();if(ts){{const mk=MKEYS[ts.getMonth()];if(CFG.season_room[mk])state.month=mk;}}
  render();}});
document.getElementById('tc-tiers').addEventListener('click',e=>{{const c=e.target.closest('.tc-chip');if(c){{state.tier=c.dataset.t;render();}}}});
document.getElementById('tc-extras').addEventListener('click',e=>{{const b=e.target.closest('[data-x]');if(!b)return;const k=b.dataset.x;state[k]=!state[k];render();}});
document.getElementById('tc-rm-minus').addEventListener('click',()=>{{state.rooms=Math.max(Math.ceil(state.pax/4),roomsN()-1);render();}});
document.getElementById('tc-rm-plus').addEventListener('click',()=>{{state.rooms=Math.min(state.pax,roomsN()+1);render();}});
document.getElementById('tc-gt').addEventListener('click',e=>{{
  const o=e.target.closest('.tc-chip');if(!o||o.classList.contains('off'))return;
  const g=o.dataset.gt;state.skip=g==='skip';state.own=g==='car';state.fly=g==='fly';
  render();}});
document.getElementById('tc-save').addEventListener('click',e=>{{
  let sl=[];try{{sl=JSON.parse(localStorage.getItem('islandShortlist')||'[]');}}catch(_){{}}
  state.trip.forEach(t=>{{if(!sl.includes(t.k))sl.push(t.k);}});
  try{{localStorage.setItem('islandShortlist',JSON.stringify(sl));}}catch(_){{}}
  e.currentTarget.textContent=T.saved_isl;
  try{{if(typeof gtag==='function')gtag('event','trip_saved',{{islands:state.trip.map(t=>t.k).join(',')}});}}catch(_){{}}}});
document.getElementById('tc-pax-minus').addEventListener('click',()=>{{state.pax=Math.max(1,state.pax-1);render();}});
document.getElementById('tc-pax-plus').addEventListener('click',()=>{{state.pax=Math.min(8,state.pax+1);render();}});
document.getElementById('tc-route').addEventListener('click',e=>{{
  const el=e.target.closest('[data-a]');if(!el)return;const i=+el.dataset.i,t=state.trip[i];
  if(el.dataset.a==='n-')t.n=Math.max(1,t.n-1);
  else if(el.dataset.a==='n+')t.n=Math.min(14,t.n+1);
  else if(el.dataset.a==='veh'){{if(el.dataset.v==='own'){{state.own=true;state.fly=false;}}else{{state.own=false;t.v=el.dataset.v;}}}}
  else if(el.dataset.a==='vc')t.v={{'':'m',m:'c',c:''}}[t.v||''];
  else if(el.dataset.a==='tog'){{OPEN.has(t.k)?OPEN.delete(t.k):OPEN.add(t.k);}}
  else if(el.dataset.a==='boat')t.b=!t.b;
  else if(el.dataset.a==='rm')state.trip.splice(i,1);
  render();}});
document.getElementById('tc-route').addEventListener('keydown',e=>{{const el=e.target.closest('[data-a="tog"]');if(el&&(e.key==='Enter'||e.key===' ')){{e.preventDefault();el.click();}}}});
document.getElementById('tc-route').addEventListener('click',e=>{{const b=e.target.closest('[data-preset]');if(!b)return;
  const p=PRESETS[+b.dataset.preset];state.trip=p.t.map(x=>({{k:x[0],n:x[1],v:'',b:false}}));render();}});
document.getElementById('tc-quick').addEventListener('click',e=>{{const b=e.target.closest('[data-add]');
  if(b&&!state.trip.some(t=>t.k===b.dataset.add)){{state.trip.push({{k:b.dataset.add,n:3,v:'',b:false}});render();}}}});
document.getElementById('tc-swaps').addEventListener('click',e=>{{const b=e.target.closest('[data-swap]');if(!b)return;
  const [i,k]=b.dataset.swap.split(':');const s=state.trip[+i];if(!s||state.trip.some(x=>x.k===k))return;
  s.k=k;if(!ISL[k].car)s.v='';render();}});

// island search autocomplete
const sIn=document.getElementById('tc-search'),sUl=document.getElementById('tc-sug');
function norm(s){{return s.toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'');}}
function distTo(k){{return state.trip.length?Math.min(...state.trip.map(t=>haversine(ISL[t.k],ISL[k]))):0;}}
// a name in full first, then names that start with it: 'thira' is Santorini before Kythira
function rank(k,q){{const w=[norm(ISL[k].n),norm(ISL[k].nel),...(q.length>2?norm(ISL[k].al).split(' '):[])];return w.includes(q)?0:w.some(x=>x.startsWith(q))?1:2;}}
function renderSug(){{
  const q=norm(sIn.value.trim());
  const pool=Object.keys(ISL).filter(k=>!state.trip.some(t=>t.k===k));
  const raw=q?pool.filter(k=>norm(ISL[k].n).includes(q)||norm(ISL[k].nel).includes(q)||(q.length>2&&norm(ISL[k].al).split(' ').some(w=>w.startsWith(q)))):pool;
  let hits=raw.filter(nearTrip);
  hits=q
    ?hits.sort((a,b)=>rank(a,q)-rank(b,q)||distTo(a)-distTo(b))
    :hits.sort((a,b)=>distTo(a)-distTo(b)||iname(a).localeCompare(iname(b), LANG));
  let html=hits.map(k=>`<button type="button" data-k="${{k}}">${{iname(k)}} <small style="color:var(--ink-4,#687482)">${{GNAME[ISL[k].g]||ISL[k].g}}</small></button>`).join('');
  if(raw.length&&!hits.length)html=`<div style="cursor:default;color:var(--ink-4,#687482);font-weight:600;font-size:12px">${{T.add_far}}</div>`;
  sUl.innerHTML=html;
  sUl.style.display=html?'block':'none';
}}
sIn.addEventListener('input',renderSug);
sIn.addEventListener('focus',renderSug);
// Keyboard: ↓ into the list, ↑/↓ through it, Enter in the box adds the first match, Esc closes.
sIn.addEventListener('keydown',e=>{{const f=sUl.querySelector('[data-k]');
  if(e.key==='ArrowDown'&&f){{e.preventDefault();f.focus();}}
  else if(e.key==='Enter'&&f&&sIn.value.trim()){{e.preventDefault();f.click();}}
  else if(e.key==='Escape')sUl.style.display='none';}});
sUl.addEventListener('keydown',e=>{{const it=[...sUl.querySelectorAll('[data-k]')],i=it.indexOf(document.activeElement);
  if(e.key==='ArrowDown'&&i<it.length-1){{e.preventDefault();it[i+1].focus();}}
  else if(e.key==='ArrowUp'){{e.preventDefault();(i>0?it[i-1]:sIn).focus();}}
  else if(e.key==='Escape'){{sUl.style.display='none';sIn.focus();}}}});
sUl.addEventListener('click',e=>{{const d=e.target.closest('[data-k]');if(!d)return;
  state.trip.push({{k:d.dataset.k,n:3,v:'',b:false}});sIn.value='';sUl.style.display='none';render();}});
document.addEventListener('click',e=>{{if(!e.target.closest('.tc-addrow'))sUl.style.display='none';}});

// Screen readers: chips report pressed, switches report on/off — synced after every render.
const _renderView=render;
render=function(){{_renderView();
  document.querySelectorAll('.tc-chip').forEach(c=>c.setAttribute('aria-pressed',c.classList.contains('on')?'true':'false'));
  document.querySelectorAll('.tc-sw').forEach(c=>c.setAttribute('aria-checked',c.classList.contains('on')?'true':'false'));}};

render();
</script>
</body>
</html>
'''


def main():
    meta, data = build_dataset()
    for lang, path in (('en', ROOT / 'trip-cost'), ('el', ROOT / 'el' / 'trip-cost')):
        path.mkdir(parents=True, exist_ok=True)
        (path / 'index.html').write_text(render_page(lang, meta, data), encoding='utf-8')
    print(f'✓ Trip-cost pages built: /trip-cost/ + /el/trip-cost/ ({len(data)} islands)')


if __name__ == '__main__':
    sys.exit(main())
