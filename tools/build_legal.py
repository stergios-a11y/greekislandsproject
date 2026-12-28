"""Privacy pages are written by hand; only the site header is filled in here,
between the shell:header markers, so it always matches the other pages."""
import re
from pathlib import Path

import shell

ROOT = Path(__file__).resolve().parent.parent
for lang, page, other in (('en', 'privacy/index.html', '/el/privacy/'), ('el', 'el/privacy/index.html', '/privacy/')):
    f = ROOT / page
    if not f.exists():
        continue
    s = f.read_text(encoding='utf-8')
    head = shell.site_header(lang, other).strip().removeprefix('<body>').strip()
    s, n = re.subn(r'<!-- shell:header -->.*?<!-- /shell:header -->',
                   lambda m: '<!-- shell:header -->\n' + head + '\n<!-- /shell:header -->', s, flags=re.S)
    if n != 1:
        raise SystemExit(f'{page}: header markers missing')
    f.write_text(s, encoding='utf-8')
print('legal pages: header synced')
