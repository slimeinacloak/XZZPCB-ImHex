/* Draws shape instances with WebGL 2. Every shape is one quad whose fragment
 * shader works out the distance to the exact outline, so edges stay sharp at
 * any zoom and a board of several hundred thousand shapes still pans smoothly. */

"use strict";

const GlRenderer = (() => {
  const VERTEX = `#version 300 es
  precision highp float;
  precision highp usampler2D;
  layout(location=0) in vec2 a_center;
  layout(location=1) in vec2 a_half;
  layout(location=2) in vec2 a_dir;
  layout(location=3) in vec3 a_round; // corner radius, hole half size
  layout(location=4) in uvec2 a_ids;  // net, part << 3 | measured << 2 | shape
  layout(location=5) in vec4 a_colorA;
  layout(location=6) in vec4 a_colorB;
  uniform mat3 u_view;       // scene to clip space
  uniform float u_scale;     // device pixels per mil
  uniform float u_minHalf;   // least half width of a line in pixels
  uniform float u_minAlpha;
  uniform float u_width;     // line width factor
  uniform int u_pass;        // 0 everything, 1 only what is marked
  uniform bool u_marks;      // something is marked
  uniform bool u_measured;
  uniform vec4 u_mark;       // alpha 0 keeps the layer color
  uniform vec4 u_measuredColor;
  uniform usampler2D u_state; // one texel per net, then one per part
  uniform int u_partOffset;
  uniform float u_fade;      // 0 keeps bodies solid, 1 lets them give way
  uniform float u_clear;     // pads below bodies of this half size in pixels can be read
  out vec2 v_pos;
  flat out vec2 v_half;
  flat out vec3 v_round;
  flat out vec4 v_colorA;
  flat out vec4 v_colorB;
  flat out float v_alpha;
  flat out uint v_shape;
  bool marked(int i) {
    return texelFetch(u_state, ivec2(i & 2047, i >> 11), 0).r != 0u;
  }
  void main() {
    uint shape = a_ids.y & 3u;
    int part = int(a_ids.y >> 3);
    bool mark = u_marks && (marked(int(a_ids.x)) || (part != 0 && marked(u_partOffset + part)));
    if (u_pass == 1 && !mark) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec2 h = a_half;
    vec3 round_ = a_round;
    float thin = min(h.x, h.y);
    // Lines are the boxes whose corner radius fills their width.
    if (shape == 0u && round_.y == 0.0 && u_width != 1.0) {
      float cut = thin * (1.0 - u_width);
      h -= cut;
      round_.x -= cut;
      thin -= cut;
    }
    float least = u_minHalf / u_scale;
    v_alpha = clamp(thin / least, u_minAlpha, 1.0);
    if (thin < least) {
      h += least - thin;
      round_.x += least - thin;
    }
    if (u_pass == 1) {
      float more = 1.0 / u_scale;
      h += more;
      round_.x += more;
      v_alpha = 1.0;
    }
    // A body gives way once the pads below it are large enough to read,
    // and its round pin 1 mark goes with it.
    if (shape == 3u && a_round.z > 0.0) v_alpha *= mix(1.0, a_round.x < thin * 0.9 ? 0.16 : 0.0, u_fade * smoothstep(u_clear * 0.6, u_clear, a_round.z * u_scale));
    float shadow = shape == 3u ? min(thin * 0.3, 6.0) : 0.0;
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
    v_pos = corner * (h + shadow + 1.0 / u_scale);
    vec2 world = a_center + vec2(v_pos.x * a_dir.x - v_pos.y * a_dir.y, v_pos.x * a_dir.y + v_pos.y * a_dir.x);
    gl_Position = vec4((u_view * vec3(world, 1.0)).xy, 0.0, 1.0);
    v_half = h;
    v_round = round_;
    v_shape = shape;
    v_colorA = a_colorA;
    v_colorB = a_colorB;
    if (u_measured && (a_ids.y & 4u) != 0u) {
      v_colorA = u_measuredColor;
      v_colorB = u_measuredColor;
    }
    if (u_pass == 1 && u_mark.a > 0.0) {
      v_colorA = u_mark;
      v_colorB = u_mark;
    }
  }`;

  const FRAGMENT = `#version 300 es
  precision highp float;
  in vec2 v_pos;
  flat in vec2 v_half;
  flat in vec3 v_round;
  flat in vec4 v_colorA;
  flat in vec4 v_colorB;
  flat in float v_alpha;
  flat in uint v_shape;
  uniform float u_scale;
  uniform vec4 u_hole;
  out vec4 color;
  float box(vec2 p, vec2 h, float r) {
    vec2 q = abs(p) - h + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }
  // A body seen from above, lit from the upper left, with its shadow on the board.
  vec4 component(float d) {
    float thin = min(v_half.x, v_half.y);
    vec2 slope = vec2(dFdx(d), dFdy(d)) * u_scale;
    float light = dot(slope, vec2(-0.55, 0.83));
    float cover = clamp(0.5 - d * u_scale, 0.0, 1.0);
    vec3 c = v_colorA.rgb;
    float bevel = min(thin * 0.2, 5.0);
    if (v_round.y > 0.0) {
      float end = abs(v_pos.x) - (v_half.x - v_round.y);
      float metal = clamp(end * u_scale + 0.5, 0.0, 1.0);
      c = mix(c * (1.0 - 0.3 * smoothstep(-thin * 0.12, 0.0, end)), v_colorB.rgb, metal);
      bevel = thin * 0.35;
    }
    float rim = smoothstep(-bevel, 0.0, d);
    c *= 1.0 + rim * light * 0.3;
    float shadow = min(thin * 0.3, 6.0);
    float dark = 0.5 * (1.0 - smoothstep(0.0, shadow, d)) * (1.0 - cover);
    return vec4(c * cover, cover + dark) * v_alpha;
  }
  void main() {
    float d = box(v_pos, v_half, v_round.x);
    if (v_shape == 1u) {
      // Corners cut at 45 degrees, a quarter of the shorter side in
      vec2 a = abs(v_pos);
      float cut = min(v_half.x, v_half.y) * 0.5;
      d = max(d, (a.x + a.y - v_half.x - v_half.y + cut) * 0.70710678);
    }
    if (v_shape == 3u) {
      color = component(d);
      return;
    }
    float cover = clamp(0.5 - d * u_scale, 0.0, 1.0);
    if (cover <= 0.0) discard;
    vec4 c = v_colorA;
    if (v_shape == 2u) c = mix(v_colorA, v_colorB, clamp(v_pos.x * u_scale + 0.5, 0.0, 1.0));
    if (v_round.y > 0.0) {
      float dh = box(v_pos, v_round.yz, min(v_round.y, v_round.z));
      c = mix(c, u_hole, clamp(0.5 - dh * u_scale, 0.0, 1.0));
    }
    float alpha = cover * v_alpha;
    color = vec4(c.rgb * alpha, alpha);
  }`;

  const FILL_VERTEX = `#version 300 es
  layout(location=0) in vec2 a_pos;
  uniform mat3 u_view;
  void main() { gl_Position = vec4((u_view * vec3(a_pos, 1.0)).xy, 0.0, 1.0); }`;
  const FULL_VERTEX = `#version 300 es
  void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`;
  const FLAT_FRAGMENT = `#version 300 es
  precision mediump float;
  uniform vec4 u_color;
  out vec4 color;
  void main() { color = u_color; }`;
  const COPY_FRAGMENT = `#version 300 es
  precision mediump float;
  uniform sampler2D u_layer;
  uniform float u_opacity;
  out vec4 color;
  void main() { color = texelFetch(u_layer, ivec2(gl_FragCoord.xy), 0) * u_opacity; }`;

  function program(gl, vertex, fragment) {
    const p = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < count; i++) {
      const { name } = gl.getActiveUniform(p, i);
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  const rgba = (hex, a = 1) => {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a];
  };

  class Renderer {
    constructor(canvas) {
      const gl = canvas.getContext("webgl2", { alpha: false, stencil: true, antialias: false, preserveDrawingBuffer: false });
      if (!gl) throw new Error("WebGL 2 is not available");
      this.canvas = canvas;
      this.gl = gl;
      this.scene = null;
      this.setup();
      canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
      canvas.addEventListener("webglcontextrestored", () => {
        this.setup();
        if (this.scene) this.setScene(this.scene);
        this.onrestore?.();
      });
    }

    setup() {
      const { gl } = this;
      this.shapes = program(gl, VERTEX, FRAGMENT);
      this.fill = program(gl, FILL_VERTEX, FLAT_FRAGMENT);
      this.flat = program(gl, FULL_VERTEX, FLAT_FRAGMENT);
      this.copy = program(gl, FULL_VERTEX, COPY_FRAGMENT);
      this.empty = gl.createVertexArray();
      this.buffer = gl.createBuffer();
      this.bodyBuffer = gl.createBuffer();
      this.bodyArray = gl.createVertexArray();
      gl.bindVertexArray(this.bodyArray);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bodyBuffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      this.state = gl.createTexture();
      this.layer = gl.createTexture();
      this.target = gl.createFramebuffer();
      this.layerSize = "";
      this.arrays = new Map();
      for (const t of [this.state, this.layer]) {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }
    }

    setScene(scene) {
      const { gl } = this;
      this.scene = scene;
      for (const a of this.arrays.values()) gl.deleteVertexArray(a);
      this.arrays.clear();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, scene.instances, gl.STATIC_DRAW);
      const stride = BoardScene.STRIDE * 4;
      for (const group of scene.groups.values()) {
        const array = gl.createVertexArray();
        gl.bindVertexArray(array);
        const base = group.first * stride;
        const attribute = (slot, size, offset, type = gl.FLOAT) => {
          gl.enableVertexAttribArray(slot);
          if (type === gl.UNSIGNED_INT) gl.vertexAttribIPointer(slot, size, type, stride, base + offset * 4);
          else gl.vertexAttribPointer(slot, size, type, type === gl.UNSIGNED_BYTE, stride, base + offset * 4);
          gl.vertexAttribDivisor(slot, 1);
        };
        attribute(0, 2, 0);
        attribute(1, 2, 2);
        attribute(2, 2, 4);
        attribute(3, 3, 6);
        attribute(4, 2, 9, gl.UNSIGNED_INT);
        attribute(5, 4, 11, gl.UNSIGNED_BYTE);
        attribute(6, 4, 12, gl.UNSIGNED_BYTE);
        this.arrays.set(group.key, array);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bodyBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, scene.body, gl.STATIC_DRAW);
      let highest = 0;
      for (const n of scene.nets.keys()) highest = Math.max(highest, n);
      this.partOffset = highest + 1;
      const rows = Math.ceil((this.partOffset + scene.board.parts.length + 1) / 2048);
      this.marks = new Uint8Array(rows * 2048);
      this.rows = rows;
      gl.bindTexture(gl.TEXTURE_2D, this.state);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, 2048, rows, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, this.marks);
      this.hasMarks = false;
    }

    // Marks nets by index and parts by object.
    setMarks(nets, parts) {
      const { gl } = this;
      this.marks.fill(0);
      for (const n of nets) this.marks[n] = 1;
      for (const p of parts) this.marks[this.partOffset + p.id] = 1;
      this.hasMarks = nets.length + parts.length > 0;
      gl.bindTexture(gl.TEXTURE_2D, this.state);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2048, this.rows, gl.RED_INTEGER, gl.UNSIGNED_BYTE, this.marks);
    }

    /* `frame` holds: view (column-major mat3), scale (device pixels per mil),
     * background, body (color or null), measured, clear (half size in device pixels at
     * which pads show through the component above them), fade (how far they do), passes: a list of
     * { group, opacity, sheet, minHalf, minAlpha, width, marked, mark }. Passes in
     * a row with the same sheet become see-through as one. */
    draw(frame) {
      const { gl, canvas, scene } = this;
      if (!scene || gl.isContextLost()) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(...rgba(frame.background));
      gl.clearStencil(0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (frame.body && scene.body.length) this.drawBody(frame);

      const { p, u } = this.shapes;
      gl.useProgram(p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.state);
      gl.uniform1i(u.u_state, 0);
      gl.uniform1i(u.u_partOffset, this.partOffset);
      gl.uniformMatrix3fv(u.u_view, false, frame.view);
      gl.uniform1f(u.u_scale, frame.scale);
      gl.uniform1i(u.u_marks, this.hasMarks ? 1 : 0);
      gl.uniform1i(u.u_measured, frame.measured ? 1 : 0);
      gl.uniform4fv(u.u_measuredColor, rgba("#39ff88"));
      gl.uniform1f(u.u_clear, frame.clear);
      gl.uniform1f(u.u_fade, frame.fade);
      gl.uniform4fv(u.u_hole, rgba(frame.background));
      const { passes } = frame;
      passes.forEach((pass, i) => {
        const group = scene.groups.get(pass.group);
        const layered = pass.opacity < 1;
        if (layered && passes[i - 1]?.sheet !== pass.sheet) this.beginLayer();
        gl.useProgram(p);
        gl.uniform1i(u.u_pass, pass.marked ? 1 : 0);
        gl.uniform1f(u.u_minHalf, pass.minHalf);
        gl.uniform1f(u.u_minAlpha, pass.minAlpha);
        gl.uniform1f(u.u_width, pass.width);
        gl.uniform4fv(u.u_mark, pass.mark ? rgba(pass.mark) : [0, 0, 0, 0]);
        gl.bindVertexArray(this.arrays.get(group.key));
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, group.count);
        if (layered && passes[i + 1]?.sheet !== pass.sheet) this.endLayer(pass.opacity);
      });
      gl.bindVertexArray(null);
    }

    drawBody(frame) {
      const { gl, scene } = this;
      gl.enable(gl.STENCIL_TEST);
      gl.colorMask(false, false, false, false);
      gl.stencilFunc(gl.ALWAYS, 0, 1);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
      gl.stencilMask(1);
      gl.useProgram(this.fill.p);
      gl.uniformMatrix3fv(this.fill.u.u_view, false, frame.view);
      gl.uniform4f(this.fill.u.u_color, 0, 0, 0, 0);
      gl.bindVertexArray(this.bodyArray);
      gl.drawArrays(gl.TRIANGLES, 0, scene.body.length / 2);
      gl.colorMask(true, true, true, true);
      gl.stencilFunc(gl.EQUAL, 1, 1);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      gl.useProgram(this.flat.p);
      gl.uniform4fv(this.flat.u.u_color, rgba(frame.body));
      gl.bindVertexArray(this.empty);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.STENCIL_TEST);
    }

    // A see-through layer is drawn on its own first, so that overlapping traces
    // of one layer do not add up.
    beginLayer() {
      const { gl, canvas } = this;
      const size = `${canvas.width}x${canvas.height}`;
      gl.activeTexture(gl.TEXTURE1);
      if (size !== this.layerSize) {
        gl.bindTexture(gl.TEXTURE_2D, this.layer);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.layer, 0);
        this.layerSize = size;
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    endLayer(opacity) {
      const { gl } = this;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(this.copy.p);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.layer);
      gl.uniform1i(this.copy.u.u_layer, 1);
      gl.uniform1f(this.copy.u.u_opacity, opacity);
      gl.bindVertexArray(this.empty);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.activeTexture(gl.TEXTURE0);
    }
  }

  return Renderer;
})();
