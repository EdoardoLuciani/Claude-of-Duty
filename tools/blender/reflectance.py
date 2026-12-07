"""Scene-linear RGB for uncoated conductors (metallic = 1).

Bare steel is a neutral alloy proxy, not tinted by its factory coating.
Brass and copper use D65-weighted Fresnel from measured complex IOR. See
README.md for sources. Dark finish colors belong to the recipe's coating.
"""

STEEL = (.55, .55, .55)
ALUMINUM = (.907, .916, .922)
BRASS = (.910, .778, .423)
COPPER = (.932, .623, .522)


def srgb_from_linear(rgb):
    """Encode linear RGB for a Blender byte image (albedo, not data maps)."""
    import numpy as np

    return np.where(rgb <= .0031308, 12.92 * rgb, 1.055 * rgb ** (1 / 2.4) - .055)
