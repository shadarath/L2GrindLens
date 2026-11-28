"""Zestaw szablonów komunikatów z odczytu OCR zrzutów okna System Msg (panel "Import zestawu szablonów").

Wejście: plik JSON z odczytami linii [{"f": strona, "y": wiersz, "t": tekst, "c": pewność}, ...] (odczyt w przeglądarce,
patrz docs/plan-ocr.md, sekcja 8) i baza ../systemmsg.js. Wyjście: data/systemmsg_sets/<nazwa>.tsv (wszystkie odczytane
wpisy ze statusem względem bazy) i ../systemmsg_sets.js (tylko różnice względem bazy, dla wszystkich zestawów z folderu).
Poprawki ręczne (sprawdzone na zrzutach) w data/systemmsg_sets/<nazwa>.fix.tsv mają pierwszeństwo przed OCR.

Użycie: python data/build_msgset.py <nazwa> <odczyty.json>
        python data/build_msgset.py --js        (tylko przebudowa ../systemmsg_sets.js z plików .tsv)
"""
import difflib
import glob
import json
import os
import re
import sys
from collections import Counter

here = os.path.dirname(os.path.abspath(__file__))
sets_dir = os.path.join(here, 'systemmsg_sets')
os.makedirs(sets_dir, exist_ok=True)


def load_base():
    src = open(os.path.join(here, '..', 'systemmsg.js'), encoding='utf-8').read()
    return {int(k): v for k, v in json.loads(src[src.index('{'):src.rindex('}') + 1]).items()}


# pomyłki OCR w placeholderach: $sl, $51, 8s1, $s (bez cyfry), $cl, $82 -> $s1/$s2/$c1
FIXES = [
    (r'[$%¢§8S]\s?[s5]\s?([1-4])(?![0-9])', r'$s\1'),
    (r'[$%¢§]\s?[s5]\s?[lI!|i](?![A-Za-z0-9])', '$s1'),
    (r'\$[s5](?![A-Za-z0-9])', '$s1'),
    (r'[$%¢§]\s?c\s?([1-4])(?![0-9])', r'$c\1'),
    (r'[$%¢§]\s?c\s?[lI!|i](?![A-Za-z0-9])', '$c1'),
    (r'\$8([1-4])(?![0-9])', r'$s\1'),
    (r'\s+\|\s*$', ''),
]


def clean(t):
    t = t.strip()
    for rx, rep in FIXES:
        t = re.sub(rx, rep, t)
    return re.sub(r'\s{2,}', ' ', t).strip()


norm = lambda s: re.sub(r'[^a-z0-9$]+', ' ', s.lower()).strip()


def sim(a, b):
    return difflib.SequenceMatcher(None, norm(a), norm(b)).ratio()


def build_set(name, reads_path):
    base = load_base()
    reads = json.load(open(reads_path, encoding='utf-8'))
    # Numer komunikatu: wiersze listy mają stały odstęp (PITCH px), więc na stronie numer = przesunięcie + wiersz;
    # przesunięcie to najczęstsza różnica "numer z OCR - wiersz" na stronie (pojedyncze złe odczyty numeru i puste
    # wpisy nie psują kolejnych). Strony się powtarzają (przewijanie z zakładką): z kilku odczytów numeru wygrywa
    # pewniejszy.
    PITCH = 20
    pages = {}
    for r in reads:
        pages.setdefault(r['f'], []).append(r)
    rows = {}
    for f, lines in sorted(pages.items()):
        y0 = min(l['y'] for l in lines)
        parsed = []
        for l in lines:
            m = re.match(r"^\s*([0-9][0-9,.' ]{0,6}?)\s+(\S.*)$", l['t'])
            row = round((l['y'] - y0) / PITCH)
            num = int(re.sub(r'\D', '', m.group(1))) if m else None
            parsed.append((row, num, clean(m.group(2) if m else l['t']), l))
        offs = Counter(num - row for row, num, _, _ in parsed if num is not None)
        if not offs:
            continue
        off = offs.most_common(1)[0][0]
        for row, num, text, l in parsed:
            mid = off + row
            if mid in rows and rows[mid]['c'] >= l['c']:
                continue
            rows[mid] = {'t': text, 'c': l['c'], 'f': f}
    fix_path = os.path.join(sets_dir, f'{name}.fix.tsv')
    fixes = {}
    if os.path.exists(fix_path):
        for line in open(fix_path, encoding='utf-8'):
            if line.startswith('#') or '\t' not in line:
                continue
            i, t = line.rstrip('\n').split('\t', 1)
            fixes[int(i)] = t
    out = []
    for mid in sorted(set(rows) | set(fixes)):
        r = rows.get(mid, {'t': '', 'c': 100, 'f': ''})
        text, b = fixes.get(mid, r['t']), base.get(mid)
        if mid in fixes:
            status = 'ręcznie' if b is None or b.strip() != text.strip() else 'taki sam'   # dokładnie: '>> Critical hit!' to nie 'Critical hit!'
        elif b is None:
            status = 'nowy'
        else:
            s = sim(text, b)
            trunc = text.endswith('...') and norm(b).startswith(norm(text[:-3])[:max(10, len(norm(text[:-3])) - 3)])
            status = 'taki sam' if s >= 0.88 or trunc else 'zmieniony'
        out.append((mid, text, status, r['c'], r['f'], b or ''))
    with open(os.path.join(sets_dir, f'{name}.tsv'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('# id\ttekst\tstatus względem bazy\tpewność OCR\tstrona zrzutu\ttekst w bazie\n')
        for row in out:
            f.write('\t'.join(str(v) for v in row) + '\n')
    cnt = {}
    for row in out:
        cnt[row[2]] = cnt.get(row[2], 0) + 1
    print(name, cnt)


def build_js():
    """systemmsg_sets.js: dla każdego zestawu tylko wpisy inne niż w bazie (zmienione, nowe, poprawione ręcznie)."""
    sets = {}
    for path in sorted(glob.glob(os.path.join(sets_dir, '*.tsv'))):
        if path.endswith('.fix.tsv'):
            continue
        name = os.path.basename(path)[:-4]
        d = {}
        for line in open(path, encoding='utf-8'):
            if line.startswith('#'):
                continue
            mid, text, status = line.rstrip('\n').split('\t')[:3]
            if status != 'taki sam' and text:
                d[mid] = text
        sets[name] = d
    with open(os.path.join(here, '..', 'systemmsg_sets.js'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('// Zestawy komunikatów systemowych (różnice względem systemmsg.js). Wygenerowane przez data/build_msgset.py.\n')
        f.write('window.L2_SYSTEMMSG_SETS = ' + json.dumps(sets, ensure_ascii=False, indent=0) + ';\n')
    print('zestawy:', {k: len(v) for k, v in sets.items()})


if __name__ == '__main__':
    if sys.argv[1:2] != ['--js']:
        if len(sys.argv) < 3:
            sys.exit(__doc__)
        build_set(sys.argv[1], sys.argv[2])
    build_js()
