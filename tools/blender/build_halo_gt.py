"""
Halo GT - procedural sports car built entirely from code in Blender.

No external models, textures or images are used: every surface is generated
here from math (lofted cross-sections, revolved profiles, bevelled boxes and
surface patches projected onto the body with ray casts).

Run either way:
    blender -b -P tools/blender/build_halo_gt.py -- --out assets/cars/halo_gt.glb
    python  tools/blender/build_halo_gt.py --out assets/cars/halo_gt.glb   (pip "bpy" module)

Conventions (Blender space; the glTF exporter converts to Y-up):
    +Y = forward, +Z = up, +X = car's right.  Units are metres.
    Ground is z = 0. The driver sits on the left (x < 0).

Hierarchy in the exported file:
    HaloGT (root)
      Body            exterior paint, trim, lights (materials named for the game to drive)
      Cabin           canopy: glass, roof, pillars, engine cover
      Interior        seats, dashboard, console, door cards, pedals
      SteeringColumn  (empty, tilted) -> SteeringWheel  (Blender: rotate about local Y; three.js: local Z)
      Wheel_FL_Steer  (empty; Blender Z / three.js Y to steer) -> Wheel_FL (spin about X), Caliper_FL
      Wheel_FR_Steer  ...
      Wheel_RL_Hub    (empty)                          -> Wheel_RL (spin about X), Caliper_RL
      Wheel_RR_Hub    ...
      Cam_Driver, Cam_Hood, Cam_Chase   (empties: camera anchors for the game)
    Rolling forward means rotating wheels by a NEGATIVE angle about their local X axis.
"""

import math
import os
import sys

import bpy  # must come before bmesh/mathutils when running as a pip module
import bmesh
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

TAU = math.tau

# ----------------------------------------------------------------------------
# Dimensions
# ----------------------------------------------------------------------------
LENGTH_REAR = -2.30
LENGTH_FRONT = 2.34
WHEEL_R = 0.34
FRONT_AXLE_Y = 1.40
REAR_AXLE_Y = -1.35
FRONT_TRACK_X = 0.855
REAR_TRACK_X = 0.865
FRONT_TIRE_W = 0.255
REAR_TIRE_W = 0.305
ARCH_R = 0.39
DRIVER_X = -0.36

# ----------------------------------------------------------------------------
# Small math helpers
# ----------------------------------------------------------------------------


def pchip(keys):
    """Monotone cubic interpolation (no overshoot) through (x, y) keys."""
    xs = [k[0] for k in keys]
    ys = [k[1] for k in keys]
    n = len(xs)
    h = [xs[i + 1] - xs[i] for i in range(n - 1)]
    d = [(ys[i + 1] - ys[i]) / h[i] for i in range(n - 1)]
    m = [0.0] * n
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, n - 1):
        if d[i - 1] * d[i] <= 0:
            m[i] = 0.0
        else:
            w1 = 2 * h[i] + h[i - 1]
            w2 = h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])

    def f(x):
        if x <= xs[0]:
            return ys[0]
        if x >= xs[-1]:
            return ys[-1]
        i = 0
        while xs[i + 1] < x:
            i += 1
        t = (x - xs[i]) / h[i]
        t2, t3 = t * t, t * t * t
        return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i]
                + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1])

    return f


def curves(table):
    """table rows: (y, a, b, c, ...) -> list of interpolators per column."""
    cols = len(table[0]) - 1
    return [pchip([(row[0], row[c + 1]) for row in table]) for c in range(cols)]


def spow(v, p):
    return math.copysign(abs(v) ** p, v)


def smoothstep(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


# ----------------------------------------------------------------------------
# Scene / object helpers
# ----------------------------------------------------------------------------


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)


def get_coll(name):
    c = bpy.data.collections.get(name)
    if c is None:
        c = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(c)
    return c


MATS = {}


def make_mat(name, color, metallic=0.0, rough=0.5, emit=None, strength=0.0,
             alpha=1.0, coat=0.0, coat_rough=0.03, spec=0.5):
    m = bpy.data.materials.new(name)
    if m.node_tree is None:
        m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs[0], nt.nodes["Material Output"].inputs[0])
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Specular IOR Level"].default_value = spec
    if coat > 0:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough
    if emit is not None:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1.0)
        bsdf.inputs["Emission Strength"].default_value = strength
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        m.surface_render_method = "BLENDED"
        m.use_backface_culling = False
    m.diffuse_color = (*color, alpha)
    MATS[name] = m
    return m


def build_materials():
    MATS.clear()
    # Pearl white paint with a clear coat; reads well under coloured neon.
    make_mat("Paint", (0.80, 0.82, 0.86), metallic=0.35, rough=0.28, coat=1.0)
    make_mat("GlossBlack", (0.012, 0.012, 0.014), rough=0.12, coat=1.0)
    make_mat("Carbon", (0.025, 0.026, 0.03), metallic=0.2, rough=0.38)
    make_mat("MatteBlack", (0.008, 0.008, 0.009), rough=0.8)
    make_mat("WheelWell", (0.006, 0.006, 0.007), rough=0.9)
    make_mat("Glass", (0.02, 0.025, 0.035), rough=0.02, alpha=0.22, spec=0.5)
    make_mat("GlassEngine", (0.01, 0.01, 0.012), rough=0.05, alpha=0.75, spec=0.8)
    make_mat("LensGlass", (0.05, 0.06, 0.08), metallic=0.6, rough=0.08)
    make_mat("MirrorGlass", (0.9, 0.92, 0.95), metallic=1.0, rough=0.02)
    make_mat("Headlight", (1.0, 1.0, 1.0), emit=(0.85, 0.95, 1.0), strength=30.0)
    make_mat("DRL", (0.6, 1.0, 1.0), emit=(0.25, 0.95, 1.0), strength=18.0)
    make_mat("TailLight", (0.6, 0.0, 0.02), emit=(1.0, 0.02, 0.06), strength=14.0)
    make_mat("Underglow", (0.2, 1.0, 1.0), emit=(0.1, 0.9, 1.0), strength=8.0)
    make_mat("Tire", (0.018, 0.018, 0.02), rough=0.72)
    make_mat("TireSidewall", (0.03, 0.03, 0.032), rough=0.6)
    make_mat("Rim", (0.10, 0.105, 0.115), metallic=1.0, rough=0.22)
    make_mat("RimLip", (0.75, 0.77, 0.8), metallic=1.0, rough=0.12)
    make_mat("BrakeDisc", (0.35, 0.35, 0.36), metallic=1.0, rough=0.35)
    make_mat("Caliper", (0.0, 0.62, 0.75), rough=0.3, coat=0.6)
    make_mat("Exhaust", (0.25, 0.22, 0.2), metallic=1.0, rough=0.3)
    # Interior
    make_mat("Interior", (0.02, 0.02, 0.024), rough=0.7)
    make_mat("Leather", (0.028, 0.026, 0.03), rough=0.5, spec=0.35)
    make_mat("Alcantara", (0.045, 0.045, 0.05), rough=0.95, spec=0.2)
    make_mat("Trim", (0.30, 0.31, 0.33), metallic=1.0, rough=0.25)
    make_mat("Screen", (0.02, 0.05, 0.07), emit=(0.15, 0.75, 1.0), strength=3.0)
    make_mat("ScreenAccent", (0.1, 0.0, 0.08), emit=(1.0, 0.15, 0.6), strength=4.0)
    make_mat("AmbientLight", (0.1, 0.0, 0.08), emit=(1.0, 0.1, 0.65), strength=6.0)
    make_mat("AccentCyan", (0.0, 0.55, 0.65), rough=0.4)


def obj_from_bm(bm, name, mats, coll, smooth_angle=None, parent=None):
    me = bpy.data.meshes.new(name)
    if smooth_angle is not None:
        for f in bm.faces:
            f.smooth = True
        for e in bm.edges:
            if len(e.link_faces) == 2:
                try:
                    if e.calc_face_angle() > smooth_angle:
                        e.smooth = False
                except ValueError:
                    e.smooth = False
            else:
                e.smooth = False
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(MATS[m])
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    if parent is not None:
        ob.parent = parent
    return ob


def add_faces(bm, verts, faces, mat_index=0):
    vs = [bm.verts.new(v) for v in verts]
    out = []
    for f in faces:
        try:
            face = bm.faces.new([vs[i] for i in f])
            face.material_index = mat_index
            out.append(face)
        except ValueError:
            pass
    return vs, out


def grid_faces(rows, cols, wrap_cols=False, wrap_rows=False):
    """Quad faces for a rows x cols vertex grid (row-major indices)."""
    faces = []
    rr = rows if wrap_rows else rows - 1
    cc = cols if wrap_cols else cols - 1
    for i in range(rr):
        for j in range(cc):
            a = i * cols + j
            b = i * cols + (j + 1) % cols
            c = ((i + 1) % rows) * cols + (j + 1) % cols
            d = ((i + 1) % rows) * cols + j
            faces.append((a, b, c, d))
    return faces


def rounded_box(bm, size, center=(0, 0, 0), bevel=0.02, segs=3, rot=None, mat_index=0):
    """Add a bevelled box to bm. rot: Euler-like (rx, ry, rz) in degrees."""
    tmp = bmesh.new()
    bmesh.ops.create_cube(tmp, size=1.0)
    bmesh.ops.scale(tmp, vec=size, verts=tmp.verts)
    if bevel > 0:
        b = min(bevel, min(size) * 0.49)
        bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=b, segments=segs,
                        profile=0.5, affect='EDGES', clamp_overlap=True)
    m = Matrix.Translation(center)
    if rot:
        rx, ry, rz = (math.radians(a) for a in rot)
        m = m @ Matrix.Rotation(rz, 4, 'Z') @ Matrix.Rotation(ry, 4, 'Y') @ Matrix.Rotation(rx, 4, 'X')
    bmesh.ops.transform(tmp, matrix=m, verts=tmp.verts)
    for f in tmp.faces:
        f.material_index = mat_index
    merge_bm(bm, tmp)


def merge_bm(dst, src):
    me = bpy.data.meshes.new("_tmp")
    src.to_mesh(me)
    src.free()
    dst.from_mesh(me)
    bpy.data.meshes.remove(me)


def cylinder(bm, radius, depth, segs, matrix, mat_index=0, cap=True, r2=None):
    """Cylinder along local Z, centred, transformed by matrix."""
    r2 = radius if r2 is None else r2
    verts, faces = [], []
    for k in range(segs):
        a = TAU * k / segs
        verts.append((radius * math.cos(a), radius * math.sin(a), -depth / 2))
    for k in range(segs):
        a = TAU * k / segs
        verts.append((r2 * math.cos(a), r2 * math.sin(a), depth / 2))
    for k in range(segs):
        faces.append((k, (k + 1) % segs, segs + (k + 1) % segs, segs + k))
    if cap:
        faces.append(tuple(reversed(range(segs))))
        faces.append(tuple(range(segs, 2 * segs)))
    verts = [tuple(matrix @ Vector(v)) for v in verts]
    return add_faces(bm, verts, faces, mat_index)


def revolve(bm, profile, steps, mat_indices=None, closed_profile=True,
            angle0=0.0, angle1=TAU, mirror=False, cap_ends=False, offset=(0, 0, 0)):
    """Revolve a profile of (axial, radius) points around the X axis.

    Vertex = (axial, r*sin(t), r*cos(t)); t=0 points up, t=-90deg points to -Y (rear).
    mat_indices: one per profile segment.
    """
    full = abs((angle1 - angle0) - TAU) < 1e-6
    n_ang = steps if full else steps + 1
    P = len(profile)
    verts = []
    for k in range(n_ang):
        t = angle0 + (angle1 - angle0) * k / steps
        st, ct = math.sin(t), math.cos(t)
        for a, r in profile:
            x = -a if mirror else a
            verts.append((x + offset[0], r * st + offset[1], r * ct + offset[2]))
    vs = [bm.verts.new(v) for v in verts]
    segs = P if closed_profile else P - 1
    faces = []
    for k in range(steps):
        k2 = (k + 1) % n_ang
        for i in range(segs):
            i2 = (i + 1) % P
            quad = [vs[k * P + i], vs[k * P + i2], vs[k2 * P + i2], vs[k2 * P + i]]
            if mirror:
                quad.reverse()
            try:
                f = bm.faces.new(quad)
            except ValueError:
                continue
            f.material_index = mat_indices[i] if mat_indices else 0
            faces.append(f)
    if cap_ends and not full:
        for k, rev in ((0, False), (n_ang - 1, True)):
            ring = [vs[k * P + i] for i in range(P)]
            if rev != mirror:
                ring.reverse()
            try:
                f = bm.faces.new(ring)
                f.material_index = mat_indices[0] if mat_indices else 0
            except ValueError:
                pass
    return faces


def mirror_bm_x(bm):
    bmesh.ops.scale(bm, vec=(-1, 1, 1), verts=bm.verts)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)


# ----------------------------------------------------------------------------
# Body (lofted tub)
# ----------------------------------------------------------------------------

#   y,      half-width, bottom, shoulder z, top-centre z, fender bump
BODY_TABLE = [
    (-2.30, 0.90, 0.30, 0.58, 0.90, 0.00),
    (-2.24, 0.97, 0.20, 0.57, 0.93, 0.03),
    (-1.95, 1.01, 0.14, 0.56, 0.86, 0.10),
    (-1.35, 1.02, 0.12, 0.56, 0.80, 0.17),
    (-0.85, 0.99, 0.11, 0.53, 0.80, 0.10),
    (-0.25, 0.955, 0.11, 0.51, 0.80, 0.04),
    (0.55, 0.955, 0.11, 0.51, 0.78, 0.05),
    (1.05, 0.98, 0.12, 0.53, 0.70, 0.16),
    (1.40, 1.00, 0.12, 0.54, 0.64, 0.26),
    (1.85, 0.975, 0.14, 0.47, 0.57, 0.17),
    (2.15, 0.91, 0.15, 0.40, 0.50, 0.07),
    (2.28, 0.80, 0.16, 0.34, 0.42, 0.02),
    (2.34, 0.64, 0.19, 0.31, 0.36, 0.00),
]
BODY_W, BODY_ZB, BODY_ZS, BODY_ZT, BODY_BUMP = curves(BODY_TABLE)
N_TOP, N_BOT = 3.4, 9.0
RING_SAMPLES = 400
_SECTION_CACHE = {}


def _section(y):
    """Dense cross-section at station y plus a normalised arc-length-ish parameter.

    The parameter s runs 0..1 around the ring: 0 = right shoulder, 0.25 = top centre,
    0.5 = left shoulder, 0.75 = bottom centre. Spacing follows arc length plus a
    curvature term, so flat panels and tight edges both get enough vertices.
    """
    key = round(y, 7)
    hit = _SECTION_CACHE.get(key)
    if hit:
        return hit
    w, zb, zs, zt, bump = BODY_W(y), BODY_ZB(y), BODY_ZS(y), BODY_ZT(y), BODY_BUMP(y)
    pts = []
    for k in range(RING_SAMPLES):
        t = TAU * k / RING_SAMPLES
        c, sn = math.cos(t), math.sin(t)
        if sn >= 0:
            h = abs(sn) ** (2 / N_TOP)
            x = w * spow(c, 2 / N_TOP) * (1 - 0.07 * h)            # tumblehome
            z = zs + (zt - zs) * h
            xb, sb = w - 0.21, 0.20
            z += bump * math.exp(-((abs(x) - xb) / sb) ** 2) * abs(sn) ** 0.6
        else:
            h = abs(sn) ** (2 / N_BOT)
            x = w * spow(c, 2 / N_BOT) * (1 - 0.10 * h)            # tuck-under
            z = zs - (zs - zb) * h
        pts.append((x, z))
    M = RING_SAMPLES
    cum = [0.0]
    for k in range(M):
        x0, z0 = pts[k - 1]
        x1, z1 = pts[k]
        x2, z2 = pts[(k + 1) % M]
        ds = math.hypot(x2 - x1, z2 - z1)
        x3, z3 = pts[(k + 2) % M]
        a0 = math.atan2(z1 - z0, x1 - x0)
        a1 = math.atan2(z2 - z1, x2 - x1)
        a2 = math.atan2(z3 - z2, x3 - x2)
        turn = 0.5 * (abs((a1 - a0 + math.pi) % TAU - math.pi) + abs((a2 - a1 + math.pi) % TAU - math.pi))
        cum.append(cum[-1] + ds + 0.03 * turn)
    total = cum[-1]
    cum = [c / total for c in cum]
    _SECTION_CACHE[key] = (pts, cum)
    return pts, cum


def body_point(y, s):
    pts, cum = _section(y)
    s %= 1.0
    lo, hi = 0, len(cum) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if cum[mid] <= s:
            lo = mid
        else:
            hi = mid
    t = (s - cum[lo]) / max(1e-12, cum[hi] - cum[lo])
    x0, z0 = pts[lo % RING_SAMPLES]
    x1, z1 = pts[hi % RING_SAMPLES]
    return Vector((x0 + (x1 - x0) * t, y, z0 + (z1 - z0) * t))


def body_normal(y, s):
    e = 1e-3
    ds = body_point(y, s + e) - body_point(y, s - e)
    dy = body_point(y + e, s) - body_point(y - e, s)
    n = dy.cross(ds)
    p = body_point(y, s)
    out = Vector((p.x, 0.0, p.z - 0.45))
    if abs(y) > 2.2:
        out.y = 2.0 * math.copysign(1, y)
    if n.dot(out) < 0:
        n = -n
    return n.normalized()


def s_near(y, x, z):
    """Parameter s of the ring point at station y closest to (x, z)."""
    pts, cum = _section(y)
    best, bk = 1e9, 0
    for k, (px, pz) in enumerate(pts):
        d = (px - x) ** 2 + (pz - z) ** 2
        if d < best:
            best, bk = d, k
    return cum[bk]


def build_body(coll, n_sections=90, n_ring=88):
    bm = bmesh.new()
    ys = []
    for i in range(n_sections):
        u = i / (n_sections - 1)
        u = 0.55 * (0.5 - 0.5 * math.cos(math.pi * u)) + 0.45 * u   # denser near the ends
        ys.append(LENGTH_REAR + (LENGTH_FRONT - LENGTH_REAR) * u)
    verts = [tuple(body_point(y, j / n_ring)) for y in ys for j in range(n_ring)]
    faces = grid_faces(len(ys), n_ring, wrap_cols=True)
    vs, _ = add_faces(bm, verts, faces, 0)
    bm.faces.new([vs[j] for j in range(n_ring)])
    bm.faces.new([vs[(len(ys) - 1) * n_ring + j] for j in range(n_ring)])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from_bm(bm, "BodyShell", ["Paint"], coll)


def build_cutters(coll):
    cutters = []
    # wheel arches: short cylinders on the outside only (no tunnel through the car)
    for (y, xt, w) in ((FRONT_AXLE_Y, FRONT_TRACK_X, FRONT_TIRE_W), (REAR_AXLE_Y, REAR_TRACK_X, REAR_TIRE_W)):
        for side in (-1, 1):
            bm = bmesh.new()
            inner = xt - w / 2 - 0.06
            depth = 1.4 - inner
            m = Matrix.Translation((side * (inner + depth / 2), y, WHEEL_R)) @ Matrix.Rotation(math.pi / 2, 4, 'Y')
            cylinder(bm, ARCH_R, depth, 48, m)
            ob = obj_from_bm(bm, f"ArchCut_{side}_{y}", ["WheelWell"], coll)
            cutters.append(ob)
    # cockpit tub
    bm = bmesh.new()
    rounded_box(bm, (1.32, 1.40, 1.5), center=(0, -0.06, 0.17 + 0.75), bevel=0.10, segs=3)
    cutters.append(obj_from_bm(bm, "CabinCut", ["Interior"], coll))
    return cutters


def apply_modifiers(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=dg)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    bpy.data.meshes.remove(old)


def boolean_cut(ob, cutters, coll_name="_cutters"):
    cc = get_coll(coll_name)
    for c in cutters:
        for uc in list(c.users_collection):
            uc.objects.unlink(c)
        cc.objects.link(c)
    mod = ob.modifiers.new("cut", 'BOOLEAN')
    mod.operation = 'DIFFERENCE'
    mod.operand_type = 'COLLECTION'
    mod.collection = cc
    mod.solver = 'EXACT'
    mod.material_mode = 'TRANSFER'
    apply_modifiers(ob)
    for c in cutters:
        me = c.data
        bpy.data.objects.remove(c)
        bpy.data.meshes.remove(me)
    bpy.data.collections.remove(cc)


def set_smooth(ob, angle_deg=35.0):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    a = math.radians(angle_deg)
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        if len(e.link_faces) != 2:
            e.smooth = False
            continue
        try:
            e.smooth = e.calc_face_angle() <= a
        except ValueError:
            e.smooth = False
    bm.to_mesh(ob.data)
    bm.free()


# ----------------------------------------------------------------------------
# Canopy (glasshouse)
# ----------------------------------------------------------------------------

#   y,     base half-width, roof half-width, base z, top z
CANOPY_TABLE = [
    (-2.16, 0.74, 0.56, 0.72, 0.80),
    (-2.02, 0.80, 0.62, 0.70, 0.865),
    (-1.70, 0.83, 0.62, 0.64, 0.905),
    (-1.30, 0.84, 0.60, 0.58, 0.965),
    (-0.90, 0.85, 0.57, 0.54, 1.035),
    (-0.55, 0.86, 0.555, 0.52, 1.095),
    (-0.20, 0.865, 0.55, 0.52, 1.120),
    (0.15, 0.865, 0.55, 0.52, 1.100),
    (0.50, 0.86, 0.56, 0.52, 1.005),
    (0.80, 0.85, 0.58, 0.52, 0.885),
    (1.05, 0.83, 0.60, 0.52, 0.765),
    (1.24, 0.80, 0.60, 0.52, 0.650),
]
CAN_WB, CAN_WT, CAN_ZB, CAN_ZT = curves(CANOPY_TABLE)
N_CAN = 3.4
CANOPY_WIDEN = 1.04


def canopy_point(y, s):
    """s in [0, pi]: 0 = right base, pi/2 = roof centre, pi = left base."""
    wb, wt, zb, zt = CAN_WB(y), CAN_WT(y), CAN_ZB(y), CAN_ZT(y)
    c, sn = math.cos(s), math.sin(s)
    h = abs(sn) ** (2 / N_CAN)
    width = (wb + (wt - wb) * h ** 1.4) * CANOPY_WIDEN
    x = width * spow(c, 2 / N_CAN)
    z = zb + (zt - zb) * h
    return (x, y, z)


def build_canopy(coll, n_sec=60, n_arc=40):
    bm = bmesh.new()
    y0, y1 = CANOPY_TABLE[0][0], CANOPY_TABLE[-1][0]
    ys = [y0 + (y1 - y0) * i / (n_sec - 1) for i in range(n_sec)]
    verts = []
    for y in ys:
        for j in range(n_arc):
            verts.append(canopy_point(y, math.pi * j / (n_arc - 1)))
    faces = grid_faces(n_sec, n_arc)
    vs = [bm.verts.new(v) for v in verts]
    mats = ["Glass", "GlossBlack", "Paint", "GlassEngine"]
    for f in faces:
        face = bm.faces.new([vs[i] for i in f])
        i_sec = f[0] // n_arc
        j = f[0] % n_arc
        y = (ys[i_sec] + ys[i_sec + 1]) / 2
        s = math.pi * (j + 0.5) / (n_arc - 1)
        band = abs(s - math.pi / 2) / (math.pi / 2)  # 0 centre .. 1 base
        if y > 0.16:                       # windscreen zone
            if band < 0.58:
                mi = 0
            elif band < 0.70:
                mi = 1                     # A-pillar
            else:
                mi = 0                     # side glass (front part)
        elif y > -0.62:                    # roof zone
            if band < 0.58:
                mi = 1                     # black roof
            elif band < 0.68:
                mi = 1                     # roof rail
            else:
                mi = 0                     # side glass
        elif y > -0.76:
            mi = 1                         # C-pillar
        else:                              # engine cover
            if band < 0.52:
                mi = 3
            elif band < 0.60:
                mi = 1
            else:
                mi = 2                     # buttress in body colour
        face.material_index = mi
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    # make normals point outward (up)
    up = sum((f.normal.z for f in bm.faces), 0.0)
    if up < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    return obj_from_bm(bm, "Cabin", mats, coll, smooth_angle=math.radians(40))


# ----------------------------------------------------------------------------
# Surface-projected details
# ----------------------------------------------------------------------------


class Surface:
    def __init__(self, obs):
        verts, polys = [], []
        for ob in obs:
            mw = ob.matrix_world
            base = len(verts)
            verts.extend(mw @ v.co for v in ob.data.vertices)
            polys.extend([base + i for i in p.vertices] for p in ob.data.polygons)
        self.bvh = BVHTree.FromPolygons(verts, polys)

    def hit(self, p, d):
        d = Vector(d).normalized()
        loc, nor, _, _ = self.bvh.ray_cast(Vector(p) - d * 3.0, d, 6.0)
        return loc, nor


def _orient(tmp, nref):
    bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
    if sum(f.normal.dot(nref) * f.calc_area() for f in tmp.faces) < 0:
        bmesh.ops.reverse_faces(tmp, faces=tmp.faces)


def _sample(poly, u):
    n = len(poly) - 1
    f = u * n
    i = min(int(f), n - 1)
    t = f - i
    return tuple(a + (b - a) * t for a, b in zip(poly[i], poly[i + 1]))


def _patch_mesh(bm, top, bot, ok, nu, nv, mat_index, nref):
    tmp = bmesh.new()
    cols = nv + 1
    vt = [tmp.verts.new(v) for v in top]
    vb = [tmp.verts.new(v) for v in bot] if bot else None
    for (a, b, c, d) in grid_faces(nu + 1, cols):
        if ok[a] and ok[b] and ok[c] and ok[d]:
            tmp.faces.new([vt[a], vt[b], vt[c], vt[d]])
    if bot:
        ring = ([j for j in range(cols)] + [i * cols + nv for i in range(1, nu + 1)]
                + [nu * cols + j for j in range(nv - 1, -1, -1)] + [i * cols for i in range(nu - 1, 0, -1)])
        for k in range(len(ring)):
            a, b = ring[k], ring[(k + 1) % len(ring)]
            if ok[a] and ok[b]:
                try:
                    tmp.faces.new([vt[a], vt[b], vb[b], vb[a]])
                except ValueError:
                    pass
    for v in [v for v in tmp.verts if not v.link_faces]:
        tmp.verts.remove(v)
    _orient(tmp, nref)
    for f in tmp.faces:
        f.material_index = mat_index
    merge_bm(bm, tmp)


def param_patch(bm, edge_a, edge_b, mat_index, nu=12, nv=2, offset=0.004, depth=0.012,
                solid=True, mirror=False):
    """Inlay that follows the body exactly, given two edges as (y, s) polylines."""
    top, bot, ok, nref = [], [], [], Vector()
    for i in range(nu + 1):
        a, b = _sample(edge_a, i / nu), _sample(edge_b, i / nu)
        for j in range(nv + 1):
            t = j / nv
            y = a[0] + (b[0] - a[0]) * t
            s = a[1] + (b[1] - a[1]) * t
            if mirror:
                s = 0.5 - s
            p, n = body_point(y, s), body_normal(y, s)
            nref += n
            top.append(p + n * offset)
            bot.append(p - n * depth)
            ok.append(True)
    _patch_mesh(bm, top, bot if solid else None, ok, nu, nv, mat_index, nref)


def surface_patch(bm, surf, edge_a, edge_b, direction, mat_index, nu=16, nv=3,
                  offset=0.004, depth=0.012, solid=True):
    """Inlay projected along `direction` onto a mesh (used for the flat front/rear faces)."""
    d = Vector(direction).normalized()
    top, bot, ok, nref = [], [], [], Vector()
    for i in range(nu + 1):
        a, b = Vector(_sample(edge_a, i / nu)), Vector(_sample(edge_b, i / nu))
        for j in range(nv + 1):
            loc, nor = surf.hit(a.lerp(b, j / nv), d)
            if loc is None:
                ok.append(False)
                top.append(Vector())
                bot.append(Vector())
                continue
            nref += nor
            ok.append(True)
            top.append(loc + nor * offset)
            bot.append(loc - nor * depth)
    _patch_mesh(bm, top, bot if solid else None, ok, nu, nv, mat_index, nref)


def s_x(y, x):
    """s on the upper-right quarter of station y where the surface reaches |x|."""
    lo, hi = 0.0, 0.25
    for _ in range(36):
        mid = (lo + hi) / 2
        if body_point(y, mid).x > x:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def s_z(y, z):
    """s on the right flank of station y at height z."""
    lo, hi = -0.22, 0.05
    for _ in range(36):
        mid = (lo + hi) / 2
        if body_point(y, mid).z < z:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def top_edge(pts):
    return [(y, s_x(y, x)) for (y, x) in pts]


def side_edge(pts):
    return [(y, s_z(y, z)) for (y, z) in pts]


def build_body_details(coll, body, cabin):
    surf = Surface([body])
    surf_cab = Surface([cabin])
    mats = ["GlossBlack", "Carbon", "MatteBlack", "Headlight", "DRL", "TailLight",
            "LensGlass", "Underglow", "Exhaust", "MirrorGlass", "Paint", "Leather"]
    MI = {m: i for i, m in enumerate(mats)}
    bm = bmesh.new()
    # leather capping on the sill tops inside the canopy, so the cabin reads as trimmed
    ys = [0.60 - 1.34 * k / 12 for k in range(13)]
    for mir in (False, True):
        param_patch(bm, top_edge([(y, 0.665) for y in ys]), top_edge([(y, 0.875) for y in ys]), MI["Leather"],
                    nu=12, nv=3, offset=0.003, mirror=mir)
    FWD = (0, -1, 0)        # rays fired at the nose from the front
    BACK = (0, 1, 0)        # rays fired at the tail from behind
    for side in (1, -1):
        mir = side < 0
        # --- headlights: a slanted dark lens on the nose corner, a DRL blade along its top edge
        lens_a = top_edge([(2.150, 0.46), (2.085, 0.66), (2.010, 0.86)])
        lens_b = top_edge([(2.255, 0.44), (2.200, 0.66), (2.125, 0.885)])
        param_patch(bm, lens_a, lens_b, MI["LensGlass"], nu=14, nv=4, offset=0.003, mirror=mir)
        drl_a = top_edge([(2.125, 0.46), (2.060, 0.66), (1.985, 0.86)])
        drl_b = top_edge([(2.150, 0.46), (2.085, 0.66), (2.010, 0.86)])
        param_patch(bm, drl_a, drl_b, MI["DRL"], nu=16, nv=1, offset=0.007, mirror=mir)
        for (y, x) in ((2.215, 0.56), (2.170, 0.70), (2.120, 0.82)):
            s = s_x(y, x)
            s = 0.5 - s if mir else s
            p, n = body_point(y, s), body_normal(y, s)
            m = Matrix.Translation(p + n * 0.006) @ n.to_track_quat('Z', 'Y').to_matrix().to_4x4()
            cylinder(bm, 0.022, 0.01, 20, m, MI["Headlight"])
        # --- front intakes (lower corners) and a slim centre slot
        sx = 1 if side > 0 else -1
        it = [(sx * 0.40, 0, 0.285), (sx * 0.62, 0, 0.295), (sx * 0.79, 0, 0.30)]
        ib = [(sx * 0.42, 0, 0.205), (sx * 0.62, 0, 0.205), (sx * 0.76, 0, 0.215)]
        surface_patch(bm, surf, it, ib, FWD, MI["MatteBlack"], nu=24, nv=10, offset=0.005)
        # --- side blade + air intake ahead of the rear wheel
        blade_a = side_edge([(1.02, 0.40), (0.40, 0.42), (-0.30, 0.47), (-0.62, 0.58), (-0.90, 0.60)])
        blade_b = side_edge([(1.02, 0.32), (0.40, 0.31), (-0.30, 0.32), (-0.66, 0.36), (-0.90, 0.36)])
        param_patch(bm, blade_a, blade_b, MI["GlossBlack"], nu=24, nv=4, offset=0.003, mirror=mir)
        in_a = side_edge([(-0.40, 0.495), (-0.62, 0.565), (-0.88, 0.575)])
        in_b = side_edge([(-0.52, 0.37), (-0.68, 0.375), (-0.88, 0.375)])
        param_patch(bm, in_a, in_b, MI["MatteBlack"], nu=10, nv=4, offset=0.006, mirror=mir)
        # --- side skirt (carbon) and underglow strip beneath it
        sk_a = side_edge([(0.98, 0.215), (0.0, 0.205), (-0.92, 0.215)])
        sk_b = side_edge([(0.98, 0.16), (0.0, 0.15), (-0.92, 0.16)])
        param_patch(bm, sk_a, sk_b, MI["Carbon"], nu=18, nv=2, offset=0.008, depth=0.02, mirror=mir)
        rounded_box(bm, (0.03, 1.70, 0.01), center=(sx * 0.80, 0.03, 0.115), bevel=0.004, segs=1,
                    mat_index=MI["Underglow"])
        # --- hood vents
        for (x0, x1) in ((0.16, 0.27), (0.31, 0.42)):
            va = top_edge([(1.58, x0), (1.86, x0 + 0.02)])
            vb = top_edge([(1.58, x1), (1.86, x1 + 0.02)])
            param_patch(bm, va, vb, MI["MatteBlack"], nu=6, nv=2, offset=0.003, mirror=mir)
        # --- tail: halo ring light
        loc, nor = surf.hit((sx * 0.64, 0, 0.64), BACK)
        if loc:
            tor = bmesh.new()
            prof = [(-0.012, 0.085), (0.0, 0.085), (0.0, 0.105), (-0.012, 0.105)]  # (axial, radius)
            revolve(tor, prof, 36, closed_profile=True)
            bmesh.ops.rotate(tor, verts=tor.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, 'Z'))
            bmesh.ops.recalc_face_normals(tor, faces=tor.faces)
            bmesh.ops.translate(tor, verts=tor.verts, vec=loc + nor * 0.008)
            for f in tor.faces:
                f.material_index = MI["TailLight"]
            merge_bm(bm, tor)
        build_mirror(bm, side, MI)
    # --- front centre slot
    surface_patch(bm, surf, [(-0.30, 0, 0.255), (0.30, 0, 0.255)], [(-0.32, 0, 0.20), (0.32, 0, 0.20)],
                  FWD, MI["MatteBlack"], nu=16, nv=4, offset=0.005)
    # --- full-width tail light bar
    xs = [-0.82 + 1.64 * k / 8 for k in range(9)]
    surface_patch(bm, surf, [(x, 0, 0.815) for x in xs], [(x, 0, 0.792) for x in xs], BACK, MI["TailLight"],
                  nu=40, nv=1, offset=0.006)
    # --- rear: gloss-black band carrying the halo rings, black lower valance, ducktail lip
    xs = [-0.86 + 1.72 * k / 10 for k in range(11)]
    surface_patch(bm, surf, [(x, 0, 0.75) for x in xs], [(x, 0, 0.53) for x in xs], BACK, MI["GlossBlack"],
                  nu=30, nv=4, offset=0.004)
    xs = [-0.80 + 1.60 * k / 10 for k in range(11)]
    surface_patch(bm, surf, [(x, 0, 0.43) for x in xs], [(x, 0, 0.315) for x in xs], BACK, MI["MatteBlack"],
                  nu=24, nv=3, offset=0.004)
    s0 = s_x(-2.27, 0.80)
    n_l = 24
    lip_a = [(-2.296, s0 + (0.5 - 2 * s0) * k / n_l) for k in range(n_l + 1)]
    lip_b = [(-2.235, s0 + (0.5 - 2 * s0) * k / n_l) for k in range(n_l + 1)]
    param_patch(bm, lip_a, lip_b, MI["GlossBlack"], nu=n_l, nv=2, offset=0.004)
    # --- diffuser: a ramped carbon floor with vertical strakes under the tail
    rounded_box(bm, (1.50, 0.52, 0.018), center=(0, -2.06, 0.19), bevel=0.006, segs=1, rot=(-16, 0, 0),
                mat_index=MI["Carbon"])
    for k in range(7):
        x = -0.60 + 1.20 * k / 6
        rounded_box(bm, (0.012, 0.42, 0.12), center=(x, -2.10, 0.245), bevel=0.004, segs=1, rot=(-16, 0, 0),
                    mat_index=MI["Carbon"])
    for x in (-0.13, 0.13):
        m = Matrix.Translation((x, -2.28, 0.372)) @ Matrix.Rotation(math.pi / 2, 4, 'X')
        cylinder(bm, 0.048, 0.12, 28, m, MI["Exhaust"], cap=False)
        cylinder(bm, 0.040, 0.10, 28, Matrix.Translation((0, 0.01, 0)) @ m, MI["MatteBlack"], cap=True)
    # --- front splitter, following the nose plan shape
    split = bmesh.new()
    outline = []
    for k in range(13):
        x = -0.80 + 1.60 * k / 12
        yf = 2.25 + 0.10 * max(0.0, 1 - (x / 0.80) ** 2) ** 0.5
        outline.append((x, yf))
    pts = [(x, yf, 0.0) for (x, yf) in outline] + [(0.80, 1.95, 0.0), (-0.80, 1.95, 0.0)]
    f = split.faces.new([split.verts.new(p) for p in pts])
    bmesh.ops.solidify(split, geom=[f], thickness=0.02)
    bmesh.ops.translate(split, verts=split.verts, vec=(0, 0, 0.14))
    bmesh.ops.recalc_face_normals(split, faces=split.faces)
    for f in split.faces:
        f.material_index = MI["Carbon"]
    merge_bm(bm, split)
    # --- engine cover louvres over the rear glass
    for k in range(6):
        y = -1.00 - 0.15 * k
        a = [(x, y + 0.025, 1.5) for x in (-0.40, -0.2, 0.0, 0.2, 0.40)]
        b = [(x, y - 0.025, 1.5) for x in (-0.40, -0.2, 0.0, 0.2, 0.40)]
        surface_patch(bm, surf_cab, a, b, (0, 0, -1), MI["GlossBlack"], nu=12, nv=1, offset=0.012, depth=0.0)
    return obj_from_bm(bm, "Details", mats, coll, smooth_angle=math.radians(35))


def build_mirror(bm, side, MI):
    # stalk from door top to the housing
    p0 = Vector((side * 0.80, 0.74, 0.70))
    p1 = Vector((side * 0.99, 0.70, 0.80))
    d = p1 - p0
    m = Matrix.Translation((p0 + p1) / 2) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
    cylinder(bm, 0.014, d.length, 12, m, MI["GlossBlack"], r2=0.010)
    # housing: a squashed rounded box, mirror glass on the rear face
    c = Vector((side * 1.03, 0.69, 0.81))
    rounded_box(bm, (0.20, 0.09, 0.085), center=c, bevel=0.035, segs=3, rot=(0, side * 6, 0),
                mat_index=MI["GlossBlack"])
    rounded_box(bm, (0.175, 0.006, 0.062), center=c + Vector((0, -0.046, 0)), bevel=0.012, segs=2,
                rot=(0, side * 6, 0), mat_index=MI["MirrorGlass"])


# ----------------------------------------------------------------------------
# Wheels
# ----------------------------------------------------------------------------


def tire_profile(w):
    hw = w / 2
    pts = [(-hw + 0.014, 0.243), (-hw + 0.003, 0.268), (-hw, 0.298), (-hw + 0.006, 0.322),
           (-hw + 0.020, 0.336)]
    # tread with two circumferential grooves
    tread = [-hw + 0.042, -0.32 * w, -0.30 * w, -0.08 * w, 0.08 * w, 0.30 * w, 0.32 * w, hw - 0.042]
    groove = [False, True, False, False, False, False, True, False]
    for x, g in zip(tread, groove):
        pts.append((x, WHEEL_R - (0.009 if g else 0.0)))
    pts += [(hw - 0.020, 0.336), (hw - 0.006, 0.322), (hw, 0.298), (hw - 0.003, 0.268), (hw - 0.014, 0.243),
            (hw - 0.02, 0.238), (-hw + 0.02, 0.238)]
    mats = []
    for i in range(len(pts)):
        a, r = pts[i]
        b, r2 = pts[(i + 1) % len(pts)]
        mats.append(0 if (r > 0.332 and r2 > 0.332) or (abs(r - WHEEL_R) < 0.01 and abs(r2 - WHEEL_R) < 0.01) else 1)
    return pts, mats


def build_wheel(coll, name, w, mirror, parent):
    """Wheel built for the right side (+X outward); `mirror` flips it for the left."""
    mats = ["Tire", "TireSidewall", "Rim", "RimLip", "BrakeDisc", "MatteBlack"]
    MI = {m: i for i, m in enumerate(mats)}
    bm = bmesh.new()
    hw = w / 2
    prof, pm = tire_profile(w)
    revolve(bm, prof, 56, mat_indices=[MI["Tire"] if m == 0 else MI["TireSidewall"] for m in pm])
    # rim barrel with a polished lip on the outer face
    wo = hw - 0.008
    barrel = [(wo, 0.252), (wo - 0.012, 0.252), (wo - 0.022, 0.232), (-hw + 0.02, 0.232),
              (-hw + 0.012, 0.248), (-hw + 0.004, 0.248), (-hw + 0.004, 0.222), (wo, 0.222)]
    bmi = [MI["RimLip"], MI["Rim"], MI["Rim"], MI["Rim"], MI["Rim"], MI["Rim"], MI["Rim"], MI["RimLip"]]
    revolve(bm, barrel, 56, mat_indices=bmi)
    # ten spokes in five twin pairs, dished towards the hub
    for k in range(5):
        for off in (-0.13, 0.13):
            th = TAU * k / 5 + off
            spoke(bm, th, wo, MI["Rim"])
    # hub, centre cap, lug nuts
    hub = [(wo - 0.075, 0.0), (wo - 0.075, 0.082), (wo - 0.045, 0.082), (wo - 0.035, 0.070),
           (wo - 0.030, 0.0)]
    revolve(bm, hub, 32, mat_indices=[MI["Rim"]] * 5, closed_profile=True)
    cap = [(wo - 0.031, 0.0), (wo - 0.031, 0.032), (wo - 0.022, 0.030), (wo - 0.018, 0.0)]
    revolve(bm, cap, 24, mat_indices=[MI["RimLip"]] * 4)
    for k in range(5):
        th = TAU * k / 5 + TAU / 10
        m = (Matrix.Translation((wo - 0.03, 0.054 * math.sin(th), 0.054 * math.cos(th)))
             @ Matrix.Rotation(math.pi / 2, 4, 'Y'))
        cylinder(bm, 0.0095, 0.022, 6, m, MI["RimLip"])
    # brake disc (spins with the wheel)
    disc = [(-0.024, 0.09), (0.004, 0.09), (0.004, 0.188), (-0.024, 0.188)]
    revolve(bm, disc, 48, mat_indices=[MI["BrakeDisc"]] * 4)
    bell = [(0.004, 0.0), (0.004, 0.092), (0.05, 0.092), (0.05, 0.0)]
    revolve(bm, bell, 32, mat_indices=[MI["MatteBlack"]] * 4)
    if mirror:
        mirror_bm_x(bm)
    ob = obj_from_bm(bm, name, mats, coll, smooth_angle=math.radians(40))
    ob.parent = parent
    return ob


def spoke(bm, th, wo, mi):
    r0, r1 = 0.075, 0.226
    a0, a1 = wo - 0.058, wo - 0.012      # dish: hub sits deeper than the rim edge
    w0, w1 = 0.018, 0.011                # half-width (tangential)
    d0, d1 = 0.024, 0.016                # depth (axial)
    pts = []
    for (r, a, w, d) in ((r0, a0, w0, d0), (r1, a1, w1, d1)):
        for (tw, td) in ((-1, 0), (1, 0), (1, -1), (-1, -1)):
            # local frame: radial direction e_r, tangential e_t
            er = Vector((0, math.sin(th), math.cos(th)))
            et = Vector((0, math.cos(th), -math.sin(th)))
            p = Vector((a + td * d, 0, 0)) + er * r + et * (tw * w)
            pts.append(tuple(p))
    faces = [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (3, 2, 1, 0), (4, 5, 6, 7)]
    tmp = bmesh.new()
    add_faces(tmp, pts, faces, mi)
    bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
    merge_bm(bm, tmp)


def build_caliper(coll, name, mirror, parent, rear):
    bm = bmesh.new()
    prof = [(-0.046, 0.148), (0.024, 0.148), (0.024, 0.206), (-0.046, 0.206)]
    c = -math.radians(70) if not rear else math.radians(110)  # behind the axle / ahead for rear
    revolve(bm, prof, 14, closed_profile=True, angle0=c - math.radians(36), angle1=c + math.radians(36),
            cap_ends=True)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if mirror:
        mirror_bm_x(bm)
    ob = obj_from_bm(bm, name, ["Caliper"], coll, smooth_angle=math.radians(40))
    ob.parent = parent
    return ob


# ----------------------------------------------------------------------------
# Interior
# ----------------------------------------------------------------------------


def build_seat(bm, x, MI):
    """Bucket seat; H-point near (x, -0.28, 0.30)."""
    L, A, T = MI["Leather"], MI["Alcantara"], MI["AccentCyan"]
    # cushion
    rounded_box(bm, (0.46, 0.50, 0.09), center=(x, -0.27, 0.235), bevel=0.035, segs=3, rot=(7, 0, 0), mat_index=L)
    rounded_box(bm, (0.26, 0.42, 0.03), center=(x, -0.26, 0.287), bevel=0.012, segs=2, rot=(7, 0, 0), mat_index=A)
    for s in (-1, 1):
        rounded_box(bm, (0.085, 0.46, 0.10), center=(x + s * 0.19, -0.28, 0.295), bevel=0.035, segs=3,
                    rot=(7, s * -10, 0), mat_index=L)
    # backrest (reclined ~22 deg) with bolsters and an integrated headrest
    back_rot = (-22, 0, 0)
    rounded_box(bm, (0.48, 0.10, 0.74), center=(x, -0.63, 0.62), bevel=0.04, segs=3, rot=back_rot, mat_index=L)
    rounded_box(bm, (0.26, 0.03, 0.46), center=(x, -0.575, 0.56), bevel=0.012, segs=2, rot=back_rot, mat_index=A)
    for s in (-1, 1):
        rounded_box(bm, (0.08, 0.17, 0.52), center=(x + s * 0.205, -0.58, 0.56), bevel=0.035, segs=3,
                    rot=(-22, 0, s * 12), mat_index=L)
        # cyan accent stripe down each bolster
        rounded_box(bm, (0.012, 0.15, 0.50), center=(x + s * 0.17, -0.555, 0.565), bevel=0.004, segs=1,
                    rot=(-22, 0, s * 12), mat_index=T)
    # harness slot shape: head section narrower
    rounded_box(bm, (0.30, 0.11, 0.20), center=(x, -0.76, 0.98), bevel=0.04, segs=3, rot=back_rot, mat_index=L)
    # seat rails
    for s in (-1, 1):
        rounded_box(bm, (0.03, 0.50, 0.04), center=(x + s * 0.17, -0.28, 0.17), bevel=0.008, segs=1,
                    mat_index=MI["Trim"])


def build_interior(coll):
    mats = ["Interior", "Leather", "Alcantara", "Trim", "Screen", "ScreenAccent", "AmbientLight",
            "Carbon", "AccentCyan", "MatteBlack", "MirrorGlass"]
    MI = {m: i for i, m in enumerate(mats)}
    bm = bmesh.new()
    for x in (DRIVER_X, -DRIVER_X):
        build_seat(bm, x, MI)
    # --- dashboard: a low, wide wing that wraps into the doors
    rounded_box(bm, (1.30, 0.30, 0.16), center=(0, 0.55, 0.60), bevel=0.05, segs=3, mat_index=MI["Leather"])
    rounded_box(bm, (1.28, 0.20, 0.04), center=(0, 0.47, 0.675), bevel=0.018, segs=2, rot=(-12, 0, 0),
                mat_index=MI["Alcantara"])
    rounded_box(bm, (1.24, 0.24, 0.12), center=(0, 0.58, 0.44), bevel=0.04, segs=2, mat_index=MI["Interior"])
    # trim strip across the dash
    rounded_box(bm, (1.24, 0.012, 0.012), center=(0, 0.395, 0.565), bevel=0.005, segs=1, mat_index=MI["Trim"])
    # ambient light strip under the trim
    rounded_box(bm, (1.10, 0.006, 0.006), center=(0, 0.398, 0.552), bevel=0.0, segs=0, mat_index=MI["AmbientLight"])
    # instrument binnacle + driver screen
    rounded_box(bm, (0.36, 0.13, 0.04), center=(DRIVER_X, 0.49, 0.745), bevel=0.018, segs=3, rot=(-8, 0, 0),
                mat_index=MI["Carbon"])
    rounded_box(bm, (0.30, 0.008, 0.095), center=(DRIVER_X, 0.405, 0.67), bevel=0.004, segs=1, rot=(-14, 0, 0),
                mat_index=MI["Screen"])
    # rev bar and gear indicator on the screen
    rounded_box(bm, (0.17, 0.004, 0.010), center=(DRIVER_X - 0.04, 0.399, 0.70), bevel=0.0, segs=0, rot=(-14, 0, 0),
                mat_index=MI["ScreenAccent"])
    rounded_box(bm, (0.03, 0.004, 0.035), center=(DRIVER_X + 0.10, 0.401, 0.665), bevel=0.0, segs=0,
                rot=(-14, 0, 0), mat_index=MI["ScreenAccent"])
    # centre stack screen, angled towards the driver
    rounded_box(bm, (0.24, 0.01, 0.14), center=(-0.02, 0.43, 0.52), bevel=0.006, segs=1, rot=(-25, 0, 8),
                mat_index=MI["Screen"])
    # air vents
    for x in (-0.58, -0.12, 0.12, 0.58):
        rounded_box(bm, (0.10, 0.02, 0.035), center=(x, 0.40, 0.605), bevel=0.008, segs=1, mat_index=MI["MatteBlack"])
        for k in range(3):
            rounded_box(bm, (0.095, 0.006, 0.003), center=(x, 0.392, 0.595 + 0.01 * k), bevel=0.0, segs=0,
                        mat_index=MI["Trim"])
    # --- centre console / tunnel
    rounded_box(bm, (0.22, 0.95, 0.20), center=(0, -0.02, 0.27), bevel=0.05, segs=3, mat_index=MI["Leather"])
    rounded_box(bm, (0.20, 0.40, 0.05), center=(0, 0.26, 0.40), bevel=0.02, segs=2, rot=(18, 0, 0),
                mat_index=MI["Carbon"])
    # gear selector + start button + drive-mode dial
    m = Matrix.Translation((0, 0.08, 0.42))
    cylinder(bm, 0.014, 0.08, 16, m, MI["Trim"])
    rounded_box(bm, (0.05, 0.08, 0.045), center=(0, 0.075, 0.47), bevel=0.02, segs=3, mat_index=MI["Leather"])
    cylinder(bm, 0.018, 0.012, 20, Matrix.Translation((0.05, 0.30, 0.425)) @ Matrix.Rotation(math.radians(18), 4, 'X'),
             MI["ScreenAccent"])
    cylinder(bm, 0.024, 0.02, 24, Matrix.Translation((-0.05, 0.27, 0.425)) @ Matrix.Rotation(math.radians(18), 4, 'X'),
             MI["Trim"])
    # armrest
    rounded_box(bm, (0.18, 0.32, 0.05), center=(0, -0.30, 0.40), bevel=0.02, segs=2, mat_index=MI["Alcantara"])
    # --- door cards
    for s in (-1, 1):
        rounded_box(bm, (0.05, 1.05, 0.30), center=(s * 0.635, -0.02, 0.45), bevel=0.02, segs=2,
                    mat_index=MI["Leather"])
        rounded_box(bm, (0.08, 0.50, 0.05), center=(s * 0.60, -0.05, 0.50), bevel=0.02, segs=2,
                    mat_index=MI["Alcantara"])
        rounded_box(bm, (0.006, 0.95, 0.006), center=(s * 0.606, -0.02, 0.585), bevel=0.0, segs=0,
                    mat_index=MI["AmbientLight"])
        rounded_box(bm, (0.03, 0.12, 0.03), center=(s * 0.60, 0.25, 0.56), bevel=0.01, segs=2,
                    mat_index=MI["Trim"])
    # --- footwell, pedals, dead pedal
    rounded_box(bm, (1.26, 0.22, 0.30), center=(0, 0.66, 0.30), bevel=0.05, segs=2, rot=(-30, 0, 0),
                mat_index=MI["Interior"])
    for (x, h) in ((DRIVER_X + 0.07, 0.11), (DRIVER_X - 0.06, 0.08)):
        rounded_box(bm, (0.07 if h > 0.1 else 0.09, 0.012, h), center=(x, 0.54, 0.25), bevel=0.004, segs=1,
                    rot=(-25, 0, 0), mat_index=MI["Trim"])
    # --- rear bulkhead with a carbon panel
    rounded_box(bm, (1.28, 0.04, 0.55), center=(0, -0.79, 0.55), bevel=0.01, segs=1, mat_index=MI["Carbon"])
    # --- rear-view mirror on the windscreen header
    rounded_box(bm, (0.20, 0.025, 0.055), center=(0, 0.30, 1.005), bevel=0.012, segs=2, rot=(-10, 0, 0),
                mat_index=MI["MatteBlack"])
    rounded_box(bm, (0.185, 0.004, 0.044), center=(0, 0.286, 1.005), bevel=0.006, segs=1, rot=(-10, 0, 0),
                mat_index=MI["MirrorGlass"])
    cylinder(bm, 0.008, 0.07, 8, Matrix.Translation((0, 0.31, 1.06)), MI["MatteBlack"])
    return obj_from_bm(bm, "Interior", mats, coll, smooth_angle=math.radians(35))


def build_steering(coll, root):
    """Steering column empty (tilted) with the wheel as child, origin at the wheel centre."""
    centre = Vector((DRIVER_X, 0.16, 0.66))
    col = bpy.data.objects.new("SteeringColumn", None)
    col.empty_display_type = 'ARROWS'
    col.empty_display_size = 0.1
    col.location = centre
    col.rotation_euler = (math.radians(-22), 0, 0)   # top of the wheel leans towards the dash
    col.parent = root
    coll.objects.link(col)
    mats = ["Leather", "Carbon", "Trim", "AccentCyan", "Alcantara"]
    MI = {m: i for i, m in enumerate(mats)}
    bm = bmesh.new()
    # rim: torus in the XZ plane (axis = local Y), flattened at the bottom
    R, r = 0.172, 0.0175
    nU, nV = 64, 12
    verts = []
    for i in range(nU):
        u = TAU * i / nU
        cu, su = math.cos(u), math.sin(u)
        for j in range(nV):
            v = TAU * j / nV
            rr = R + r * math.cos(v)
            x, z, y = rr * cu, rr * su, r * math.sin(v)
            verts.append([x, y, z])
    for p in verts:  # flat bottom
        if p[2] < -0.135:
            p[2] = -0.135 + (p[2] + 0.135) * 0.25
    faces = grid_faces(nU, nV, wrap_cols=True, wrap_rows=True)
    vs, fs = add_faces(bm, [tuple(p) for p in verts], faces, MI["Leather"])
    for f in fs:  # cyan 12 o'clock marker
        c = f.calc_center_median()
        if abs(c.x) < 0.018 and c.z > 0:
            f.material_index = MI["AccentCyan"]
        elif abs(c.x) > 0.13 and abs(c.z) < 0.06:
            f.material_index = MI["Alcantara"]
    # hub and three spokes
    cylinder(bm, 0.058, 0.05, 32, Matrix.Translation((0, 0.012, -0.01)) @ Matrix.Rotation(math.pi / 2, 4, 'X'),
             MI["Carbon"])
    for (ang, l) in ((0, 0.12), (math.pi, 0.12), (-math.pi / 2, 0.09)):
        cx, cz = math.cos(ang) * (0.058 + l / 2), math.sin(ang) * (0.058 + l / 2) - 0.01
        rot = (0, -math.degrees(ang), 0)
        rounded_box(bm, (l + 0.02, 0.016, 0.04), center=(cx, 0.005, cz), bevel=0.007, segs=2, rot=rot,
                    mat_index=MI["Carbon"])
    # shift paddles
    for s in (-1, 1):
        rounded_box(bm, (0.09, 0.008, 0.07), center=(s * 0.12, 0.05, 0.03), bevel=0.01, segs=2,
                    rot=(0, s * 10, 0), mat_index=MI["Trim"])
    # column shroud
    cylinder(bm, 0.035, 0.18, 20, Matrix.Translation((0, 0.13, -0.01)) @ Matrix.Rotation(math.pi / 2, 4, 'X'),
             MI["Carbon"], r2=0.045)
    wheel = obj_from_bm(bm, "SteeringWheel", mats, coll, smooth_angle=math.radians(40), parent=col)
    return col, wheel


# ----------------------------------------------------------------------------
# Assembly
# ----------------------------------------------------------------------------


def join(objs, name):
    objs = [o for o in objs if o is not None]
    target = objs[0]
    with bpy.context.temp_override(active_object=target, object=target,
                                   selected_objects=objs, selected_editable_objects=objs):
        bpy.ops.object.join()
    target.name = name
    target.data.name = name
    return target


def add_empty(coll, name, loc, parent, size=0.15, kind='PLAIN_AXES'):
    e = bpy.data.objects.new(name, None)
    e.empty_display_type = kind
    e.empty_display_size = size
    e.location = loc
    e.parent = parent
    coll.objects.link(e)
    return e


def build():
    reset_scene()
    build_materials()
    coll = get_coll("HaloGT")
    root = bpy.data.objects.new("HaloGT", None)
    root.empty_display_type = 'CUBE'
    coll.objects.link(root)

    body = build_body(coll)
    boolean_cut(body, build_cutters(coll))
    set_smooth(body, 32)
    cabin = build_canopy(coll)
    details = build_body_details(coll, body, cabin)
    body = join([body, details], "Body")
    body.parent = root
    cabin.parent = root

    interior = build_interior(coll)
    interior.parent = root
    build_steering(coll, root)

    for (tag, y, x, w, front) in (("FL", FRONT_AXLE_Y, -FRONT_TRACK_X, FRONT_TIRE_W, True),
                                  ("FR", FRONT_AXLE_Y, FRONT_TRACK_X, FRONT_TIRE_W, True),
                                  ("RL", REAR_AXLE_Y, -REAR_TRACK_X, REAR_TIRE_W, False),
                                  ("RR", REAR_AXLE_Y, REAR_TRACK_X, REAR_TIRE_W, False)):
        pivot = add_empty(coll, f"Wheel_{tag}_{'Steer' if front else 'Hub'}", (x, y, WHEEL_R), root, 0.25, 'ARROWS')
        build_wheel(coll, f"Wheel_{tag}", w, x < 0, pivot)
        build_caliper(coll, f"Caliper_{tag}", x < 0, pivot, rear=not front)

    add_empty(coll, "Cam_Driver", (DRIVER_X, -0.42, 0.94), root)
    add_empty(coll, "Cam_Hood", (0.0, 0.95, 0.86), root)
    add_empty(coll, "Cam_Chase", (0.0, -6.0, 1.9), root)
    return root


def add_demo_animation(root, fps=30, seconds=4):
    """Demo clip: wheels roll forward and the front wheels/steering wheel swing left-right."""
    scn = bpy.context.scene
    scn.render.fps = fps
    end = fps * seconds
    scn.frame_start, scn.frame_end = 0, end
    speed_rad = -TAU * 1.5  # rotations per second (negative = forward)
    for o in bpy.data.objects:
        if o.name.startswith("Wheel_") and o.type == 'MESH':
            for f in (0, end):
                o.rotation_euler.x = speed_rad * f / fps
                o.keyframe_insert("rotation_euler", index=0, frame=f)
        if o.name.endswith("_Steer"):
            for f, a in ((0, 0), (end * 0.25, 25), (end * 0.75, -25), (end, 0)):
                o.rotation_euler.z = math.radians(a)
                o.keyframe_insert("rotation_euler", index=2, frame=int(f))
        if o.name == "SteeringWheel":
            for f, a in ((0, 0), (end * 0.25, -90), (end * 0.75, 90), (end, 0)):
                o.rotation_euler.y = math.radians(a)
                o.keyframe_insert("rotation_euler", index=1, frame=int(f))
    scn.frame_set(0)
    for o in bpy.data.objects:  # linear wheel spin
        ad = o.animation_data
        if ad and ad.action:
            try:
                for fc in iter_fcurves(ad):
                    if o.name.startswith("Wheel_") and o.type == 'MESH':
                        for kp in fc.keyframe_points:
                            kp.interpolation = 'LINEAR'
            except Exception:
                pass


def iter_fcurves(ad):
    act = ad.action
    if hasattr(act, "fcurves") and len(getattr(act, "fcurves", [])):
        yield from act.fcurves
        return
    for layer in getattr(act, "layers", []):
        for strip in layer.strips:
            for bag in strip.channelbags:
                yield from bag.fcurves


def export_glb(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        export_yup=True,
        export_apply=True,
        export_animations=True,
        export_animation_mode='ACTIVE_ACTIONS',
        export_nla_strips_merged_animation_name='DemoDrive',
        export_force_sampling=True,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
    )


def count_triangles_glb(path):
    import json
    import struct
    with open(path, "rb") as fh:
        data = fh.read()
    length = struct.unpack_from("<I", data, 12)[0]
    gl = json.loads(data[20:20 + length])
    per_mesh = {}
    for i, mesh in enumerate(gl["meshes"]):
        t = 0
        for p in mesh["primitives"]:
            if p.get("mode", 4) != 4:
                continue
            if "indices" in p:
                t += gl["accessors"][p["indices"]]["count"] // 3
            else:
                t += gl["accessors"][p["attributes"]["POSITION"]]["count"] // 3
        per_mesh[i] = t
    total, by_node = 0, {}
    for n in gl["nodes"]:
        if "mesh" in n:
            total += per_mesh[n["mesh"]]
            by_node[n["name"]] = per_mesh[n["mesh"]]
    return total, by_node, gl


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    out = "assets/cars/halo_gt.glb"
    blend = None
    if "--out" in argv:
        out = argv[argv.index("--out") + 1]
    if "--blend" in argv:
        blend = argv[argv.index("--blend") + 1]
    root = build()
    add_demo_animation(root)
    export_glb(out)
    if blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(blend))
    total, by_node, _ = count_triangles_glb(out)
    print(f"\nExported {out}  ({os.path.getsize(out) / 1e6:.2f} MB)")
    for k, v in sorted(by_node.items(), key=lambda kv: -kv[1]):
        print(f"  {k:<16} {v:>8,} triangles")
    print(f"  {'TOTAL':<16} {total:>8,} triangles\n")


if __name__ == "__main__":
    main()
