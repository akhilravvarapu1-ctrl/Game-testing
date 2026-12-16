"""
Render preview pictures of the Halo GT (front, back, side, driver's seat).

Builds the car with build_halo_gt.build(), drops it in a small night studio
(wet dark floor, neon light bars, coloured rim lights) and renders with Cycles.
The studio is only for pictures; it is not part of the exported .glb.

    python tools/blender/render_halo_gt.py --out docs/cars --res 1600 --samples 96
    python tools/blender/render_halo_gt.py --views side --res 800 --samples 16   (quick preview)
"""

import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_halo_gt as car  # noqa: E402


def emissive(name, color, strength):
    m = bpy.data.materials.new(name)
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*color, 1)
    em.inputs["Strength"].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(em.outputs[0], out.inputs[0])
    return m


def floor_material():
    m = bpy.data.materials.new("WetAsphalt")
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.012, 0.012, 0.015, 1)
    # puddle-like roughness variation from procedural noise (render only)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 0.35
    noise.inputs["Detail"].default_value = 6.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.45
    ramp.color_ramp.elements[0].color = (0.04, 0.04, 0.04, 1)
    ramp.color_ramp.elements[1].position = 0.62
    ramp.color_ramp.elements[1].color = (0.42, 0.42, 0.42, 1)
    nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Roughness"])
    return m


def add_plane(name, size, loc, rot, mat):
    bpy.ops.mesh.primitive_plane_add(size=1, location=loc, rotation=rot)
    ob = bpy.context.active_object
    ob.name = name
    ob.scale = (size[0], size[1], 1)
    ob.data.materials.append(mat)
    return ob


def add_area(name, loc, target, power, color, size):
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = power
    ld.color = color
    ld.shape = 'RECTANGLE'
    ld.size, ld.size_y = size
    ob = bpy.data.objects.new(name, ld)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = loc
    d = Vector(target) - Vector(loc)
    ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    return ob


def setup_studio():
    scn = bpy.context.scene
    world = bpy.data.worlds.new("Night")
    scn.world = world
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.006, 0.008, 0.016, 1)
    bg.inputs["Strength"].default_value = 1.0

    add_plane("Floor", (80, 80), (0, 0, 0), (0, 0, 0), floor_material())

    # neon bars around the set: they light the car and show up in the paint and wet floor
    pink = emissive("NeonPink", (1.0, 0.08, 0.55), 12)
    cyan = emissive("NeonCyan", (0.05, 0.8, 1.0), 12)
    amber = emissive("NeonAmber", (1.0, 0.45, 0.08), 10)
    for i, (x, y, mat) in enumerate(((-7, 6, pink), (7, 6, cyan), (-7, -6, cyan), (7, -6, pink),
                                     (-10, 0, amber), (10, 0, pink), (0, 10, cyan), (0, -10, amber))):
        d = Vector((-x, -y, 0)).normalized()
        rot = Vector((0, 0, 1)).rotation_difference(d).to_euler()
        add_plane(f"NeonBar{i}", (0.25, 4.5), (x, y, 2.4), rot, mat)
    # soft overhead light (like a street lamp) and coloured rim lights
    add_area("Key", (0.0, 0.5, 6.0), (0, 0, 0), 2200, (0.85, 0.9, 1.0), (5.0, 3.0))
    add_area("RimPink", (-5.5, -4.0, 2.2), (0, 0, 0.6), 1400, (1.0, 0.2, 0.65), (3.0, 1.0))
    add_area("RimCyan", (5.5, 4.0, 2.2), (0, 0, 0.6), 1400, (0.2, 0.8, 1.0), (3.0, 1.0))
    add_area("Fill", (0.0, 7.0, 1.6), (0, 0, 0.6), 500, (0.8, 0.85, 1.0), (4.0, 1.0))
    add_area("FillBack", (0.0, -7.0, 1.6), (0, 0, 0.6), 500, (0.8, 0.85, 1.0), (4.0, 1.0))
    # soft cabin light so the interior reads in the driver's view
    add_area("CabinFill", (-0.2, -0.1, 1.02), (-0.2, 0.3, 0.4), 3, (1.0, 0.95, 0.9), (0.6, 0.5))


def add_camera(name, loc, target, lens):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.clip_start = 0.02
    ob = bpy.data.objects.new(name, cd)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = loc
    d = Vector(target) - Vector(loc)
    ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    return ob


# name: (camera location, look-at target, lens mm, exposure, lights switched off)
VIEWS = {
    "front": ((2.6, 8.0, 1.35), (0.0, 0.1, 0.52), 52, 0.3, ()),
    "back": ((-2.8, -8.2, 1.55), (0.0, -0.1, 0.58), 52, 0.3, ()),
    "side": ((9.5, -0.05, 0.85), (0.0, -0.05, 0.55), 58, 0.3, ()),
    # night drive look from the seat: no overhead studio light, the street is lit by neon only
    "driver": ((car.DRIVER_X, -0.42, 0.94), (car.DRIVER_X + 0.04, 2.0, 0.60), 20, 0.0,
               ("Key", "Fill", "FillBack")),
}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]

    def arg(k, d):
        return argv[argv.index(k) + 1] if k in argv else d

    out = arg("--out", "docs/cars")
    res = int(arg("--res", "1600"))
    samples = int(arg("--samples", "96"))
    views = arg("--views", "front,back,side,driver").split(",")
    prefix = arg("--prefix", "halo_gt_")

    car.build()
    setup_studio()
    scn = bpy.context.scene
    scn.render.engine = 'CYCLES'
    scn.cycles.device = 'CPU'
    scn.cycles.samples = samples
    scn.cycles.use_denoising = True
    scn.cycles.max_bounces = 8
    scn.cycles.transparent_max_bounces = 16
    scn.render.resolution_x = res
    scn.render.resolution_y = int(res * 9 / 16)
    scn.render.film_transparent = False
    scn.view_settings.view_transform = 'AgX'
    try:
        scn.view_settings.look = 'AgX - Medium High Contrast'
    except TypeError:
        pass
    scn.view_settings.exposure = 0.3
    os.makedirs(out, exist_ok=True)
    for v in views:
        loc, tgt, lens, exposure, off = VIEWS[v]
        scn.view_settings.exposure = exposure
        for o in scn.objects:
            if o.type == 'LIGHT':
                o.hide_render = o.name in off
        cam = add_camera(f"Cam_{v}", loc, tgt, lens)
        scn.camera = cam
        scn.render.filepath = os.path.abspath(os.path.join(out, f"{prefix}{v}.png"))
        bpy.ops.render.render(write_still=True)
        print("wrote", scn.render.filepath)


if __name__ == "__main__":
    main()
