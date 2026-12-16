# Car builder (Blender, code only)

`build_halo_gt.py` builds the **Halo GT** sports car from scratch. It uses no
downloaded models or image textures: every part is generated from math in Python.
It then exports the car to `assets/cars/halo_gt.glb` for the game.

`render_halo_gt.py` builds the car, places it in a small night studio and renders
the preview pictures in `docs/cars/`. The studio is not part of the exported car.

## Run

With Blender installed:

```sh
blender -b -P tools/blender/build_halo_gt.py -- --out assets/cars/halo_gt.glb
blender -b -P tools/blender/render_halo_gt.py -- --out docs/cars --res 1600 --samples 96
```

Or with Blender as a Python module (`pip install bpy==5.3.1`, Python 3.13):

```sh
python tools/blender/build_halo_gt.py --out assets/cars/halo_gt.glb [--blend halo_gt.blend]
python tools/blender/render_halo_gt.py --views side --res 800 --samples 16   # quick preview
```

## What the game gets

| Node | Use |
|---|---|
| `Body` | Exterior paint, trim and lights. Materials `Headlight`, `DRL`, `TailLight` and `Underglow` can be dimmed or brightened through their emissive strength |
| `Cabin` | Canopy glass (alpha-blended), roof, pillars, engine cover |
| `Interior` | Seats, dashboard, screens, console, door cards, pedals |
| `SteeringColumn` > `SteeringWheel` | Rotate `SteeringWheel` about its local **Z** axis to steer (`rotation.z`, positive = turning left) |
| `Wheel_FL_Steer`, `Wheel_FR_Steer` | Rotate about Y to steer the front wheels (`rotation.y`, positive = left) |
| `Wheel_RL_Hub`, `Wheel_RR_Hub` | Fixed rear hubs |
| `Wheel_XX` | Spin about local X. A **negative** angle rolls forward: `rotation.x -= speed / 0.34 * dt` |
| `Caliper_XX` | Sits on the hub, so it steers but does not spin |
| `Cam_Driver`, `Cam_Hood`, `Cam_Chase` | Camera anchor points |

- The car faces **-Z** in three.js, which is the default forward direction.
- The ground is at y = 0 and the units are metres.
- Wheel radius is 0.34 m.
- The file also contains a short looping `DemoDrive` animation: the wheels roll, and the front wheels and steering wheel swing left and right.

## How the shapes are made

- **Body:** 90 cross-sections, each a superellipse with sculpted fender bulges, lofted along the length. Wheel arches and the cockpit are then cut out with boolean operations.
- **Canopy:** lofted the same way, with glass, roof and pillar areas assigned by position.
- **Lights, intakes, blades, trim:** surface patches that follow the body exactly, either through the body's own surface coordinates or by ray-casting onto the nose and tail.
- **Wheels:** revolved profiles for the tyre, rim barrel, brake disc and caliper, plus ten modelled spokes.
- **Interior:** built from bevelled boxes and revolved shapes.
