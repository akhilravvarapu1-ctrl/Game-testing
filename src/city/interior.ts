/**
 * Shader code for what is seen through the city's windows, and for rounded building edges.
 *
 * Interiors use interior mapping: a window is the entrance of a box-shaped room, and the view ray is
 * traced inside it in the shader. The ray finds the floor, ceiling, back or side wall, each with its
 * own surface (planks, carpet, shelves, light fixtures), lit by the room's lamp with soft corners.
 * On the way it may first meet furniture standing on a few vertical layers (sofas, desks with glowing
 * monitors, clothing rails, racks, people), so rooms show real depth that shifts as the camera moves.
 * The glass on top lets most of that through and reflects a little of the street, more at grazing angles.
 *
 * Room types: 0 home, 1 open-plan office, 2 shop or lobby, 3 warehouse.
 * Room frame: x along the wall (0 = left edge of the window), y up from the room floor, z into the room.
 */
export const INTERIOR_GLSL = /* glsl */ `
float iH(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
// 1 inside a rounded rectangle (centre c, half size hs, corner radius r)
float iRB(vec2 q, vec2 c, vec2 hs, float r) {
  vec2 e = abs(q - c) - hs + r;
  return step(length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - r, 0.0);
}
float iDisk(vec2 q, vec2 c, float r) { return step(length(q - c), r); }
float iPerson(vec2 q, float x, float base) {
  return max(iDisk(q, vec2(x, base + 1.6), 0.11),
         max(iRB(q, vec2(x, base + 1.17), vec2(0.21, 0.32), 0.1), iRB(q, vec2(x, base + 0.44), vec2(0.15, 0.44), 0.04)));
}

// light falling on a point of the room (the light's colour is applied by the caller)
float iLight(vec3 h, float type, float W, float H, float D, float lit) {
  if (lit < 0.5) return 0.012 + 0.05 * exp(-h.z * 0.35);              // only the street's glow comes in
  if (type < 0.5) { vec3 v = h - vec3(W * 0.5, H - 0.35, D * 0.42); return 1.5 / (1.0 + 0.3 * dot(v, v)) + 0.05; }
  if (type < 1.5) return 0.42 + 0.22 * smoothstep(0.0, 0.9, h.y) - 0.15 * smoothstep(H - 0.6, H, h.y);
  if (type < 2.5) return 0.8 + 0.25 * smoothstep(0.0, 1.0, h.y);
  return 0.38 + 0.12 * smoothstep(0.0, 3.0, h.y);
}

// surface of the room box: 0 floor, 1 ceiling, 2 back wall, 3 side wall
vec3 iSurface(vec3 h, int face, float type, float W, float H, float D, float ex, float gx, float rs, float lit, out vec3 emi) {
  emi = vec3(0.0);
  float xa = gx + h.x;
  vec3 paint = mix(mix(vec3(0.78, 0.72, 0.62), vec3(0.62, 0.7, 0.72), step(0.5, fract(rs * 3.1))),
                   vec3(0.75, 0.55, 0.45), step(0.8, fract(rs * 5.7)));
  if (face == 0) {                                                      // floor
    if (type < 0.5) {
      float plank = floor((h.x + ex) / 0.16);
      vec3 wood = vec3(0.4, 0.26, 0.15) * (0.75 + 0.35 * iH(vec2(plank, floor(h.z / 1.8 + iH(vec2(plank, 2.0))))));
      wood *= 1.0 - 0.4 * step(fract((h.x + ex) / 0.16), 0.05);
      float rug = iRB(vec2(h.x, h.z), vec2(W * 0.5, D * 0.45), vec2(1.1, 0.9), 0.05);
      return mix(wood, mix(vec3(0.45, 0.12, 0.1), vec3(0.2, 0.25, 0.4), fract(rs * 9.1)) * 0.7, rug * step(0.35, rs));
    }
    if (type < 1.5) return vec3(0.16, 0.17, 0.19) * (0.9 + 0.2 * iH(floor(vec2(xa, h.z) * 2.0)));
    if (type < 2.5) {
      vec2 t = fract(vec2(xa, h.z) / 0.6);
      return vec3(0.55, 0.53, 0.5) * (1.0 - 0.3 * step(min(t.x, t.y), 0.03));
    }
    return vec3(0.3, 0.3, 0.29) * (1.0 + 0.6 * step(abs(fract(xa / 9.0) - 0.5), 0.01));
  }
  if (face == 1) {                                                      // ceiling and its lights
    if (type < 0.5) {
      emi = lit * iDisk(h.xz, vec2(W * 0.5, D * 0.42), 0.2) * vec3(2.6, 2.2, 1.7);
      return vec3(0.82);
    }
    if (type < 1.5) {
      vec2 t = fract(vec2(xa, h.z) / 2.4);
      float panel = step(0.3, t.x) * step(t.x, 0.7) * step(0.4, t.y) * step(t.y, 0.6);
      emi = lit * panel * vec3(2.4, 2.4, 2.3);
      return vec3(0.5) * (1.0 - 0.3 * step(min(t.x, t.y), 0.02));
    }
    if (type < 2.5) {
      vec2 t = fract(vec2(xa, h.z) / 1.5) - 0.5;
      emi = lit * step(length(t), 0.09) * vec3(3.4, 3.1, 2.7);
      return vec3(0.65);
    }
    vec2 t = fract(vec2(xa, h.z) / 6.0) - 0.5;
    emi = lit * step(length(t), 0.05) * vec3(3.0, 2.4, 1.6);
    return vec3(0.22) * (0.8 + 0.4 * step(0.5, fract(xa / 0.4)));
  }
  float u = face == 2 ? h.x : h.z;
  if (type < 0.5) {                                                     // home: paint, skirting, picture, doorway
    vec3 c = paint * (1.0 - 0.45 * step(h.y, 0.1));
    if (face == 2) {
      float px = W * 0.5 + (fract(rs * 13.3) - 0.5) * 1.6;
      float frame = iRB(vec2(h.x, h.y), vec2(px, 1.55), vec2(0.38, 0.27), 0.0);
      float art = iRB(vec2(h.x, h.y), vec2(px, 1.55), vec2(0.33, 0.22), 0.0);
      c = mix(c, vec3(0.12, 0.1, 0.08), frame * step(0.3, fract(rs * 17.1)));
      c = mix(c, mix(vec3(0.6, 0.35, 0.2), vec3(0.2, 0.4, 0.5), fract(rs * 21.7)) * (0.6 + 0.4 * iH(floor(h.xy * 8.0))),
              art * step(0.3, fract(rs * 17.1)));
      float dx = W * 0.5 - (fract(rs * 13.3) - 0.5) * 2.2;
      float door = iRB(vec2(h.x, h.y), vec2(dx, 1.02), vec2(0.45, 1.02), 0.0) * step(0.55, fract(rs * 29.3));
      c = mix(c, vec3(0.06, 0.05, 0.05), door);                         // doorway into a darker hall
    }
    return c;
  }
  if (type < 1.5) {                                                     // office core wall with doors
    float dr = step(abs(fract(xa / 7.0) - 0.5), 0.07) * step(h.y, 2.1);
    return mix(vec3(0.5, 0.5, 0.52), vec3(0.18, 0.16, 0.15), dr * float(face == 2));
  }
  if (type < 2.5) {                                                     // shop: shelves of goods on the walls
    float row = floor((h.y - 0.3) / 0.42);
    float inShelf = step(0.3, h.y) * step(h.y, 2.25);
    float g = iH(vec2(floor((u + gx) / 0.13), row) + rs * 7.0);
    vec3 goods = mix(vec3(0.62, 0.6, 0.55), mix(vec3(0.65, 0.3, 0.25), vec3(0.25, 0.4, 0.55), fract(g * 3.7)), step(0.7, g) * 0.7);
    goods *= 0.75 + 0.25 * fract(g * 11.0);
    goods *= step(fract((h.y - 0.3) / 0.42), 0.12) > 0.5 ? 0.5 : (0.55 + 0.45 * step(fract((h.y - 0.3) / 0.42), 0.8 - 0.3 * g));
    return mix(paint * 0.9, goods, inShelf);
  }
  return vec3(0.24, 0.25, 0.27) * (0.85 + 0.15 * step(0.5, fract(u / 0.3)));    // corrugated shed wall
}

// furniture standing on vertical layer k of the room; q = (x, y) on that layer, xa = x along the whole wall
float iFurn(vec2 q, float xa, float type, float W, float k, float rs, float lit, out vec3 alb, out vec3 emi) {
  alb = vec3(0.0); emi = vec3(0.0);
  float c = 0.0;
  if (type < 0.5) {
    float cx = W * 0.5 + (rs - 0.5) * 1.2;
    float pick = fract(rs * 7.13);
    if (pick < 0.4) {                                                   // sofa
      c = iRB(q, vec2(cx, 0.46), vec2(1.05, 0.38), 0.12) * step(0.07, q.y);
      alb = mix(vec3(0.32, 0.2, 0.14), vec3(0.18, 0.24, 0.32), fract(rs * 3.7));
      alb *= (0.8 + 0.2 * step(0.5, fract((q.x - cx) / 0.7 + 0.5))) * (0.75 + 0.25 * step(0.6, q.y));
    } else if (pick < 0.7) {                                            // table and chair
      float top = iRB(q, vec2(cx, 0.74), vec2(0.7, 0.025), 0.01);
      float legs = max(iRB(q, vec2(cx - 0.62, 0.37), vec2(0.025, 0.37), 0.0), iRB(q, vec2(cx + 0.62, 0.37), vec2(0.025, 0.37), 0.0));
      float chair = max(iRB(q, vec2(cx + 0.95, 0.72), vec2(0.2, 0.28), 0.06) * step(0.46, q.y),
                        iRB(q, vec2(cx + 0.95, 0.23), vec2(0.18, 0.23), 0.0) * step(0.6, fract((q.x - cx) * 2.6)));
      c = max(top, max(legs, chair));
      alb = vec3(0.3, 0.19, 0.11);
    } else {                                                            // bookshelf
      c = iRB(q, vec2(cx, 0.95), vec2(0.6, 0.95), 0.02);
      float f = fract(q.y / 0.38);
      float book = iH(vec2(floor(q.x / 0.05), floor(q.y / 0.38)) + rs * 13.0);
      alb = mix(mix(vec3(0.5, 0.15, 0.12), vec3(0.15, 0.25, 0.45), book), vec3(0.75, 0.68, 0.5), step(0.66, book));
      alb *= step(0.12, f) * step(f, 0.55 + 0.35 * book) * 0.8 + 0.12;
      alb = mix(alb, vec3(0.3, 0.2, 0.12), step(f, 0.08));
    }
    // a floor lamp beside it, glowing when the room is lit
    float lx = cx - 1.45 * (rs < 0.5 ? -1.0 : 1.0);
    float pole = iRB(q, vec2(lx, 0.72), vec2(0.015, 0.72), 0.0);
    float sy = clamp((q.y - 1.45) / 0.26, 0.0, 1.0);
    float shade = iRB(q, vec2(lx, 1.58), vec2(0.18 - 0.07 * sy, 0.13), 0.0);
    if (fract(rs * 11.3) > 0.45 && max(pole, shade) > 0.5) { c = 1.0; alb = vec3(0.08); emi = shade * lit * vec3(1.7, 1.15, 0.6); }
    if (lit > 0.5 && fract(rs * 23.7) > 0.72) {                         // somebody at home
      if (iPerson(q, cx + (fract(rs * 5.1) - 0.5) * 2.6, 0.0) > 0.5) { c = 1.0; alb = vec3(0.07, 0.065, 0.075); emi = vec3(0.0); }
    }
  } else if (type < 1.5) {                                              // desk rows with monitors, chairs, people
    float cell = 1.6;
    float ci = floor(xa / cell);
    float cx = (ci + 0.5) * cell;
    float hh = iH(vec2(ci, k) + rs * 7.0);
    float desk = step(abs(q.y - 0.73), 0.022);
    float panel = step(0.12, q.y) * step(q.y, 0.71) * step(0.04, fract(xa / (cell * 3.0)));
    float mx = cx + (hh - 0.5) * 0.3;
    float mon = step(0.25, hh) * iRB(q, vec2(mx, 1.03), vec2(0.27, 0.16), 0.01);
    float stand = step(0.25, hh) * iRB(q, vec2(mx, 0.82), vec2(0.02, 0.08), 0.0);
    float chair = step(0.3, fract(hh * 5.3)) * iRB(q, vec2(cx - 0.15, 0.62), vec2(0.23, 0.27), 0.1);
    float person = lit * step(0.7, fract(hh * 9.1)) * max(iDisk(q, vec2(cx - 0.15, 1.27), 0.11), iRB(q, vec2(cx - 0.15, 0.98), vec2(0.2, 0.24), 0.1));
    float pillar = step(abs(k - 1.0), 0.1) * step(abs(fract(xa / 8.1) - 0.5) * 8.1, 0.3);
    c = max(max(desk, panel), max(max(mon, stand), max(chair, max(person, pillar))));
    alb = vec3(0.48, 0.48, 0.5);
    if (desk + panel > 0.5) alb = desk > 0.5 ? vec3(0.55, 0.5, 0.44) : vec3(0.16, 0.17, 0.19);
    if (chair > 0.5) alb = vec3(0.05);
    if (mon + stand > 0.5) {
      alb = vec3(0.03);
      emi = mon * max(lit * step(0.3, fract(hh * 3.3)), step(0.93, hh)) * mix(vec3(0.55, 0.75, 1.2), vec3(1.0, 0.98, 0.95), fract(hh * 2.1));
    }
    if (person > 0.5) { alb = vec3(0.06); emi = vec3(0.0); }
  } else if (type < 2.5) {                                              // shop floor: clothing rail or shelf, shoppers
    float cx = W * 0.5 + (rs - 0.5) * 1.5;
    if (fract(rs * 7.13) < 0.5) {
      float rail = max(iRB(q, vec2(cx, 1.5), vec2(0.9, 0.012), 0.0),
                   max(iRB(q, vec2(cx - 0.88, 0.75), vec2(0.015, 0.75), 0.0), iRB(q, vec2(cx + 0.88, 0.75), vec2(0.015, 0.75), 0.0)));
      float strip = floor(q.x / 0.09);
      float hang = iH(vec2(strip, 3.0) + rs);
      float cloth = step(abs(q.x - cx), 0.82) * step(q.y, 1.47) * step(1.47 - 0.45 - 0.4 * hang, q.y);
      c = max(rail, cloth);
      alb = rail > 0.5 ? vec3(0.5) : mix(mix(vec3(0.7, 0.2, 0.2), vec3(0.15, 0.2, 0.4), fract(hang * 5.0)), vec3(0.8, 0.78, 0.72), step(0.7, hang))
                                     * (0.8 + 0.2 * step(0.5, fract(q.x / 0.09)));
    } else {
      c = iRB(q, vec2(cx, 0.72), vec2(0.9, 0.72), 0.02);
      float f = fract(q.y / 0.36);
      float g = iH(vec2(floor(q.x / 0.11), floor(q.y / 0.36)) + rs * 3.0);
      alb = mix(vec3(0.6, 0.6, 0.62), mix(vec3(0.85, 0.6, 0.2), vec3(0.3, 0.6, 0.4), fract(g * 4.0)), step(0.1, f) * step(f, 0.5 + 0.4 * g));
    }
    if (lit > 0.5 && fract(rs * 19.3) > 0.55 && iPerson(q, cx + (fract(rs * 5.1) - 0.5) * 2.2, 0.0) > 0.5) { c = 1.0; alb = vec3(0.08, 0.07, 0.08); }
  } else {                                                              // pallet racks
    float u = fract(xa / 2.7) * 2.7;
    float bay = floor(xa / 2.7);
    float lvl = floor(q.y / 1.6);
    float by = fract(q.y / 1.6);
    float upright = step(u, 0.09);
    float beam = step(by, 0.06) * step(0.5, q.y);
    float boxes = step(q.y, 4.8) * step(0.08, by) * step(by, 0.1 + 0.8 * iH(vec2(bay, lvl) + k))
                * step(0.15, u) * step(u, 2.6) * step(0.3, iH(vec2(bay, lvl) * 1.3 + k));
    c = max(upright, max(beam, boxes)) * step(q.y, 5.0);
    alb = upright > 0.5 ? vec3(0.1, 0.18, 0.4) : (beam > 0.5 ? vec3(0.6, 0.3, 0.05)
          : mix(vec3(0.45, 0.32, 0.2), vec3(0.25, 0.3, 0.35), iH(vec2(bay, lvl) * 2.1)));
  }
  return c;
}

// radiance seen through a window: e = entry point on the glass, d = view ray in the room frame (d.z > 0)
vec3 iRoom(vec2 e, vec3 d, float W, float H, float D, float ex, float type, float gx, float rs, float lit, vec3 lc) {
  vec3 p = vec3(e, 0.0);
  float tx = d.x > 0.0 ? (W + ex - p.x) / d.x : (p.x + ex) / max(-d.x, 1e-4);
  float ty = d.y > 0.0 ? (H - p.y) / d.y : p.y / max(-d.y, 1e-4);
  float tz = D / max(d.z, 1e-4);
  float t = min(tx, min(ty, tz));
  vec3 h = p + d * t;
  int face = t == tz ? 2 : (t == ty ? (d.y > 0.0 ? 1 : 0) : 3);
  vec3 emi;
  vec3 alb = iSurface(h, face, type, W, H, D, ex, gx, rs, lit, emi);
  // soft dark corners where room surfaces meet
  float dl = face == 3 ? 9.0 : min(h.x + ex, W + ex - h.x);
  float dv = (face == 0 || face == 1) ? 9.0 : min(h.y, H - h.y);
  float dd = face == 2 ? 9.0 : D - h.z;
  float ao = (0.55 + 0.45 * smoothstep(0.0, 0.7, dl)) * (0.55 + 0.45 * smoothstep(0.0, 0.7, dv)) * (0.55 + 0.45 * smoothstep(0.0, 0.9, dd));
  vec3 col = alb * iLight(h, type, W, H, D, lit) * ao * lc + emi;
  // furniture layers, nearest first
  int n = type < 0.5 ? 1 : (type < 1.5 ? 4 : (type < 2.5 ? 1 : 2));
  for (int k = 0; k < 4; k++) {
    if (k >= n) break;
    float zk = type < 0.5 ? D * (0.35 + 0.25 * rs) : (type < 1.5 ? 1.8 + 2.6 * float(k) : (type < 2.5 ? D * 0.45 : 4.0 + 6.0 * float(k)));
    float tk = zk / max(d.z, 1e-4);
    if (zk > D - 0.3 || tk >= t) break;
    vec3 q = p + d * tk;
    vec3 fa, fe;
    if (iFurn(q.xy, gx + q.x, type, W, float(k), rs, lit, fa, fe) > 0.5) {
      float shade = (0.5 + 0.5 * smoothstep(0.0, 1.4, q.y)) * (0.75 + 0.25 * smoothstep(0.0, 0.8, min(q.x + ex, W + ex - q.x)));
      col = fa * iLight(q, type, W, H, D, lit) * shade * lc + fe;
      break;
    }
  }
  return col;
}

// what window glass reflects at night: the sky, the buildings across the street with their lit windows, the street
vec3 iReflect(vec3 R, float seed, float far) {
  float up = R.y;
  vec3 sky = mix(vec3(0.05, 0.04, 0.07), vec3(0.012, 0.014, 0.03), smoothstep(0.0, 0.5, up));
  float az = atan(R.z, R.x);
  float sky0 = 0.18 + 0.32 * iH(vec2(floor(az * 9.0), seed));        // skyline of the buildings opposite
  float bld = 1.0 - smoothstep(sky0 - 0.01, sky0 + 0.01, up);
  vec2 g = vec2(az * 70.0, up * 110.0);
  vec2 gi = floor(g);
  vec2 gf = fract(g);
  float dots = step(0.9, iH(gi + seed)) * step(0.25, gf.x) * step(gf.x, 0.75) * step(0.3, gf.y) * step(gf.y, 0.75);
  vec3 c = mix(sky, vec3(0.02, 0.018, 0.024), bld);
  c += bld * dots * (1.0 - far) * mix(vec3(1.0, 0.72, 0.42), vec3(0.6, 0.8, 1.0), iH(gi * 1.7)) * 0.22;
  c += bld * far * vec3(0.06, 0.05, 0.05);
  return mix(c, vec3(0.05, 0.035, 0.025), smoothstep(0.0, -0.12, up));
}
`;

/** Names of the per-vertex metric offsets that round building edges (see GeoBuilder.roundedBox). */
export const BEVEL_ATTRS = ['aBx', 'aBy', 'aBz'];

/** Vertex-shader declarations and code that add a vertex's metric bevel offset, undoing the instance's scale. */
export const BEVEL_DECL = /* glsl */ `attribute float aBx; attribute float aBy; attribute float aBz;`;
export const BEVEL_VERT = /* glsl */ `
  #ifdef USE_INSTANCING
    vec3 bvS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  #else
    vec3 bvS = vec3(1.0);
  #endif
  transformed += vec3(aBx, aBy, aBz) / bvS;`;
