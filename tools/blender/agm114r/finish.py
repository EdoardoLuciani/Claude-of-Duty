"""Seeded two-map finish for the AGM-114R: one atlas, unrolled body above, parts below."""

from pathlib import Path

import blf
import bpy
import imbuf
import numpy as np

from marking_font import FACES
from reflectance import ALUMINUM, BLACK_RUBBER
from texture_maps import finish_image, map_textures

SIZE = WIDTH, HEIGHT = 1024, 512
LENGTH = 1.63
PX = 618  # pixels per metre on every painted surface
BODY = (8, 4, 354)  # x of the nose, then the pixel rows of one turn about the axis
WING, CANARD = (8, 366), (8, 428)  # lower-left corner of each fin island
SHOE, BASE, DOME = (320, 390), (470, 434), (640, 434)
FONTS = Path(__file__).resolve().parents[1] / 'marking_fonts'

# Linear reflectance. The airframe is a matte black-olive enamel.
ENAMEL = (.027, .028, .025)
YELLOW = (.760, .420, .012)
AMBER = (.640, .270, .010)
OLIVE = (.110, .140, .060)
IVORY = (.560, .540, .460)


def body_uv(station, turn):
    x, low, high = BODY
    return (x + station*PX)/WIDTH, (low + (high-low)*turn)/HEIGHT


def patch_uv(origin, x, y):
    return (origin[0] + x*PX)/WIDTH, (origin[1] + y*PX)/HEIGHT


def smooth_noise(rng, scale_x, scale_y):
    """Unit-variance noise that wraps; larger scales give broader blotches."""
    fy = np.fft.fftfreq(HEIGHT)[:, None]*scale_y
    fx = np.fft.fftfreq(WIDTH)[None]*scale_x
    noise = np.fft.ifft2(np.fft.fft2(rng.standard_normal((HEIGHT, WIDTH)))*np.exp(-(fx*fx+fy*fy))).real
    return noise/noise.std()


def lettering(text, size, face):
    """Antialiased coverage of one line of text, bottom row first."""
    font, fine = blf.load(str(FONTS/FACES[face])), 4
    blf.size(font, size*fine)
    blf.color(font, 1, 1, 1, 1)
    width, height = ((int(v)//fine+3)*fine for v in blf.dimensions(font, text))
    image = imbuf.new((width, height), planes=32)
    with blf.bind_imbuf(font, image):
        blf.position(font, fine, fine, 0)
        blf.draw_buffer(font, text)
    with image.with_buffer() as pixels:
        ink = np.array(pixels).reshape(height//fine, fine, width//fine, fine, 4)
    return ink[..., 0].mean(axis=(1, 3))/255


def make_material():
    rng = np.random.default_rng(114)
    yy, xx = np.mgrid[0:HEIGHT, 0:WIDTH].astype(float)
    color = np.empty((HEIGHT, WIDTH, 3))
    color[:] = ENAMEL
    rough, metal = np.full((HEIGHT, WIDTH), .62), np.zeros((HEIGHT, WIDTH))
    station = (xx-BODY[0])/PX
    body = yy < 358

    def paint(mask, rgb, roughness, metallic=0):
        cover = mask[..., None]
        color[:] = color*(1-cover) + np.array(rgb)*cover
        rough[:] = rough*(1-mask) + roughness*mask
        metal[:] = metal*(1-mask) + metallic*mask

    def bolt(x, y, radius=2.6):
        distance = np.hypot(xx-x, yy-y)
        paint(np.clip(radius+1.4-distance, 0, 1)*.8, (.008, .008, .008), .8)
        paint(np.clip(radius-distance, 0, 1), (.075, .078, .072), .42)

    # Explosive and motor bands, then a slightly glossier seeker housing.
    for start, end, rgb in ((.212, .272, YELLOW), (.695, .758, YELLOW), (1.158, 1.205, AMBER)):
        paint((body & (station >= start) & (station < end)).astype(float), rgb, .5)
    paint((body & (station < .145)).astype(float)*.5, (.036, .037, .034), .45)
    paint((body & (station < .049)).astype(float), tuple(.45*c for c in ALUMINUM), .38, 1)
    for joint in (.145, .335, .508, .545, .790, 1.128, 1.500):
        paint(np.clip(1.7-abs(station-joint)*PX, 0, 1)*body*.75, (.012, .012, .011), .8)
    rows = BODY[2]-BODY[1]
    for joint, count in ((.170, 4), (.318, 6), (.530, 12), (.562, 12), (.806, 8), (1.112, 8), (1.516, 8)):
        for i in range(count):
            bolt(BODY[0]+joint*PX, BODY[1]+(i+.5)*rows/count)

    def stencil(text, at, turn, size, rgb, face='stamp', strength=.88):
        """Centre one line on the port (.25) or starboard (.75) side, upright on both."""
        ink = lettering(text, size, face)
        if turn > .5:
            ink = ink[::-1, ::-1]
        height, width = ink.shape
        x = round(BODY[0]+at*PX-width/2)
        y = round(BODY[1]+turn*rows-height/2)
        layer = np.zeros((HEIGHT, WIDTH))
        layer[y:y+height, x:x+width] = ink
        paint(layer*strength, rgb, .66)

    for side, up in ((.25, 1), (.75, -1)):
        def line(offset, side=side, up=up):
            return side + up*offset
        stencil('A-2', .100, line(.045), 22, OLIVE, 'square')
        stencil('A-2', .100, line(-.030), 22, OLIVE, 'square')
        plate = body & (abs(station-.622) < .052) & (abs((yy-BODY[1])/rows-side) < .075)
        paint(plate.astype(float), IVORY, .55)
        for i, text in enumerate(('GUIDED MISSILE', 'AGM-114R', 'HELLFIRE II', 'LOT 07-26')):
            stencil(text, .622, line(.049-.033*i), 10, (.02, .02, .02), 'stamp', 1)
        stencil('AGM-114R', .945, line(0), 34, OLIVE, 'stamp')
        stencil('WARNING', 1.360, line(.040), 17, YELLOW, 'sans')
        stencil('2-MAN LIFT', 1.360, line(-.005), 11, IVORY, 'sans')
        stencil('WT 49 kg / 109 LBS', 1.360, line(-.040), 11, IVORY, 'sans')

    # Fin islands: root fasteners.
    for (x0, y0), bolts in ((WING, (.05, .16, .27, .35)), (CANARD, (.03, .09))):
        for x in bolts:
            bolt(x0+x*PX, y0+.012*PX)

    shoe = (xx > 312) & (xx < 408) & (yy > 362)
    paint(shoe.astype(float), tuple(.72*c for c in ALUMINUM), .46, 1)

    # Aft face: bare edge, bolt circle, sooted nozzle (radius in metres).
    aft = np.hypot(xx-BASE[0], yy-BASE[1])/PX
    region = (xx > 410) & (xx < 535) & (yy > 362)
    paint(region*np.clip((.040-aft)/.012, 0, 1), (.010, .009, .008), .92)
    for i in range(8):
        angle = (i+.5)*np.pi/4
        bolt(BASE[0]+.064*PX*np.cos(angle), BASE[1]+.064*PX*np.sin(angle))

    # Dome: dark glass over an amber detector ring and the gimballed mirror.
    window = np.hypot(xx-DOME[0], yy-DOME[1])/60
    region = (xx > 570) & (xx < 712) & (yy > 362)
    paint(region.astype(float), (.012, .011, .010), .05)
    paint(region*np.clip(1-abs(window-.62)/.16, 0, 1)*.5, (.110, .040, .009), .05)
    paint(region*np.clip((.36-window)*12, 0, 1), (.030, .030, .032), .05)
    paint(region*np.clip((.20-window)*12, 0, 1), BLACK_RUBBER, .05)
    paint(region*np.clip(1-abs(window-.28)/.03, 0, 1), (.200, .190, .170), .05)

    # Handling wear: broad soot and dust, fine grain and short lengthwise scuffs.
    glass = region
    broad, grain = smooth_noise(rng, 90, 50), smooth_noise(rng, 1.5, 1.5)
    scuff = np.clip(smooth_noise(rng, 34, 1.2)-2.3, 0, 1)*~glass
    shade = 1 + (.10*broad + .06*grain)*~glass
    color *= np.clip(shade, .6, 1.5)[..., None]
    paint(scuff*.45, (.150, .150, .138), .5)
    rough += (.035*broad + .02*grain)*~glass
    orm = np.stack([np.ones_like(rough), np.clip(rough, .04, 1), metal], axis=-1)

    material = bpy.data.materials.new('AGM-114R | Enamel, bands and seeker glass')
    material.use_nodes = True
    material.use_backface_culling = True
    map_textures(material, finish_image('AGM114R_Color', np.clip(color, 0, 1), color=True),
                 finish_image('AGM114R_Surface', orm))
    return material
