"""Minimal binary FBX reader (geometry only)."""
import struct, zlib
import numpy as np

class Node:
    __slots__ = ('name', 'props', 'children')
    def __init__(self, name, props, children):
        self.name, self.props, self.children = name, props, children
    def find(self, name):
        for c in self.children:
            if c.name == name: return c
    def all(self, name):
        return [c for c in self.children if c.name == name]

_ARR = {b'f': '<f4', b'd': '<f8', b'l': '<i8', b'i': '<i4', b'b': 'u1', b'c': 'u1'}
_SC = {b'Y': '<h', b'C': '<?', b'I': '<i', b'F': '<f', b'D': '<d', b'L': '<q'}

def _prop(d, o):
    t = d[o:o+1]; o += 1
    if t in _SC:
        f = _SC[t]; n = struct.calcsize(f)
        return struct.unpack_from(f, d, o)[0], o + n
    if t in _ARR:
        n, enc, clen = struct.unpack_from('<III', d, o); o += 12
        raw = d[o:o+clen]
        if enc: raw = zlib.decompress(raw)
        return np.frombuffer(raw, dtype=_ARR[t], count=n), o + clen
    if t in (b'S', b'R'):
        n = struct.unpack_from('<I', d, o)[0]; o += 4
        v = d[o:o+n]
        return (v.decode('utf8', 'replace') if t == b'S' else v), o + n
    raise ValueError('prop type %r' % t)

def _node(d, o, v75):
    if v75:
        end, nprops, plen = struct.unpack_from('<QQQ', d, o); o += 24
    else:
        end, nprops, plen = struct.unpack_from('<III', d, o); o += 12
    nl = d[o]; o += 1
    if end == 0: return None, o
    name = d[o:o+nl].decode(); o += nl
    props = []
    for _ in range(nprops):
        p, o = _prop(d, o); props.append(p)
    children = []
    while o < end:
        c, o = _node(d, o, v75)
        if c is None: break
        children.append(c)
    return Node(name, props, children), end

def read(path):
    d = open(path, 'rb').read()
    assert d[:20] == b'Kaydara FBX Binary  ', path
    ver = struct.unpack_from('<I', d, 23)[0]
    o = 27; children = []
    while o < len(d) - 200:
        c, o = _node(d, o, ver >= 7500)
        if c is None: break
        children.append(c)
    return Node('', [ver], children)
