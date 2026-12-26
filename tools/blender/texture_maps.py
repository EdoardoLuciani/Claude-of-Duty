"""Packed images and the glTF material wiring every textured recipe shares."""
import bpy
import numpy as np

from reflectance import srgb_from_linear


def finish_image(name, rgb, directory, *, color=False):
    """Pack and save a linear grayscale, RGB or four-channel data tile; only color images are sRGB encoded."""
    height, width = rgb.shape[:2]
    channels = rgb.shape[2] if rgb.ndim == 3 else 3
    image = bpy.data.images.new(name, width=width, height=height, alpha=channels == 4)
    if channels == 4:
        image.alpha_mode = 'CHANNEL_PACKED'
    image.colorspace_settings.name = 'sRGB' if color else 'Non-Color'
    values = srgb_from_linear(rgb) if color else rgb
    pixels = np.ones((height, width, 4), dtype=np.float32)
    pixels[:, :, :channels] = values if values.ndim == 3 else values[:, :, None]
    image.pixels.foreach_set(pixels.ravel())
    image.filepath_raw = str(directory / (name + '.png'))
    image.file_format = 'PNG'
    image.save()
    image.pack()
    return image


def map_textures(material, base, orm, normal):
    """Drive the Principled shader with a color map, a packed occlusion/roughness/metalness map
    and a tangent normal map. Returns the packed map's split channels."""
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes['Principled BSDF']

    def texture(image):
        node = nodes.new('ShaderNodeTexImage')
        node.image = image
        return node.outputs['Color']

    links.new(texture(base), shader.inputs['Base Color'])
    split = nodes.new('ShaderNodeSeparateColor')
    links.new(texture(orm), split.inputs['Color'])
    links.new(split.outputs['Green'], shader.inputs['Roughness'])
    links.new(split.outputs['Blue'], shader.inputs['Metallic'])
    relief = nodes.new('ShaderNodeNormalMap')
    links.new(texture(normal), relief.inputs['Color'])
    links.new(relief.outputs['Normal'], shader.inputs['Normal'])
    return split.outputs
