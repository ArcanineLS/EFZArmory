"""Dawn of the Dead server layer: the ESS Weaponry armory terminal (prices, DOTD level locks, what is sold).

    python tools/build_dotd.py "<...>/3822887316/mods/SA_ESS_Weaponry"

Writes data/dotd.json, keyed like the site: w:<weapon key>, <part template>, a:<round id>, ab:<ammo pack id>.
"""
import sys, os, re, json

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lua

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NS = 'EscapeFromZomboidFirearms.'


def main():
    mod = os.path.join(sys.argv[1], '42', 'media')
    data = json.load(open(os.path.join(ROOT, 'data', 'data.json'), encoding='utf8'))
    cfg = open(os.path.join(mod, 'lua', 'shared', 'ESSW_Config.lua'), encoding='utf8').read()
    m = re.search(r'ESSW_Config\.LevelLocks\s*=\s*', cfg)
    locks = lua.parse_at(cfg, m.end())[0]
    info = dict(l.strip().split('=', 1) for l in open(os.path.join(mod, '..', 'mod.info'), encoding='utf8') if '=' in l)

    items, other, unknown = {}, [], 0
    for line in open(os.path.join(mod, 'essweaponry', 'weapon_list.txt'), encoding='utf8'):
        line = line.strip()
        if not line or line.startswith('#'): continue
        f = line.split('|')
        if len(f) != 9: continue
        full, label, price, tab, section, _cls, _cal, pack, _fits = f
        level = int((locks.get(tab) or {}).get(section, 0))
        row = {'p': int(price), 's': section}
        if level: row['l'] = level
        if pack: row['k'] = int(pack)
        short = full[len(NS):] if full.startswith(NS) else None
        key = None
        if short in data['weapons']: key = 'w:' + short
        elif short and short.startswith('AB_'): key = 'ab:' + short[3:]
        elif short and short.startswith('A_'): key = 'a:' + short[2:]
        elif short and short.startswith('P_') and short[2:].split('_')[0] in data['items']: key = short[2:].split('_')[0]
        if key is None:
            other.append({'type': full, 'n': label, **row}); unknown += 1
        elif key not in items:
            items[key] = row
    out = {'name': 'Dawn of the Dead', 'mod': info.get('name'), 'version': info.get('modversion'),
           'locks': locks, 'items': items, 'other': other,
           # Sandbox FirearmRange on the server: not in the workshop files; read off an in-game tooltip
           # (AUG A1 shows Range 30 = its class reach x1, where the mod's default x2 gives 60).
           'range': 1}
    p = os.path.join(ROOT, 'data', 'dotd.json')
    json.dump(out, open(p, 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
    kinds = {}
    for k in items: kinds[k.split(':')[0] if ':' in k else 'part'] = kinds.get(k.split(':')[0] if ':' in k else 'part', 0) + 1
    print('dotd.json %.0f KB' % (os.path.getsize(p) / 1e3), kinds, 'other rows:', unknown)
    print('weapons not sold:', sorted(k for k in data['weapons'] if 'w:' + k not in items))
    for o in other[:12]: print('  other', o)


if __name__ == '__main__':
    main()
