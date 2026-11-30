// Compresses the GLBs written by build.py in place (EXT_meshopt_compression).
//   cd tools && npm install && node meshopt.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptEncoder } from 'meshoptimizer';

await MeshoptEncoder.ready;
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'models');
let before = 0, after = 0, n = 0;

for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.glb'))) {
  const p = path.join(dir, file);
  const buf = fs.readFileSync(p);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  if ((gltf.extensionsUsed || []).includes('EXT_meshopt_compression')) continue;
  const bin = buf.subarray(20 + jsonLen + 8);
  const prim = gltf.meshes[0].primitives[0];
  const iAcc = gltf.accessors[prim.indices];
  const iView = gltf.bufferViews[iAcc.bufferView];
  const iSize = iAcc.componentType === 5123 ? 2 : 4;
  const src = new Uint8Array(bin.buffer, bin.byteOffset + iView.byteOffset, iAcc.count * iSize).slice();
  const indices = iSize === 2 ? Uint32Array.from(new Uint16Array(src.buffer)) : new Uint32Array(src.buffer);
  const vCount = gltf.accessors[prim.attributes.POSITION].count;

  // vertex cache / fetch order, which the codecs rely on
  const [remap, unique] = MeshoptEncoder.reorderMesh(indices, true, true);
  const parts = [], views = [];
  let off = 0;
  const push = (data, view, stride, count, mode) => {
    const pad = (4 - data.length % 4) % 4;
    view.buffer = 1;
    view.extensions = { EXT_meshopt_compression: { buffer: 0, byteOffset: off, byteLength: data.length, byteStride: stride, count, mode } };
    parts.push(data); if (pad) parts.push(new Uint8Array(pad));
    off += data.length + pad;
  };
  const idxOut = iSize === 2 ? Uint16Array.from(indices) : indices;
  push(MeshoptEncoder.encodeIndexBuffer(new Uint8Array(idxOut.buffer), iAcc.count, iSize), iView, iSize, iAcc.count, 'TRIANGLES');
  for (const name of ['POSITION', 'NORMAL', 'TEXCOORD_0']) {
    const acc = gltf.accessors[prim.attributes[name]];
    const view = gltf.bufferViews[acc.bufferView];
    const stride = view.byteStride;
    const old = new Uint8Array(bin.buffer, bin.byteOffset + view.byteOffset, vCount * stride);
    const out = new Uint8Array(unique * stride);
    for (let i = 0; i < vCount; i++) {
      const j = remap[i];
      if (j !== 0xffffffff) out.set(old.subarray(i * stride, (i + 1) * stride), j * stride);
    }
    acc.count = unique;
    view.byteLength = unique * stride;
    push(MeshoptEncoder.encodeVertexBuffer(out, unique, stride), view, stride, unique, 'ATTRIBUTES');
  }
  // fallback (uncompressed) layout
  let raw = 0;
  for (const v of gltf.bufferViews) { v.byteOffset = raw; raw += v.byteLength + (4 - v.byteLength % 4) % 4; }
  gltf.buffers = [{ byteLength: off }, { byteLength: raw, extensions: { EXT_meshopt_compression: { fallback: true } } }];
  gltf.extensionsUsed.push('EXT_meshopt_compression');
  gltf.extensionsRequired.push('EXT_meshopt_compression');

  let js = Buffer.from(JSON.stringify(gltf));
  if (js.length % 4) js = Buffer.concat([js, Buffer.alloc(4 - js.length % 4, 0x20)]);
  const blob = Buffer.concat(parts);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + js.length + blob.length, 8);
  head.writeUInt32LE(js.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(blob.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(p, Buffer.concat([head, js, bh, blob]));
  before += buf.length; after += 28 + js.length + blob.length; n++;
}
console.log(`${n} models: ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB`);
