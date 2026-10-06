// WebGL renderer: camera frame -> crop/rotate -> beauty + color filters -> canvas.
// The canvas is what gets saved, so photos and videos always carry the filter.

const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexSize;
uniform vec2 uCropOff;
uniform vec2 uCropScale;
uniform int uRot;
uniform float uFlip;
uniform float uTime;
uniform float uSmooth, uGlow, uBright, uContrast, uSat, uWarmth, uTint, uFade;
uniform float uSharpen, uVignette, uGrain, uMono, uSplit;
uniform vec3 uHi, uSh;

vec2 toSrc(vec2 q) {
  // q: output coords with (0,0) top-left
  if (uFlip > 0.5) q.x = 1.0 - q.x;
  vec2 r = uCropOff + q * uCropScale;
  if (uRot == 1) return vec2(r.y, 1.0 - r.x);
  if (uRot == 2) return 1.0 - r;
  if (uRot == 3) return vec2(1.0 - r.y, r.x);
  return r;
}

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime * 7.13) * 43758.5453);
}

void main() {
  vec2 q = vec2(vUv.x, 1.0 - vUv.y);
  vec2 uv = toSrc(q);
  vec3 c = texture2D(uTex, uv).rgb;

  // Pixel step scaled so the effect looks the same at 720p and 4K.
  vec2 px = vec2(1.0) / uTexSize * (uTexSize.y / 720.0);

  // Edge-preserving blur (bilateral) for skin smoothing, glow and sharpen.
  float sig = 0.006 + 0.03 * uSmooth;
  vec3 sum = c;
  float wsum = 1.0;
  vec3 gsum = c;
  for (int ring = 1; ring <= 3; ring++) {
    float rad = float(ring) * 2.6;
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 0.5235988 + float(ring) * 0.35;
      vec2 o = vec2(cos(a), sin(a)) * rad * px;
      vec3 s = texture2D(uTex, uv + o).rgb;
      float d = distance(s, c);
      float w = exp(-float(ring * ring) / 6.0) * exp(-d * d / sig);
      sum += s * w;
      wsum += w;
      gsum += s;
    }
  }
  vec3 bil = sum / wsum;
  vec3 blur = gsum / 37.0;

  // Rough skin mask (YCbCr range) so hair, eyes and background stay crisp.
  float y = luma(c);
  float cb = (c.b - y) * 0.564 + 0.5;
  float cr = (c.r - y) * 0.713 + 0.5;
  float skin = smoothstep(0.50, 0.54, cr) * (1.0 - smoothstep(0.66, 0.70, cr))
             * smoothstep(0.36, 0.40, cb) * (1.0 - smoothstep(0.52, 0.56, cb));
  float sAmt = uSmooth * (0.35 + 0.65 * skin);
  c = mix(c, bil, sAmt);
  // Keep a touch of texture so skin doesn't look plastic.
  c += (texture2D(uTex, uv).rgb - bil) * sAmt * 0.15;

  // Sharpen (unsharp mask) away from skin.
  c += (c - blur) * uSharpen * 1.2 * (1.0 - skin * 0.6);

  // Soft glow: screen-blend the blurred image.
  vec3 scr = 1.0 - (1.0 - c) * (1.0 - blur);
  c = mix(c, scr, uGlow * 0.6);

  // Brightness (gentle, highlight-protecting).
  if (uBright >= 0.0) c = 1.0 - pow(1.0 - clamp(c, 0.0, 1.0), vec3(1.0 + uBright * 1.2));
  else c = pow(clamp(c, 0.0, 1.0), vec3(1.0 - uBright * 1.2));

  // Contrast around mid grey.
  c = (c - 0.5) * (1.0 + uContrast) + 0.5;

  // Saturation.
  float l = luma(c);
  c = mix(vec3(l), c, 1.0 + uSat);

  // Warmth and tint.
  c.r += uWarmth * 0.08;
  c.b -= uWarmth * 0.08;
  c.g -= uTint * 0.05;
  c.r += uTint * 0.02;

  // Split toning.
  l = luma(clamp(c, 0.0, 1.0));
  vec3 toned = mix(uSh, uHi, smoothstep(0.0, 1.0, l));
  c += (toned - vec3(luma(toned))) * 0.35 * uSplit;

  // Fade / matte: lift blacks, lower whites.
  c = c * (1.0 - uFade * 0.22) + uFade * 0.1;

  // Black & white.
  c = mix(c, vec3(luma(c)), uMono);

  // Vignette.
  vec2 d = q - 0.5;
  float v = 1.0 - dot(d, d) * 1.6 * uVignette;
  c *= clamp(v, 0.0, 1.0);

  // Grain.
  c += (hash(gl_FragCoord.xy) - 0.5) * uGrain * 0.12;

  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

class BoothRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: false });
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl;
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    this.prog = prog;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.u = {};
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(prog, i);
      this.u[info.name] = gl.getUniformLocation(prog, info.name);
    }
  }

  // Works out output size and crop for the chosen rotation and aspect ratio.
  layout(srcW, srcH, rot, aspect) {
    const rw = rot % 2 ? srcH : srcW;
    const rh = rot % 2 ? srcW : srcH;
    let cw = rw, ch = rh;
    if (aspect && aspect !== 'native') {
      const [a, b] = aspect.split(':').map(Number);
      const target = a / b;
      if (rw / rh > target) cw = Math.round(rh * target); else ch = Math.round(rw / target);
    }
    cw -= cw % 2; ch -= ch % 2; // even sizes keep video encoders happy
    return {
      w: cw, h: ch,
      off: [(rw - cw) / 2 / rw, (rh - ch) / 2 / rh],
      scale: [cw / rw, ch / rh],
    };
  }

  render(video, p) {
    const gl = this.gl;
    const sw = video.videoWidth, sh = video.videoHeight;
    if (!sw || !sh) return false;
    const L = this.layout(sw, sh, p.rot, p.aspect);
    if (p.maxW && L.w > p.maxW) { L.h = Math.round(L.h * p.maxW / L.w); L.w = p.maxW; }
    if (this.canvas.width !== L.w || this.canvas.height !== L.h) {
      this.canvas.width = L.w;
      this.canvas.height = L.h;
    }
    gl.viewport(0, 0, L.w, L.h);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (!p.reuseFrame) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
    const u = this.u, f = p.filter;
    gl.uniform1i(u.uTex, 0);
    gl.uniform2f(u.uTexSize, sw, sh);
    gl.uniform2f(u.uCropOff, L.off[0], L.off[1]);
    gl.uniform2f(u.uCropScale, L.scale[0], L.scale[1]);
    gl.uniform1i(u.uRot, p.rot);
    gl.uniform1f(u.uFlip, p.flip ? 1 : 0);
    gl.uniform1f(u.uTime, (performance.now() / 1000) % 100);
    gl.uniform1f(u.uSmooth, f.smooth);
    gl.uniform1f(u.uGlow, f.glow);
    gl.uniform1f(u.uBright, f.bright);
    gl.uniform1f(u.uContrast, f.contrast);
    gl.uniform1f(u.uSat, f.sat);
    gl.uniform1f(u.uWarmth, f.warmth);
    gl.uniform1f(u.uTint, f.tint);
    gl.uniform1f(u.uFade, f.fade);
    gl.uniform1f(u.uSharpen, f.sharpen);
    gl.uniform1f(u.uVignette, f.vignette);
    gl.uniform1f(u.uGrain, f.grain);
    gl.uniform1f(u.uMono, f.mono);
    gl.uniform1f(u.uSplit, f.split);
    gl.uniform3fv(u.uHi, f.hi);
    gl.uniform3fv(u.uSh, f.sh);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }
}
