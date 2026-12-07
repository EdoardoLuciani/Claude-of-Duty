"""Scene-linear RGB for recurring Blender finishes. See README.md for sources."""

import numpy as np

# Uncoated conductors (metallic = 1).
STEEL = (.55, .55, .55)
ALUMINUM = (.907, .916, .922)
BRASS = (.910, .778, .423)
COPPER = (.932, .623, .522)
GOLD = (.956, .745, .337)

# Diffuse return of opaque black finishes (metallic = 0).
BLACK_POLYMER = (.040, .044, .048)
BLACK_RUBBER = (.036, .039, .042)
BLACK_ANODIZED = (.038, .042, .047)
BLACK_PHOSPHATE = (.047, .052, .057)


def srgb_from_linear(rgb):
    """Encode linear RGB for a Blender byte image (albedo, not data maps)."""
    rgb = np.asarray(rgb)
    return np.where(rgb <= .0031308, 12.92 * rgb, 1.055 * rgb ** (1 / 2.4) - .055)
