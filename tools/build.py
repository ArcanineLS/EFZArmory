"""Builds the static site data from the Escape From Zomboid Firearms mod.

    python tools/build.py "<...>/3824755284/mods" [--data-only]

Writes  data/data.json   weapons, parts, slot filters, ammunition
        models/<tpl>.glb one mesh per weapon body / part (item space, quantized)
        tex/<hash>.webp  shared diffuse textures (max 512 px)
        icons/<tpl>.webp inventory pictures
"""
import sys, os, re, json, glob, struct
from concurrent.futures import ProcessPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lua, fbx
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NS = 'EscapeFromZomboidFirearms.'
TEX_MAX = 512

WEAPON_FIELDS = ['MinDamage', 'MaxDamage', 'CriticalChance', 'CritDmgMultiplier', 'MinRange', 'MaxRange',
                 'HitChance', 'AimingTime', 'ReloadTime', 'RecoilDelay', 'StopPower', 'SoundRadius',
                 'SoundVolume', 'MaxAmmo', 'ConditionMax', 'ConditionLowerChanceOneIn', 'JamGunChance',
                 'ProjectileCount', 'MaxHitCount', 'PiercingBullets', 'TwoHandWeapon', 'WeaponReloadType',
                 'AimingPerkHitChanceModifier', 'AimingPerkCritModifier', 'KnockdownMod', 'DoorDamage',
                 'MaxSightRange', 'MinAngle']


def num(v):
    if v in ('true', 'false'): return v == 'true'
    try:
        f = float(v)
        return int(f) if f == int(f) and '.' not in v else f
    except ValueError:
        return v


def parse_items_txt(path):
    """PZ script: item NAME { Key = Value, ... }"""
    out = {}
    for m in re.finditer(r'\bitem\s+(\S+)\s*\{(.*?)\n\s*\}', open(path, encoding='utf8').read(), re.S):
        d = {}
        for line in m.group(2).split('\n'):
            if '=' in line:
                k, v = line.split('=', 1)
                d[k.strip()] = v.strip().rstrip(',').strip()
        out[m.group(1)] = d
    return out


# ---------------------------------------------------------------- models
def convert_model(args):
    """FBX -> GLB in item space. The exported meshes are mirrored in Z against the mod's
    item space (slot frames, bounds); 'rolled' pistol bodies are turned 180 deg about the bore too."""
    src, dst, rolled = args
    try:
        r = fbx.read(src)
        geos = [g for g in r.find('Objects').children if g.name == 'Geometry']
        P, N, U, I = [], [], [], []
        base = 0
        for g in geos:
            v = g.find('Vertices').props[0].reshape(-1, 3)
            pvi = g.find('PolygonVertexIndex').props[0].astype(np.int64)
            ends = pvi < 0
            vi = np.where(ends, -pvi - 1, pvi)
            n_el, uv_el = g.find('LayerElementNormal'), g.find('LayerElementUV')

            def layer(el, arr, idx, width):
                if el is None: return None
                data = el.find(arr).props[0].reshape(-1, width)
                mapping = el.find('MappingInformationType').props[0]
                ref = el.find('ReferenceInformationType').props[0]
                ix = el.find(idx).props[0].astype(np.int64) if ref == 'IndexToDirect' and el.find(idx) else None
                if mapping == 'ByPolygonVertex':
                    return data[ix] if ix is not None else data[:len(vi)]
                if mapping in ('ByVertice', 'ByVertex'):
                    return data[ix[vi]] if ix is not None else data[vi]
                return None
            nrm = layer(n_el, 'Normals', 'NormalsIndex', 3)
            uv = layer(uv_el, 'UV', 'UVIndex', 2)
            pos = v[vi]
            if nrm is None: nrm = np.zeros_like(pos); nrm[:, 2] = 1
            if uv is None: uv = np.zeros((len(pos), 2))
            # fan triangulation of the polygons
            starts = np.concatenate([[0], np.flatnonzero(ends)[:-1] + 1])
            stops = np.flatnonzero(ends)
            counts = stops - starts + 1
            if np.all(counts == 3):
                tri = np.arange(len(vi)).reshape(-1, 3)
            else:
                tl = []
                for s, c in zip(starts, counts):
                    for k in range(1, c - 1): tl.append((s, s + k, s + k + 1))
                tri = np.array(tl, dtype=np.int64).reshape(-1, 3)
            P.append(pos); N.append(nrm); U.append(uv); I.append(tri + base)
            base += len(pos)
        pos, nrm, uv, tri = np.concatenate(P), np.concatenate(N), np.concatenate(U), np.concatenate(I)
        sign = np.array([-1.0, 1.0, 1.0] if rolled else [1.0, 1.0, -1.0])
        pos = pos * sign; nrm = nrm * sign
        tri = tri[:, ::-1]                                  # a mirror flips the winding
        # quantize, then weld identical corners
        lo, hi = pos.min(0), pos.max(0)
        ext = np.maximum(hi - lo, 1e-9)
        qp = np.round((pos - lo) / ext * 65535).astype(np.uint16)
        ln = np.linalg.norm(nrm, axis=1, keepdims=True); ln[ln == 0] = 1
        qn = np.round(nrm / ln * 127).astype(np.int8)
        ulo, uhi = uv.min(0), uv.max(0)
        uv = np.stack([uv[:, 0], 1.0 - uv[:, 1]], 1)        # glTF: v down
        if ulo.min() >= 0 and uhi.max() <= 1:
            quv, uv_type, uv_norm = np.round(uv * 65535).astype(np.uint16), 5123, True
        else:
            quv, uv_type, uv_norm = uv.astype(np.float32), 5126, False
        key = np.concatenate([qp.astype(np.int64), qn.astype(np.int64),
                              np.round(uv * 65535).astype(np.int64)], 1)
        _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
        qp, qn, quv = qp[first], qn[first], quv[first]
        tri = inv.reshape(-1)[tri]
        tri = tri[(tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 0] != tri[:, 2])]
        nv = len(qp)
        idx = tri.astype(np.uint16 if nv < 65536 else np.uint32).reshape(-1)

        def pad(b): return b + b'\0' * (-len(b) % 4)
        qp4 = np.zeros((nv, 4), np.uint16); qp4[:, :3] = qp
        qn4 = np.zeros((nv, 4), np.int8); qn4[:, :3] = qn
        chunks = [pad(idx.tobytes()), qp4.tobytes(), qn4.tobytes(), pad(quv.tobytes())]
        views, off = [], 0
        strides = [None, 8, 4, quv.itemsize * 2]
        for c, st in zip(chunks, strides):
            bv = {'buffer': 0, 'byteOffset': off, 'byteLength': len(c), 'target': 34963 if st is None else 34962}
            if st: bv['byteStride'] = st
            views.append(bv); off += len(c)
        gltf = {
            'asset': {'version': '2.0', 'generator': 'EFZArmory build.py'},
            'extensionsUsed': ['KHR_mesh_quantization'], 'extensionsRequired': ['KHR_mesh_quantization'],
            'scene': 0, 'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0, 'translation': lo.tolist(), 'scale': ext.tolist()}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 1, 'NORMAL': 2, 'TEXCOORD_0': 3}, 'indices': 0}]}],
            'accessors': [
                {'bufferView': 0, 'componentType': 5123 if nv < 65536 else 5125, 'count': len(idx), 'type': 'SCALAR'},
                {'bufferView': 1, 'componentType': 5123, 'normalized': True, 'count': nv, 'type': 'VEC3',
                 'min': [0, 0, 0], 'max': [65535, 65535, 65535]},
                {'bufferView': 2, 'componentType': 5120, 'normalized': True, 'count': nv, 'type': 'VEC3'},
                {'bufferView': 3, 'componentType': uv_type, 'normalized': uv_norm, 'count': nv, 'type': 'VEC2'},
            ],
            'bufferViews': views, 'buffers': [{'byteLength': off}],
        }
        js = json.dumps(gltf, separators=(',', ':')).encode()
        js += b' ' * (-len(js) % 4)
        blob = b''.join(chunks)
        with open(dst, 'wb') as f:
            f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)))
            f.write(struct.pack('<II', len(js), 0x4E4F534A)); f.write(js)
            f.write(struct.pack('<II', len(blob), 0x004E4942)); f.write(blob)
        tex = None
        for o in r.find('Objects').children:
            if o.name == 'Texture':
                tex = os.path.splitext(os.path.basename(o.find('RelativeFilename').props[0].replace('\\', '/')))[0]
        return os.path.basename(dst)[:-4], tex, lo.tolist(), hi.tolist(), len(idx) // 3, None
    except Exception as e:  # noqa
        return os.path.basename(dst)[:-4], None, None, None, 0, repr(e)


def convert_image(args):
    from PIL import Image
    src, dst, size = args
    try:
        im = Image.open(src)
        im = im.convert('RGBA' if (im.mode in ('RGBA', 'LA') or 'transparency' in im.info) else 'RGB')
        if size and max(im.size) > size:
            im.thumbnail((size, size), Image.LANCZOS)
        im.save(dst, 'WEBP', quality=82, method=4)
        return None
    except Exception as e:  # noqa
        return '%s: %r' % (src, e)


# ---------------------------------------------------------------- data
def main():
    mods = sys.argv[1]
    data_only = '--data-only' in sys.argv
    M = os.path.join(mods, 'EscapeFromZomboidFirearms', '42', 'media') + os.sep
    DATA = M + 'lua/shared/TW/Data/'
    for d in ('data', 'models', 'tex', 'icons'): os.makedirs(os.path.join(ROOT, d), exist_ok=True)

    s = open(M + 'lua/shared/TW/Data.lua', encoding='utf8').read()
    D, _ = lua.parse_at(s, s.index('{'))
    items = {}
    for f in sorted(glob.glob(DATA + 'Items*.lua')): items.update(lua.load_return(f))
    filters = []
    for f in sorted(glob.glob(DATA + 'Filters*.lua')): filters += lua.load_return(f)
    ammo = lua.load_return(DATA + 'Ammo.lua')
    tr = lambda n: json.load(open(M + 'lua/shared/Translate/EN/%s.json' % n, encoding='utf8'))
    names, tips, igui = tr('ItemName'), tr('Tooltip'), tr('IG_UI')
    script = parse_items_txt(M + 'scripts/TW_Items.txt')
    modinfo = dict(l.strip().split('=', 1) for l in open(os.path.join(mods, 'EscapeFromZomboidFirearms', '42', 'mod.info'), encoding='utf8') if '=' in l)

    def name_of(full):
        if full in names: return names[full]
        short = full.split('.', 1)[-1]
        return script.get(short, {}).get('DisplayName') or short

    # --- models / textures / icons
    rolled_roots = {w['tpl'] for w in D['weapons'].values() if w.get('rolled')}
    jobs = [(M + 'models_X/TW/%s.fbx' % t, os.path.join(ROOT, 'models', t + '.glb'), t in rolled_roots) for t in items]
    meshinfo_path = os.path.join(ROOT, 'tools', '.meshinfo.json')
    if data_only and os.path.exists(meshinfo_path):
        meshinfo = json.load(open(meshinfo_path))
    else:
        meshinfo = {}
        with ProcessPoolExecutor() as ex:
            for i, (t, tex, lo, hi, ntri, err) in enumerate(ex.map(convert_model, jobs, chunksize=16)):
                if err: print('MODEL FAIL', t, err)
                else: meshinfo[t] = {'tex': tex, 'lo': lo, 'hi': hi, 'tris': ntri}
                if i % 400 == 0: print('models', i, '/', len(jobs), flush=True)
        json.dump(meshinfo, open(meshinfo_path, 'w'))
        texs = sorted({m['tex'] for m in meshinfo.values() if m['tex']})
        ij = [(M + 'textures/TW/%s.png' % t, os.path.join(ROOT, 'tex', t + '.webp'), TEX_MAX) for t in texs]
        icon_ids = set(items)
        for c in ammo['calibres'].values():
            for r in c['rounds']:
                if r['type'].startswith(NS + 'A_'): icon_ids.add(r['type'][len(NS) + 2:])
        for t in sorted(icon_ids):
            src = M + 'textures/TW_ItemWide/ItemWide_%s.png' % t
            if not os.path.exists(src): src = M + 'textures/Item_TW_%s.png' % t
            if os.path.exists(src): ij.append((src, os.path.join(ROOT, 'icons', t + '.webp'), None))
        with ProcessPoolExecutor() as ex:
            for i, err in enumerate(ex.map(convert_image, ij, chunksize=32)):
                if err: print('IMAGE FAIL', err)
                if i % 1000 == 0: print('images', i, '/', len(ij), flush=True)

    # bounds sanity: converted meshes must sit where the mod's item-space bounds say
    bad = 0
    for t, it in items.items():
        mi = meshinfo.get(t)
        if not mi: continue
        b = it['bounds']
        if max(abs(a - c) for a, c in zip(mi['lo'] + mi['hi'], b['min'] + b['max'])) > 2e-3: bad += 1
    print('bounds mismatches:', bad, 'of', len(meshinfo))

    # --- parts
    out_items = {}
    for t, it in items.items():
        o = {'n': name_of(it['pz']), 'c': it['category'], 'w': it['Weight']}
        short = igui.get('IGUI_TW_Short_' + t)
        if short: o['sn'] = short
        for k, j in (('Ergonomics', 'e'), ('Recoil', 'r'), ('Accuracy', 'a'), ('Velocity', 'v'), ('Loudness', 'l'),
                     ('SightingRange', 'sr'), ('CenterOfImpact', 'coi'), ('RecoilForceUp', 'ru'), ('RecoilForceBack', 'rb')):
            if it.get(k): o[j] = it[k]
        if it.get('capacity'): o['cap'] = it['capacity']
        for k in ('clip', 'internalMagazine', 'integralSuppressor', 'isRoot'):
            if it.get(k): o[k] = True
        if it.get('copies', 1) > 1: o['copies'] = it['copies']
        if it.get('Zooms'): o['zoom'] = it['Zooms']
        if it.get('modes'):
            kinds = []
            for mode in it['modes']:
                for dev in (mode if isinstance(mode, list) else list(mode.values())):
                    if isinstance(dev, dict) and dev.get('kind') and dev['kind'] not in kinds: kinds.append(dev['kind'])
            o['dev'] = kinds
        if it.get('ConflictingItems'): o['x'] = [c for c in it['ConflictingItems'] if c in items]
        if it.get('weapons'): o['g'] = it['weapons']
        if it.get('variants'): o['var'] = sorted(it['variants'])
        if it.get('slots'):
            o['s'] = [{'n': sl['name'], 'f': sl['allowed'] - 1, 'q': bool(sl.get('required'))} for sl in it['slots']]
        if it.get('frames'):
            o['fr'] = {k: [round(x, 6) for row in m for x in row] for k, m in it['frames'].items()}
        mi = meshinfo.get(t)
        if mi: o['tex'] = mi['tex']; o['tris'] = mi['tris']
        tip = tips.get('Tooltip_TW_P_' + t) or tips.get('Tooltip_TW_' + t)
        if tip: o['tip'] = tip.replace('%%', '%')
        out_items[t] = o

    # --- weapons
    out_weapons = {}
    for key, w in sorted(D['weapons'].items()):
        sc = script.get(key, {})
        o = {'n': name_of(w['pz']), 'tpl': w['tpl'], 'kind': w['kind'], 'cal': w['ammoKey'], 'calLabel': w['caliberLabel'],
             'rpm': w['rpm'], 'modes': w['fireModes'], 'burst': w['burstCount'], 'base': w['base'],
             'def': w['defaultPreset'], 'presets': w['presets'], 'rolled': bool(w.get('rolled')),
             'mags': [m[len(NS) + 2:].split('_')[0] for m in w.get('magazines', [])],
             'pz': {k: num(sc[k]) for k in WEAPON_FIELDS if k in sc}}
        if 'nativeCapacity' in w: o['nativeCap'] = w['nativeCapacity']
        o['mags'] = sorted(set(o['mags']), key=o['mags'].index)
        out_weapons[key] = o

    # --- ammunition
    out_cal = {}
    for ck, c in ammo['calibres'].items():
        rounds = []
        for r in c['rounds']:
            full = r['type']
            tid = full[len(NS) + 2:] if full.startswith(NS + 'A_') else None
            sc = script.get(full.split('.', 1)[-1], {})
            o = {'type': full, 'n': name_of(full), 'role': r['role'], 'vanilla': not full.startswith(NS)}
            if tid:
                o['id'] = tid
                tip = tips.get('Tooltip_TW_A_' + tid)
                if tip: o['tip'] = tip.replace('%%', '%')
            if r.get('box'): o['box'] = name_of(r['box'])
            if r.get('profile'):
                o['fx'] = ammo['profiles'].get(r['profile'], [])
                if r['profile'] in ammo['extras']: o['ex'] = ammo['extras'][r['profile']]
            lim = ammo['limits']['rounds'].get(full)
            if lim: o['lim'] = lim
            if sc.get('Weight'): o['w'] = num(sc['Weight'])
            rounds.append(o)
        out_cal[ck] = {'label': c['label'], 'class': c['class'], 'aliases': c.get('aliases', []), 'rounds': rounds}

    slot_names = {k[len('IGUI_TW_SlotShort_'):]: v for k, v in igui.items() if k.startswith('IGUI_TW_SlotShort_')}
    out = {'mod': {'name': modinfo.get('name'), 'version': modinfo.get('modversion'), 'author': modinfo.get('author'),
                   'workshop': '3824755284', 'range': D['range']['mod']['default']},
           'weapons': out_weapons, 'items': out_items, 'filters': filters, 'calibres': out_cal, 'slotNames': slot_names}
    p = os.path.join(ROOT, 'data', 'data.json')
    json.dump(out, open(p, 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
    print('data.json %.2f MB, %d weapons, %d parts, %d filters, %d calibres' % (
        os.path.getsize(p) / 1e6, len(out_weapons), len(out_items), len(filters), len(out_cal)))


if __name__ == '__main__':
    main()
