"""Bake the tiling surface library (see README.md).

    blender -b --python build.py                      every layer into the carrier GLB
    blender -b --python build.py -- plaster ...       preview PNGs of a few layers
"""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import struct
import sys
import time
import zlib

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[2] / '.cache/blender/world-surfaces/world-surfaces.glb'
sys.path[:0] = [str(HERE), str(HERE.parent)]

import bpy
import numpy as np

import tile
from layers import LAYERS
from reflectance import srgb_from_linear


def png(pixels):
    h, w, channels = pixels.shape
    rows = np.concatenate([np.zeros((h, 1), np.uint8), pixels.reshape(h, -1)], 1)
    chunk = lambda tag, data: (struct.pack('>I', len(data)) + tag + data
                               + struct.pack('>I', zlib.crc32(tag + data)))
    head = struct.pack('>IIBBBBB', w, h, 8, {3: 2, 4: 6}[channels], 0, 0, 0)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', head)
            + chunk(b'IDAT', zlib.compress(rows.tobytes(), 1)) + chunk(b'IEND', b''))


def byte(x):
    return np.clip(x * 255 + .5, 0, 255).astype(np.uint8)


def shrink(x, by):
    size = len(x) // by
    return x.reshape(size, by, size, by, -1).mean((1, 3))


def bake(name):
    """Two images: albedo + height, and normal.xy + roughness + occlusion or metal."""
    started = time.time()
    metres, by_color, by_relief, make = LAYERS[name]
    s = make(metres)
    lo, hi = np.percentile(s['height'], (.1, 99.9))
    height = np.clip((s['height'] - lo) / (hi - lo), 0, 1)
    nx, ny = tile.normal(s['height'], metres)
    packed = np.dstack([nx * .5 + .5, ny * .5 + .5, s['rough'], s['mask']])
    color = png(byte(shrink(np.dstack([srgb_from_linear(s['albedo']), height]), by_color)))
    relief = png(byte(shrink(packed, by_relief)))
    print(f'[surfaces] {name}: relief {(hi - lo) * 1000:.1f} mm, '
          f'albedo {s["albedo"].mean((0, 1)).round(3)}, {time.time() - started:.1f}s', flush=True)
    return dict(name=name, metres=metres, relief=round(float(hi - lo), 5), color=color, map=relief)


def carrier(baked):
    """One-triangle GLB whose materials carry the images through the shared model cook."""
    blob, views = bytearray(), []

    def view(data):
        views.append(dict(buffer=0, byteOffset=len(blob), byteLength=len(data)))
        blob.extend(data + b'\0' * (-len(data) % 4))
        return len(views) - 1

    position = view(np.array([0, 0, 0, 1, 0, 0, 0, 1, 0], '<f4').tobytes())
    uv = view(np.array([0, 0, 1, 0, 0, 1], '<f4').tobytes())
    images = [dict(bufferView=view(b[key]), mimeType='image/png') for b in baked for key in ('color', 'map')]
    doc = dict(
        asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=list(range(len(baked))))],
        nodes=[dict(name=b['name'], mesh=k) for k, b in enumerate(baked)],
        meshes=[dict(name=b['name'], primitives=[dict(attributes=dict(POSITION=0, TEXCOORD_0=1), material=k)])
                for k, b in enumerate(baked)],
        materials=[dict(name=b['name'], alphaMode='BLEND', extras=dict(metres=b['metres'], relief=b['relief']),
                        pbrMetallicRoughness=dict(baseColorTexture=dict(index=2 * k),
                                                  metallicRoughnessTexture=dict(index=2 * k + 1)))
                   for k, b in enumerate(baked)],
        textures=[dict(source=k) for k in range(len(images))], images=images,
        accessors=[dict(bufferView=position, componentType=5126, count=3, type='VEC3', min=[0, 0, 0], max=[1, 1, 0]),
                   dict(bufferView=uv, componentType=5126, count=3, type='VEC2')],
        bufferViews=views, buffers=[dict(byteLength=len(blob))])
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    size = 12 + 8 + len(text) + 8 + len(blob)
    return (struct.pack('<III', 0x46546C67, 2, size) + struct.pack('<II', len(text), 0x4E4F534A) + text
            + struct.pack('<II', len(blob), 0x004E4942) + bytes(blob))


def main():
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    tile.grid(), tile._frequency()
    # NumPy releases the GIL. Stay within the `-t` budget: build-assets.ts runs several builds at
    # once, and a layer peaks near 1 GB.
    with ThreadPoolExecutor(min(6, bpy.context.scene.render.threads)) as pool:
        baked = list(pool.map(bake, args or LAYERS))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    if args:
        for b in baked:
            for key in ('color', 'map'):
                (OUT.parent / f'{b["name"]}.{key}.png').write_bytes(b[key])
        return
    OUT.write_bytes(carrier(baked))


if __name__ == '__main__':
    main()
