"""Finish authority: linear pigment, metalness, roughness and normal strength.

Edit FINISHES to tune a surface. Shared maps supply variation, not finish color.
The same parameters drive the preview shader and the native glTF material.
"""
from pathlib import Path

import bpy
import numpy as np

from finish_maps import finish_material, value_noise
from reflectance import BRASS, COPPER, srgb_from_linear

TEXTURE_SIZE = 1024
TEXTURE_SEED = 300

# Key: (exported name, linear RGB, metalness, roughness multiplier, normal strength)
FINISHES = {
    'anodized': ('01 | graphite anodized alloy', (.035, .038, .042), 0, .72, .09),
    'edge': ('02 | subtly burnished edges', (.054, .059, .065), 0, .59, .08),
    'polymer': ('03 | injection-moulded polymer', (.040, .045, .050), 0, .84, .50),
    'rubber': ('04 | stippled rubber', (.037, .040, .043), 0, .91, .9),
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
    """Generate three packed/external maps, then create the named finishes."""
    rng = np.random.default_rng(TEXTURE_SEED)
    size = TEXTURE_SIZE

    def field(grid):
        return value_noise(rng, grid, size)

    def image(name, rgb, color=False):
        img = bpy.data.images.new(name, width=size, height=size, alpha=False)
        img.colorspace_settings.name = 'sRGB' if color else 'Non-Color'
        pixels = np.ones((size, size, 4), dtype=np.float32)
        pixels[:, :, :3] = rgb if rgb.ndim == 3 else rgb[:, :, None]
        img.pixels.foreach_set(pixels.ravel())
        img.filepath_raw = str(output / 'textures' / (name + '.png'))
        img.file_format = 'PNG'
        img.save()
        img.pack()
        img.filepath = '//textures/' + name + '.png'
        return img

    cloud = field(12) * .48 + field(53) * .32 + field(170) * .20
    fine = rng.random((size, size)).astype(np.float32)
    height = field(230) * .65 + fine * .35
    scratches = np.zeros((size, size), dtype=np.float32)
    for _ in range(260):
        x, y = rng.integers(0, size, 2)
        length = int(rng.integers(2, 32))
        for i in range(length):
            scratches[(y + i // 7) % size, (x + i) % size] = rng.uniform(.08, .35)
    variation = np.clip(.973 + cloud * .023 + scratches * .014, 0, 1)
    albedo = image('surface_variation', srgb_from_linear(variation), True)
    rough = image('roughness_variation', np.clip(.86 + cloud * .08 + fine * .035 - scratches * .10, 0, 1))
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * .33
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * .33
    normal = np.dstack((-dx, -dy, np.ones_like(dx)))
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    nmap = image('micro_normal', normal * .5 + .5)

    def material(name, color, metal, roughness, detail):
        return finish_material(name, color, metal, roughness, (albedo, rough, nmap), detail)

    materials = {key: material(*finish) for key, finish in FINISHES.items()}
    # Explicit optic exceptions, not shared finish defaults.
    glass = materials['glass'].node_tree.nodes.get('Principled BSDF')
    glass.inputs['Transmission Weight'].default_value = .97
    glass.inputs['IOR'].default_value = 1.45
    glass.inputs['Coat Weight'].default_value = .25
    # The visible collector is passive dyed plastic. We do not model light
    # transported through the fibre to the reticle in this mesh.
    return materials
