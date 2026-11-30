"""Parser for the Lua table literals the mod's generator emits."""
import re
_TOK = re.compile(r'''\s*(?:(--[^\n]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(-?(?:0x[0-9a-fA-F]+|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+))|([A-Za-z_][A-Za-z0-9_]*)|([{}\[\]=,;]))''')

def _unq(s):
    return re.sub(r'\\(.)', lambda m: {'n': '\n', 't': '\t'}.get(m.group(1), m.group(1)), s[1:-1])

def parse_at(s, pos):
    """Parse a Lua value starting at s[pos]; returns (value, endpos)."""
    def tok(p):
        while True:
            m = _TOK.match(s, p)
            if not m: raise ValueError('lua parse error at %d: %r' % (p, s[p:p+40]))
            if m.group(1) is None: return m, m.end()
            p = m.end()
    def value(p):
        m, p = tok(p)
        if m.group(2): return _unq(m.group(2)), p
        if m.group(3):
            t = m.group(3)
            return (float(t) if re.search(r'[.eE]', t) and not t.startswith('0x') else int(t, 0)), p
        if m.group(4):
            return {'true': True, 'false': False, 'nil': None}[m.group(4)], p
        if m.group(5) == '{': return table(p)
        raise ValueError('unexpected %r at %d' % (m.group(0), p))
    def table(p):
        arr, d = [], {}
        while True:
            m, q = tok(p)
            if m.group(5) == '}':
                p = q; break
            if m.group(5) in (',', ';'):
                p = q; continue
            if m.group(5) == '[':
                k, q = value(q)
                _, q = tok(q)  # ]
                _, q = tok(q)  # =
                v, p = value(q); d[k] = v
            elif m.group(4) and tok(q)[0].group(5) == '=':
                _, q = tok(q)
                v, p = value(q); d[m.group(4)] = v
            else:
                v, p = value(p); arr.append(v)
        if d:
            for i, v in enumerate(arr): d[i + 1] = v
            return d, p
        return arr, p
    return value(pos)

def load_return(path):
    s = open(path, encoding='utf8').read()
    return parse_at(s, re.search(r'^return\s', s, re.M).end())[0]
