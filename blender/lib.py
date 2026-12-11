"""Shared helpers for the procedural Blender asset scripts.

Conventions (Blender space): Z up, characters face -Y, +X is the character's
left.  glTF export converts to Y up / facing +Z, which is what the game uses.
"""
import math
import os

import bpy
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "public", "assets")
TEXTURES = os.path.join(ROOT, "blender", "textures")
FONTS = os.path.join(ROOT, "blender", "fonts")
os.makedirs(ASSETS, exist_ok=True)
os.makedirs(TEXTURES, exist_ok=True)


def font(name):
    return os.path.join(FONTS, name)


# ----------------------------------------------------------------- scene ---
def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def srgb_to_linear(c):
    c = np.asarray(c, dtype=np.float64)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def hex_lin(h, a=1.0):
    r, g, b = srgb_to_linear(hex_rgb(h))
    return (float(r), float(g), float(b), a)


def material(name, color="#ffffff", rough=0.6, metal=0.0, image=None,
             emissive=None, emissive_strength=1.0, emissive_image=None,
             alpha=None, alpha_from_image=False, normal_image=None,
             normal_strength=1.0, double_sided=False, rough_image=None):
    """Principled material that the glTF exporter maps 1:1 to PBR."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = hex_lin(color) if isinstance(color, str) else color
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if image is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = image
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if alpha_from_image:
            nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
            m.blend_method = "BLEND"
    if normal_image is not None:
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.image = normal_image
        normal_image.colorspace_settings.name = "Non-Color"
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    if emissive is not None or emissive_image is not None:
        bsdf.inputs["Emission Strength"].default_value = emissive_strength
        if emissive is not None:
            bsdf.inputs["Emission Color"].default_value = hex_lin(emissive) if isinstance(emissive, str) else emissive
        if emissive_image is not None:
            etex = nt.nodes.new("ShaderNodeTexImage")
            etex.image = emissive_image
            nt.links.new(etex.outputs["Color"], bsdf.inputs["Emission Color"])
    if alpha is not None:
        bsdf.inputs["Alpha"].default_value = alpha
        m.blend_method = "BLEND"
    m.use_backface_culling = not double_sided
    return m


def load_image(path):
    img = bpy.data.images.load(path)
    return img


def save_pil(img, name, quality=90):
    """Save a PIL image into blender/textures and load it as a Blender image."""
    path = os.path.join(TEXTURES, name)
    if name.lower().endswith((".jpg", ".jpeg")):
        img.convert("RGB").save(path, quality=quality, subsampling=0)
    else:
        img.save(path)
    return load_image(path)


# ------------------------------------------------------------ mesh build ---
class MeshBuilder:
    """Accumulates verts/faces/uvs/weights and builds one Blender mesh."""

    def __init__(self):
        self.verts = []      # (x, y, z)
        self.faces = []      # tuples of vertex indices
        self.face_mat = []   # material slot per face
        self.face_uv = []    # per face: list of (u, v) per corner
        self.weights = []    # per vertex: {bone: w}
        self.smooth = []     # per face bool

    def add(self, verts, faces, uvs=None, mat=0, weights=None, smooth=True):
        base = len(self.verts)
        self.verts.extend([tuple(map(float, v)) for v in verts])
        if weights is None:
            weights = [{} for _ in verts]
        elif isinstance(weights, dict):
            weights = [weights for _ in verts]
        self.weights.extend(weights)
        for i, f in enumerate(faces):
            self.faces.append(tuple(base + k for k in f))
            self.face_mat.append(mat[i] if isinstance(mat, (list, np.ndarray)) else mat)
            self.face_uv.append(uvs[i] if uvs is not None else [(0.0, 0.0)] * len(f))
            self.smooth.append(smooth[i] if isinstance(smooth, (list, np.ndarray)) else smooth)
        return base

    def mirror_x(self, start_vert, start_face, rename=("_L", "_R")):
        """Duplicate everything added since (start_vert, start_face) mirrored in X."""
        nv = len(self.verts)
        base = nv
        for i in range(start_vert, nv):
            x, y, z = self.verts[i]
            self.verts.append((-x, y, z))
            w = {}
            for k, val in self.weights[i].items():
                if k.endswith(rename[0]):
                    k = k[: -len(rename[0])] + rename[1]
                w[k] = val
            self.weights.append(w)
        nf = len(self.faces)
        for i in range(start_face, nf):
            f = self.faces[i]
            self.faces.append(tuple(base + (k - start_vert) for k in reversed(f)))
            self.face_mat.append(self.face_mat[i])
            self.face_uv.append(list(reversed(self.face_uv[i])))
            self.smooth.append(self.smooth[i])

    def mark(self):
        return len(self.verts), len(self.faces)

    def build(self, name, materials, collection=None):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.verts, [], self.faces)
        for m in materials:
            mesh.materials.append(m)
        mesh.polygons.foreach_set("material_index", np.asarray(self.face_mat, dtype=np.int32))
        mesh.polygons.foreach_set("use_smooth", np.asarray(self.smooth, dtype=bool))
        uvl = mesh.uv_layers.new(name="UVMap")
        flat = np.asarray([c for f in self.face_uv for uv in f for c in uv], dtype=np.float32)
        uvl.data.foreach_set("uv", flat)
        mesh.update()
        mesh.validate()
        obj = bpy.data.objects.new(name, mesh)
        (collection or bpy.context.scene.collection).objects.link(obj)
        groups = {}
        for i, w in enumerate(self.weights):
            tot = sum(w.values())
            if tot <= 0:
                continue
            for bone, val in w.items():
                if val <= 1e-4:
                    continue
                g = groups.get(bone)
                if g is None:
                    g = groups[bone] = obj.vertex_groups.new(name=bone)
                g.add([i], val / tot, "REPLACE")
        return obj


def _sgnpow(x, e):
    return np.sign(x) * np.abs(x) ** e


def catmull(vals, n_sub):
    """Catmull-Rom resample of an (N, D) array of key values."""
    vals = np.asarray(vals, dtype=np.float64)
    if vals.ndim == 1:
        vals = vals[:, None]
    n = len(vals)
    out = []
    for i in range(n - 1):
        p0 = vals[max(i - 1, 0)]
        p1 = vals[i]
        p2 = vals[i + 1]
        p3 = vals[min(i + 2, n - 1)]
        for k in range(n_sub):
            t = k / n_sub
            t2, t3 = t * t, t * t * t
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(vals[-1])
    return np.asarray(out)


class Loft:
    """Tube swept through elliptical key rings.

    Key ring dict: c=(x,y,z) centre, a = half width along `right`,
    b / (bf, bb) = half depth front / back, p = superellipse exponent
    (2 = ellipse, higher = boxier), w = {bone: weight}.
    Column 0 sits at the back (+`back` direction) so the UV seam is there and
    u = 0.5 is the front.
    """

    def __init__(self, keys, segs=16, sub=4, right=(1, 0, 0), linear=False):
        self.segs = segs
        nk = len(keys)
        c = np.array([k["c"] for k in keys], dtype=np.float64)
        a = np.array([k["a"] for k in keys], dtype=np.float64)
        bf = np.array([k.get("bf", k.get("b", k["a"])) for k in keys], dtype=np.float64)
        bb = np.array([k.get("bb", k.get("b", k["a"])) for k in keys], dtype=np.float64)
        p = np.array([k.get("p", 2.0) for k in keys], dtype=np.float64)
        pf = np.array([k.get("pf", k.get("p", 2.0)) for k in keys], dtype=np.float64)
        if linear or sub == 1:
            sub = 1
        rs = lambda v: catmull(v, sub)
        self.c = rs(c)
        self.a = np.maximum(rs(a)[:, 0], 1e-5)
        self.bf = np.maximum(rs(bf)[:, 0], 1e-5)
        self.bb = np.maximum(rs(bb)[:, 0], 1e-5)
        self.p = np.maximum(rs(p)[:, 0], 1.0)
        self.pf = np.maximum(rs(pf)[:, 0], 1.0)
        n = len(self.c)
        self.n = n
        # key parameter per ring (0..nk-1) for weight interpolation / material fns
        self.kt = np.linspace(0, nk - 1, n)
        bones = sorted({b for k in keys for b in k.get("w", {})})
        self.ring_w = []
        for t in self.kt:
            i = min(int(math.floor(t)), nk - 2) if nk > 1 else 0
            f = t - i
            # smoothstep the blend so joints bend over a short region
            f = f * f * (3 - 2 * f)
            w = {}
            for b in bones:
                w0 = keys[i].get("w", {}).get(b, 0.0)
                w1 = keys[min(i + 1, nk - 1)].get("w", {}).get(b, 0.0)
                val = w0 * (1 - f) + w1 * f
                if val > 1e-4:
                    w[b] = val
            self.ring_w.append(w)
        # frames
        tang = np.gradient(self.c, axis=0)
        tang /= np.linalg.norm(tang, axis=1, keepdims=True) + 1e-12
        r0 = np.asarray(right, dtype=np.float64)
        rgt = r0[None, :] - (tang @ r0)[:, None] * tang
        rgt /= np.linalg.norm(rgt, axis=1, keepdims=True) + 1e-12
        back = np.cross(tang, rgt)
        self.tang, self.right, self.back = tang, rgt, back
        seglen = np.linalg.norm(np.diff(self.c, axis=0), axis=1)
        prof = np.abs(np.diff(np.maximum(self.a, np.maximum(self.bf, self.bb))))
        d = np.sqrt(seglen ** 2 + prof ** 2)
        self.v = np.concatenate([[0], np.cumsum(d)])
        self.length = float(self.v[-1])
        self.v /= max(self.length, 1e-9)

    # -- evaluation -------------------------------------------------------
    def ring_points(self, i, u):
        """Points on ring i for u in [0,1] (array)."""
        t = math.pi / 2 + 2 * math.pi * np.asarray(u)
        ct, st = np.cos(t), np.sin(t)
        e_b, e_f = 2.0 / self.p[i], 2.0 / self.pf[i]
        e = np.where(st >= 0, e_b, e_f)
        x = self.a[i] * _sgnpow(ct, e)
        y = np.where(st >= 0, self.bb[i], self.bf[i]) * _sgnpow(st, e)
        return self.c[i][None, :] + x[:, None] * self.right[i][None, :] + y[:, None] * self.back[i][None, :]

    def surface(self, U, V):
        """World positions for UV grids (same shape arrays) -> (..., 3)."""
        V = np.clip(V, 0, 1)
        interp = lambda arr: np.interp(V, self.v, arr)
        c = np.stack([interp(self.c[:, k]) for k in range(3)], -1)
        rgt = np.stack([interp(self.right[:, k]) for k in range(3)], -1)
        bck = np.stack([interp(self.back[:, k]) for k in range(3)], -1)
        a, bf, bb = interp(self.a), interp(self.bf), interp(self.bb)
        p, pf = interp(self.p), interp(self.pf)
        t = math.pi / 2 + 2 * math.pi * U
        ct, st = np.cos(t), np.sin(t)
        e = np.where(st >= 0, 2.0 / p, 2.0 / pf)
        x = a * _sgnpow(ct, e)
        y = np.where(st >= 0, bb, bf) * _sgnpow(st, e)
        return c + x[..., None] * rgt + y[..., None] * bck

    # -- meshing ----------------------------------------------------------
    def add_to(self, mb, mat=0, cap_start=False, cap_end=False, uv_rect=(0, 0, 1, 1),
               weights=None, mat_fn=None, weight_fn=None):
        S, n = self.segs, self.n
        u = np.arange(S) / S
        verts, wts = [], []
        for i in range(n):
            pts = self.ring_points(i, u)
            verts.extend(pts)
            for pnt in pts:
                w = dict(weights) if weights is not None else dict(self.ring_w[i])
                if weight_fn is not None:
                    w = weight_fn(pnt, w)
                wts.append(w)
        u0, v0, u1, v1 = uv_rect
        faces, uvs, mats = [], [], []
        for i in range(n - 1):
            for j in range(S):
                j2 = (j + 1) % S
                faces.append((i * S + j, i * S + j2, (i + 1) * S + j2, (i + 1) * S + j))
                ua, ub = u0 + (u1 - u0) * j / S, u0 + (u1 - u0) * (j + 1) / S
                va, vb = v0 + (v1 - v0) * self.v[i], v0 + (v1 - v0) * self.v[i + 1]
                uvs.append([(ua, va), (ub, va), (ub, vb), (ua, vb)])
                if mat_fn is not None:
                    cen = (verts[i * S + j] + verts[i * S + j2] + verts[(i + 1) * S + j2] + verts[(i + 1) * S + j]) / 4
                    mats.append(mat_fn(cen, (self.kt[i] + self.kt[i + 1]) / 2))
                else:
                    mats.append(mat)
        nv = len(verts)
        if cap_start:
            verts.append(self.c[0])
            wts.append(dict(wts[0]))
            for j in range(S):
                faces.append((nv, (j + 1) % S, j))
                uvs.append([(u0, v0)] * 3)
                mats.append(mats[0] if mats else mat)
            nv += 1
        if cap_end:
            verts.append(self.c[-1])
            wts.append(dict(wts[(n - 1) * S]))
            b = (n - 1) * S
            for j in range(S):
                faces.append((nv, b + j, b + (j + 1) % S))
                uvs.append([(u1, v1)] * 3)
                mats.append(mats[-1] if mats else mat)
        return mb.add(verts, faces, uvs, mats, wts)


def box(mb, cx, cy, cz, sx, sy, sz, mat=0, uv=None, weights=None, rot_z=0.0):
    """Axis aligned box centred at (cx,cy,cz) with full sizes; flat shaded."""
    hx, hy, hz = sx / 2, sy / 2, sz / 2
    corners = np.array([[-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
                        [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]])
    if rot_z:
        c, s = math.cos(rot_z), math.sin(rot_z)
        corners = corners @ np.array([[c, s, 0], [-s, c, 0], [0, 0, 1]])
    corners += np.array([cx, cy, cz])
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    uvs = [uv or [(0, 0), (1, 0), (1, 1), (0, 1)]] * 6
    return mb.add(corners, faces, uvs, mat, weights, smooth=False)


def quad(mb, pts, mat=0, uv=((0, 0), (1, 0), (1, 1), (0, 1)), smooth=False):
    return mb.add(pts, [(0, 1, 2, 3)], [list(uv)], mat, None, smooth=smooth)


# ---------------------------------------------------------------- export ---
def export_glb(path, selection=None, skins=False):
    if selection is not None:
        bpy.ops.object.select_all(action="DESELECT")
        for o in selection:
            o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=selection is not None,
        export_yup=True,
        export_apply=False,
        export_skins=skins,
        export_animations=False,
        export_image_format="AUTO",
        export_jpeg_quality=88,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_extras=True,
    )
    print(f"exported {path} ({os.path.getsize(path) / 1e6:.2f} MB)")


def render_preview(path, cam_loc, cam_target, res=(900, 900), samples=24, lens=50, sun=True):
    """Quick Cycles CPU still for eyeballing a model while authoring."""
    from mathutils import Vector
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.cycles.device = "CPU"
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.render.filepath = path
    scene.render.image_settings.file_format = "PNG"
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.58, 0.62, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.9
    scene.world = world
    cam = bpy.data.cameras.new("cam")
    cam.lens = lens
    co = bpy.data.objects.new("cam", cam)
    scene.collection.objects.link(co)
    co.location = cam_loc
    d = Vector(cam_target) - Vector(cam_loc)
    co.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    scene.camera = co
    if sun:
        l = bpy.data.lights.new("sun", "SUN")
        l.energy = 3.0
        lo = bpy.data.objects.new("sun", l)
        scene.collection.objects.link(lo)
        lo.rotation_euler = (math.radians(50), 0, math.radians(30))
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(co)
    if sun:
        bpy.data.objects.remove(lo)
