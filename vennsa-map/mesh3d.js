/* Interactive 3D Geography Mesh viewer for Vennsa & Zaraya.
   Builds a subdivided WebGL2 3D terrain mesh displaced by the map's 16-bit smoothed elevation + volcano cones
   and draped with the live high-resolution real-world satellite render (including rivers, roads, and cities),
   complete with directional hill-shading, Rayleigh horizon sky, and atmospheric perspective haze. */
(function (global) {
  'use strict';

  const VS_SKY = `#version 300 es
precision highp float;
out vec2 vUV;
void main(){
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vUV = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.9999, 1.0);
}`;

  const FS_SKY = `#version 300 es
precision highp float;
in vec2 vUV;
uniform vec3 uSunDir;
uniform float uPitch;
out vec4 o;
void main(){
  float h = clamp(vUV.y * 1.15 - (0.35 - uPitch * 0.35), 0.0, 1.0);
  vec3 horizon = vec3(0.72, 0.83, 0.93);
  vec3 midSky  = vec3(0.28, 0.52, 0.78);
  vec3 zenith  = vec3(0.08, 0.19, 0.36);
  vec3 col = mix(horizon, midSky, smoothstep(0.0, 0.38, h));
  col = mix(col, zenith, smoothstep(0.32, 0.95, h));
  /* subtle sun glow on horizon */
  float glow = pow(max(0.0, 1.0 - abs(vUV.x - 0.5 + uSunDir.x * 0.35) * 1.4), 3.0) * (1.0 - smoothstep(0.0, 0.55, h));
  col += vec3(0.18, 0.14, 0.08) * glow;
  o = vec4(col, 1.0);
}`;

  const VS_MESH = `#version 300 es
precision highp float;
in vec2 aGrid;
uniform mat4 uMVP;
uniform vec4 uRect; /* x0, y0, w, h in map cells */
uniform vec2 uMap;
uniform vec2 uInset; /* HX, HY inset boundary (Harper Island) */
uniform float uExag;
uniform sampler2D uEnv;
uniform sampler2D uSdf;
uniform sampler2D uVol;
out vec2 vUV;
out vec2 vColorUV;
out vec2 vMapPos;
out float vElev;
out float vSea;
out float vDist;

float evAt(vec2 uv) {
  vec4 e = textureLod(uEnv, uv, 0.0);
  return (e.r * 255.0 + e.a * 0.99609 - 128.0) / 127.0;
}

void main() {
  vUV = aGrid;
  float span = max(uRect.z, uRect.w);
  vColorUV = vec2(aGrid.x * (uRect.z / span), 1.0 - aGrid.y * (uRect.w / span));
  vec2 mp = uRect.xy + aGrid * uRect.zw;
  vMapPos = mp;
  vec2 muv = clamp(mp / uMap, vec2(0.001), vec2(0.999));
  float sdf = textureLod(uSdf, muv, 0.0).r;
  float landMask = smoothstep(-0.35, 0.45, sdf);
  float ev = evAt(muv);
  vec2 vol = textureLod(uVol, muv, 0.0).rg;
  float hv = (2.0 + 10.0 * vol.y) * vol.x * sqrt(vol.x + 1e-4) * 0.055;
  float h = max(0.0, ev) * 0.92 + max(0.0, ev) * ev * 0.35 + hv;
  /* Scale vertical height proportionally to real geographic span & Harper Island inset scale (KMH/KMM ~ 0.35) */
  float spanScale = clamp(span / 520.0, 0.34, 1.10);
  float insetScale = (uInset.x > 0.5 && mp.x < uInset.x && mp.y >= uInset.y) ? 0.32 : 1.0;
  float z = mix(-0.005 * clamp(-sdf * 0.2, 0.0, 1.0), (0.002 + h * 0.058 * uExag * spanScale * insetScale), landMask);
  /* normalize XY around patch center to [-1, 1] world units */
  vec3 world = vec3((mp.x - (uRect.x + uRect.z * 0.5)) / span * 2.0, z, (mp.y - (uRect.y + uRect.w * 0.5)) / span * 2.0);
  vElev = h * landMask;
  vSea = 1.0 - landMask;
  vec4 clip = uMVP * vec4(world, 1.0);
  vDist = clip.w;
  gl_Position = clip;
}`;

  const FS_MESH = `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vColorUV;
in vec2 vMapPos;
in float vElev;
in float vSea;
in float vDist;
uniform sampler2D uColor;
uniform sampler2D uEnv;
uniform vec2 uMap;
uniform vec3 uSunDir;
uniform float uExag;
uniform float uHaze;
out vec4 o;

float evAt(vec2 uv) {
  vec4 e = texture(uEnv, uv);
  return (e.r * 255.0 + e.a * 0.99609 - 128.0) / 127.0;
}

void main() {
  vec3 col = texture(uColor, vColorUV).rgb;
  /* subtle 3D normal enhancement from elevation gradient so tilted ridges pop */
  vec2 eps = vec2(1.0) / (uMap * 0.5);
  vec2 muv = clamp(vMapPos / uMap, vec2(0.002), vec2(0.998));
  float gx = (evAt(muv + vec2(eps.x, 0.0)) - evAt(muv - vec2(eps.x, 0.0))) * 2.2 * uExag;
  float gy = (evAt(muv + vec2(0.0, eps.y)) - evAt(muv - vec2(0.0, eps.y))) * 2.2 * uExag;
  vec3 N = normalize(vec3(-gx, 1.0, -gy));
  float ndl = clamp(dot(N, normalize(vec3(uSunDir.x, max(0.25, uSunDir.z), uSunDir.y))), 0.0, 1.0);
  float reliefShade = mix(1.0, 0.78 + 0.34 * ndl, (1.0 - vSea) * 0.55);
  col *= reliefShade;

  /* subtle ocean sun glint */
  if (vSea > 0.5) {
    col = mix(col, col + vec3(0.05, 0.08, 0.11), smoothstep(1.2, 4.5, vDist) * 0.35);
  }

  /* atmospheric perspective haze + smooth sea-edge blend into deep horizon */
  float fog = (1.0 - exp(-max(0.0, vDist - 1.45) * 0.26 * uHaze));
  fog = clamp(fog * (1.0 - clamp(vElev * 0.35, 0.0, 0.45)), 0.0, 0.72);
  vec3 hazeCol = vec3(0.68, 0.80, 0.91);
  col = mix(col, hazeCol, fog);
  o = vec4(col, 1.0);
}`;

  function mat4Mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  }
  function perspective(fov, aspect, near, far) {
    const f = 1 / Math.tan(fov / 2), nf = 1 / (near - far);
    const o = new Float32Array(16);
    o[0] = f / aspect; o[5] = f; o[10] = (far + near) * nf; o[11] = -1; o[14] = 2 * far * near * nf;
    return o;
  }
  function lookAt(eye, target, up) {
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1
    ]);
  }

  function create(gl) {
    const mk = (vs, fs) => {
      const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const p = gl.createProgram(), a = sh(gl.VERTEX_SHADER, vs), b = sh(gl.FRAGMENT_SHADER, fs);
      gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; u[nm] = gl.getUniformLocation(p, nm); }
      return { p, u };
    };

    let pSky = null, pMesh = null, vaoGrid = null, vaoSky = null, ibo = null, vbo = null, indexCount = 0;
    let colorTex = null, colorFb = null, texSize = 1536;

    function init() {
      pSky = mk(VS_SKY, FS_SKY);
      pMesh = mk(VS_MESH, FS_MESH);
      vaoSky = gl.createVertexArray();

      /* 240x240 subdivided terrain grid (~115k triangles — buttery 60fps on WebGL2) */
      const N = 240, verts = new Float32Array((N + 1) * (N + 1) * 2);
      for (let y = 0, p = 0; y <= N; y++) for (let x = 0; x <= N; x++) {
        verts[p++] = x / N; verts[p++] = y / N;
      }
      const idx = new Uint32Array(N * N * 6);
      for (let y = 0, p = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const a = y * (N + 1) + x, b = a + 1, c = a + (N + 1), d = c + 1;
        idx[p++] = a; idx[p++] = c; idx[p++] = b;
        idx[p++] = b; idx[p++] = c; idx[p++] = d;
      }
      indexCount = idx.length;
      vaoGrid = gl.createVertexArray();
      gl.bindVertexArray(vaoGrid);
      vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(pMesh.p, 'aGrid');
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.bindVertexArray(null);

      colorTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, colorTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, texSize, texSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      colorFb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, colorFb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    const cam = { yaw: -0.45, pitch: 0.58, dist: 2.15, tx: 0, tz: 0, exag: 1.5, haze: 1.0 };
    let rect = [0, 0, 1096, 1020];

    function capture(paintFn, r) {
      if (!pMesh) init();
      rect = r.slice();
      /* Render the crisp real-world satellite + rivers + roads + buildings texture into colorFb */
      const span = Math.max(rect[2], rect[3]);
      const vk = texSize / span;
      paintFn(colorFb, texSize, texSize, -rect[0] * vk, -rect[1] * vk, vk);
      gl.bindTexture(gl.TEXTURE_2D, colorTex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }

    function draw(w, h, env) {
      if (!pMesh) init();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.BLEND);
      gl.clearColor(0.08, 0.16, 0.28, 1);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      /* 1. Sky dome */
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(pSky.p);
      gl.uniform3f(pSky.u.uSunDir, env.sun[0], env.sun[1], env.sun[2]);
      gl.uniform1f(pSky.u.uPitch, cam.pitch);
      gl.bindVertexArray(vaoSky);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      /* 2. Subdivided 3D displaced terrain mesh */
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
      const eye = [cam.tx + cam.dist * cp * sy, cam.dist * sp, cam.tz + cam.dist * cp * cy];
      const P = perspective(44 * Math.PI / 180, w / Math.max(1, h), 0.02, 24);
      const V = lookAt(eye, [cam.tx, 0.03, cam.tz], [0, 1, 0]);
      const MVP = mat4Mul(P, V);

      gl.useProgram(pMesh.p);
      gl.uniformMatrix4fv(pMesh.u.uMVP, false, MVP);
      gl.uniform4f(pMesh.u.uRect, rect[0], rect[1], rect[2], rect[3]);
      gl.uniform2f(pMesh.u.uMap, env.W, env.H);
      gl.uniform2f(pMesh.u.uInset, env.HX || 0, env.HY || 0);
      gl.uniform1f(pMesh.u.uExag, cam.exag);
      gl.uniform1f(pMesh.u.uHaze, cam.haze);
      gl.uniform3f(pMesh.u.uSunDir, env.sun[0], env.sun[1], env.sun[2]);

      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, colorTex); gl.uniform1i(pMesh.u.uColor, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, env.tEnv); gl.uniform1i(pMesh.u.uEnv, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, env.tSdf); gl.uniform1i(pMesh.u.uSdf, 2);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, env.tVol); gl.uniform1i(pMesh.u.uVol, 3);

      gl.bindVertexArray(vaoGrid);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);
      gl.disable(gl.DEPTH_TEST);
    }

    function reset(newGl) {
      gl = newGl; pSky = pMesh = vaoGrid = vaoSky = ibo = vbo = colorTex = colorFb = null;
    }

    return { cam, capture, draw, reset, rect: () => rect };
  }

  global.VMMesh3D = { create };
})(window);
