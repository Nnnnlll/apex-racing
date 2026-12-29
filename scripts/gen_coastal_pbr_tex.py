import os
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

TEX_DIR = '/tmp/coastal_pbr_tex'
os.makedirs(TEX_DIR, exist_ok=True)

def tile_noise(size, freqs, seed=42):
    rng = np.random.default_rng(seed)
    out = np.zeros((size, size), dtype=np.float32)
    y = np.linspace(0, 1, size, endpoint=False)
    x = np.linspace(0, 1, size, endpoint=False)
    xx, yy = np.meshgrid(x, y)
    for freq, amp in freqs:
        g = rng.random((freq, freq)).astype(np.float32)
        fx = xx * freq
        fy = yy * freq
        ix = np.floor(fx).astype(np.int32) % freq
        iy = np.floor(fy).astype(np.int32) % freq
        tx = fx - np.floor(fx)
        ty = fy - np.floor(fy)
        ux = tx * tx * (3 - 2 * tx)
        uy = ty * ty * (3 - 2 * ty)
        ix1 = (ix + 1) % freq
        iy1 = (iy + 1) % freq
        a = g[iy, ix]
        b = g[iy, ix1]
        c = g[iy1, ix]
        d = g[iy1, ix1]
        v = a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
        out += v * amp
    out -= out.min()
    if out.max() > 1e-6:
        out /= out.max()
    return out

def height_to_normal(h, strength=2.2):
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * strength
    nx = -dx
    ny = -dy
    nz = np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    rgb = np.stack([(nx / ln) * 0.5 + 0.5, (ny / ln) * 0.5 + 0.5, (nz / ln) * 0.5 + 0.5], axis=-1)
    return Image.fromarray(np.clip(rgb * 255, 0, 255).astype(np.uint8), 'RGB')

def save_rgb(arr, name):
    img = Image.fromarray(np.clip(arr * 255, 0, 255).astype(np.uint8), 'RGB')
    img.save(os.path.join(TEX_DIR, name), quality=90)

def save_gray(arr, name):
    img = Image.fromarray(np.clip(arr * 255, 0, 255).astype(np.uint8), 'L')
    img.save(os.path.join(TEX_DIR, name))

S = 512

# 1. Architectural Mediterranean Concrete (formwork panels, micro pores, warm limestone variation)
n1 = tile_noise(S, [(6, 0.45), (16, 0.30), (48, 0.15), (128, 0.10)], 101)
h_conc = n1 * 0.7 + tile_noise(S, [(96, 0.5), (192, 0.5)], 102) * 0.3
# Formwork panel seams every 128px + tie-rod holes
seams = np.ones((S, S), dtype=np.float32)
for p in range(0, S, 128):
    seams[p:p+2, :] *= 0.80
    seams[:, p:p+2] *= 0.82
for py in range(32, S, 128):
    for px in range(32, S, 64):
        yy, xx = np.ogrid[:S, :S]
        mask = (xx - px) ** 2 + (yy - py) ** 2 < 10
        seams[mask] *= 0.72
conc_base = (0.76 + (n1 - 0.5) * 0.14) * seams
conc_rgb = np.stack([conc_base * 1.03, conc_base * 0.99, conc_base * 0.93], axis=-1)
save_rgb(conc_rgb, 'concrete_albedo.jpg')
save_gray(np.clip(0.72 + (1.0 - n1) * 0.20, 0.55, 0.95), 'concrete_rough.png')
height_to_normal(h_conc * seams, 2.4).save(os.path.join(TEX_DIR, 'concrete_normal.png'))

# 2. Industrial Painted Metal / Container Steel (subtle brushed grain + weathering + vertical seams)
n_m = tile_noise(S, [(8, 0.4), (24, 0.35), (64, 0.25)], 201)
streak = tile_noise(S, [(4, 0.5), (16, 0.5)], 202)
streak = np.repeat(streak[::4, :], 4, axis=0)
metal_val = 0.82 + (n_m - 0.5) * 0.14 + (streak - 0.5) * 0.08
for p in range(0, S, 64):
    metal_val[:, p:p+2] *= 0.86
save_rgb(np.stack([metal_val, metal_val, metal_val], axis=-1), 'metal_albedo.jpg')
save_gray(np.clip(0.36 + (1.0 - n_m) * 0.28, 0.22, 0.72), 'metal_rough.png')
height_to_normal(metal_val, 1.8).save(os.path.join(TEX_DIR, 'metal_normal.png'))

# 3. Coastal Limestone Cliff Rock (stratified rock layers + crevice shading)
n_r1 = tile_noise(S, [(4, 0.45), (12, 0.30), (32, 0.15), (96, 0.10)], 301)
n_r2 = tile_noise(S, [(16, 0.5), (48, 0.3), (128, 0.2)], 302)
y_strata = np.sin(np.linspace(0, 12 * math.pi, S)[:, None] + n_r1 * 4.5) * 0.5 + 0.5
rock_h = n_r1 * 0.55 + n_r2 * 0.25 + y_strata * 0.20
r_c = 0.38 + rock_h * 0.26
rock_rgb = np.stack([r_c * 1.08, r_c * 0.99, r_c * 0.86], axis=-1)
save_rgb(rock_rgb, 'rock_albedo.jpg')
save_gray(np.clip(0.82 + (1.0 - rock_h) * 0.16, 0.70, 0.98), 'rock_rough.png')
height_to_normal(rock_h, 4.8).save(os.path.join(TEX_DIR, 'rock_normal.png'))

# 4. Yacht Teak Decking (authentic caulked dark-seam warm teak planks)
n_w = tile_noise(S, [(8, 0.35), (32, 0.35), (128, 0.30)], 401)
grain = np.sin(np.linspace(0, 40 * math.pi, S)[None, :] + n_w * 3.0) * 0.04
teak = np.full((S, S, 3), [0.58, 0.41, 0.25], dtype=np.float32) + grain[:, :, None] + (n_w[:, :, None] - 0.5) * 0.08
teak_h = np.ones((S, S), dtype=np.float32) * 0.8 + n_w * 0.15
for p in range(0, S, 32):
    teak[:, p:p+3] *= 0.24
    teak_h[:, p:p+3] = 0.15
save_rgb(teak, 'teak_albedo.jpg')
save_gray(np.clip(0.58 + (1.0 - teak_h) * 0.30, 0.42, 0.88), 'teak_rough.png')
height_to_normal(teak_h, 2.5).save(os.path.join(TEX_DIR, 'teak_normal.png'))

# 5. Palm Bark (ringed organic palm trunk scars)
n_pb = tile_noise(S, [(12, 0.5), (36, 0.3), (96, 0.2)], 501)
rings = (np.sin(np.linspace(0, 28 * math.pi, S)[:, None] + n_pb * 2.2) * 0.5 + 0.5) ** 1.6
pb_h = rings * 0.65 + n_pb * 0.35
pb_base = 0.38 + pb_h * 0.26
save_rgb(np.stack([pb_base * 1.14, pb_base * 0.94, pb_base * 0.72], axis=-1), 'palm_bark_albedo.jpg')
height_to_normal(pb_h, 3.6).save(os.path.join(TEX_DIR, 'palm_bark_normal.png'))

# 6. Palm Frond Leaflet Texture (central stem + chevron leaflets + sunlit olive-green gradient)
yy = np.linspace(0, 1, S)[:, None]
xx = np.linspace(-1, 1, S)[None, :]
n_pf = tile_noise(S, [(16, 0.5), (48, 0.5)], 601)
veins = np.sin((yy * 48.0 - np.abs(xx) * 14.0) * math.pi) * 0.5 + 0.5
stem = np.exp(- (xx * xx) / 0.004)
pf_g = 0.34 + 0.14 * veins + 0.12 * stem + (n_pf - 0.5) * 0.08
pf_r = 0.22 + 0.10 * veins + 0.16 * stem + (n_pf - 0.5) * 0.06
pf_b = 0.13 + 0.05 * veins + 0.04 * stem
save_rgb(np.stack([pf_r, pf_g, pf_b], axis=-1), 'palm_frond_albedo.jpg')
height_to_normal(veins * 0.6 + stem * 0.4, 2.2).save(os.path.join(TEX_DIR, 'palm_frond_normal.png'))

# 7. Architectural Dusk Glass Interior Emissive Map (subtle blinds, ceiling lights, warm depth — NOT flat!)
glass_em = np.zeros((S, S, 3), dtype=np.float32)
n_gl = tile_noise(S, [(8, 0.6), (24, 0.4)], 701)
# Ceiling warm strips & soft vertical interior rooms
for room in range(0, S, 64):
    bright = 0.45 + 0.45 * ((room * 37 % 100) / 100.0)
    # Soft gradient brighter near top ceiling lights, darker near floor
    v_grad = np.clip(1.15 - np.linspace(0, 1, S)[:, None] * 0.75, 0.25, 1.0)
    # Subtle venetian blind horizontal bands
    blinds = 0.86 + 0.14 * np.sin(np.linspace(0, 48 * math.pi, S)[:, None])
    pane = v_grad * blinds * bright * (0.85 + 0.25 * n_gl[:, room:room+64])
    glass_em[:, room:room+64, 0] = pane * 1.00
    glass_em[:, room:room+64, 1] = pane * 0.68
    glass_em[:, room:room+64, 2] = pane * 0.34
    # Dark vertical window divider
    glass_em[:, room:room+3, :] *= 0.12
save_rgb(glass_em, 'glass_interior_emissive.jpg')

print('Generated all 7 PBR texture sets in', TEX_DIR)
