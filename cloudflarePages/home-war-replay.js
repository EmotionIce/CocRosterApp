const timings = [0, 2050, 4470];
const stills = [1760, 4100, 6200];
const duration = stills[2];
const autoplayDelay = 150;
const edgeTolerance = .5;
const clamp = value => Math.max(0, Math.min(1, value));
const phase = (time, from, to) => clamp((time - from) / (to - from));
const ease = value => value * value * (3 - 2 * value);

export function getReplayVisibility(panel, viewport, header) {
  const left = Math.max(panel.left, viewport.left);
  const top = Math.max(panel.top, viewport.top);
  const right = Math.min(panel.right, viewport.right);
  const bottom = Math.min(panel.bottom, viewport.bottom);
  const width = right - left;
  const height = bottom - top;
  const coveredWidth = header ? Math.min(right, header.right) - Math.max(left, header.left) : 0;
  const coveredHeight = header ? Math.min(bottom, header.bottom) - Math.max(top, header.top) : 0;
  const visible = width > 0 && height > 0 && (coveredWidth < width || coveredHeight < height);
  return {
    visible,
    fullyVisible: visible && (coveredWidth <= edgeTolerance || coveredHeight <= edgeTolerance) &&
      left - panel.left <= edgeTolerance && top - panel.top <= edgeTolerance &&
      panel.right - right <= edgeTolerance && panel.bottom - bottom <= edgeTolerance,
  };
}

// These routes connect positions on a schematic war board. They represent
// target selection, rather than the movement of troops inside either base.
const attacker = [.20, .60];
const mirror = [.76, .26];
const target = [.76, .70];

function sampleRoute(start, end, firstControl, secondControl, width, height) {
  return Array.from({ length: 33 }, (_, index) => {
    const t = index / 32;
    const u = 1 - t;
    const at = axis => u ** 3 * start[axis] + 3 * u ** 2 * t * firstControl[axis]
      + 3 * u * t ** 2 * secondControl[axis] + t ** 3 * end[axis];
    return [at(0) * width, at(1) * height];
  });
}

function trace(context, points, amount) {
  if (amount <= 0) return null;
  const end = (points.length - 1) * amount;
  const index = Math.floor(end);
  const [x, y] = points[index];
  const [nextX, nextY] = points[Math.min(index + 1, points.length - 1)];
  const tip = [x + (nextX - x) * (end - index), y + (nextY - y) * (end - index)];
  context.beginPath();
  context.moveTo(...points[0]);
  for (let i = 1; i <= index; i++) context.lineTo(...points[i]);
  context.lineTo(...tip);
  return tip;
}

function createWarBoard(map) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return null;
  canvas.className = 'war-replay__ink';
  map.prepend(canvas);

  let width = 0;
  let height = 0;
  let mirrorRoute;
  let targetRoute;

  function resize() {
    width = map.clientWidth;
    height = map.clientHeight;
    if (!width || !height) return;
    const density = Math.min(devicePixelRatio || 1, 1.65, 840 / Math.max(width, height));
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    mirrorRoute = sampleRoute(attacker, mirror, [.35, .18], [.55, .13], width, height);
    targetRoute = sampleRoute(attacker, target, [.39, .72], [.53, .38], width, height);
  }

  function draw(time) {
    if (!width || !height) return;
    context.clearRect(0, 0, width, height);
    context.lineCap = 'round';
    context.lineJoin = 'round';

    const attention = phase(time, timings[1] - 260, timings[1] + 620);
    if (attention > 0 && attention < 1) {
      const x = attention * width;
      const sweep = context.createLinearGradient(x - width * .20, 0, x + 2, 0);
      sweep.addColorStop(0, 'transparent');
      sweep.addColorStop(.94, 'rgba(185, 159, 253, .12)');
      sweep.addColorStop(1, 'transparent');
      context.fillStyle = sweep;
      context.fillRect(0, 0, x + 2, height);
    }

    const plan = trace(context, mirrorRoute, ease(phase(time, 140, 1420)));
    if (plan) {
      context.setLineDash([3, 6]);
      context.strokeStyle = `rgba(193, 172, 255, ${.74 - attention * .49})`;
      context.lineWidth = 1.3;
      context.stroke();
      context.setLineDash([]);
    }

    const travel = ease(phase(time, timings[1] + 370, timings[2] - 120));
    const tip = trace(context, targetRoute, travel);
    if (tip) {
      context.strokeStyle = 'rgba(195, 248, 117, .10)';
      context.lineWidth = 9;
      context.stroke();
      context.strokeStyle = 'rgba(188, 244, 98, .27)';
      context.lineWidth = 4;
      context.stroke();
      context.strokeStyle = '#d6f88a';
      context.lineWidth = 1.5;
      context.stroke();
      if (travel < 1) {
        context.fillStyle = '#f4ffd4';
        context.beginPath();
        context.arc(...tip, 2.6, 0, Math.PI * 2);
        context.fill();
      }
    }

    const contact = phase(time, timings[2] - 120, timings[2] + 770);
    if (contact > 0 && contact < 1) {
      const x = target[0] * width;
      const y = target[1] * height;
      const pulse = ease(contact);
      context.strokeStyle = `rgba(215, 250, 140, ${.6 * (1 - contact)})`;
      context.lineWidth = 1;
      for (const offset of [0, 9]) {
        context.beginPath();
        context.ellipse(x, y, 11 + pulse * 48 + offset, 8 + pulse * 26 + offset, 0, 0, 2 * Math.PI);
        context.stroke();
      }
      context.beginPath();
      for (let i = 0; i < 12; i++) {
        const angle = i * Math.PI / 6 + .28;
        const radius = 11 + pulse * (28 + i % 3 * 9);
        context.moveTo(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius * .62);
        context.lineTo(x + Math.cos(angle) * (radius + 4), y + Math.sin(angle) * (radius + 4) * .62);
      }
      context.stroke();
    }
  }

  return { resize, draw };
}

export function mountWarReplay(root) {
  const map = root.querySelector('[data-war-map]');
  const board = createWarBoard(map);
  const home = root.closest('[data-landing-experience]');
  const header = home.closest('.public-shell')?.querySelector('.public-header');
  const viewport = window.visualViewport;
  const play = root.querySelector('[data-war-control="play"]');
  const playLabel = play.querySelector('b');
  const steps = Array.from(root.querySelectorAll('.war-replay__steps button'));
  const captions = Array.from(root.querySelectorAll('[data-war-beat]'));
  const scoreBefore = root.querySelector('[data-war-before]');
  const scoreAfter = root.querySelector('[data-war-after]');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  let elapsed = 0;
  let frame = 0;
  let anchor = 0;
  let activeBeat = -1;
  let playing = false;
  let autoplay = true;
  let autoplayTimer = 0;
  let viewportFrame = 0;
  let intersection;

  const canPlay = () => !document.hidden && !home.classList.contains('hidden');
  const updatePlay = () => {
    playLabel.textContent = playing ? 'Pause' : elapsed === duration ? 'Replay' : elapsed ? 'Resume' : 'Play replay';
    if (reduced.matches) playLabel.textContent = activeBeat === 2 ? 'Start again' : 'Next chapter';
    root.classList.toggle('is-replay-playing', playing);
  };
  const render = () => {
    const beat = elapsed >= timings[2] ? 2 : elapsed >= timings[1] ? 1 : 0;
    if (beat !== activeBeat) {
      activeBeat = beat;
      root.dataset.beat = String(beat);
      captions.forEach((caption, index) => { caption.hidden = index !== beat; });
      steps.forEach((step, index) => {
        if (index === beat) step.setAttribute('aria-current', 'step');
        else step.removeAttribute('aria-current');
      });
      scoreBefore.hidden = beat === 2;
      scoreAfter.hidden = beat !== 2;
    }
    board?.draw(elapsed);
  };
  const pause = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (!playing) return;
    playing = false;
    updatePlay();
  };
  const advance = now => {
    frame = 0;
    if (!canPlay()) { pause(); return; }
    elapsed = Math.max(0, Math.min(duration, now - anchor));
    render();
    if (elapsed === duration) {
      autoplay = false;
      pause();
    } else frame = requestAnimationFrame(advance);
  };
  const start = () => {
    if (elapsed === duration) elapsed = 0;
    anchor = performance.now() - elapsed;
    playing = true;
    updatePlay();
    frame = requestAnimationFrame(advance);
  };
  const cancelAutoplay = () => {
    clearTimeout(autoplayTimer);
    autoplayTimer = 0;
  };
  const goTo = beat => {
    pause();
    elapsed = stills[beat];
    render();
    updatePlay();
  };
  const activate = control => {
    if (!canPlay()) return;
    autoplay = false;
    cancelAutoplay();
    if (control !== 'play') { goTo(Number(control)); return; }
    if (reduced.matches) { goTo((activeBeat + 1) % timings.length); return; }
    if (playing) { pause(); return; }
    start();
  };

  const measureVisibility = () => {
    if (!canPlay() || intersection?.isIntersecting === false) return { visible: false, fullyVisible: false };
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const bounds = { left, top, right: left + (viewport?.width ?? document.documentElement.clientWidth),
      bottom: top + (viewport?.height ?? window.innerHeight) };
    const visibility = getReplayVisibility(root.getBoundingClientRect(), bounds, header?.getBoundingClientRect());
    // Intersection Observer also catches clipping by ancestors. The visible
    // viewport and sticky header still need their own check, especially on phones.
    if (window.IntersectionObserver && (!intersection || intersection.intersectionRatio < .998)) {
      visibility.fullyVisible = false;
    }
    return visibility;
  };
  const checkVisibility = () => {
    viewportFrame = 0;
    const { visible, fullyVisible } = measureVisibility();
    if (!visible) pause();
    if (!autoplay || playing || reduced.matches || !fullyVisible) {
      cancelAutoplay();
      return;
    }
    if (autoplayTimer) return;
    autoplayTimer = setTimeout(() => {
      autoplayTimer = 0;
      if (autoplay && !playing && !reduced.matches && measureVisibility().fullyVisible) start();
    }, autoplayDelay);
  };
  const queueVisibility = () => {
    if ((!autoplay || reduced.matches) && !playing && !autoplayTimer) return;
    if (intersection?.isIntersecting === false && !playing && !autoplayTimer) return;
    if (!viewportFrame) viewportFrame = requestAnimationFrame(checkVisibility);
  };

  const resize = () => { board?.resize(); render(); queueVisibility(); };
  resize();
  updatePlay();
  root.addEventListener('click', event => {
    const control = event.target.closest('[data-war-control]');
    if (control) activate(control.dataset.warControl);
  });
  if (window.ResizeObserver) {
    const resizeObserver = new ResizeObserver(entries => {
      if (entries.some(entry => entry.target === map)) resize();
      else queueVisibility();
    });
    if (board) resizeObserver.observe(map);
    resizeObserver.observe(root);
    if (header) resizeObserver.observe(header);
  } else if (board) window.addEventListener('resize', resize, { passive: true });
  if (window.IntersectionObserver) {
    new IntersectionObserver(([entry]) => {
      intersection = entry;
      queueVisibility();
    }, { threshold: [0, .998, 1] }).observe(root);
  }
  window.addEventListener('scroll', queueVisibility, { passive: true });
  window.addEventListener('resize', queueVisibility, { passive: true });
  viewport?.addEventListener('scroll', queueVisibility, { passive: true });
  viewport?.addEventListener('resize', queueVisibility, { passive: true });
  root.addEventListener('transitionend', queueVisibility);
  root.closest('.landing-rhythm-chapter')?.addEventListener('animationend', queueVisibility);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { cancelAutoplay(); pause(); }
    else queueVisibility();
  });
  const motionChanged = () => {
    if (reduced.matches) { cancelAutoplay(); pause(); }
    updatePlay();
    queueVisibility();
  };
  if (reduced.addEventListener) reduced.addEventListener('change', motionChanged);
  else reduced.addListener?.(motionChanged);
  return activate;
}
