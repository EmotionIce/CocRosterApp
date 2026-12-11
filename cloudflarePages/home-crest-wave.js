// Refract a narrow band of the existing crest artwork.
const vertexSource = `
  attribute vec2 position;
  varying mediump vec2 uv;
  void main() {
    uv = vec2(position.x, -position.y) * .5 + .5;
    gl_Position = vec4(position, 0., 1.);
  }
`;

const fragmentSource = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
  #else
    precision mediump float;
  #endif
  uniform sampler2D artwork;
  uniform float progress;
  varying mediump vec2 uv;

  float envelope(float distance, float inner, float outer) {
    return 1. - smoothstep(inner, outer, abs(distance));
  }

  void main() {
    vec2 center = uv - .5;
    float edge = 1. - smoothstep(.497, .501, length(center));
    if (edge <= 0.) discard;

    // Depth masks follow the luminous rim and the face in the image. The rim
    // catches the leading edge early, and the face refracts ahead of the background.
    float radius = length(uv - vec2(.5, .483));
    float rim = envelope(radius - .438, .013, .052);
    float face = 1. - smoothstep(.64, 1.18, length((uv - vec2(.5, .49)) / vec2(.28, .30)));
    vec2 normal = vec2(.55, .835);
    vec2 tangent = vec2(.835, -.55);
    float across = dot(center, tangent);
    float travel = mix(-.61, .66, progress);
    float distance = dot(center, normal) + .28 * across * across - travel + .038 * rim + .013 * face;
    float wake = envelope(distance + .025, .025, .114);
    if (wake <= 0.) discard;

    float strength = .52 + .23 * face + .30 * rim;
    float lens = sin((distance + .01) * 52.) * wake * strength;
    float shear = sin(across * 22. + distance * 42.) * wake;
    vec2 bend = normal * lens * .024 + tangent * shear * .004;

    float lip = envelope(distance - .013, .0015, .012);
    float echo = envelope(distance + .049, .001, .014);
    float fringe = (.005 + .003 * rim) * max(lip, abs(lens));
    vec2 refracted = uv + bend;
    vec3 color = texture2D(artwork, refracted).rgb;
    if (fringe > .0003) {
      color.r = texture2D(artwork, refracted + normal * fringe).r;
      color.b = texture2D(artwork, refracted - normal * fringe).b;
    }
    float shimmer = .78 + .22 * sin(across * 29. + radius * 17.);
    float light = lip * (.31 + rim * .19) * shimmer;
    color = mix(color, vec3(.80, .94, 1.), light);
    color = mix(color, vec3(.68, .56, .96), echo * (.11 + rim * .08));
    gl_FragColor = vec4(color, edge * wake);
  }
`;

const crestStart = 70;
const crestEnd = 1290;
const ease = value => value * value * (3 - 2 * value);

function compileProgram(gl) {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    if (!shader) {
      gl.deleteProgram(program);
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  gl.deleteProgram(program);
  return null;
}

export function createCrestWave({ emblem, orbitSystem }) {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { antialias: false, depth: false, premultipliedAlpha: false });
  if (!gl) return null;
  const program = compileProgram(gl);
  const quad = gl.createBuffer();
  const texture = gl.createTexture();
  const release = () => {
    gl.deleteTexture(texture);
    gl.deleteBuffer(quad);
    gl.deleteProgram(program);
  };

  if (!program || !quad || !texture) {
    release();
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'position');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const progress = gl.getUniformLocation(program, 'progress');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, emblem);
  } catch {
    release();
    return null;
  }
  if (gl.getError() !== gl.NO_ERROR) {
    release();
    return null;
  }

  canvas.className = 'crest-wave-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  orbitSystem.appendChild(canvas);

  let hasSize = false;
  let startTime;

  function resize() {
    const width = emblem.offsetWidth;
    const height = emblem.offsetHeight;
    hasSize = width > 0 && height > 0;
    if (!hasSize) return;
    Object.assign(canvas.style, {
      left: `${emblem.offsetLeft}px`, top: `${emblem.offsetTop}px`, width: `${width}px`, height: `${height}px`,
    });
    const density = Math.min(window.devicePixelRatio || 1, 1.75, 768 / Math.max(width, height));
    const px = value => Math.round(value * density);
    if (canvas.width !== px(width)) canvas.width = px(width);
    if (canvas.height !== px(height)) canvas.height = px(height);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function draw(time) {
    if (!hasSize || gl.isContextLost()) return false;
    startTime ??= time;
    const elapsed = time - startTime;
    if (elapsed >= crestEnd) return false;
    if (elapsed < crestStart) return true;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(progress, ease((elapsed - crestStart) / (crestEnd - crestStart)));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }

  function dispose() {
    canvas.remove();
    release();
  }
  return { resize, draw, dispose };
}
