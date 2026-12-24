"""Finish authority: linear pigment, metalness, roughness and normal strength.

Edit FINISHES to tune a surface. Shared maps supply variation, not finish color.
The same parameters drive the preview shader and the native glTF material.
"""
from pathlib import Path

import bpy
import numpy as np

from finish_maps import finish_material, value_noise
from texture_maps import finish_image
from reflectance import BLACK_ANODIZED, BLACK_POLYMER, BLACK_RUBBER, BRASS, COPPER

TEXTURE_SIZE = 1024
TEXTURE_SEED = 300

# Key: (exported name, linear RGB, metalness, roughness multiplier, normal strength)
FINISHES = {
    'anodized': ('01 | graphite anodized alloy', BLACK_ANODIZED, 0, .72, .09),
    'edge': ('02 | subtly burnished edges', (.054, .059, .065), 0, .59, .08),
    'polymer': ('03 | injection-moulded polymer', BLACK_POLYMER, 0, .84, .50),
    'rubber': ('04 | stippled rubber', BLACK_RUBBER, 0, .91, .9),
    'steel': ('05 | dark nitrided steel', (.045, .050, .059), 0, .44, .16),
    'ceramic': ('06 | suppressor graphite ceramic', (.045, .046, .049), 0, .76, .15),
    'brass': ('07 | fired brass', BRASS, 1, .35, .14),
    'copper': ('08 | copper projectile', COPPER, 1, .39, .1),
    'marking': ('09 | subdued laser markings', (.37, .39, .40), 0, .65, .02),
    'red': ('10 | selector red', (.32, .025, .012), 0, .62, .02),
    'glass': ('11 | coated optic lens', (.48, .56, .59), 0, .08, 0),
    'fiber': ('12 | red fiber-optic collector', (.48, .025, .008), 0, .28, .03),
    'coating': ('13 | Elite Concrete gray coating', (.107, .101, .095), 0, .44, .025),
}


def build_materials(output: Path):
    """Generate two packed/external maps, then create the named finishes."""
    rng = np.random.default_rng(TEXTURE_SEED)
    size = TEXTURE_SIZE

    def field(grid):
        return value_noise(rng, grid, size)

    textures = output / 'textures'

    cloud = field(12) * .48 + field(53) * .32 + field(170) * .20
    fine = rng.random((size, size)).astype(np.float32)
    height = field(230) * .65 + fine * .35
    scratches = np.zeros((size, size), dtype=np.float32)
    for _ in range(260):
        x, y = rng.integers(0, size, 2)
        length = int(rng.integers(2, 32))
        for i in range(length):
            scratches[(y + i // 7) % size, (x + i) % size] = rng.uniform(.08, .35)
    rough = finish_image('roughness_variation', np.clip(.86 + cloud * .08 + fine * .035 - scratches * .10, 0, 1), textures)
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * .33
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * .33
    normal = np.dstack((-dx, -dy, np.ones_like(dx)))
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    nmap = finish_image('micro_normal', normal * .5 + .5, textures)

    def material(name, color, metal, roughness, detail):
        return finish_material(name, tuple(channel * .984 for channel in color), metal, roughness, (rough, nmap), detail)

    materials = {key: material(*finish) for key, finish in FINISHES.items()}
    # Explicit optic exceptions, not shared finish defaults.
    glass = materials['glass'].node_tree.nodes.get('Principled BSDF')
    glass.inputs['Transmission Weight'].default_value = .97
    glass.inputs['IOR'].default_value = 1.45
    glass.inputs['Coat Weight'].default_value = .25
    return materials
