// The crest and its reflection use the same decoded image and drawing buffer.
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
  uniform vec4 crop;
  uniform vec4 reflectionToCrest;
  uniform float progress;
  uniform float reflectionOpacity;
  varying mediump vec2 uv;

  float envelope(float distance, float inner, float outer) {
    return 1. - smoothstep(inner, outer, abs(distance));
  }

  void main() {
    bool reflected = reflectionOpacity > 0.;
    vec2 source = crop.xy + uv * crop.zw;
    vec2 center = uv - .5;
    float edge = 1. - smoothstep(.497, .501, length(center));
    if (reflected) {
      // The static crest still sits in front of the top of the reflection.
      float crestRadius = length(reflectionToCrest.xy + uv * reflectionToCrest.zw);
      edge = smoothstep(.497, .501, crestRadius);
    }
    if (edge <= 0.) discard;

    // Depth masks follow the luminous rim and the face in the image. The rim
    // catches the leading edge early, and the face refracts ahead of the background.
    float radius = length(source - vec2(.5, .483));
    float rim = envelope(radius - .438, .013, .052);
    float face = 1. - smoothstep(.64, 1.18, length((source - vec2(.5, .49)) / vec2(.28, .30)));
    vec2 normal = vec2(.55, .835);
    vec2 tangent = vec2(.835, -.55);
    vec2 point = reflected ? center * vec2(.92, .54) : center;
    float across = dot(point, tangent);
    float travel = mix(-.61, .66, progress);
    float distance = dot(point, normal) + .28 * across * across - travel + .038 * rim + .013 * face;
    float wake = envelope(distance + .025, .025, .114);
    if (!reflected && wake <= 0.) discard;

    float strength = .52 + .23 * face + .30 * rim;
    float lens = sin((distance + .01) * 52.) * wake * strength;
    float shear = sin(across * 22. + distance * 42.) * wake;
    vec2 bend = normal * lens * .024 + tangent * shear * .004;
    if (reflected) bend *= vec2(1.25, -.85);

    float lip = envelope(distance - .013, .0015, .012);
    float echo = envelope(distance + .049, .001, .014);
    float fringe = (.005 + .003 * rim) * max(lip, abs(lens));
    vec2 refracted = source + bend;
    vec3 color = texture2D(artwork, refracted).rgb;
    if (fringe > .0003) {
      color.r = texture2D(artwork, refracted + normal * fringe).r;
      color.b = texture2D(artwork, refracted - normal * fringe).b;
    }
    float shimmer = .78 + .22 * sin(across * 29. + radius * 17.);
    float light = lip * (.31 + rim * .19) * shimmer;
    color = mix(color, vec3(.80, .94, 1.), light);
    color = mix(color, vec3(.68, .56, .96), echo * (.11 + rim * .08));
    float alpha = edge * wake;
    if (reflected) {
      float luminance = dot(color, vec3(.213, .715, .072));
      color = mix(vec3(luminance), color, .30 + wake * .16);
      float glint = lip * smoothstep(.06, .24, uv.x) * (1. - smoothstep(.77, .96, uv.x));
      color = mix(color, vec3(.65, .72, .98), glint * .47);
      float caustic = 1. + glint * 1.45 + echo * .30 + wake * .20;
      alpha = edge * reflectionOpacity * caustic * max(0., 1. - uv.y / .96);
    }
    gl_FragColor = vec4(color, alpha);
  }
`;

const crestStart = 70;
const crestEnd = 1290;
const reflectionStart = 950;
const reflectionEnd = 1730;
const currentStart = 1430;
const end = 2300;
const svgNamespace = 'http://www.w3.org/2000/svg';
const clamp = value => Math.max(0, Math.min(1, value));
const phase = (time, start, finish) => clamp((time - start) / (finish - start));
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

export function createCrestWave({ emblem, reflection, orbitSystem, title, shell }) {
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
  const crop = gl.getUniformLocation(program, 'crop');
  const reflectionToCrest = gl.getUniformLocation(program, 'reflectionToCrest');
  const opacity = gl.getUniformLocation(program, 'reflectionOpacity');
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
  const current = document.createElementNS(svgNamespace, 'svg');
  const foam = document.createElementNS(svgNamespace, 'path');
  const pulse = document.createElementNS(svgNamespace, 'path');
  current.setAttribute('class', 'crest-wave-current');
  current.setAttribute('aria-hidden', 'true');
  current.setAttribute('focusable', 'false');
  foam.setAttribute('class', 'water-current__crest-foam');
  pulse.setAttribute('class', 'water-current__crest-wave');
  current.append(foam, pulse);
  shell.appendChild(current);

  let crestViewport, reflectionViewport, reflectionCrop, reflectionAlpha;
  let currentLength, currentTravel;
  let startTime;
  let reflecting = false;
  let drawing = true;

  function retireCanvas() {
    if (!drawing) return;
    drawing = false;
    canvas.remove();
    release();
  }

  function resize({ orbitY, startX, startY, railX, firstY, currentEntry }) {
    const crestWidth = emblem.offsetWidth;
    const crestHeight = emblem.offsetHeight;
    const reflectedWidth = reflection.offsetWidth;
    const reflectedHeight = reflection.offsetHeight;
    const crestX = emblem.offsetLeft;
    const crestY = emblem.offsetTop;
    const reflectedX = reflection.offsetLeft;
    const reflectedY = reflection.offsetTop;
    if (!crestWidth || !crestHeight || !reflectedWidth || !reflectedHeight) {
      crestViewport = null;
      return;
    }
    // Introduce the pulse inside the reflection, then join the first cubic of
    // the existing current with the same tangent. Only this bend needs an SVG.
    const originX = startX + crestWidth * .18;
    const originY = Math.min(startY - 12, orbitY + reflectedY + reflectedHeight * .32);
    const bridge = startY - originY;
    const turnX = startX + Math.max(68, crestWidth * .24);
    const turnY = originY + bridge * .50;
    const fromReflection = `C ${originX + bridge * .30} ${originY + bridge * .12} ${turnX} ${turnY - bridge * .14} ${turnX} ${turnY}`;
    const toCurrent = `C ${turnX} ${turnY + bridge * .28} ${startX} ${startY - bridge * .30} ${startX} ${startY}`;
    const path = `M ${originX} ${originY} ${fromReflection} ${toCurrent} ${currentEntry}`;
    const currentLeft = railX - 6;
    const currentTop = originY - 8;
    const currentWidth = turnX - currentLeft + 8;
    const currentHeight = Math.max(firstY, startY + 100) - currentTop + 8;
    current.setAttribute('viewBox', `${currentLeft} ${currentTop} ${currentWidth} ${currentHeight}`);
    Object.assign(current.style, { left: `${currentLeft}px`, top: `${currentTop}px`, width: `${currentWidth}px`, height: `${currentHeight}px` });
    pulse.setAttribute('d', path);
    foam.setAttribute('d', path);
    currentLength = pulse.getTotalLength();
    currentTravel = Math.min(currentLength, bridge + 238);

    if (!drawing) return;
    const left = Math.min(crestX, reflectedX);
    const top = Math.min(crestY, reflectedY);
    const width = Math.max(crestX + crestWidth, reflectedX + reflectedWidth) - left;
    const height = Math.max(crestY + crestHeight, reflectedY + reflectedHeight) - top;
    const density = Math.min(window.devicePixelRatio || 1, 1.75, 768 / Math.max(width, height));
    const px = value => Math.round(value * density);
    Object.assign(canvas.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    if (canvas.width !== px(width)) canvas.width = px(width);
    if (canvas.height !== px(height)) canvas.height = px(height);
    crestViewport = [px(crestX - left), px(top + height - crestY - crestHeight), px(crestWidth), px(crestHeight)];
    reflectionViewport = [px(reflectedX - left), px(top + height - reflectedY - reflectedHeight), px(reflectedWidth), px(reflectedHeight)];

    // Match the reflection's CSS cover crop, horizontal stretch and vertical flip.
    const cover = Math.max(reflectedWidth / emblem.naturalWidth, reflectedHeight / emblem.naturalHeight);
    const u = reflectedWidth / (cover * emblem.naturalWidth * 1.08);
    const v = reflectedHeight / (cover * emblem.naturalHeight);
    reflectionCrop = [(1 - u) / 2, .8 + .2 * v, u, -v];
    reflectionAlpha = Number(getComputedStyle(reflection).opacity);
    gl.uniform4f(reflectionToCrest, (reflectedX - crestX) / crestWidth - .5, (reflectedY - crestY) / crestHeight - .5,
      reflectedWidth / crestWidth, reflectedHeight / crestHeight);
  }

  function setReflecting(value) {
    if (value === reflecting) return;
    reflecting = value;
    reflection.classList.toggle('is-refracting', value);
  }

  function draw(time) {
    if (!crestViewport || (drawing && gl.isContextLost())) return false;
    startTime ??= time;
    const elapsed = time - startTime;
    if (elapsed >= end) return false;

    const showCrest = elapsed >= crestStart && elapsed < crestEnd;
    const showReflection = elapsed >= reflectionStart && elapsed < reflectionEnd;
    setReflecting(showReflection);
    if (showCrest || showReflection) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (showReflection) {
        gl.viewport(...reflectionViewport);
        gl.uniform4f(crop, ...reflectionCrop);
        gl.uniform1f(opacity, reflectionAlpha);
        gl.uniform1f(progress, ease(phase(elapsed, reflectionStart, reflectionEnd)));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      if (showCrest) {
        gl.viewport(...crestViewport);
        gl.uniform4f(crop, 0, 0, 1, 1);
        gl.uniform1f(opacity, 0);
        gl.uniform1f(progress, ease(phase(elapsed, crestStart, crestEnd)));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    } else if (elapsed >= reflectionEnd) {
      retireCanvas();
    }

    const lettering = phase(elapsed, 455, 910);
    if (title && lettering > 0 && lettering < 1) {
      title.style.setProperty('--crest-fringe', (Math.sin(Math.PI * lettering) ** 2 * .58).toFixed(3));
    } else if (title && lettering === 1) {
      title.style.removeProperty('--crest-fringe');
    }

    if (elapsed >= currentStart) {
      const downstream = phase(elapsed, currentStart, end);
      const head = currentTravel * ease(downstream);
      for (const [line, length] of [[foam, 35 + downstream * 56], [pulse, 16 + downstream * 30]]) {
        const tail = Math.max(0, head - length);
        line.setAttribute('stroke-dasharray', `${(head - tail).toFixed(2)} ${currentLength}`);
        line.setAttribute('stroke-dashoffset', (-tail).toFixed(2));
      }
      const brightness = ease(clamp(downstream / .17)) * (1 - ease(phase(downstream, .47, 1)));
      pulse.style.opacity = brightness.toFixed(3);
      foam.style.opacity = (brightness * .28).toFixed(3);
    }
    return true;
  }

  function dispose() {
    setReflecting(false);
    title?.style.removeProperty('--crest-fringe');
    current.remove();
    retireCanvas();
  }
  return { resize, draw, dispose };
}
