const palettes = {
  '':            { light: '#b4c49b', roof: '#425247', top: '#283931', left: '#192820', right: '#111f1c' },
  returning:    { light: '#bde998', roof: '#4c7249', top: '#304f3a', left: '#233c33', right: '#142c2b' },
  farming:      { light: '#f2cf80', roof: '#826343', top: '#535135', left: '#393829', right: '#242d24' },
  war:          { light: '#81dfd8', roof: '#346e72', top: '#2b4e50', left: '#203c45', right: '#172a34' },
  competitive:  { light: '#d3b5ff', roof: '#685486', top: '#473e62', left: '#32314c', right: '#25253d' },
};
const duration = 1740;
const clamp = value => Math.max(0, Math.min(1, value));
const ease = value => value * value * (3 - 2 * value);
const stage = (time, start, span) => ease(clamp((time - start) / span));

function paintIsland(context, style, time) {
  const palette = palettes[style];
  const project = (x, y, z = 0) => [105 + (x - y) * 17.6, 45 + (x + y) * 7.9 - z * 17.6];
  const shape = (points, color, outline) => {
    context.beginPath();
    context.moveTo(...project(...points[0]));
    for (const point of points.slice(1)) context.lineTo(...project(...point));
    context.closePath();
    context.fillStyle = color;
    context.fill();
    if (outline) {
      context.strokeStyle = outline;
      context.lineWidth = .68;
      context.stroke();
    }
  };
  const path = (points, color, thickness = .9) => {
    context.beginPath();
    context.moveTo(...project(...points[0]));
    for (const point of points.slice(1)) context.lineTo(...project(...point));
    context.strokeStyle = color;
    context.lineWidth = thickness;
    context.stroke();
  };
  const block = (x, y, size, z, height, color = palette.roof) => {
    const edge = z + height;
    const farX = x + size;
    const farY = y + size;
    shape([[farX, y, z], [farX, farY, z], [farX, farY, edge], [farX, y, edge]], palette.right);
    shape([[x, farY, z], [x, farY, edge], [farX, farY, edge], [farX, farY, z]], palette.left);
    shape([[x, y, edge], [farX, y, edge], [farX, farY, edge], [x, farY, edge]], color, palette.light + '52');
  };
  const light = (x, y, z, size, opacity) => {
    const [left, top] = project(x, y, z);
    context.globalAlpha = opacity;
    context.fillStyle = palette.light;
    context.beginPath();
    context.arc(left, top, size, 0, 2 * Math.PI);
    context.fill();
    context.globalAlpha = 1;
  };

  context.fillStyle = '#070a0a8c';
  context.beginPath();
  context.ellipse(105, 97, 87, 29, 0, 0, Math.PI * 2);
  context.fill();
  block(.26, .26, 4.5, -.87, .30, '#1b2926');
  block(.06, .06, 4.9, -.58, .34, palette.left);
  block(.18, .18, 4.66, -.24, .24, palette.top);
  for (const line of [1.10, 2.03, 2.96, 3.89]) {
    path([[line, .25, .01], [line, 4.76, .01]], palette.light + '23', .65);
    path([[.25, line, .01], [4.76, line, .01]], palette.light + '23', .65);
  }
  path([[1.2, 4.72, .03], [4.72, 4.72, .03], [4.72, 1.2, .03]], palette.light + '59');
  for (const [x, y] of [[.40, .40], [4.62, .40], [4.62, 4.62], [.40, 4.62]]) light(x, y, .03, 1.7, .7);

  if (style === 'farming') {
    for (let i = 0; i < 4; i++) {
      const rise = stage(time, .07 + i * .07, .36);
      const x = .62 + i * .22;
      path([[x, 1.86, .05], [x, 1.86 + rise * 1.75, .05]], palette.light + '86', 2);
    }
  } else if (style === 'war' || style === 'competitive') {
    const route = stage(time, .31, .46);
    path([[.67, 3.93, .05], [.67 + route * 3.46, 3.93, .05]], palette.light + '97', 1.4);
    path([[4.13, 3.93, .05], [4.13, 3.93 - route * 3.25, .05]], palette.light + '70', 1.1);
  } else {
    const lit = stage(time, .26, .46);
    path([[2.47, 4.74, .05], [2.47, 4.74 - lit * 1.58, .05]], palette.light + '93', 1.6);
  }

  const towers = [[.78, .67], [3.65, .80], [.81, 3.54], [3.65, 3.54]];
  const tower = ([x, y], index) => {
    const lift = stage(time, .04 + index * .064, .52);
    const high = (style === 'war' || style === 'competitive' ? .87 : .46) * lift + .12;
    block(x, y, .65, .02, high, palette.roof);
    block(x + .15, y + .15, .35, high + .02, .12, palette.top);
    light(x + .32, y + .32, high + .16, 1.45, stage(time, .34 + index * .057, .38));
  };
  towers.slice(0, 2).forEach(tower);

  const coreLift = stage(time, .10, .52);
  const coreHeight = .37 + coreLift * (style === 'competitive' ? 1.24 : style ? .80 : .48);
  block(1.76, 1.76, 1.56, .02, .29, palette.top);
  block(1.97, 1.97, 1.14, .31, coreHeight, palette.roof);
  block(2.17, 2.17, .73, .31 + coreHeight, .16, palette.top);
  const peak = .47 + coreHeight;
  shape([[2.31, 2.31, peak], [2.70, 2.31, peak], [2.70, 2.70, peak], [2.31, 2.70, peak]], palette.light + '8e');
  for (const step of [0, .22, .44]) {
    path([[2.18 + step, 3.115, .58], [2.18 + step, 3.115, .71 + coreLift * .13]], palette.light + 'ce', 1.35);
  }
  towers.slice(2).forEach((point, index) => tower(point, index + 2));

  const signal = clamp((time - .52) / .43);
  if (signal > 0 && signal < 1 && style) {
    if (style === 'farming') {
      for (let i = 0; i < 3; i++) {
        const travel = stage(time, .48 + i * .06, .34);
        light(1.40 + travel * .61, 3.56 - travel * .51, .08, 2, Math.sin(Math.PI * travel));
      }
    } else {
      const [x, y] = project(2.5, 2.5, style === 'competitive' ? peak : .05);
      context.strokeStyle = palette.light;
      context.globalAlpha = Math.sin(Math.PI * signal) * .53;
      context.lineWidth = 1.3;
      context.beginPath();
      context.ellipse(x, y, 9 + signal * 57, 5 + signal * 24, 0, 0, Math.PI * 2);
      context.stroke();
      context.globalAlpha = 1;
    }
  }
}

export function createClanScene(host) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return null;
  const home = host.closest('[data-landing-experience]');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  host.appendChild(canvas);
  host.classList.add('has-clan-scene');

  let width = 0;
  let height = 0;
  let density = 1;
  let style = '';
  let time = 1;
  let frame = 0;
  let start = 0;
  let visible = true;
  const inHome = () => !document.hidden && !home.classList.contains('hidden');
  const draw = () => {
    if (!width || !height) return;
    const scale = Math.min(width / 210, height / 132) * density;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(scale, 0, 0, scale, (canvas.width - 210 * scale) / 2, (canvas.height - 132 * scale) / 2);
    paintIsland(context, style, time);
  };
  const resize = () => {
    width = host.clientWidth;
    height = host.clientHeight;
    if (!width || !height) return;
    density = Math.min(devicePixelRatio || 1, 1.75, 420 / Math.max(width, height));
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    draw();
  };
  const finish = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    time = 1;
    draw();
  };
  const advance = now => {
    frame = 0;
    if (!visible || !inHome()) { finish(); return; }
    time = clamp((now - start) / duration);
    draw();
    if (time < 1) frame = requestAnimationFrame(advance);
  };
  const show = next => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    style = next;
    if (!style || reduced.matches || !visible || !inHome()) { finish(); return; }
    start = performance.now();
    frame = requestAnimationFrame(advance);
  };

  if (window.ResizeObserver) new ResizeObserver(resize).observe(host);
  else window.addEventListener('resize', resize, { passive: true });
  if (window.IntersectionObserver) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (frame && !visible) finish();
    }).observe(host);
  }
  document.addEventListener('visibilitychange', () => { if (frame && document.hidden) finish(); });
  if (reduced.addEventListener) reduced.addEventListener('change', () => { if (frame && reduced.matches) finish(); });
  else reduced.addListener?.(() => { if (frame && reduced.matches) finish(); });
  resize();
  return { show };
}
