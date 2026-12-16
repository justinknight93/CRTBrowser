// CRT shader. Exposes window.CRT = { create(canvas), curve(u, v, amount) }.
//
// curve() is shared with the input-mapping code in renderer.js so clicks land
// exactly where the bent picture shows them.
(function () {
  const VERT = `
    attribute vec2 a_pos;
    varying vec2 v_uv;
    void main() {
      // uv (0,0) = top-left, to match DOM / page coordinates.
      v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }`;

  const FRAG = `
    precision mediump float;
    varying vec2 v_uv;
    uniform sampler2D u_tex;
    uniform vec2  u_res;        // canvas size in device pixels
    uniform vec2  u_vis;        // visible resolution (e.g. 640x480)
    uniform vec2  u_page;       // full page size: visible + hidden overscan border
    uniform float u_time;
    uniform float u_enabled;    // 0 = plain, 1 = CRT

    uniform float u_curvature;
    uniform float u_corner;
    uniform float u_brightness;
    uniform float u_scanlines;
    uniform float u_mask;       // mask strength
    uniform float u_maskMode;   // 0 = none, 1 = built-in RGB stripes, 2 = MiSTer mask texture
    uniform sampler2D u_maskTex;
    uniform vec2  u_maskDim;    // mask size in cells
    uniform float u_maskScale;  // screen pixels per mask cell
    uniform float u_glow;
    uniform float u_aberration;
    uniform float u_vignette;
    uniform float u_noise;
    uniform float u_flicker;
    uniform float u_jitter;
    uniform float u_rollbar;
    uniform vec3  u_bg;         // surround color: outside the glass + corners

    // Page bitmaps from Electron are BGRA, so swizzle on read.
    vec3 tex(vec2 uv) { return texture2D(u_tex, uv).bgr; }

    vec2 curve(vec2 uv) {
      uv = uv * 2.0 - 1.0;
      vec2 off = abs(uv.yx) * u_curvature;
      uv = uv + uv * off * off;
      return uv * 0.5 + 0.5;
    }

    // Position on the glass (0..1 over the visible area) -> texture coordinate.
    // The page is rendered with a hidden border (overscan) that never reaches the glass.
    vec2 toTex(vec2 glass) {
      return (glass * u_vis + (u_page - u_vis) * 0.5) / u_page;
    }

    float rand(vec2 co) { return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453); }

    void main() {
      if (u_enabled < 0.5) {
        gl_FragColor = vec4(tex(toTex(v_uv)), 1.0);
        return;
      }

      vec2 uv = curve(v_uv);

      // Outside the bent glass: the surround color (theme background / black).
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        gl_FragColor = vec4(u_bg, 1.0);
        return;
      }

      // Rounded corners of the tube.
      float corner = 1.0;
      if (u_corner > 0.001) {
        vec2 d = abs(uv - 0.5) * 2.0;
        vec2 q = max(d - (1.0 - u_corner), 0.0) / u_corner;
        corner = 1.0 - smoothstep(0.92, 1.0, length(q));
      }

      // From here on, 'glass' is the position on the tube and 'uv' is where we
      // sample the page texture.
      vec2 glass = uv;
      uv = toTex(glass);

      // Horizontal sync jitter, per visible line.
      uv.x += (rand(vec2(u_time, floor(glass.y * u_vis.y))) - 0.5) * 0.002 * u_jitter;

      // Chromatic aberration: stronger near the edges.
      vec2 fromCenter = glass - 0.5;
      float ca = u_aberration * (0.0015 + 0.008 * dot(fromCenter, fromCenter));
      vec3 col;
      col.r = tex(uv + vec2(ca, 0.0)).r;
      col.g = tex(uv).g;
      col.b = tex(uv - vec2(ca, 0.0)).b;

      // Phosphor glow / bloom (sampled in source pixels).
      if (u_glow > 0.001) {
        vec2 px = 1.5 / u_page;
        vec3 glow = tex(uv + vec2( px.x, 0.0)) + tex(uv + vec2(-px.x, 0.0))
                  + tex(uv + vec2(0.0,  px.y)) + tex(uv + vec2(0.0, -px.y))
                  + tex(uv + px * 2.0) + tex(uv - px * 2.0);
        glow /= 6.0;
        col = mix(col, max(col, glow), 0.7 * u_glow) + glow * glow * 0.3 * u_glow;
      }

      // Scanlines: one per visible line, fixed to the glass, capped so they never
      // alias on small windows.
      float lines = min(u_vis.y, u_res.y * 0.5);
      float s = sin(glass.y * lines * 3.14159);
      col *= 1.0 - u_scanlines * 0.8 * (1.0 - s * s);

      // Shadow mask, in real screen pixels (top-left origin like MiSTer).
      if (u_maskMode > 1.5) {
        vec2 p = floor(vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y) / u_maskScale);
        vec2 cell = mod(p, u_maskDim);
        vec3 mk = texture2D(u_maskTex, (cell + 0.5) / u_maskDim).rgb * 2.0;
        col *= mix(vec3(1.0), mk, u_mask);
      } else if (u_maskMode > 0.5) {
        float m = mod(floor(gl_FragCoord.x / u_maskScale), 3.0);
        vec3 mask = vec3(1.0 - 0.3 * u_mask);
        if (m < 1.0)      mask.r = 1.0 + 0.15 * u_mask;
        else if (m < 2.0) mask.g = 1.0 + 0.15 * u_mask;
        else              mask.b = 1.0 + 0.15 * u_mask;
        col *= mask;
      }

      // Vignette.
      float vig = max(glass.x * glass.y * (1.0 - glass.x) * (1.0 - glass.y) * 16.0, 1e-5);
      col *= pow(vig, 0.3 * u_vignette);

      // Rolling refresh bar, flicker, grain.
      float bar = smoothstep(0.0, 0.08, abs(fract(v_uv.y - u_time * 0.12) - 0.5));
      col *= 1.0 - 0.1 * u_rollbar * (1.0 - bar);
      col *= 1.0 + 0.04 * u_flicker * sin(u_time * 120.0);
      col += (rand(v_uv * u_res + fract(u_time)) - 0.5) * 0.12 * u_noise;

      // Corner rounding fades into the surround color instead of black.
      col = mix(u_bg, col * u_brightness, corner);
      gl_FragColor = vec4(col, 1.0);
    }`;

  const UNIFORMS = ['curvature', 'corner', 'brightness', 'scanlines', 'mask', 'glow',
                    'aberration', 'vignette', 'noise', 'flicker', 'jitter', 'rollbar'];

  // Page size for a visible resolution plus an overscan border (fraction of the
  // visible size, split between both sides).
  function pageSizeFor(vis, overscan) {
    return [vis[0] + 2 * Math.round((vis[0] * overscan) / 2),
            vis[1] + 2 * Math.round((vis[1] * overscan) / 2)];
  }

  // Screen position (0..1) -> page position in CSS px: the same curvature and
  // cropping the shader applies, so clicks land where the picture shows them.
  function screenToPage(u, v, curvature, vis, page) {
    if (curvature !== null) [u, v] = curve(u, v, curvature);
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    return [u * vis[0] + (page[0] - vis[0]) / 2, v * vis[1] + (page[1] - vis[1]) / 2];
  }

  // Same math as the GLSL curve().
  function curve(u, v, amount) {
    let x = u * 2 - 1;
    let y = v * 2 - 1;
    const ox = Math.abs(y) * amount;
    const oy = Math.abs(x) * amount;
    x = x + x * ox * ox;
    y = y + y * oy * oy;
    return [x * 0.5 + 0.5, y * 0.5 + 0.5];
  }

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  function create(canvas) {
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false });
    if (!gl) throw new Error('WebGL not available');

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));

    const loc = (name) => gl.getUniformLocation(prog, name);
    const u = { res: loc('u_res'), vis: loc('u_vis'), page: loc('u_page'), time: loc('u_time'), enabled: loc('u_enabled') };
    for (const name of UNIFORMS) u[name] = loc('u_' + name);
    gl.uniform1i(loc('u_tex'), 0);
    gl.uniform1i(loc('u_maskTex'), 1);
    u.maskMode = loc('u_maskMode');
    u.maskDim = loc('u_maskDim');
    u.maskScale = loc('u_maskScale');
    u.bg = loc('u_bg');

    // Mask texture on unit 1: one texel per mask cell, nearest filtering.
    const maskTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, maskTex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
                          [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) {
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
    gl.activeTexture(gl.TEXTURE0);
    let maskDim = null; // [w, h] when a texture mask is loaded

    let texW = 1, texH = 1, filter = null;

    return {
      // m = { w, h, data } from Masks.texels(), or null to clear.
      setMask(m) {
        if (!m) { maskDim = null; return; }
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, maskTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, m.w, m.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, m.data);
        gl.activeTexture(gl.TEXTURE0);
        maskDim = [m.w, m.h];
      },
      upload(width, height, bytes) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        if (width === texW && height === texH) {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        } else {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
          texW = width; texH = height;
        }
      },
      // s = settings values; vis = visible [w, h]; page = rendered page [w, h];
      // bg = [r,g,b] 0..1 for the area outside the glass (theme background / black)
      draw(timeSec, s, vis, page, bg) {
        const f = s.sharp ? gl.NEAREST : gl.LINEAR;
        if (f !== filter) {
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
          filter = f;
        }
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform2f(u.res, canvas.width, canvas.height);
        gl.uniform2f(u.vis, vis[0], vis[1]);
        gl.uniform2f(u.page, page[0], page[1]);
        gl.uniform1f(u.time, timeSec);
        gl.uniform1f(u.enabled, s.enabled ? 1 : 0);
        for (const name of UNIFORMS) gl.uniform1f(u[name], s[name]);
        const mode = s.maskType === 'off' ? 0 : s.maskType === 'builtin' ? 1 : maskDim ? 2 : 0;
        gl.uniform1f(u.maskMode, mode);
        gl.uniform2f(u.maskDim, maskDim ? maskDim[0] : 1, maskDim ? maskDim[1] : 1);
        gl.uniform1f(u.maskScale, s.maskSize || 1);
        if (bg) gl.uniform3f(u.bg, bg[0], bg[1], bg[2]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      },
    };
  }

  // No WebGL (broken driver, GPU blocklisted): show the page without effects
  // rather than nothing at all.
  function createFallback(canvas) {
    const ctx = canvas.getContext('2d');
    const buffer = document.createElement('canvas');
    const bctx = buffer.getContext('2d');
    let image = null;
    console.warn('WebGL unavailable: CRT effect disabled, using plain 2D output.');
    return {
      fallback: true,
      setMask() {},
      upload(width, height, bytes) {
        if (!image || image.width !== width || image.height !== height) {
          image = bctx.createImageData(width, height);
          buffer.width = width; buffer.height = height;
        }
        const out = image.data;
        for (let i = 0; i < bytes.length; i += 4) { // BGRA -> RGBA
          out[i] = bytes[i + 2]; out[i + 1] = bytes[i + 1]; out[i + 2] = bytes[i]; out[i + 3] = 255;
        }
        bctx.putImageData(image, 0, 0);
      },
      draw(_t, s, vis, page) {
        ctx.imageSmoothingEnabled = !s.sharp;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (!image) return;
        const k = buffer.width / page[0]; // bitmap px per CSS px (2 on Retina)
        const sx = ((page[0] - vis[0]) / 2) * k, sy = ((page[1] - vis[1]) / 2) * k;
        ctx.drawImage(buffer, sx, sy, vis[0] * k, vis[1] * k, 0, 0, canvas.width, canvas.height);
      },
    };
  }

  function createAny(canvas) {
    try { return create(canvas); } catch (err) { console.error(err); return createFallback(canvas); }
  }

  window.CRT = { create: createAny, curve, screenToPage, pageSizeFor };
})();
