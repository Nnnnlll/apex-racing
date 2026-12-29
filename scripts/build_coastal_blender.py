import os
import math
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'public', 'models', 'coastal'))
TEX_DIR = '/tmp/coastal_pbr_tex'
os.makedirs(OUT_DIR, exist_ok=True)

# Coordinate mapping helper:
# Three.js (x, y_up, z) -> Blender Z-up (x, -z, y_up)
# With export_yup=True, Blender (x, -z, y_up) exports back to Three.js (x, y_up, z).
def to_b(x, y_up, z):
    return (x, -z, y_up)

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def _load_img(filename, colorspace='sRGB'):
    path = os.path.join(TEX_DIR, filename)
    if not os.path.exists(path):
        return None
    img = bpy.data.images.load(path, check_existing=True)
    try:
        img.colorspace_settings.name = colorspace
    except Exception:
        pass
    try:
        img.pack()
    except Exception:
        pass
    return img

def make_mat(
    name,
    color,
    roughness=0.5,
    metallic=0.0,
    emission=None,
    emission_strength=0.0,
    alpha=1.0,
    double_sided=False,
    tex_set=None,
    uv_scale=0.35,
    normal_strength=0.65,
    tint_mix=0.62,
    emissive_tex=None,
    albedo_file=None,
):
    """
    Create a PBR Principled BSDF material with optional procedural textures from TEX_DIR.
    tex_set: 'concrete' | 'metal' | 'rock' | 'teak' | 'palm_bark' | 'palm_frond' | None
    """
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    bsdf = nodes.get('Principled BSDF')

    bsdf.inputs['Base Color'].default_value = (color[0], color[1], color[2], alpha)
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['Metallic'].default_value = metallic

    # Texture coordinate + mapping node when any image texture is attached
    mapping = None
    if tex_set or emissive_tex:
        tc = nodes.new('ShaderNodeTexCoord')
        mapping = nodes.new('ShaderNodeMapping')
        mapping.inputs['Scale'].default_value = (uv_scale, uv_scale, uv_scale)
        links.new(tc.outputs['UV'], mapping.inputs['Vector'])

    if tex_set:
        # 1) Direct pre-tinted Albedo texture -> Base Color (100% glTF 2.0 compliant, zero color drop!)
        alb_name = albedo_file if albedo_file else f'{tex_set}_albedo.jpg'
        alb_img = _load_img(alb_name, 'sRGB')
        if alb_img is not None:
            tex_alb = nodes.new('ShaderNodeTexImage')
            tex_alb.image = alb_img
            links.new(mapping.outputs['Vector'], tex_alb.inputs['Vector'])
            links.new(tex_alb.outputs['Color'], bsdf.inputs['Base Color'])

        # 2) Roughness texture (blend toward target roughness via MapRange)
        rgh_img = _load_img(f'{tex_set}_rough.png', 'Non-Color')
        if rgh_img is not None:
            tex_rgh = nodes.new('ShaderNodeTexImage')
            tex_rgh.image = rgh_img
            links.new(mapping.outputs['Vector'], tex_rgh.inputs['Vector'])
            mr = nodes.new('ShaderNodeMapRange')
            mr.inputs['From Min'].default_value = 0.0
            mr.inputs['From Max'].default_value = 1.0
            mr.inputs['To Min'].default_value = max(0.08, roughness - 0.16)
            mr.inputs['To Max'].default_value = min(0.98, roughness + 0.16)
            links.new(tex_rgh.outputs['Color'], mr.inputs['Value'])
            links.new(mr.outputs['Result'], bsdf.inputs['Roughness'])

        # 3) Normal map
        nrm_img = _load_img(f'{tex_set}_normal.png', 'Non-Color')
        if nrm_img is not None:
            tex_nrm = nodes.new('ShaderNodeTexImage')
            tex_nrm.image = nrm_img
            links.new(mapping.outputs['Vector'], tex_nrm.inputs['Vector'])
            nmap = nodes.new('ShaderNodeNormalMap')
            nmap.inputs['Strength'].default_value = normal_strength
            links.new(tex_nrm.outputs['Color'], nmap.inputs['Color'])
            links.new(nmap.outputs['Normal'], bsdf.inputs['Normal'])

    # 4) Emissive (either textured interior glass or flat calibrated LED)
    if emissive_tex and emission_strength > 0:
        em_img = _load_img(emissive_tex, 'sRGB')
        if em_img is not None:
            tex_em = nodes.new('ShaderNodeTexImage')
            tex_em.image = em_img
            links.new(mapping.outputs['Vector'], tex_em.inputs['Vector'])
            links.new(tex_em.outputs['Color'], bsdf.inputs['Emission'])
            bsdf.inputs['Emission Strength'].default_value = emission_strength
    elif emission is not None and emission_strength > 0:
        bsdf.inputs['Emission'].default_value = (emission[0], emission[1], emission[2], 1.0)
        bsdf.inputs['Emission Strength'].default_value = emission_strength

    if alpha < 1.0:
        mat.blend_method = 'BLEND'
    if double_sided:
        mat.use_backface_culling = False
    return mat

def set_smooth(obj, auto_angle_deg=38.0):
    mesh = obj.data
    for p in mesh.polygons:
        p.use_smooth = True
    mesh.use_auto_smooth = True
    mesh.auto_smooth_angle = math.radians(auto_angle_deg)

def add_bevel(obj, width=0.06, segments=2):
    mod = obj.modifiers.new(name='Bevel', type='BEVEL')
    mod.width = width
    mod.segments = segments
    mod.limit_method = 'ANGLE'
    mod.angle_limit = math.radians(32.0)
    mod.harden_normals = False
    return mod

def apply_box_uv(obj, uv_density=0.25):
    """
    Generate clean world-space triplanar/box UV projection using bmesh
    so every architectural surface, rock, and hull gets crisp non-stretched PBR textures.
    """
    mesh = obj.data
    if mesh.uv_layers and obj.get('custom_uv'):
        return
    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv_layer = bm.loops.layers.uv.verify()
    mw = obj.matrix_world
    for face in bm.faces:
        n = (mw.to_3x3() @ face.normal).normalized()
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = mw @ loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * uv_density, co.y * uv_density
            elif ax >= ay and ax >= az:
                u, v = co.y * uv_density, co.z * uv_density
            else:
                u, v = co.x * uv_density, co.z * uv_density
            loop[uv_layer].uv = (u, v)
    bm.to_mesh(mesh)
    bm.free()

def create_box(name, size_xyz, pos_three, mat, rot_three=(0, 0, 0), bevel=0.0, bevel_segs=2):
    sx, sy, sz = size_xyz
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=to_b(*pos_three))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (sx, sz, sy)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if any(a != 0 for a in rot_three):
        obj.rotation_euler = Euler((rot_three[0], -rot_three[2], rot_three[1]), 'XYZ')
    obj.data.materials.append(mat)
    if bevel > 0:
        add_bevel(obj, width=bevel, segments=bevel_segs)
        set_smooth(obj, 42.0)
    return obj

def create_cyl(name, r_bot, r_top, height, verts, pos_three, mat, rot_three=(0, 0, 0), smooth=True, bevel=0.0):
    bpy.ops.mesh.primitive_cone_add(
        vertices=verts, radius1=r_bot, radius2=r_top, depth=height,
        location=to_b(*pos_three)
    )
    obj = bpy.context.active_object
    obj.name = name
    if any(a != 0 for a in rot_three):
        obj.rotation_euler = Euler((rot_three[0], -rot_three[2], rot_three[1]), 'XYZ')
    obj.data.materials.append(mat)
    if bevel > 0:
        add_bevel(obj, width=bevel, segments=2)
    if smooth:
        set_smooth(obj, 45.0)
    return obj

def join_by_material():
    """
    Merge all mesh objects that share the exact same single material into one mesh.
    Dramatically cuts mobile WebGL draw calls (e.g. 110 -> 9 on pit_complex).
    """
    groups = {}
    for obj in list(bpy.context.scene.objects):
        if obj.type != 'MESH' or len(obj.data.materials) != 1:
            continue
        mname = obj.data.materials[0].name
        groups.setdefault(mname, []).append(obj)

    for mname, objs in groups.items():
        if len(objs) <= 1:
            continue
        bpy.ops.object.select_all(action='DESELECT')
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.join()
        objs[0].name = f'mesh_{mname}'

def export_glb(filename, uv_density=0.25):
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.object.select_all(action='SELECT')
    # 1. Apply modifiers & compute clean box UVs before merging
    for obj in list(bpy.context.selected_objects):
        if obj.type == 'MESH':
            bpy.context.view_layer.objects.active = obj
            for m in list(obj.modifiers):
                try:
                    bpy.ops.object.modifier_apply(modifier=m.name)
                except Exception:
                    pass
            apply_box_uv(obj, uv_density=uv_density)
    # 2. Merge objects by material for ultra-low mobile draw calls
    join_by_material()
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials='EXPORT',
        export_colors=True,
        export_image_format='AUTO',
    )
    kb = os.path.getsize(path) / 1024.0
    n_meshes = sum(1 for o in bpy.context.scene.objects if o.type == 'MESH')
    print(f"[EXPORT] {filename}: {kb:.1f} KB ({n_meshes} draw-call meshes)")


# ==============================================================================
# Curved Architectural Geometry Helpers (Eliminates Boxy Silhouettes!)
# ==============================================================================
def create_loft_shell(name, cross_sections_three, mat, closed_u=False, closed_v=False, smooth_angle=50.0):
    """Build a smooth lofted 3D architectural shell from a list of 3D cross-section rings (Three.js coords)."""
    bm = bmesh.new()
    rings = []
    for ring in cross_sections_three:
        verts = [bm.verts.new(to_b(p[0], p[1], p[2])) for p in ring]
        rings.append(verts)
    bm.verts.ensure_lookup_table()
    n_u = len(rings)
    n_v = len(rings[0])
    u_lim = n_u if closed_u else n_u - 1
    v_lim = n_v if closed_v else n_v - 1
    for i in range(u_lim):
        r0 = rings[i]
        r1 = rings[(i + 1) % n_u]
        for j in range(v_lim):
            j1 = (j + 1) % n_v
            try:
                bm.faces.new((r0[j], r1[j], r1[j1], r0[j1]))
            except ValueError:
                pass
    if not closed_u and closed_v and n_v >= 3:
        try:
            bm.faces.new(list(reversed(rings[0])))
        except ValueError:
            pass
        try:
            bm.faces.new(rings[-1])
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    set_smooth(obj, smooth_angle)
    return obj

def create_tube_arch(name, pts_three, radius, mat, segs=10):
    """Sweep a circular tubular steel arch/strut along a 3D polyline in Three.js coords."""
    bm = bmesh.new()
    rings = []
    n = len(pts_three)
    for i, p in enumerate(pts_three):
        p_b = Vector(to_b(p[0], p[1], p[2]))
        if i == 0:
            t = (Vector(to_b(*pts_three[1])) - p_b).normalized()
        elif i == n - 1:
            t = (p_b - Vector(to_b(*pts_three[n - 2]))).normalized()
        else:
            t = (Vector(to_b(*pts_three[i + 1])) - Vector(to_b(*pts_three[i - 1]))).normalized()
        up = Vector((0, 0, 1)) if abs(t.z) < 0.92 else Vector((1, 0, 0))
        side = t.cross(up).normalized()
        binorm = side.cross(t).normalized()
        ring = []
        for s in range(segs):
            a = (s / segs) * math.pi * 2.0
            vpos = p_b + (side * math.cos(a) + binorm * math.sin(a)) * radius
            ring.append(bm.verts.new(vpos))
        rings.append(ring)
    for i in range(n - 1):
        for s in range(segs):
            s1 = (s + 1) % segs
            try:
                bm.faces.new((rings[i][s], rings[i + 1][s], rings[i + 1][s1], rings[i][s1]))
            except ValueError:
                pass
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    set_smooth(obj, 60.0)
    return obj

def create_strut(name, p0_three, p1_three, radius, mat, segs=8):
    return create_tube_arch(name, [p0_three, p1_three], radius, mat, segs=segs)


def add_parked_gt_car(prefix, cx, cy, cz, yaw_rad, mat_body, mat_glass, mat_rubber, mat_metal, mat_glow):
    """Build a recognizable sculpted low-slung GT race car for pit bays and tech carports."""
    cos_y, sin_y = math.cos(yaw_rad), math.sin(yaw_rad)
    def tf(lx, ly, lz):
        return (cx + lx * cos_y + lz * sin_y, cy + ly, cz - lx * sin_y + lz * cos_y)

    body_secs = []
    profiles = [
        (-2.22, 0.72, 0.18, 0.56),
        (-1.65, 0.94, 0.15, 0.78),
        (-0.55, 0.98, 0.14, 0.86),
        ( 0.75, 0.98, 0.14, 0.88),
        ( 1.75, 0.94, 0.16, 0.84),
        ( 2.20, 0.82, 0.24, 0.76),
    ]
    for lz, hw, y0, y1 in profiles:
        ring = [
            tf(-hw * 0.92, y0, lz),
            tf(-hw, (y0 + y1) * 0.55, lz),
            tf(-hw * 0.78, y1, lz),
            tf( hw * 0.78, y1, lz),
            tf( hw, (y0 + y1) * 0.55, lz),
            tf( hw * 0.92, y0, lz),
        ]
        body_secs.append(ring)
    create_loft_shell(f'{prefix}_body', body_secs, mat_body, closed_u=False, closed_v=True, smooth_angle=48.0)

    cab_secs = [
        [tf(-0.62, 0.78, -0.75), tf(-0.44, 1.12, -0.55), tf(0.44, 1.12, -0.55), tf(0.62, 0.78, -0.75)],
        [tf(-0.66, 0.82,  0.10), tf(-0.48, 1.18,  0.10), tf(0.48, 1.18,  0.10), tf(0.66, 0.82,  0.10)],
        [tf(-0.54, 0.82,  0.95), tf(-0.32, 1.02,  0.90), tf(0.32, 1.02,  0.90), tf(0.54, 0.82,  0.95)],
    ]
    create_loft_shell(f'{prefix}_canopy', cab_secs, mat_glass, closed_u=False, closed_v=True, smooth_angle=52.0)

    create_box(f'{prefix}_wing', (1.84, 0.08, 0.34), tf(0.0, 1.16, 1.98), mat_metal, rot_three=(0, yaw_rad, 0), bevel=0.02)
    for sx in (-0.52, 0.52):
        create_box(f'{prefix}_wstr_{sx}', (0.06, 0.38, 0.18), tf(sx, 0.96, 1.96), mat_metal, rot_three=(0, yaw_rad, 0))

    for wx, wz in ((-0.88, -1.32), (0.88, -1.32), (-0.90, 1.32), (0.90, 1.32)):
        create_cyl(f'{prefix}_wh_{wx}_{wz}', 0.34, 0.34, 0.30, 14, tf(wx, 0.34, wz), mat_rubber, rot_three=(0, yaw_rad, math.pi * 0.5))
        create_cyl(f'{prefix}_rm_{wx}_{wz}', 0.22, 0.22, 0.32, 12, tf(wx, 0.34, wz), mat_metal, rot_three=(0, yaw_rad, math.pi * 0.5))

    for sx in (-0.64, 0.64):
        create_box(f'{prefix}_hl_{sx}', (0.28, 0.10, 0.12), tf(sx, 0.54, -2.14), mat_glow, rot_three=(0, yaw_rad, 0))

def add_garage_equipment(prefix, cx, cy, cz, mat_red, mat_dark, mat_rubber, mat_screen):
    create_box(f'{prefix}_tool', (1.2, 1.15, 0.68), (cx, cy + 0.58, cz - 2.6), mat_red, bevel=0.04)
    create_box(f'{prefix}_tooltop', (1.24, 0.08, 0.72), (cx, cy + 1.18, cz - 2.6), mat_dark, bevel=0.02)
    for k in range(3):
        create_cyl(f'{prefix}_sp_{k}', 0.38, 0.38, 0.28, 12, (cx - 0.8, cy + 0.15 + k * 0.29, cz + 2.5), mat_rubber)
        create_cyl(f'{prefix}_sp2_{k}', 0.38, 0.38, 0.28, 12, (cx + 0.1, cy + 0.15 + k * 0.29, cz + 2.5), mat_rubber)
    create_box(f'{prefix}_desk', (0.75, 1.05, 1.45), (cx - 1.6, cy + 0.52, cz - 1.8), mat_dark, bevel=0.03)
    create_box(f'{prefix}_mon', (0.10, 0.55, 1.10), (cx - 1.6, cy + 1.42, cz - 1.8), mat_screen)

# ==============================================================================
# 1. pit_complex.glb — Sweeping Wave-Canopy Pit Complex + Cylindrical FIA Tower
# ==============================================================================
def build_pit_complex():
    clear_scene()
    m_conc = make_mat('PitConcrete', (0.86, 0.83, 0.78), roughness=0.76, metallic=0.04, tex_set='concrete', albedo_file='concrete_warm.jpg', uv_scale=0.65, normal_strength=0.65)
    m_conc_dark = make_mat('PitConcreteDark', (0.34, 0.37, 0.42), roughness=0.80, metallic=0.08, tex_set='concrete', albedo_file='concrete_dark.jpg', uv_scale=0.65, normal_strength=0.70)
    m_steel = make_mat('PitSteel', (0.42, 0.46, 0.52), roughness=0.38, metallic=0.48, tex_set='metal', albedo_file='metal_steel.jpg', uv_scale=0.85, normal_strength=0.50)
    m_roof = make_mat('PitRoof', (0.86, 0.88, 0.91), roughness=0.36, metallic=0.30, tex_set='metal', albedo_file='metal_silver.jpg', uv_scale=0.45, normal_strength=0.35)
    m_stripe = make_mat('PitAccentRed', (0.88, 0.19, 0.10), roughness=0.34, metallic=0.14, emission=(0.70, 0.13, 0.06), emission_strength=0.32)
    m_glass = make_mat('PitGlass', (0.10, 0.17, 0.26), roughness=0.10, metallic=0.88, emissive_tex='glass_interior_emissive.jpg', uv_scale=0.38, emission_strength=0.65)
    m_tower_glass = make_mat('TowerGlass', (0.10, 0.16, 0.25), roughness=0.09, metallic=0.90, emissive_tex='glass_interior_emissive.jpg', uv_scale=0.45, emission_strength=0.82)
    m_garage = make_mat('GarageGlow', (0.30, 0.22, 0.15), roughness=0.54, metallic=0.08, emissive_tex='glass_interior_emissive.jpg', uv_scale=0.55, emission_strength=0.88)
    m_led = make_mat('LedWarm', (0.98, 0.91, 0.78), roughness=0.22, metallic=0.0, emission=(0.98, 0.80, 0.50), emission_strength=1.15)
    m_beacon = make_mat('BeaconRed', (0.98, 0.14, 0.07), roughness=0.2, emission=(0.98, 0.14, 0.07), emission_strength=1.55)

    pit_len = 108.0
    bays = 10
    bay_span = pit_len / bays

    # Stepped chamfered plinth + recessed garage core
    create_box('pit_plinth', (18.4, 2.2, pit_len + 2.4), (0.6, -0.9, 0.0), m_conc_dark, bevel=0.12)
    create_box('pit_back_core', (7.2, 4.7, pit_len), (4.8, 2.35, 0.0), m_conc, bevel=0.10)
    create_box('pit_garage_floor', (11.0, 0.18, pit_len - 0.6), (-3.8, 0.08, 0.0), m_conc_dark)
    m_car_red = make_mat('PitCarRed', (0.82, 0.10, 0.08), roughness=0.22, metallic=0.65)
    m_car_blue = make_mat('PitCarBlue', (0.09, 0.26, 0.72), roughness=0.22, metallic=0.68)
    m_car_silver = make_mat('PitCarSilver', (0.78, 0.80, 0.84), roughness=0.24, metallic=0.78)
    m_car_amber = make_mat('PitCarAmber', (0.88, 0.48, 0.06), roughness=0.24, metallic=0.62)
    m_rubber = make_mat('PitRubber', (0.09, 0.09, 0.10), roughness=0.88, metallic=0.04)
    m_screen = make_mat('PitScreen', (0.14, 0.58, 0.86), roughness=0.18, emission=(0.18, 0.68, 0.96), emission_strength=1.10)
    car_mats = [m_car_red, m_car_blue, m_car_silver, m_car_amber]
    create_box('pit_2f_core', (12.4, 4.2, pit_len - 2.0), (2.1, 7.35, 0.0), m_conc, bevel=0.12)

    # Sculpted curved aerodynamic 2nd-floor balcony deck + glass balustrade
    deck_sections = []
    for k in range(25):
        t = k / 24.0
        z = -pit_len * 0.5 - 1.2 + t * (pit_len + 2.4)
        wave_x = -0.55 * math.sin(t * math.pi * 2.0)
        ring = [
            (-9.2 + wave_x, 4.58, z),
            (-9.6 + wave_x, 4.92, z),
            (-9.1 + wave_x, 5.26, z),
            (8.2, 5.26, z),
            (8.2, 4.58, z),
        ]
        deck_sections.append(ring)
    create_loft_shell('pit_2f_curved_deck', deck_sections, m_conc, closed_u=False, closed_v=True)

    # Sweeping gull-wing / wave aerodynamic main canopy roof (ZERO flat box roof!)
    roof_sections = []
    stripe_pts = []
    for k in range(37):
        t = k / 36.0
        z = -pit_len * 0.5 - 3.6 + t * (pit_len + 7.2)
        wave_h = 1.05 * math.sin(t * math.pi * 4.0) + 0.45 * math.cos(t * math.pi * 2.0)
        # Airfoil-curved cross-section dipping cleanly toward pit lane and sweeping upward at front nose
        ring = [
            (-14.2, 10.75 + wave_h * 0.85, z),
            (-12.6, 11.45 + wave_h * 0.95, z),
            (-7.0,  11.85 + wave_h * 0.65, z),
            (1.0,   11.20 + wave_h * 0.35, z),
            (9.8,   10.15 + wave_h * 0.15, z),
            (9.8,   9.65  + wave_h * 0.15, z),
            (1.0,   10.45 + wave_h * 0.35, z),
            (-7.0,  10.95 + wave_h * 0.65, z),
            (-12.6, 10.68 + wave_h * 0.95, z),
            (-14.0, 10.42 + wave_h * 0.85, z),
        ]
        roof_sections.append(ring)
        stripe_pts.append((-14.25, 10.62 + wave_h * 0.85, z))
    create_loft_shell('pit_wave_canopy_roof', roof_sections, m_roof, closed_u=False, closed_v=True, smooth_angle=55.0)
    create_tube_arch('pit_wave_red_trim', stripe_pts, 0.14, m_stripe, segs=8)

    # Tapered architectural piers, V-shaped tubular steel wishbone roof columns, & louvered bays
    for b in range(bays + 1):
        bz = -pit_len * 0.5 + b * bay_span
        t = b / float(bays)
        wave_h = 1.05 * math.sin(t * math.pi * 4.0) + 0.45 * math.cos(t * math.pi * 2.0)
        # Tapered angled concrete fin pier
        fin_secs = [
            [(-4.0, 0.0, bz - 0.55), (-7.8, 0.0, bz - 0.32), (-7.8, 0.0, bz + 0.32), (-4.0, 0.0, bz + 0.55)],
            [(-4.0, 4.65, bz - 0.55), (-8.6, 4.65, bz - 0.28), (-8.6, 4.65, bz + 0.28), (-4.0, 4.65, bz + 0.55)],
        ]
        create_loft_shell(f'pier_fin_{b}', fin_secs, m_conc, closed_u=False, closed_v=True, smooth_angle=30.0)
        # Tubular steel V-wishbone columns supporting the sweeping gull-wing canopy
        create_strut(f'vcol_a_{b}', (-10.8, 0.0, bz), (-12.5, 10.8 + wave_h * 0.9, bz - 1.1), 0.18, m_steel)
        create_strut(f'vcol_b_{b}', (-10.8, 0.0, bz), (-12.5, 10.8 + wave_h * 0.9, bz + 1.1), 0.18, m_steel)
        create_strut(f'vtie_{b}', (-8.5, 5.1, bz), (-12.2, 10.7 + wave_h * 0.9, bz), 0.11, m_steel)
        # Exterior vertical sun-louver fin on 2F glass
        create_box(f'mullion_{b}', (0.42, 4.1, 0.16), (-6.95, 7.25, bz), m_steel, bevel=0.02)
        if b < bays:
            mz = bz + bay_span * 0.5
            create_box(f'garage_back_{b}', (0.35, 3.8, bay_span - 1.6), (0.8, 2.0, mz), m_garage)
            create_box(f'garage_ceil_led_{b}', (4.8, 0.10, 0.36), (-3.8, 4.35, mz), m_led)
            sh_h = 0.65 + (b % 3) * 0.30
            create_box(f'shutter_{b}', (0.40, sh_h, bay_span - 1.4), (-7.6, 4.55 - sh_h * 0.5, mz), m_steel, bevel=0.04)
            if b in (1, 3, 5, 7, 8):
                add_parked_gt_car(f'pitcar_{b}', -4.6, 0.16, mz + (0.4 if b % 2 == 0 else -0.4),
                                  math.pi * 0.5 + (0.12 if b % 2 == 0 else -0.10),
                                  car_mats[b % len(car_mats)], m_glass, m_rubber, m_steel, m_led)
            add_garage_equipment(f'piteq_{b}', -2.0, 0.16, mz, m_stripe, m_steel, m_rubber, m_screen)
            create_box(f'bay_led_{b}', (0.28, 0.12, bay_span - 2.6), (-9.2, 4.52, mz), m_led)
            for sub in (-0.28, 0.0, 0.28):
                create_box(f'louver_{b}_{sub}', (0.30, 3.9, 0.09), (-6.92, 7.25, mz + sub * bay_span), m_steel)

    create_box('pit_2f_glass', (0.32, 3.85, pit_len - 1.4), (-6.68, 7.25, 0.0), m_glass)
    create_tube_arch('rail_top', [(-9.2, 6.22, -pit_len * 0.5 - 0.8), (-9.2, 6.22, pit_len * 0.5 + 0.8)], 0.06, m_steel, segs=6)
    create_tube_arch('rail_mid', [(-9.2, 5.68, -pit_len * 0.5 - 0.8), (-9.2, 5.68, pit_len * 0.5 + 0.8)], 0.04, m_steel, segs=6)
    # Vertical steel stanchions supporting 2F balcony handrail (no floating rails!)
    for st in range(25):
        sz = -pit_len * 0.5 - 0.6 + st * ((pit_len + 1.2) / 24.0)
        create_cyl(f'rail_post_{st}', 0.045, 0.045, 1.02, 6, (-9.2, 5.72, sz), m_steel)
    # Concrete & steel anchor footings under every V-wishbone canopy column
    for b in range(bays + 1):
        bz = -pit_len * 0.5 + b * bay_span
        create_box(f'vcol_foot_{b}', (0.95, 0.42, 0.95), (-10.8, 0.21, bz), m_conc, bevel=0.06)
        create_box(f'vcol_plate_{b}', (0.68, 0.12, 0.68), (-10.8, 0.46, bz), m_steel, bevel=0.02)
    # Rooftop HVAC mechanical units tucked behind gull-wing canopy crest
    for hz in (-32.0, -10.0, 12.0, 34.0):
        create_box(f'pit_hvac_{hz}', (2.4, 1.05, 3.6), (4.8, 10.65, hz), m_conc_dark, bevel=0.08)
        create_box(f'pit_hvac_grille_{hz}', (0.12, 0.65, 2.8), (3.58, 10.68, hz), m_steel)

    # Curved aerodynamic cylindrical FIA Race Control Tower (ZERO square box tower!)
    tx, tz = -2.2, -64.0
    create_cyl('tower_plinth', 7.2, 6.6, 2.2, 24, (tx, -0.8, tz), m_conc_dark, bevel=0.12)
    create_cyl('tower_drum', 5.6, 5.0, 14.8, 24, (tx, 7.4, tz), m_conc)
    # Sculpted exterior structural ribs curving around the tower drum
    for r in range(12):
        a = (r / 12.0) * math.pi * 2.0
        create_strut(f'trib_{r}', (tx + math.cos(a) * 5.7, 0.2, tz + math.sin(a) * 5.7),
                     (tx + math.cos(a) * 5.15, 14.9, tz + math.sin(a) * 5.15), 0.16, m_steel, segs=6)
    for fy in (4.2, 8.2, 12.2):
        create_cyl(f'tower_ring_{fy}', 6.2, 6.0, 0.45, 24, (tx, fy, tz), m_conc_dark, bevel=0.06)
    for gy in (6.2, 10.2):
        create_cyl(f'tower_band_glass_{gy}', 5.42, 5.32, 2.5, 24, (tx, gy, tz), m_glass)

    # Cantilevered circular panoramic control deck (28-segment smooth cylinder + tilted glass!)
    create_cyl('tower_deck_flare', 5.3, 8.6, 1.55, 28, (tx - 0.5, 15.1, tz), m_conc, bevel=0.08)
    create_cyl('tower_deck_glass', 7.8, 8.6, 3.75, 28, (tx - 0.5, 17.65, tz), m_tower_glass)
    for m in range(14):
        a = (m / 14.0) * math.pi * 2.0
        create_strut(f'tmul_{m}', (tx - 0.5 + math.cos(a) * 7.85, 15.8, tz + math.sin(a) * 7.85),
                     (tx - 0.5 + math.cos(a) * 8.65, 19.5, tz + math.sin(a) * 8.65), 0.10, m_steel, segs=6)
    # Aerodynamic saucer roof + red light ring + domed cupola
    create_cyl('tower_roof_saucer', 9.2, 10.1, 0.85, 28, (tx - 0.5, 19.85, tz), m_roof, bevel=0.14)
    create_cyl('tower_roof_stripe', 10.14, 10.14, 0.22, 28, (tx - 0.5, 19.85, tz), m_stripe)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=6.4, location=to_b(tx - 0.5, 20.1, tz))
    dome = bpy.context.active_object
    dome.name = 'tower_roof_dome'
    dome.scale = (1.0, 1.0, 0.32)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    dome.data.materials.append(m_roof)
    set_smooth(dome, 60.0)

    # Parabolic radar dish & tapered comms spire
    create_cyl('radar_ped', 0.28, 0.18, 1.9, 10, (tx - 2.6, 22.0, tz + 2.2), m_steel)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=18, ring_count=10, radius=1.9, location=to_b(tx - 2.6, 23.3, tz + 2.2))
    dish = bpy.context.active_object
    dish.name = 'radar_dish'
    dish.scale = (1.0, 1.0, 0.34)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    dish.rotation_euler = Euler((0.65, 0.4, 0.0), 'XYZ')
    dish.data.materials.append(m_roof)
    set_smooth(dish, 60.0)

    create_cyl('mast', 0.24, 0.06, 9.6, 10, (tx + 0.6, 26.2, tz - 0.5), m_steel)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=8, radius=0.34, location=to_b(tx + 0.6, 31.1, tz - 0.5))
    bcn = bpy.context.active_object
    bcn.name = 'tower_beacon'
    bcn.data.materials.append(m_beacon)

    export_glb('pit_complex.glb', uv_density=0.20)

# ==============================================================================
# 2. tech_station.glb — Curved Tensile-Canopy Autonomous Telemetry Hub
# ==============================================================================
def build_tech_station():
    clear_scene()
    m_conc = make_mat('TechConcrete', (0.78, 0.76, 0.72), roughness=0.80, metallic=0.04, tex_set='concrete', albedo_file='concrete_warm.jpg', uv_scale=0.65, normal_strength=0.65)
    m_asph = make_mat('TechPad', (0.24, 0.26, 0.29), roughness=0.84, metallic=0.04, tex_set='concrete', albedo_file='concrete_asph.jpg', uv_scale=0.45, normal_strength=0.60)
    m_steel = make_mat('TechSteel', (0.42, 0.46, 0.52), roughness=0.38, metallic=0.48, tex_set='metal', albedo_file='metal_steel.jpg', uv_scale=0.90, normal_strength=0.50)
    m_c_dark = make_mat('PodDark', (0.56, 0.60, 0.66), roughness=0.44, metallic=0.26, tex_set='metal', albedo_file='metal_steel.jpg', uv_scale=0.75, normal_strength=0.50)
    m_c_red = make_mat('PodRed', (0.82, 0.19, 0.12), roughness=0.40, metallic=0.26, tex_set='metal', albedo_file='metal_red.jpg', uv_scale=0.75, normal_strength=0.50)
    m_canopy = make_mat('TensileWhite', (0.88, 0.89, 0.91), roughness=0.46, metallic=0.14, tex_set='metal', albedo_file='metal_silver.jpg', uv_scale=0.50, normal_strength=0.30)
    m_glass = make_mat('TechGlass', (0.10, 0.18, 0.26), roughness=0.10, metallic=0.88, emissive_tex='glass_interior_emissive.jpg', uv_scale=0.45, emission_strength=0.72)
    m_led = make_mat('TechLed', (0.98, 0.91, 0.78), roughness=0.22, emission=(0.98, 0.80, 0.48), emission_strength=1.15)
    m_beacon = make_mat('TechBeacon', (0.98, 0.14, 0.08), roughness=0.2, emission=(0.98, 0.14, 0.08), emission_strength=1.55)

    # Bright sunlit coastal concrete marine quay base + recessed dark tarmac top apron + coping curb
    create_box('tech_quay_conc', (16.8, 2.3, 90.4), (-5.5, -1.08, 0.0), m_conc, bevel=0.14)
    create_box('tech_pad_top', (15.4, 0.16, 88.8), (-5.4, 0.08, 0.0), m_asph, bevel=0.03)
    create_box('tech_curb', (0.68, 0.38, 90.4), (2.55, 0.26, 0.0), m_conc, bevel=0.06)
    create_box('tech_sea_coping', (0.62, 0.34, 90.4), (-13.6, 0.22, 0.0), m_conc, bevel=0.06)
    # Waterfront tubular steel safety railing along the sea-facing edge
    create_tube_arch('sea_rail_top', [(-13.55, 1.25, -44.2), (-13.55, 1.25, 44.2)], 0.055, m_steel, segs=6)
    create_tube_arch('sea_rail_mid', [(-13.55, 0.78, -44.2), (-13.55, 0.78, 44.2)], 0.038, m_steel, segs=6)
    for rp in range(23):
        rz = -44.0 + rp * 4.0
        create_cyl(f'sea_rpost_{rp}', 0.045, 0.045, 0.96, 6, (-13.55, 0.80, rz), m_steel)

    # Sweeping hyperbolic-wave tensile sail canopy spanning the entire telemetry station & carport!
    canopy_secs = []
    red_edge_pts = []
    for k in range(33):
        t = k / 32.0
        z = -38.5 + t * 72.0
        # 3 dramatic arched bays along Z
        arch_z = 1.65 * abs(math.sin(t * math.pi * 3.0))
        ring = [
            (2.2,  5.35 + arch_z * 0.85, z),
            (-1.2, 6.45 + arch_z * 1.15, z),
            (-6.0, 6.95 + arch_z * 0.90, z),
            (-11.4, 5.65 + arch_z * 0.45, z),
            (-11.4, 5.30 + arch_z * 0.45, z),
            (-6.0, 6.50 + arch_z * 0.90, z),
            (-1.2, 6.05 + arch_z * 1.15, z),
            (2.0,  5.08 + arch_z * 0.85, z),
        ]
        canopy_secs.append(ring)
        red_edge_pts.append((2.24, 5.24 + arch_z * 0.85, z))
    create_loft_shell('tech_tensile_canopy', canopy_secs, m_canopy, closed_u=False, closed_v=True, smooth_angle=55.0)
    create_tube_arch('tech_canopy_trim', red_edge_pts, 0.11, m_c_red, segs=8)

    # Arched tubular steel A-frame masts & tension cables holding up the tensile sails
    for i in range(7):
        mz = -38.5 + i * 12.0
        create_box(f'tfoot_f_{i}', (0.78, 0.34, 0.78), (1.2, 0.17, mz), m_conc, bevel=0.05)
        create_box(f'tfoot_b_{i}', (0.78, 0.34, 0.78), (-10.8, 0.17, mz), m_conc, bevel=0.05)
        create_strut(f'tframe_f_{i}', (1.2, 0.25, mz), (1.9, 5.3, mz), 0.16, m_steel)
        create_strut(f'tframe_b_{i}', (-10.8, 0.25, mz), (-11.1, 5.5, mz), 0.16, m_steel)
        # Overhead curved steel arch rib under each canopy bay
        arch_pts = []
        for s in range(9):
            u = s / 8.0
            ax = 1.9 - u * 13.0
            ay = 5.15 + math.sin(u * math.pi) * 1.55
            arch_pts.append((ax, ay, mz))
        create_tube_arch(f'tarch_{i}', arch_pts, 0.13, m_steel, segs=8)

    # Streamlined beveled/curved aerodynamic telemetry pods (NO square shipping boxes!)
    def add_aero_pod(name, cz, length_z, mat_body):
        secs = []
        for k in range(9):
            u = k / 8.0
            z = cz - length_z * 0.5 + u * length_z
            taper = 0.84 + 0.16 * math.sin(u * math.pi)
            w = 2.6 * taper
            ring = [
                (-6.2 - w, 0.15, z),
                (-6.2 - w * 1.06, 1.9, z),
                (-6.2 - w * 0.82, 3.65, z),
                (-6.2 + w * 0.82, 3.65, z),
                (-6.2 + w * 1.06, 1.9, z),
                (-6.2 + w, 0.15, z),
            ]
            secs.append(ring)
        create_loft_shell(name, secs, mat_body, closed_u=False, closed_v=True, smooth_angle=38.0)
        # Panoramic recessed tinted glass band + louvered sunshades
        create_box(f'{name}_glass', (0.28, 1.55, length_z * 0.68), (-3.55, 2.05, cz), m_glass, bevel=0.04)
        for lv in range(5):
            lz = cz - length_z * 0.30 + lv * (length_z * 0.15)
            create_box(f'{name}_fin_{lv}', (0.45, 1.75, 0.08), (-3.40, 2.05, lz), m_steel)
        # Rooftop compact HVAC/telemetry cooling unit
        create_box(f'{name}_hvac', (1.85, 0.58, 2.4), (-6.4, 3.92, cz), m_conc, bevel=0.06)
        create_box(f'{name}_hvac_vent', (0.10, 0.34, 1.8), (-5.44, 3.94, cz), m_steel)

    add_aero_pod('aero_pod_1', -4.0, 15.0, m_c_dark)
    add_aero_pod('aero_pod_2', 13.0, 16.0, m_c_red)
    add_aero_pod('aero_pod_3', 28.5, 12.0, m_c_dark)

    # Open carport bay LED strips & autonomous charging kiosks under southern tensile canopy
    for lx in (-6.0, -2.0):
        create_box(f'cp_led_{lx}', (0.22, 0.10, 24.0), (lx, 5.45, -26.0), m_led)
    m_t_rub = make_mat('TechRubber', (0.09, 0.09, 0.10), roughness=0.88, metallic=0.04)
    m_t_scr = make_mat('TechScreen', (0.14, 0.62, 0.90), roughness=0.18, emission=(0.18, 0.72, 0.98), emission_strength=1.15)
    m_t_car1 = make_mat('TechCarWhite', (0.86, 0.87, 0.89), roughness=0.22, metallic=0.68)
    m_t_car2 = make_mat('TechCarRed', (0.84, 0.14, 0.10), roughness=0.22, metallic=0.66)
    for cz in (-31.5, -25.5, -19.5):
        create_cyl(f'charger_{cz}', 0.42, 0.34, 2.1, 12, (-8.2, 1.1, cz), m_c_dark, bevel=0.04)
        create_box(f'ch_scr_{cz}', (0.12, 0.48, 0.34), (-7.8, 1.55, cz), m_t_scr)
    add_parked_gt_car('tech_car_1', -3.6, 0.12, -29.0, math.pi * 0.52, m_t_car1, m_glass, m_t_rub, m_steel, m_led)
    add_parked_gt_car('tech_car_2', -3.8, 0.12, -21.5, math.pi * 0.46, m_t_car2, m_glass, m_t_rub, m_steel, m_led)
    add_garage_equipment('tech_eq_1', -6.8, 0.12, -25.5, m_c_red, m_steel, m_t_rub, m_t_scr)

    # Tapered circular lattice telemetry tower + radome
    tx, tz = -5.5, 38.5
    create_cyl('tel_base', 2.8, 2.3, 1.6, 16, (tx, 0.6, tz), m_conc, bevel=0.10)
    for k in range(3):
        a = (k / 3.0) * math.pi * 2.0
        create_strut(f'tel_leg_{k}', (tx + math.cos(a) * 1.9, 1.2, tz + math.sin(a) * 1.9),
                     (tx + math.cos(a) * 0.55, 23.0, tz + math.sin(a) * 0.55), 0.14, m_steel, segs=6)
    for h in (4.5, 9.0, 13.5, 18.0, 22.0):
        r = 1.9 - (h / 23.0) * 1.35
        bpy.ops.mesh.primitive_torus_add(major_radius=r, minor_radius=0.08, major_segments=16, minor_segments=6, location=to_b(tx, h, tz))
        ring_o = bpy.context.active_object
        ring_o.data.materials.append(m_steel)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=10, radius=1.25, location=to_b(tx, 23.8, tz))
    radome = bpy.context.active_object
    radome.data.materials.append(m_canopy)
    set_smooth(radome, 60.0)
    create_cyl('tel_mast', 0.10, 0.04, 4.2, 8, (tx, 26.8, tz), m_steel)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=8, radius=0.30, location=to_b(tx, 29.0, tz))
    tb = bpy.context.active_object
    tb.name = 'telemetry_beacon'
    tb.data.materials.append(m_beacon)

    export_glb('tech_station.glb', uv_density=0.22)

# ==============================================================================
# 3. start_gantry.glb — Sweeping Parabolic Arch & Open-Lattice Space-Frame Gantry
# ==============================================================================
def build_start_gantry():
    clear_scene()
    m_conc = make_mat('GantryConc', (0.82, 0.80, 0.76), roughness=0.78, metallic=0.04, tex_set='concrete', albedo_file='concrete_warm.jpg', uv_scale=0.65, normal_strength=0.65)
    m_steel = make_mat('GantrySteel', (0.40, 0.44, 0.50), roughness=0.38, metallic=0.48, tex_set='metal', albedo_file='metal_steel.jpg', uv_scale=0.90, normal_strength=0.50)
    m_shell = make_mat('GantryShell', (0.85, 0.87, 0.90), roughness=0.38, metallic=0.28, tex_set='metal', albedo_file='metal_silver.jpg', uv_scale=0.55, normal_strength=0.35)
    m_stripe = make_mat('GantryRed', (0.88, 0.19, 0.10), roughness=0.34, metallic=0.14, emission=(0.70, 0.13, 0.06), emission_strength=0.32)
    m_led = make_mat('GantryLed', (0.98, 0.91, 0.78), roughness=0.22, emission=(0.98, 0.82, 0.52), emission_strength=1.15)

    gW = 43.8
    gH = 8.0

    # Sculpted A-frame tubular steel pylons + tapered concrete pedestals
    for sd in (-1, 1):
        px = sd * gW * 0.5
        create_cyl(f'plinth_{sd}', 1.55, 1.15, 1.9, 12, (px, 0.55, 0.0), m_conc, bevel=0.08)
        for dz in (-1.05, 1.05):
            create_strut(f'leg_{sd}_{dz}', (px + sd * 0.55, 0.4, dz), (px, gH + 1.0, dz * 0.72), 0.22, m_steel)
        create_strut(f'brace1_{sd}', (px + sd * 0.40, 2.8, -0.95), (px + sd * 0.15, 5.4, 0.82), 0.11, m_steel)
        create_strut(f'brace2_{sd}', (px + sd * 0.40, 2.8, 0.95), (px + sd * 0.15, 5.4, -0.82), 0.11, m_steel)
        create_cyl(f'pole_{sd}', 0.075, 0.05, 3.4, 8, (px, gH + 2.7, 0.0), m_steel)

    # Curved aerodynamic sign fairing (exact anchor z=±0.94, y=gH+0.16 for live APEX COASTAL GP banner!)
    create_box('beam_core', (gW + 0.8, 1.68, 1.78), (0.0, gH + 0.16, 0.0), m_steel, bevel=0.14)
    create_box('beam_led', (gW - 1.2, 0.12, 0.16), (0.0, gH - 0.76, 0.86), m_led)

    # Sweeping parabolic overhead tubular steel arch + open-lattice truss struts!
    n_arch = 27
    arch_top = []
    arch_bot_f = []
    arch_bot_b = []
    for i in range(n_arch):
        u = i / (n_arch - 1.0)
        x = -gW * 0.5 - 0.8 + u * (gW + 1.6)
        rise = 4.60 * math.sin(u * math.pi)
        arch_top.append((x, gH + 1.15 + rise, 0.0))
        arch_bot_f.append((x, gH + 1.05 + rise * 0.16, 0.92))
        arch_bot_b.append((x, gH + 1.05 + rise * 0.16, -0.92))
    create_tube_arch('gantry_main_arch', arch_top, 0.22, m_shell, segs=12)
    create_tube_arch('gantry_red_arch', [(p[0], p[1] + 0.24, p[2]) for p in arch_top], 0.09, m_stripe, segs=8)
    create_tube_arch('gantry_chord_f', arch_bot_f, 0.12, m_steel, segs=8)
    create_tube_arch('gantry_chord_b', arch_bot_b, 0.12, m_steel, segs=8)
    for i in range(1, n_arch - 1, 2):
        create_strut(f'gweb_f_{i}', arch_bot_f[i], arch_top[i], 0.075, m_steel, segs=6)
        create_strut(f'gweb_b_{i}', arch_bot_b[i], arch_top[i], 0.075, m_steel, segs=6)
        if i + 2 < n_arch:
            create_strut(f'gdiag_f_{i}', arch_bot_f[i], arch_top[i + 2], 0.06, m_steel, segs=6)
            create_strut(f'gdiag_b_{i}', arch_bot_b[i], arch_top[i + 2], 0.06, m_steel, segs=6)

    # Rounded hooded start-light pods + floodlights
    for i in range(5):
        create_box(f'pod_{i}', (0.86, 1.48, 0.48), ((i - 2) * 1.35, gH - 1.55, 0.96), m_steel, bevel=0.12)
    for fx in (-6.5, -2.2, 2.2, 6.5):
        create_cyl(f'flood_{fx}', 0.42, 0.34, 0.50, 12, (fx, gH + 1.32, 1.08), m_steel, rot_three=(1.15, 0, 0))

    export_glb('start_gantry.glb', uv_density=0.28)

# ==============================================================================
# 4. coastal_bridge.glb — Iconic Parabolic Twin-Arch Tied-Arch Sponsor Bridge
# ==============================================================================
def build_coastal_bridge():
    clear_scene()
    m_steel = make_mat('BridgeSteel', (0.40, 0.44, 0.50), roughness=0.38, metallic=0.48, tex_set='metal', albedo_file='metal_steel.jpg', uv_scale=0.80, normal_strength=0.50)
    m_shell = make_mat('BridgeShell', (0.86, 0.88, 0.91), roughness=0.38, metallic=0.24, tex_set='concrete', albedo_file='concrete_white.jpg', uv_scale=0.45, normal_strength=0.42)
    m_red = make_mat('BridgeRed', (0.86, 0.19, 0.11), roughness=0.36, metallic=0.16, emission=(0.65, 0.12, 0.06), emission_strength=0.28)
    m_glass = make_mat('BridgeGlass', (0.10, 0.18, 0.26), roughness=0.12, metallic=0.86, emissive_tex='glass_interior_emissive.jpg', uv_scale=0.40, emission_strength=0.68)
    m_led = make_mat('BridgeLed', (0.98, 0.91, 0.78), roughness=0.22, emission=(0.98, 0.80, 0.48), emission_strength=1.10)

    span = 45.4
    clearH = 8.9

    # Sculpted flared concrete & angled steel V-abutment piers
    for sd in (-1, 1):
        px = sd * (span * 0.5)
        create_cyl(f'abut_base_{sd}', 2.6, 1.9, 3.2, 16, (px, 0.4, 0.0), m_shell, bevel=0.12)
        for dz in (-1.95, 1.95):
            create_strut(f'vleg_in_{sd}_{dz}', (px + sd * 1.1, 0.2, dz * 1.15), (px - sd * 0.3, clearH + 1.8, dz), 0.44, m_steel, segs=10)
            create_strut(f'vleg_out_{sd}_{dz}', (px + sd * 2.2, 0.2, dz * 0.75), (px + sd * 0.4, clearH + 1.8, dz), 0.34, m_steel, segs=10)

    # Aerodynamic haunched bridge deck with curved belly (exact sign mount at z=±2.18, y=clearH+1.50!)
    deck_secs = []
    for k in range(25):
        u = k / 24.0
        x = -span * 0.5 - 1.2 + u * (span + 2.4)
        camber = 0.55 * math.sin(u * math.pi)
        ring = [
            (x, clearH + 0.0 + camber * 0.3, -1.85),
            (x, clearH + 0.45 + camber * 0.2, -2.14),
            (x, clearH + 2.85 + camber * 0.2, -2.14),
            (x, clearH + 3.45 + camber * 0.5, -1.55),
            (x, clearH + 3.45 + camber * 0.5,  1.55),
            (x, clearH + 2.85 + camber * 0.2,  2.14),
            (x, clearH + 0.45 + camber * 0.2,  2.14),
            (x, clearH + 0.0 + camber * 0.3,  1.85),
        ]
        deck_secs.append(ring)
    create_loft_shell('bridge_aero_deck', deck_secs, m_shell, closed_u=False, closed_v=True, smooth_angle=35.0)
    create_box('sky_glass', (span - 4.4, 0.62, 4.24), (0.0, clearH + 2.85, 0.0), m_glass)
    for dz in (-1.65, 1.65):
        create_box(f'sky_led_{dz}', (span - 6.0, 0.14, 0.24), (0.0, clearH - 0.02, dz), m_led)

    # Sweeping twin parabolic steel arches rising 7.8m above the deck + vertical suspender cables + cross-bracing!
    n_a = 27
    arch_f = []
    arch_b = []
    for i in range(n_a):
        u = i / (n_a - 1.0)
        x = -span * 0.5 - 0.6 + u * (span + 1.2)
        h_arch = 7.8 * math.sin(u * math.pi) ** 0.92
        z_in = 2.05 - 0.65 * math.sin(u * math.pi)  # arches lean gracefully inward toward crown!
        arch_f.append((x, clearH + 1.6 + h_arch, z_in))
        arch_b.append((x, clearH + 1.6 + h_arch, -z_in))
    create_tube_arch('bridge_arch_f', arch_f, 0.36, m_shell, segs=12)
    create_tube_arch('bridge_arch_b', arch_b, 0.36, m_shell, segs=12)
    create_tube_arch('bridge_arch_red_f', [(p[0], p[1] + 0.36, p[2]) for p in arch_f], 0.10, m_red, segs=8)
    create_tube_arch('bridge_arch_red_b', [(p[0], p[1] + 0.36, p[2]) for p in arch_b], 0.10, m_red, segs=8)

    # Vertical suspender cables & overhead wind-bracing X-struts between twin arches
    for i in range(2, n_a - 2, 2):
        pf = arch_f[i]
        pb = arch_b[i]
        create_strut(f'susp_f_{i}', (pf[0], clearH + 2.9, 2.0), pf, 0.065, m_steel, segs=6)
        create_strut(f'susp_b_{i}', (pb[0], clearH + 2.9, -2.0), pb, 0.065, m_steel, segs=6)
        if pf[1] > clearH + 4.8:
            create_strut(f'xbrace_{i}', pf, pb, 0.14, m_steel, segs=8)

    export_glb('coastal_bridge.glb', uv_density=0.22)

# ==============================================================================
# 5. coastal_lighthouse.glb — Sculpted Headland + Banded Tower + Keeper's Cottage
# ==============================================================================
def build_coastal_lighthouse():
    clear_scene()
    m_rock = make_mat('LH_Rock', (0.56, 0.52, 0.46), roughness=0.90, metallic=0.02, tex_set='rock', albedo_file='rock_coastal.jpg', uv_scale=0.50, normal_strength=0.95)
    m_white = make_mat('LH_White', (0.88, 0.87, 0.84), roughness=0.60, metallic=0.04, tex_set='concrete', albedo_file='concrete_white.jpg', uv_scale=0.65, normal_strength=0.55)
    m_red = make_mat('LH_Red', (0.80, 0.18, 0.12), roughness=0.52, metallic=0.06, tex_set='concrete', albedo_file='concrete_red.jpg', uv_scale=0.65, normal_strength=0.50)
    m_dark = make_mat('LH_Dark', (0.16, 0.19, 0.24), roughness=0.42, metallic=0.70, tex_set='metal', albedo_file='metal_steel.jpg', uv_scale=0.85, normal_strength=0.45)
    m_glow = make_mat('LH_Glow', (1.0, 0.92, 0.76), roughness=0.14, emission=(1.0, 0.76, 0.36), emission_strength=1.45)

    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=16.5, location=to_b(0.0, 1.2, 0.0))
    rock = bpy.context.active_object
    rock.name = 'lh_headland'
    for v in rock.data.vertices:
        nx, ny, nz = v.co.x / 16.5, v.co.y / 16.5, v.co.z / 16.5
        bump = 1.0 + 0.16 * math.sin(nx * 5.2 + ny * 3.1) * math.cos(nz * 4.4)
        v.co.x *= 1.18 * bump
        v.co.y *= 1.08 * bump
        v.co.z = max(-2.0, v.co.z * 0.44 * bump + 1.5)
    rock.data.materials.append(m_rock)
    set_smooth(rock, 55.0)

    create_cyl('lh_pad', 10.2, 8.8, 2.2, 20, (0.0, 6.2, 0.0), m_rock, bevel=0.15)

    base_y = 6.8
    band_h = 5.2
    for b in range(5):
        r_bot = 3.6 - b * 0.35
        r_top = 3.6 - (b + 1) * 0.35
        mat = m_white if b % 2 == 0 else m_red
        create_cyl(f'lh_band_{b}', r_bot, r_top, band_h + 0.05, 24, (0.0, base_y + (b + 0.5) * band_h, 0.0), mat)
        if b > 0:
            create_cyl(f'lh_ledge_{b}', r_bot + 0.12, r_bot + 0.08, 0.22, 24, (0.0, base_y + b * band_h, 0.0), m_white)

    top_y = base_y + 5 * band_h
    create_cyl('lh_gallery', 2.15, 2.95, 0.9, 24, (0.0, top_y + 0.42, 0.0), m_dark, bevel=0.06)
    bpy.ops.mesh.primitive_torus_add(major_radius=2.76, minor_radius=0.08, major_segments=28, minor_segments=8, location=to_b(0.0, top_y + 1.9, 0.0))
    rail = bpy.context.active_object
    rail.name = 'lh_rail'
    rail.data.materials.append(m_dark)
    set_smooth(rail, 60.0)
    for p in range(14):
        a = (p / 14.0) * math.pi * 2.0
        create_cyl(f'lh_bal_{p}', 0.055, 0.055, 1.15, 6, (math.cos(a) * 2.76, top_y + 1.32, math.sin(a) * 2.76), m_dark)

    create_cyl('lh_lantern', 1.65, 1.65, 2.9, 20, (0.0, top_y + 2.48, 0.0), m_glow)
    for m in range(6):
        a = (m / 6.0) * math.pi * 2.0
        create_cyl(f'lh_lframe_{m}', 0.08, 0.08, 3.0, 6, (math.cos(a) * 1.72, top_y + 2.48, math.sin(a) * 1.72), m_dark)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=2.06, location=to_b(0.0, top_y + 3.9, 0.0))
    dome = bpy.context.active_object
    dome.name = 'lh_dome'
    for v in dome.data.vertices:
        if v.co.z < -0.1:
            v.co.z = -0.1
    dome.data.materials.append(m_red)
    set_smooth(dome, 60.0)
    create_cyl('lh_finial', 0.14, 0.06, 2.5, 8, (0.0, top_y + 6.5, 0.0), m_dark)

    create_box('cottage_body', (5.8, 3.6, 5.2), (6.6, base_y + 1.6, 2.6), m_white, bevel=0.10)
    create_cyl('cottage_roof', 4.45, 0.2, 2.35, 4, (6.6, base_y + 4.5, 2.6), m_red, rot_three=(0, math.pi * 0.25, 0), smooth=False, bevel=0.06)
    create_box('cottage_chimney', (0.72, 1.8, 0.72), (8.2, base_y + 4.8, 1.4), m_white, bevel=0.05)

    export_glb('coastal_lighthouse.glb', uv_density=0.22)

# ==============================================================================
# 6. coastal_yacht.glb — Smooth Subdivided Luxury Motor Yacht with Teak Deck
# ==============================================================================
def build_coastal_yacht():
    clear_scene()
    m_white = make_mat('YachtWhite', (0.90, 0.89, 0.87), roughness=0.28, metallic=0.12)
    m_deck = make_mat('YachtTeak', (0.76, 0.62, 0.45), roughness=0.66, metallic=0.0, tex_set='teak', albedo_file='teak_rich.jpg', uv_scale=1.1, normal_strength=0.75)
    m_glass = make_mat('YachtGlass', (0.06, 0.11, 0.18), roughness=0.08, metallic=0.90)
    m_glow = make_mat('YachtGlow', (0.98, 0.86, 0.62), roughness=0.22, emission=(0.98, 0.72, 0.34), emission_strength=1.10)

    create_box('yacht_hull', (4.4, 2.0, 14.5), (0.0, 0.75, 0.0), m_white, bevel=0.24)
    bpy.ops.mesh.primitive_cone_add(vertices=8, radius1=2.3, radius2=0.25, depth=5.8, location=to_b(0.0, 0.85, -9.8))
    bow = bpy.context.active_object
    bow.name = 'yacht_bow'
    bow.rotation_euler = Euler((math.pi * 0.5, 0.0, 0.0), 'XYZ')
    bow.scale = (0.96, 1.0, 0.46)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bow.data.materials.append(m_white)
    set_smooth(bow, 60.0)

    create_box('yacht_deck_teak', (3.9, 0.18, 13.0), (0.0, 1.78, 0.3), m_deck, bevel=0.06)
    create_box('yacht_super_1', (3.4, 1.55, 8.2), (0.0, 2.52, 0.8), m_white, bevel=0.22)
    create_box('yacht_glass_1', (3.55, 0.76, 5.4), (0.0, 2.62, -0.4), m_glass, bevel=0.08)
    create_box('yacht_super_2', (2.7, 0.96, 4.6), (0.0, 3.72, 1.6), m_white, bevel=0.18)
    create_box('yacht_glass_2', (2.82, 0.52, 2.8), (0.0, 3.68, 0.5), m_glass, bevel=0.06)
    create_box('yacht_glow', (4.50, 0.32, 6.2), (0.0, 1.08, 0.8), m_glow)

    bpy.ops.mesh.primitive_torus_add(major_radius=1.55, minor_radius=0.16, major_segments=18, minor_segments=8, location=to_b(0.0, 4.15, 2.6))
    arch = bpy.context.active_object
    arch.name = 'yacht_arch'
    arch.rotation_euler = Euler((math.pi * 0.5, 0.0, 0.0), 'XYZ')
    for v in arch.data.vertices:
        if v.co.y < 0:
            v.co.y = 0
    arch.data.materials.append(m_white)
    set_smooth(arch, 60.0)

    export_glb('coastal_yacht.glb', uv_density=0.35)

# ==============================================================================
# 7. coastal_sailboat.glb — Smooth Sculpted Sailboat with Billowing Curved Sails
# ==============================================================================
def build_coastal_sailboat():
    clear_scene()
    m_white = make_mat('SailHull', (0.90, 0.89, 0.86), roughness=0.30, metallic=0.10)
    m_mast = make_mat('SailMast', (0.74, 0.77, 0.80), roughness=0.34, metallic=0.72, tex_set='metal', albedo_file='metal_silver.jpg', uv_scale=1.0, normal_strength=0.35)
    m_sail = make_mat('SailCloth', (0.94, 0.91, 0.86), roughness=0.72, metallic=0.0, double_sided=True)

    create_box('sb_hull', (2.6, 1.15, 8.8), (0.0, 0.35, 0.0), m_white, bevel=0.22)
    bpy.ops.mesh.primitive_cone_add(vertices=8, radius1=1.35, radius2=0.18, depth=3.8, location=to_b(0.0, 0.42, -6.1))
    bow = bpy.context.active_object
    bow.name = 'sb_bow'
    bow.rotation_euler = Euler((math.pi * 0.5, 0.0, 0.0), 'XYZ')
    bow.scale = (0.96, 1.0, 0.44)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bow.data.materials.append(m_white)
    set_smooth(bow, 60.0)

    create_box('sb_cabin', (1.7, 0.74, 3.2), (0.0, 1.18, 0.6), m_white, bevel=0.16)
    create_cyl('sb_mast', 0.13, 0.08, 12.0, 10, (0.0, 6.8, -0.5), m_mast)
    create_cyl('sb_boom', 0.06, 0.06, 4.5, 8, (0.0, 2.35, 1.7), m_mast, rot_three=(math.pi * 0.5, 0, 0))

    def make_sail(name, height, width, z_offset, curve_x):
        bm = bmesh.new()
        rows, cols = 8, 5
        grid = []
        for r in range(rows + 1):
            v = r / rows
            y = 2.35 + v * height
            max_z = width * (1.0 - v * 0.96)
            row = []
            for c in range(cols + 1):
                u = c / cols
                z = z_offset + u * max_z
                x = math.sin(u * math.pi) * math.sin(v * math.pi * 0.85) * curve_x
                row.append(bm.verts.new(to_b(x, y, z)))
            grid.append(row)
        for r in range(rows):
            for c in range(cols):
                bm.faces.new((grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]))
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        obj = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(m_sail)
        set_smooth(obj, 70.0)
        return obj

    make_sail('sb_mainsail', 9.6, 4.2, -0.42, 0.52)
    make_sail('sb_jib', 8.4, -3.4, -0.62, 0.38)

    export_glb('coastal_sailboat.glb', uv_density=0.35)

# ==============================================================================
# 8. coastal_palm.glb — Curved Segmented Trunk + 11 Sculpted 3D Fronds (Anatomical UVs)
# ==============================================================================
def build_coastal_palm():
    clear_scene()
    m_trunk = make_mat('PalmTrunk', (0.98, 0.90, 0.78), roughness=0.86, metallic=0.0, tex_set='palm_bark', albedo_file='palm_bark_rich.jpg', uv_scale=1.0, normal_strength=0.85)
    m_frond = make_mat('PalmFrond', (0.96, 1.00, 0.88), roughness=0.64, metallic=0.02, double_sided=True, tex_set='palm_frond', albedo_file='palm_frond_rich.jpg', uv_scale=1.0, normal_strength=0.70)
    m_coco = make_mat('PalmCoco', (0.30, 0.21, 0.12), roughness=0.80, metallic=0.0)

    # Curved trunk with explicit cylindrical UVs (u around trunk, v along rings)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.verify()
    segs = 12
    sides = 7
    rings = []
    for s in range(segs + 1):
        t = s / segs
        y = -0.3 + t * 9.5
        cx = math.sin(t * math.pi * 0.65) * 1.6
        cz = t * 0.4
        r = (0.36 - 0.17 * t) * (1.0 + (0.08 if s % 2 == 0 else -0.04))
        ring = []
        for k in range(sides):
            a = (k / sides) * math.pi * 2.0
            ring.append(bm.verts.new(to_b(cx + math.cos(a) * r, y, cz + math.sin(a) * r)))
        rings.append(ring)
    for s in range(segs):
        v0 = (s / segs) * 4.5
        v1 = ((s + 1) / segs) * 4.5
        for k in range(sides):
            kn = (k + 1) % sides
            u0 = k / sides
            u1 = (k + 1) / sides
            f = bm.faces.new((rings[s][k], rings[s][kn], rings[s + 1][kn], rings[s + 1][k]))
            uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
            for loop, uv in zip(f.loops, uvs):
                loop[uv_layer].uv = uv
    me = bpy.data.meshes.new('palm_trunk')
    bm.to_mesh(me)
    bm.free()
    trunk_obj = bpy.data.objects.new('palm_trunk', me)
    trunk_obj['custom_uv'] = True
    bpy.context.collection.objects.link(trunk_obj)
    trunk_obj.data.materials.append(m_trunk)
    set_smooth(trunk_obj, 50.0)

    tip_x = math.sin(math.pi * 0.65) * 1.6
    tip_y = 9.15
    tip_z = 0.4

    for ci in range(4):
        a = (ci / 4.0) * math.pi * 2.0
        bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=6, radius=0.19, location=to_b(tip_x + math.cos(a) * 0.25, tip_y - 0.25, tip_z + math.sin(a) * 0.25))
        cc = bpy.context.active_object
        cc.data.materials.append(m_coco)

    # 11 sculpted arched V-section 3D fronds with explicit leaf UVs (u across leaflet, v along midrib)
    bm_f = bmesh.new()
    uv_f = bm_f.loops.layers.uv.verify()
    def add_frond(az, length, width, droop, lift):
        f_segs = 6
        ca, sa = math.cos(az), math.sin(az)
        prev = None
        prev_v = 0.0
        for s in range(f_segs + 1):
            u = s / f_segs
            r_out = u * length
            y = tip_y + lift * u + math.sin(u * math.pi * 0.85) * 1.0 - (u * u) * droop
            w = width * math.sin(pow(u, 0.62) * math.pi)
            vd = w * 0.28
            vx_c = tip_x + ca * r_out
            vz_c = tip_z + sa * r_out
            vl = bm_f.verts.new(to_b(vx_c - sa * w, y - vd, vz_c + ca * w))
            vm = bm_f.verts.new(to_b(vx_c, y + 0.09, vz_c))
            vr = bm_f.verts.new(to_b(vx_c + sa * w, y - vd, vz_c - ca * w))
            if prev is not None:
                f1 = bm_f.faces.new((prev[0], vl, vm, prev[1]))
                for loop, uv in zip(f1.loops, [(0.0, prev_v), (0.0, u), (0.5, u), (0.5, prev_v)]):
                    loop[uv_f].uv = uv
                f2 = bm_f.faces.new((prev[1], vm, vr, prev[2]))
                for loop, uv in zip(f2.loops, [(0.5, prev_v), (0.5, u), (1.0, u), (1.0, prev_v)]):
                    loop[uv_f].uv = uv
            prev = (vl, vm, vr)
            prev_v = u

    for i in range(7):
        add_frond((i / 7.0) * math.pi * 2.0 + 0.15, 3.75, 0.74, 1.75, 0.2)
    for i in range(4):
        add_frond((i / 4.0) * math.pi * 2.0 + 0.55, 3.05, 0.64, 0.90, 0.75)

    me_f = bpy.data.meshes.new('palm_fronds')
    bm_f.to_mesh(me_f)
    bm_f.free()
    fronds_obj = bpy.data.objects.new('palm_fronds', me_f)
    fronds_obj['custom_uv'] = True
    bpy.context.collection.objects.link(fronds_obj)
    fronds_obj.data.materials.append(m_frond)
    set_smooth(fronds_obj, 55.0)

    export_glb('coastal_palm.glb', uv_density=0.50)

# ==============================================================================
# 9. timing_tower.glb — Unmanned Autonomous Electronic Timing / Light Pylon
# ==============================================================================
def build_timing_tower():
    clear_scene()
    m_conc = make_mat('TT_Conc', (0.78, 0.76, 0.72), roughness=0.80, metallic=0.04, tex_set='concrete', albedo_file='concrete_warm.jpg', uv_scale=0.65, normal_strength=0.65)
    m_steel = make_mat('TT_Steel', (0.19, 0.23, 0.28), roughness=0.38, metallic=0.72, tex_set='metal', albedo_file='metal_steel.jpg', uv_scale=0.90, normal_strength=0.50)
    m_solar = make_mat('TT_Solar', (0.06, 0.13, 0.26), roughness=0.16, metallic=0.84, tex_set='metal', albedo_file='metal_solar.jpg', uv_scale=1.2, normal_strength=0.35)
    m_panel = make_mat('TT_Panel', (0.09, 0.10, 0.13), roughness=0.30, metallic=0.25)
    m_amber = make_mat('TT_Amber', (0.98, 0.70, 0.18), roughness=0.22, emission=(0.98, 0.66, 0.16), emission_strength=1.25)
    m_led = make_mat('TT_Led', (0.98, 0.91, 0.78), roughness=0.22, emission=(0.98, 0.80, 0.48), emission_strength=1.15)

    create_cyl('tt_base', 1.15, 0.92, 1.35, 8, (0.0, 0.5, 0.0), m_conc, smooth=False, bevel=0.08)
    create_cyl('tt_pole', 0.26, 0.16, 6.2, 10, (0.0, 4.1, 0.0), m_steel)
    create_box('tt_board', (1.45, 2.25, 0.26), (0.0, 4.8, 0.36), m_panel, bevel=0.04)
    create_box('tt_led_top', (1.18, 0.42, 0.08), (0.0, 5.42, 0.51), m_amber)
    create_box('tt_led_bot', (1.18, 0.42, 0.08), (0.0, 4.18, 0.51), m_amber)
    create_box('tt_solar', (2.1, 0.08, 1.15), (0.0, 6.35, -0.45), m_solar, rot_three=(-0.48, 0, 0), bevel=0.02)
    create_box('tt_light_arm', (0.16, 0.16, 1.1), (0.0, 7.15, 0.45), m_steel)
    create_box('tt_light_head', (1.2, 0.22, 0.48), (0.0, 7.22, 0.92), m_steel, bevel=0.03)
    create_box('tt_light_lens', (1.06, 0.10, 0.36), (0.0, 7.10, 0.92), m_led)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=0.28, location=to_b(0.0, 7.52, 0.0))
    bpy.context.active_object.data.materials.append(m_conc)

    export_glb('timing_tower.glb', uv_density=0.35)

if __name__ == '__main__':
    build_pit_complex()
    build_tech_station()
    build_start_gantry()
    build_coastal_bridge()
    build_coastal_lighthouse()
    build_coastal_yacht()
    build_coastal_sailboat()
    build_coastal_palm()
    build_timing_tower()
    print("=== ALL 9 PBR-TEXTURED COASTAL BLENDER GLB ASSETS EXPORTED ===")
