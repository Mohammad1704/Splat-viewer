// Splat Viewer — view one or many Gaussian splat files (.ply / .splat) together.
//
// The renderer (shaders, sort worker, texture packing) is adapted from
// antimatter15/splat (https://github.com/antimatter15/splat), MIT licence,
// Copyright (c) 2023 Kevin Kwok. See LICENSE-antimatter15-splat.txt.
//
// Changes from upstream:
//  - several files are loaded as layers and drawn as one depth-sorted scene
//  - PLY files are read in chunks inside the worker (no 2 GB ArrayBuffer limit)
//  - 4096-wide data texture (up to ~33M splats instead of ~16M)
//  - turntable camera with auto-fit and a selectable up axis
//  - no automatic download; "Save visible as .splat" is an explicit button

"use strict";

const ROW = 32; // bytes per splat: xyz f32, scale f32 x3, rgba u8, quat u8
const TEX_W = 4096; // texels per row; 2 texels per splat -> 2048 splats/row

// ---------------------------------------------------------------- math
function multiply4(a, b) {
    const o = new Array(16);
    for (let c = 0; c < 4; c++)
        for (let r = 0; r < 4; r++)
            o[c * 4 + r] =
                b[c * 4 + 0] * a[r] + b[c * 4 + 1] * a[4 + r] +
                b[c * 4 + 2] * a[8 + r] + b[c * 4 + 3] * a[12 + r];
    return o;
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const norm = (a) => mul(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));

// ---------------------------------------------------------------- worker
function createWorker(self) {
    const ROW = 32;
    const TEX_W = 4096;
    let buffer = null;
    let vertexCount = 0;
    let viewProj = null;
    let lastProj = [];
    let dirty = false;

    const _f = new Float32Array(1);
    const _i = new Int32Array(_f.buffer);
    function floatToHalf(float) {
        _f[0] = float;
        const f = _i[0];
        const sign = (f >> 31) & 0x0001;
        const exp = (f >> 23) & 0x00ff;
        let frac = f & 0x007fffff;
        let newExp;
        if (exp == 0) newExp = 0;
        else if (exp < 113) {
            newExp = 0;
            frac |= 0x00800000;
            frac = frac >> (113 - exp);
            if (frac & 0x01000000) {
                newExp = 1;
                frac = 0;
            }
        } else if (exp < 142) newExp = exp - 112;
        else {
            newExp = 31;
            frac = 0;
        }
        return (sign << 15) | (newExp << 10) | (frac >> 13);
    }
    const packHalf2x16 = (x, y) =>
        (floatToHalf(x) | (floatToHalf(y) << 16)) >>> 0;

    function generateTexture() {
        const f_buffer = new Float32Array(buffer);
        const u_buffer = new Uint8Array(buffer);
        const texwidth = TEX_W;
        const texheight = Math.max(1, Math.ceil((2 * vertexCount) / texwidth));
        const texdata = new Uint32Array(texwidth * texheight * 4);
        const texdata_c = new Uint8Array(texdata.buffer);
        const texdata_f = new Float32Array(texdata.buffer);
        for (let i = 0; i < vertexCount; i++) {
            texdata_f[8 * i + 0] = f_buffer[8 * i + 0];
            texdata_f[8 * i + 1] = f_buffer[8 * i + 1];
            texdata_f[8 * i + 2] = f_buffer[8 * i + 2];
            texdata_c[4 * (8 * i + 7) + 0] = u_buffer[32 * i + 24 + 0];
            texdata_c[4 * (8 * i + 7) + 1] = u_buffer[32 * i + 24 + 1];
            texdata_c[4 * (8 * i + 7) + 2] = u_buffer[32 * i + 24 + 2];
            texdata_c[4 * (8 * i + 7) + 3] = u_buffer[32 * i + 24 + 3];
            const s0 = f_buffer[8 * i + 3], s1 = f_buffer[8 * i + 4], s2 = f_buffer[8 * i + 5];
            const r0 = (u_buffer[32 * i + 28] - 128) / 128;
            const r1 = (u_buffer[32 * i + 29] - 128) / 128;
            const r2 = (u_buffer[32 * i + 30] - 128) / 128;
            const r3 = (u_buffer[32 * i + 31] - 128) / 128;
            // M = S * R
            const m0 = (1 - 2 * (r2 * r2 + r3 * r3)) * s0;
            const m1 = 2 * (r1 * r2 + r0 * r3) * s0;
            const m2 = 2 * (r1 * r3 - r0 * r2) * s0;
            const m3 = 2 * (r1 * r2 - r0 * r3) * s1;
            const m4 = (1 - 2 * (r1 * r1 + r3 * r3)) * s1;
            const m5 = 2 * (r2 * r3 + r0 * r1) * s1;
            const m6 = 2 * (r1 * r3 + r0 * r2) * s2;
            const m7 = 2 * (r2 * r3 - r0 * r1) * s2;
            const m8 = (1 - 2 * (r1 * r1 + r2 * r2)) * s2;
            const sg0 = m0 * m0 + m3 * m3 + m6 * m6;
            const sg1 = m0 * m1 + m3 * m4 + m6 * m7;
            const sg2 = m0 * m2 + m3 * m5 + m6 * m8;
            const sg3 = m1 * m1 + m4 * m4 + m7 * m7;
            const sg4 = m1 * m2 + m4 * m5 + m7 * m8;
            const sg5 = m2 * m2 + m5 * m5 + m8 * m8;
            texdata[8 * i + 4] = packHalf2x16(4 * sg0, 4 * sg1);
            texdata[8 * i + 5] = packHalf2x16(4 * sg2, 4 * sg3);
            texdata[8 * i + 6] = packHalf2x16(4 * sg4, 4 * sg5);
        }
        self.postMessage({ texdata, texwidth, texheight }, [texdata.buffer]);
    }

    function runSort(vp, force) {
        if (!buffer || !vp) return;
        if (!force && !dirty) {
            const d = lastProj[2] * vp[2] + lastProj[6] * vp[6] + lastProj[10] * vp[10];
            if (Math.abs(d - 1) < 0.01 &&
                Math.abs(lastProj[14] - vp[14]) < 1e-4 &&
                Math.abs(lastProj[12] - vp[12]) < 1e-4 &&
                Math.abs(lastProj[13] - vp[13]) < 1e-4) return;
        }
        if (dirty) {
            generateTexture();
            dirty = false;
        }
        const f_buffer = new Float32Array(buffer);
        let maxDepth = -Infinity, minDepth = Infinity;
        const sizeList = new Int32Array(vertexCount);
        for (let i = 0; i < vertexCount; i++) {
            const depth = ((vp[2] * f_buffer[8 * i] + vp[6] * f_buffer[8 * i + 1] +
                vp[10] * f_buffer[8 * i + 2]) * 4096) | 0;
            sizeList[i] = depth;
            if (depth > maxDepth) maxDepth = depth;
            if (depth < minDepth) minDepth = depth;
        }
        // 16-bit single-pass counting sort
        const depthInv = (256 * 256 - 1) / (maxDepth - minDepth || 1);
        const counts0 = new Uint32Array(256 * 256);
        for (let i = 0; i < vertexCount; i++) {
            sizeList[i] = ((sizeList[i] - minDepth) * depthInv) | 0;
            counts0[sizeList[i]]++;
        }
        const starts0 = new Uint32Array(256 * 256);
        for (let i = 1; i < 256 * 256; i++) starts0[i] = starts0[i - 1] + counts0[i - 1];
        const depthIndex = new Uint32Array(vertexCount);
        for (let i = 0; i < vertexCount; i++) depthIndex[starts0[sizeList[i]]++] = i;
        lastProj = vp;
        self.postMessage({ depthIndex, vertexCount }, [depthIndex.buffer]);
    }

    // Robust bounds from a sample: 2nd..98th percentile per axis.
    function computeBounds(f, count) {
        const n = Math.min(count, 200000);
        const step = count / n;
        const xs = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
        let m = 0;
        for (let k = 0; k < n; k++) {
            const i = Math.floor(k * step);
            const x = f[8 * i], y = f[8 * i + 1], z = f[8 * i + 2];
            if (!isFinite(x) || !isFinite(y) || !isFinite(z)) continue;
            xs[0][m] = x; xs[1][m] = y; xs[2][m] = z; m++;
        }
        if (!m) return { lo: [-1, -1, -1], hi: [1, 1, 1] };
        const lo = [], hi = [];
        for (let a = 0; a < 3; a++) {
            const s = xs[a].subarray(0, m).sort();
            lo.push(s[Math.floor(0.02 * (m - 1))]);
            hi.push(s[Math.floor(0.98 * (m - 1))]);
        }
        return { lo, hi };
    }

    const TYPES = {
        char: ["getInt8", 1], int8: ["getInt8", 1],
        uchar: ["getUint8", 1], uint8: ["getUint8", 1],
        short: ["getInt16", 2], int16: ["getInt16", 2],
        ushort: ["getUint16", 2], uint16: ["getUint16", 2],
        int: ["getInt32", 4], int32: ["getInt32", 4],
        uint: ["getUint32", 4], uint32: ["getUint32", 4],
        float: ["getFloat32", 4], float32: ["getFloat32", 4],
        double: ["getFloat64", 8], float64: ["getFloat64", 8],
    };

    async function parsePly(file, id) {
        const headBytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
        let head = "";
        for (let i = 0; i < headBytes.length; i++) head += String.fromCharCode(headBytes[i]);
        const m = /end_header\r?\n/.exec(head);
        if (!m) throw new Error("Not a valid PLY file (no end_header)");
        const dataStart = m.index + m[0].length;
        const lines = head.slice(0, m.index).split(/\r?\n/);
        if (!/^format binary_little_endian/m.test(head.slice(0, m.index)))
            throw new Error("Only binary_little_endian PLY files are supported");
        // Collect properties of the "vertex" element; skip earlier elements.
        let inVertex = false, skipBytes = 0, count = 0, stride = 0;
        const props = {};
        let curElemCount = 0, curElemStride = 0, seenVertex = false;
        for (const line of lines) {
            const t = line.trim().split(/\s+/);
            if (t[0] === "element") {
                if (!seenVertex) skipBytes += curElemCount * curElemStride;
                inVertex = t[1] === "vertex";
                if (inVertex) { seenVertex = true; count = parseInt(t[2]); }
                curElemCount = parseInt(t[2]); curElemStride = 0;
            } else if (t[0] === "property") {
                if (t[1] === "list") throw new Error("PLY list properties are not supported");
                const ty = TYPES[t[1]];
                if (!ty) throw new Error("Unknown PLY type " + t[1]);
                if (inVertex) { props[t[2]] = { fn: ty[0], off: stride }; stride += ty[1]; }
                curElemStride += ty[1];
            }
        }
        if (!seenVertex || !count) throw new Error("PLY has no vertices");
        for (const k of ["x", "y", "z"]) if (!props[k]) throw new Error("PLY has no " + k);
        const isGauss = !!props.scale_0 && !!props.rot_0;
        const out = new ArrayBuffer(ROW * count);
        const of = new Float32Array(out);
        const ou = new Uint8ClampedArray(out);
        const SH_C0 = 0.28209479177387814;
        const P = (n) => props[n] ? props[n].off : -1;
        const px = P("x"), py = P("y"), pz = P("z");
        const ps0 = P("scale_0"), ps1 = P("scale_1"), ps2 = P("scale_2");
        const pr0 = P("rot_0"), pr1 = P("rot_1"), pr2 = P("rot_2"), pr3 = P("rot_3");
        const pd0 = P("f_dc_0"), pd1 = P("f_dc_1"), pd2 = P("f_dc_2");
        const pR = P("red"), pG = P("green"), pB = P("blue"), pop = P("opacity");
        const allFloat = Object.values(props).every((p) => p.fn === "getFloat32");
        const colorFn = props.red ? props.red.fn : null;
        const begin = dataStart + skipBytes;
        const rowsPerChunk = Math.max(1, Math.floor((64 << 20) / stride));
        for (let r0 = 0; r0 < count; r0 += rowsPerChunk) {
            const r1 = Math.min(count, r0 + rowsPerChunk);
            const ab = await file.slice(begin + r0 * stride, begin + r1 * stride).arrayBuffer();
            if (ab.byteLength < (r1 - r0) * stride) throw new Error("PLY file is truncated");
            const dv = new DataView(ab);
            const g = allFloat
                ? (o) => dv.getFloat32(o, true)
                : null;
            const get = (base, p, name) =>
                g ? g(base + p) : dv[props[name].fn](base + p, true);
            for (let r = r0; r < r1; r++) {
                const b = (r - r0) * stride;
                const j = r * 8, ju = r * 32;
                of[j] = get(b, px, "x");
                of[j + 1] = get(b, py, "y");
                of[j + 2] = get(b, pz, "z");
                if (isGauss) {
                    of[j + 3] = Math.exp(get(b, ps0, "scale_0"));
                    of[j + 4] = Math.exp(get(b, ps1, "scale_1"));
                    of[j + 5] = Math.exp(get(b, ps2, "scale_2"));
                    const q0 = get(b, pr0, "rot_0"), q1 = get(b, pr1, "rot_1"),
                        q2 = get(b, pr2, "rot_2"), q3 = get(b, pr3, "rot_3");
                    const ql = Math.sqrt(q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3) || 1;
                    ou[ju + 28] = (q0 / ql) * 128 + 128;
                    ou[ju + 29] = (q1 / ql) * 128 + 128;
                    ou[ju + 30] = (q2 / ql) * 128 + 128;
                    ou[ju + 31] = (q3 / ql) * 128 + 128;
                } else {
                    of[j + 3] = of[j + 4] = of[j + 5] = 0.01;
                    ou[ju + 28] = 255; ou[ju + 29] = ou[ju + 30] = ou[ju + 31] = 128;
                }
                if (pd0 >= 0) {
                    ou[ju + 24] = (0.5 + SH_C0 * get(b, pd0, "f_dc_0")) * 255;
                    ou[ju + 25] = (0.5 + SH_C0 * get(b, pd1, "f_dc_1")) * 255;
                    ou[ju + 26] = (0.5 + SH_C0 * get(b, pd2, "f_dc_2")) * 255;
                } else if (pR >= 0) {
                    const sc = colorFn === "getFloat32" || colorFn === "getFloat64" ? 255 : 1;
                    ou[ju + 24] = dv[props.red.fn](b + pR, true) * sc;
                    ou[ju + 25] = dv[props.green.fn](b + pG, true) * sc;
                    ou[ju + 26] = dv[props.blue.fn](b + pB, true) * sc;
                } else {
                    ou[ju + 24] = ou[ju + 25] = ou[ju + 26] = 200;
                }
                ou[ju + 27] = pop >= 0 ? (1 / (1 + Math.exp(-get(b, pop, "opacity")))) * 255 : 255;
            }
            self.postMessage({ progress: r1 / count, id });
        }
        return { out, count };
    }

    async function loadFile(file, id) {
        const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
        const isPly = head[0] == 112 && head[1] == 108 && head[2] == 121 && (head[3] == 10 || head[3] == 13);
        let out, count;
        if (isPly) ({ out, count } = await parsePly(file, id));
        else {
            if (file.size % ROW !== 0)
                throw new Error("Not a .splat file (size is not a multiple of 32 bytes)");
            out = await file.arrayBuffer();
            count = out.byteLength / ROW;
        }
        const bounds = computeBounds(new Float32Array(out), count);
        self.postMessage({ loaded: true, id, buffer: out, count, bounds }, [out]);
    }

    let sortRunning = false;
    const throttledSort = () => {
        if (sortRunning) return;
        sortRunning = true;
        const lastView = viewProj;
        runSort(lastView, false);
        setTimeout(() => {
            sortRunning = false;
            if (lastView !== viewProj) throttledSort();
        }, 0);
    };

    self.onmessage = (e) => {
        const d = e.data;
        if (d.loadFile) {
            loadFile(d.loadFile, d.id).catch((err) =>
                self.postMessage({ error: String(err.message || err), id: d.id }));
        } else if (d.scene) {
            buffer = d.scene;
            vertexCount = d.vertexCount;
            dirty = true;
            if (vertexCount === 0) {
                buffer = null;
                self.postMessage({ depthIndex: new Uint32Array(0), vertexCount: 0 });
                return;
            }
            runSort(viewProj, true);
        } else if (d.view) {
            viewProj = d.view;
            throttledSort();
        }
    };
}

// ---------------------------------------------------------------- shaders
const vertexShaderSource = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D u_texture;
uniform mat4 projection, view;
uniform vec2 focal;
uniform vec2 viewport;
uniform float splatScale;
in vec2 position;
in int index;
out vec4 vColor;
out vec2 vPosition;
void main () {
    ivec2 base = ivec2((uint(index) & 0x7ffu) << 1, uint(index) >> 11);
    uvec4 cen = texelFetch(u_texture, base, 0);
    vec4 cam = view * vec4(uintBitsToFloat(cen.xyz), 1);
    vec4 pos2d = projection * cam;
    float clip = 1.2 * pos2d.w;
    if (pos2d.z < -clip || pos2d.x < -clip || pos2d.x > clip || pos2d.y < -clip || pos2d.y > clip) {
        gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
        return;
    }
    uvec4 cov = texelFetch(u_texture, base + ivec2(1, 0), 0);
    vec2 u1 = unpackHalf2x16(cov.x), u2 = unpackHalf2x16(cov.y), u3 = unpackHalf2x16(cov.z);
    mat3 Vrk = mat3(u1.x, u1.y, u2.x, u1.y, u2.y, u3.x, u2.x, u3.x, u3.y) * (splatScale * splatScale);
    mat3 J = mat3(
        focal.x / cam.z, 0., -(focal.x * cam.x) / (cam.z * cam.z),
        0., -focal.y / cam.z, (focal.y * cam.y) / (cam.z * cam.z),
        0., 0., 0.
    );
    mat3 T = transpose(mat3(view)) * J;
    mat3 cov2d = transpose(T) * Vrk * T;
    float mid = (cov2d[0][0] + cov2d[1][1]) / 2.0;
    float radius = length(vec2((cov2d[0][0] - cov2d[1][1]) / 2.0, cov2d[0][1]));
    float lambda1 = mid + radius, lambda2 = mid - radius;
    if (lambda2 < 0.0) return;
    vec2 diagonalVector = normalize(vec2(cov2d[0][1], lambda1 - cov2d[0][0]));
    vec2 majorAxis = min(sqrt(2.0 * lambda1), 1024.0) * diagonalVector;
    vec2 minorAxis = min(sqrt(2.0 * lambda2), 1024.0) * vec2(diagonalVector.y, -diagonalVector.x);
    vColor = clamp(pos2d.z/pos2d.w+1.0, 0.0, 1.0) * vec4((cov.w) & 0xffu, (cov.w >> 8) & 0xffu, (cov.w >> 16) & 0xffu, (cov.w >> 24) & 0xffu) / 255.0;
    vPosition = position;
    vec2 vCenter = vec2(pos2d) / pos2d.w;
    gl_Position = vec4(vCenter + position.x * majorAxis / viewport + position.y * minorAxis / viewport, 0.0, 1.0);
}`;

const fragmentShaderSource = `#version 300 es
precision highp float;
in vec4 vColor;
in vec2 vPosition;
out vec4 fragColor;
void main () {
    float A = -dot(vPosition, vPosition);
    if (A < -4.0) discard;
    float B = exp(A) * vColor.a;
    fragColor = vec4(B * vColor.rgb, B);
}`;

// ---------------------------------------------------------------- app
const $ = (id) => document.getElementById(id);
const PALETTE = ["#ff5a5a", "#4fa3ff", "#5ad17a", "#ffc94a", "#c47dff", "#4fe0d6", "#ff8fd0", "#ff9a3c"];

const state = {
    layers: [], // {id,name,size,status,progress,buffer,count,bounds,visible,tint,color,error}
    nextId: 1,
    vertexCount: 0,
    // turntable camera
    target: [0, 0, 0],
    dist: 5,
    yaw: 0.6,
    pitch: 0.5,
    up: "+z",
    fov: 60,
    splatScale: 1,
    renderScale: 1,
    tintStrength: 0.5,
    bg: "#000000",
    autoFit: true,
};

const canvas = $("canvas");
const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
if (!gl) {
    $("message").textContent = "WebGL2 is not available in this browser.";
    throw new Error("no webgl2");
}
const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
const MAX_SPLATS = Math.floor((maxTex * TEX_W) / 2);

function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    return s;
}
const program = gl.createProgram();
gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexShaderSource));
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentShaderSource));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) console.error(gl.getProgramInfoLog(program));
gl.useProgram(program);
gl.disable(gl.DEPTH_TEST);
gl.enable(gl.BLEND);
gl.blendFuncSeparate(gl.ONE_MINUS_DST_ALPHA, gl.ONE, gl.ONE_MINUS_DST_ALPHA, gl.ONE);
gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);

const u_projection = gl.getUniformLocation(program, "projection");
const u_viewport = gl.getUniformLocation(program, "viewport");
const u_focal = gl.getUniformLocation(program, "focal");
const u_view = gl.getUniformLocation(program, "view");
const u_splatScale = gl.getUniformLocation(program, "splatScale");

const vertexBuffer = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-2, -2, 2, -2, 2, 2, -2, 2]), gl.STATIC_DRAW);
const a_position = gl.getAttribLocation(program, "position");
gl.enableVertexAttribArray(a_position);
gl.vertexAttribPointer(a_position, 2, gl.FLOAT, false, 0, 0);

const texture = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, texture);
gl.uniform1i(gl.getUniformLocation(program, "u_texture"), 0);

const indexBuffer = gl.createBuffer();
const a_index = gl.getAttribLocation(program, "index");
gl.enableVertexAttribArray(a_index);
gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
gl.vertexAttribIPointer(a_index, 1, gl.INT, 0, 0);
gl.vertexAttribDivisor(a_index, 1);

let projectionMatrix;
let focal;
function resize() {
    const w = innerWidth, h = innerHeight;
    const fy = h / (2 * Math.tan((state.fov * Math.PI) / 360));
    focal = [fy, fy];
    gl.uniform2fv(u_focal, new Float32Array(focal));
    const znear = Math.max(0.01, state.dist * 0.005), zfar = 1e5;
    projectionMatrix = [
        (2 * fy) / w, 0, 0, 0,
        0, -(2 * fy) / h, 0, 0,
        0, 0, zfar / (zfar - znear), 1,
        0, 0, -(zfar * znear) / (zfar - znear), 0,
    ];
    gl.uniform2fv(u_viewport, new Float32Array([w, h]));
    const scale = state.renderScale * (devicePixelRatio || 1);
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniformMatrix4fv(u_projection, false, projectionMatrix);
}
addEventListener("resize", resize);

// ---------- camera
const UP_AXES = {
    "+z": [0, 0, 1], "-z": [0, 0, -1],
    "+y": [0, 1, 0], "-y": [0, -1, 0],
    "+x": [1, 0, 0], "-x": [-1, 0, 0],
};
function basis() {
    const up = UP_AXES[state.up];
    const ref = Math.abs(up[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
    const e1 = norm(sub(ref, mul(up, dot(ref, up))));
    const e2 = cross(up, e1);
    return { up, e1, e2 };
}
function cameraPose() {
    const { up, e1, e2 } = basis();
    const cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
    const dir = add(add(mul(e1, cp * Math.cos(state.yaw)), mul(e2, cp * Math.sin(state.yaw))), mul(up, sp));
    const pos = add(state.target, mul(dir, state.dist));
    const forward = mul(dir, -1);
    const right = norm(cross(forward, up));
    const down = cross(forward, right);
    return { pos, forward, right, down, up };
}
function viewMatrix() {
    const { pos, forward: f, right: r, down: d } = cameraPose();
    // world -> camera, column-major; camera axes: x right, y down, z forward
    return [
        r[0], d[0], f[0], 0,
        r[1], d[1], f[1], 0,
        r[2], d[2], f[2], 0,
        -dot(r, pos), -dot(d, pos), -dot(f, pos), 1,
    ];
}
function visibleBounds(only) {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    // Ignore small layers (e.g. a sky / environment sphere) when framing.
    const biggest = Math.max(0, ...state.layers.filter((l) => l.visible && l.bounds).map((l) => l.count));
    for (const L of state.layers) {
        if (!L.bounds || (only ? L !== only : !L.visible || L.count < biggest * 0.1)) continue;
        for (let a = 0; a < 3; a++) {
            lo[a] = Math.min(lo[a], L.bounds.lo[a]);
            hi[a] = Math.max(hi[a], L.bounds.hi[a]);
        }
    }
    return isFinite(lo[0]) ? { lo, hi } : null;
}
function guessUp(b) {
    const ext = [0, 1, 2].map((a) => b.hi[a] - b.lo[a]);
    const a = ext.indexOf(Math.min(...ext));
    return ["+x", "-y", "+z"][a]; // COLMAP-style scenes are usually y-down
}
function fitView(only) {
    const b = visibleBounds(only);
    if (!b) return;
    state.target = mul(add(b.lo, b.hi), 0.5);
    const diag = Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);
    state.dist = Math.max(0.1, diag * 0.75);
    state.pitch = 0.6;
    resize();
}

// ---------- worker
const worker = new Worker(
    URL.createObjectURL(new Blob(["(", createWorker.toString(), ")(self)"], { type: "application/javascript" })),
);
let pendingScene = false;
worker.onmessage = (e) => {
    const d = e.data;
    if (d.texdata) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, d.texwidth, d.texheight, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, d.texdata);
        gl.activeTexture(gl.TEXTURE0);
        pendingScene = true; // old index buffer no longer matches this texture
    } else if (d.depthIndex) {
        gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, d.depthIndex, gl.DYNAMIC_DRAW);
        state.vertexCount = d.vertexCount;
        pendingScene = false;
        setBusy(null);
    } else if (d.progress !== undefined) {
        const L = layerById(d.id);
        if (L) { L.progress = d.progress; renderLayerList(); }
    } else if (d.loaded) {
        const L = layerById(d.id);
        if (!L) return; // removed while loading
        Object.assign(L, { buffer: d.buffer, count: d.count, bounds: d.bounds, status: "ready", progress: 1 });
        const first = state.layers.filter((l) => l.status === "ready").length === 1;
        if (first && state.autoFit) {
            state.up = guessUp(d.bounds);
            $("upAxis").value = state.up;
        }
        if (state.autoFit && !state.layers.some((l) => l.status === "loading")) fitView();
        rebuildScene();
        renderLayerList();
    } else if (d.error) {
        const L = layerById(d.id);
        if (L) { L.status = "error"; L.error = d.error; renderLayerList(); }
        toast("Could not load " + (L ? L.name : "file") + ": " + d.error);
    }
};
const layerById = (id) => state.layers.find((l) => l.id === id);

// ---------- scene building
function hexToRgb(h) {
    const n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rebuildScene() {
    const vis = state.layers.filter((l) => l.status === "ready" && l.visible);
    const total = vis.reduce((s, l) => s + l.count, 0);
    if (total > MAX_SPLATS) {
        toast(`Too many splats to show at once (${fmt(total)}; this GPU allows ${fmt(MAX_SPLATS)}). Hide a layer.`);
        return;
    }
    const out = new Uint8Array(total * ROW);
    let off = 0;
    const k = state.tintStrength;
    for (const L of vis) {
        const src = new Uint8Array(L.buffer);
        out.set(src, off);
        if (L.tint) {
            const [tr, tg, tb] = hexToRgb(L.color);
            for (let p = off + 24, end = off + src.length; p < end; p += ROW) {
                out[p] = out[p] * (1 - k) + tr * k;
                out[p + 1] = out[p + 1] * (1 - k) + tg * k;
                out[p + 2] = out[p + 2] * (1 - k) + tb * k;
            }
        }
        off += src.length;
    }
    if (total) setBusy("Preparing " + fmt(total) + " splats…");
    worker.postMessage({ scene: out.buffer, vertexCount: total }, [out.buffer]);
    $("total").textContent = total ? `${fmt(total)} splats shown` : "";
    $("empty").style.display = state.layers.length ? "none" : "";
}

// ---------- files
function addFiles(files) {
    for (const file of files) {
        if (/\.json$/i.test(file.name)) continue;
        const L = {
            id: state.nextId++, name: file.name, size: file.size, status: "loading", progress: 0,
            buffer: null, count: 0, bounds: null, visible: true, tint: false,
            color: PALETTE[(state.nextId - 2) % PALETTE.length],
        };
        state.layers.push(L);
        worker.postMessage({ loadFile: file, id: L.id });
    }
    $("empty").style.display = state.layers.length ? "none" : "";
    renderLayerList();
}
async function addUrls(urls) {
    for (const u of urls) {
        try {
            // desktop app passes local files as /file?p=<full path>
            const p = new URL(u, location.href).searchParams.get("p");
            const name = (p || decodeURIComponent(u.split("?")[0])).split(/[\\/]/).pop() || "file";
            setBusy("Reading " + name + "…");
            const r = await fetch(u);
            if (!r.ok) throw new Error(r.status + " " + r.statusText);
            const blob = await r.blob();
            addFiles([new File([blob], name)]);
        } catch (err) {
            toast("Could not load " + u + ": " + err.message);
        }
    }
    setBusy(null);
}

// ---------- UI
const fmt = (n) => n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);
const fmtBytes = (n) => n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + " GB" : (n / (1 << 20)).toFixed(1) + " MB";
function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
        else if (k === "class") e.className = v;
        else if (v === true) e.setAttribute(k, "");
        else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (const c of kids) e.append(c);
    return e;
}
function renderLayerList() {
    const list = $("layers");
    list.innerHTML = "";
    for (const L of state.layers) {
        const info = L.status === "loading"
            ? `loading ${Math.round(L.progress * 100)}% · ${fmtBytes(L.size)}`
            : L.status === "error" ? "error: " + L.error
            : `${fmt(L.count)} splats · ${fmtBytes(L.size)}`;
        const row = el("div", { class: "layer" + (L.status === "error" ? " err" : "") + (L.visible ? "" : " hidden") },
            el("input", {
                type: "checkbox", checked: L.visible, disabled: L.status !== "ready",
                title: "Show or hide this splat.",
                onchange: (e) => { L.visible = e.target.checked; rebuildScene(); renderLayerList(); },
            }),
            el("input", {
                type: "color", value: L.color, class: "swatch",
                title: "Tint colour for this layer. Turn on \"Tint\" to see which splats belong to which file.",
                onchange: (e) => { L.color = e.target.value; if (L.tint) rebuildScene(); },
            }),
            el("div", { class: "lname" },
                el("div", { class: "fname", title: L.name }, L.name),
                el("div", { class: "finfo" }, info)),
            el("label", { class: "tint", title: "Blend this layer's colour into its splats so you can tell overlapping files apart." },
                el("input", {
                    type: "checkbox", checked: L.tint, disabled: L.status !== "ready",
                    onchange: (e) => { L.tint = e.target.checked; rebuildScene(); },
                }), "Tint"),
            el("button", {
                title: "Show only this layer (hide all others).", disabled: L.status !== "ready",
                onclick: () => { for (const o of state.layers) o.visible = o === L; rebuildScene(); renderLayerList(); },
            }, "Solo"),
            el("button", {
                title: "Move the camera to frame this layer.", disabled: L.status !== "ready",
                onclick: () => fitView(L),
            }, "Focus"),
            el("button", {
                title: "Remove this file from the viewer (the file on disk is not touched).",
                onclick: () => {
                    state.layers = state.layers.filter((o) => o !== L);
                    rebuildScene(); renderLayerList();
                },
            }, "✕"),
        );
        if (L.status === "loading") row.append(el("div", { class: "bar", style: `width:${L.progress * 100}%` }));
        list.append(row);
    }
    $("showAll").disabled = !state.layers.length;
}
function toast(msg) {
    const t = el("div", { class: "toast" }, msg);
    $("toasts").append(t);
    setTimeout(() => t.remove(), 7000);
}
function setBusy(msg) {
    $("busy").textContent = msg || "";
    $("busy").style.display = msg ? "" : "none";
}

$("open").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
$("fit").addEventListener("click", () => fitView());
$("showAll").addEventListener("click", () => { for (const l of state.layers) l.visible = true; rebuildScene(); renderLayerList(); });
$("upAxis").addEventListener("change", (e) => { state.up = e.target.value; });
$("flip").addEventListener("click", () => {
    state.up = (state.up[0] === "+" ? "-" : "+") + state.up[1];
    $("upAxis").value = state.up;
});
$("fov").addEventListener("input", (e) => { state.fov = +e.target.value; $("fovVal").textContent = state.fov + "°"; resize(); });
$("splatScale").addEventListener("input", (e) => { state.splatScale = +e.target.value; $("splatScaleVal").textContent = state.splatScale.toFixed(2) + "×"; });
$("renderScale").addEventListener("change", (e) => { state.renderScale = +e.target.value; resize(); });
$("tintStrength").addEventListener("change", (e) => { state.tintStrength = +e.target.value; if (state.layers.some((l) => l.tint)) rebuildScene(); });
$("bg").addEventListener("input", (e) => { state.bg = e.target.value; document.body.style.background = state.bg; });
$("autoFit").addEventListener("change", (e) => { state.autoFit = e.target.checked; });
$("save").addEventListener("click", () => {
    const vis = state.layers.filter((l) => l.status === "ready" && l.visible);
    if (!vis.length) return toast("Nothing visible to save.");
    const blob = new Blob(vis.map((l) => l.buffer), { type: "application/octet-stream" });
    const a = el("a", { href: URL.createObjectURL(blob), download: vis.length === 1 ? vis[0].name.replace(/\.\w+$/, "") + ".splat" : "merged.splat" });
    document.body.append(a); a.click(); a.remove();
});
$("panelToggle").addEventListener("click", () => document.body.classList.toggle("collapsed"));

// drag and drop
let dragDepth = 0;
addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; document.body.classList.add("dragging"); });
addEventListener("dragleave", (e) => { e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove("dragging");
    addFiles([...e.dataTransfer.files]);
});

// ---------- input
const keys = new Set();
const typing = () => /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName) &&
    !["checkbox", "button", "color", "range"].includes(document.activeElement.type);
addEventListener("keydown", (e) => {
    if (typing()) return;
    keys.add(e.code);
    if (e.code === "KeyF") fitView();
    if (e.code === "KeyH") document.body.classList.toggle("collapsed");
});
addEventListener("keyup", (e) => keys.delete(e.code));
addEventListener("blur", () => keys.clear());

let drag = null;
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const pan = e.button === 2 || e.button === 1 || e.shiftKey || e.ctrlKey || e.metaKey;
    drag = { x: e.clientX, y: e.clientY, pan, id: e.pointerId };
});
canvas.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.pan) panBy(dx, dy);
    else {
        state.yaw -= dx * 0.005;
        state.pitch = Math.max(-1.55, Math.min(1.55, state.pitch + dy * 0.005));
    }
});
const endDrag = () => { drag = null; };
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);
function panBy(dx, dy) {
    const { right, down } = cameraPose();
    const s = state.dist / focal[1];
    state.target = add(state.target, add(mul(right, -dx * s), mul(down, -dy * s)));
}
canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 30 : e.deltaMode === 2 ? innerHeight : 1;
    const f = Math.exp(e.deltaY * scale * 0.0012);
    if (e.altKey) {
        // dolly: move the orbit point forward/back instead of zooming in
        const { forward } = cameraPose();
        state.target = add(state.target, mul(forward, state.dist * (1 - f)));
    } else {
        state.dist = Math.max(0.01, state.dist * f);
    }
    resize();
}, { passive: false });
canvas.addEventListener("dblclick", () => fitView());

// ---------- frame loop
let last = performance.now(), avgFps = 60;
function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    avgFps = avgFps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;

    // keyboard: WASD/arrows move the orbit point, Q/E down/up, shift = faster
    const { forward, right, up } = cameraPose();
    const flatF = norm(sub(forward, mul(up, dot(forward, up))));
    const speed = state.dist * 0.8 * dt * (keys.has("ShiftLeft") || keys.has("ShiftRight") ? 3 : 1);
    let move = [0, 0, 0];
    if (keys.has("KeyW") || keys.has("ArrowUp")) move = add(move, flatF);
    if (keys.has("KeyS") || keys.has("ArrowDown")) move = sub(move, flatF);
    if (keys.has("KeyD") || keys.has("ArrowRight")) move = add(move, right);
    if (keys.has("KeyA") || keys.has("ArrowLeft")) move = sub(move, right);
    if (keys.has("KeyE")) move = add(move, up);
    if (keys.has("KeyQ")) move = sub(move, up);
    if (move.some((v) => v)) state.target = add(state.target, mul(norm(move), speed));
    if (keys.has("KeyJ")) state.yaw += dt * 1.2;
    if (keys.has("KeyL")) state.yaw -= dt * 1.2;
    if (keys.has("KeyI")) state.pitch = Math.min(1.55, state.pitch + dt);
    if (keys.has("KeyK")) state.pitch = Math.max(-1.55, state.pitch - dt);

    const view = viewMatrix();
    worker.postMessage({ view: multiply4(projectionMatrix, view) });

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (state.vertexCount > 0 && !pendingScene) {
        gl.uniformMatrix4fv(u_view, false, view);
        gl.uniform1f(u_splatScale, state.splatScale);
        gl.drawArraysInstanced(gl.TRIANGLE_FAN, 0, 4, state.vertexCount);
    }
    $("fps").textContent = Math.round(avgFps) + " fps";
    requestAnimationFrame(frame);
}

resize();
renderLayerList();
const urls = new URLSearchParams(location.search).getAll("url");
if (urls.length) addUrls(urls);
requestAnimationFrame(frame);
