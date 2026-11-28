"""Local, licensed lettering faces for offline Blender asset builds."""
from pathlib import Path

import bpy

FACES = {
    'stamp': 'BarlowCondensed-Medium.ttf',
    'sans': 'Barlow-Medium.ttf',
    'oblique': 'Barlow-SemiBoldItalic.ttf',
    'square': 'ChakraPetch-Bold.ttf',
}


def apply(curve, face):
    """Assign an explicit face; a missing source file must fail the build."""
    path = Path(__file__).with_name('marking_fonts') / FACES[face]
    curve.font = bpy.data.fonts.load(str(path), check_existing=True)
