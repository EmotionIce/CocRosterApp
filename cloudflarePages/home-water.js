/* One shared frame for water, pointer depth, living crest stage and whole-page scroll choreography. */
(() => {
  const root = document.querySelector('[data-landing-experience="observatory"]');
  if (!root || !window.matchMedia) return;
  const shell = root.querySelector('.landing-shell');
  const hero = root.querySelector('.landing-hero');
  const surface = root.querySelector('.water-surface');
  const svg = root.querySelector('.water-current');
  const flow = svg && svg.querySelector('.water-current__flow');
  if (!shell || !hero || !surface || !flow) return;
  const ns = 'http://www.w3.org/2000/svg';
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const orbitSystem = root.querySelector('.observatory-orbit__system');
  const emblem = root.querySelector('.observatory-orbit__emblem');
  const crestStage = root.querySelector('[data-crest-stage]');
  const crestTrigger = crestStage ? crestStage.querySelector('[data-crest-trigger]') : null;
  const crestChips = crestStage ? Array.from(crestStage.querySelectorAll('[data-crest-mode]')) : [];
  const crestTetherWar = crestStage ? crestStage.querySelector('[data-crest-tether="war"]') : null;
  const crestTetherFamily = crestStage ? crestStage.querySelector('[data-crest-tether="family"]') : null;
  const crestPortWar = crestStage ? crestStage.querySelector('[data-crest-port="war"]') : null;
  const crestPortFamily = crestStage ? crestStage.querySelector('[data-crest-port="family"]') : null;
  const crestSocketWar = crestStage ? crestStage.querySelector('[data-crest-socket="war"]') : null;
  const crestSocketFamily = crestStage ? crestStage.querySelector('[data-crest-socket="family"]') : null;
  const discovery = root.querySelector('.landing-discovery');
  const family = root.querySelector('.landing-family-overview');
  const story = root.querySelector('.landing-rhythm');
  const conclusion = root.querySelector('.landing-conclusion');
  const guidesNav = root.querySelector('.turtle-guides');
  const scrollSections = [discovery, family, story, conclusion, guidesNav].filter(Boolean);
  const cards = Array.from(root.querySelectorAll('.landing-rhythm-chapter'));
  const cardSet = new Set(cards);
  const visibleCards = new Set();
  const headings = Array.from(root.querySelectorAll('.landing-discovery__intro .landing-eyebrow,.landing-family-overview__header .landing-eyebrow,.landing-rhythm__intro .landing-eyebrow,.landing-invitation .landing-eyebrow'));
  const track = svg.querySelector('.water-current__track');
  const bloom = svg.querySelector('.water-current__bloom');
  const head = svg.querySelector('.water-current__head');
  const branches = svg.querySelector('.water-current__branches');
  const ripples = svg.querySelector('.water-current__ripples');
  const waveBody = surface.querySelector('.water-surface__body');
  const waveEdge = surface.querySelector('.water-surface__edge');
  const waveBack = surface.querySelector('.water-surface__back');
  const echoes = Array.from(surface.querySelectorAll('.water-surface__echo'));
  const publicShell = root.closest('.public-shell');
  let observer = null;
  let layout = null;
  let dirty = true;
  let frame = 0;
  let lastWidth = 0;
  let scrollDirty = true;
  let pointerDirty = false;
  let pointer = null;
  let crestWave = null;
  let crestVisible = false;
  let crestLoading = false;
  let crestFailed = false;
  let lockedCrestMode = '';
  let previewCrestMode = '';
  let heroScrollProgress = 0;
  let pulseTimer = 0;
  const clamp = value => Math.max(0, Math.min(1, value));
  const smoothstep = value => value * value * (3 - 2 * value);
  const active = () => !document.hidden && !root.classList.contains('hidden');

  const hexPoints = (cx, cy, radius) => {
    const pts = [];
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      pts.push(`${(cx + Math.cos(a) * radius).toFixed(2)},${(cy + Math.sin(a) * radius).toFixed(2)}`);
    }
    return pts.join(' ');
  };

  // Layout coordinates deliberately ignore entrance transforms and scroll depth.
  const box = node => {
    let x = 0, y = 0, current = node;
    while (current && current !== shell) {
      x += current.offsetLeft;
      y += current.offsetTop;
      current = current.offsetParent;
    }
    return { x, y, width: node.offsetWidth, height: node.offsetHeight };
  };
  const makeSvg = (name, attributes) => {
    const node = document.createElementNS(ns, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    return node;
  };
  // Align the architectural SVG circuit tethers directly to each chamfered badge edge.
  const updateCrestTethers = () => {
    if (!orbitSystem || (!crestTetherWar && !crestTetherFamily)) return;
    const stageW = orbitSystem.offsetWidth;
    const stageH = orbitSystem.offsetHeight;
    if (!stageW || !stageH) return;
    const sx = 600 / stageW;
    const sy = 600 / stageH;

    const setDiamond = (node, cx, cy, r = 5) => {
      if (!node) return;
      node.setAttribute('points', `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`);
    };

    const warChip = crestChips.find(node => node.getAttribute('data-crest-mode') === 'war');
    if (warChip && crestTetherWar) {
      const left = warChip.offsetLeft * sx;
      const top = warChip.offsetTop * sy;
      const right = (warChip.offsetLeft + warChip.offsetWidth) * sx;
      const bottom = (warChip.offsetTop + warChip.offsetHeight) * sy;
      const midY = (top + bottom) * .5;
      let path;
      let portX;
      let portY;
      let anchorX;
      let anchorY;
      if (right < 206) {
        portX = right;
        portY = midY;
        anchorX = 216;
        anchorY = 114;
        const elbowX = Math.max(portX + 10, anchorX - Math.abs(anchorY - portY) * 1.15);
        path = `M ${portX.toFixed(1)} ${portY.toFixed(1)} L ${elbowX.toFixed(1)} ${portY.toFixed(1)} L ${anchorX} ${anchorY}`;
      } else {
        portX = Math.min(right - 20, Math.max(left + 26, 97));
        portY = bottom;
        anchorX = 97;
        anchorY = 183;
        const elbowY = Math.min(164, portY + 24);
        path = `M ${portX.toFixed(1)} ${portY.toFixed(1)} L ${portX.toFixed(1)} ${elbowY.toFixed(1)} L ${anchorX} ${anchorY}`;
      }
      crestTetherWar.setAttribute('d', path);
      if (crestPortWar) {
        crestPortWar.setAttribute('cx', portX.toFixed(1));
        crestPortWar.setAttribute('cy', portY.toFixed(1));
      }
      setDiamond(crestSocketWar, anchorX, anchorY);
    }

    const familyChip = crestChips.find(node => node.getAttribute('data-crest-mode') === 'family');
    if (familyChip && crestTetherFamily) {
      const left = familyChip.offsetLeft * sx;
      const top = familyChip.offsetTop * sy;
      const right = (familyChip.offsetLeft + familyChip.offsetWidth) * sx;
      const bottom = (familyChip.offsetTop + familyChip.offsetHeight) * sy;
      const midY = (top + bottom) * .5;
      let path;
      let portX;
      let portY;
      let anchorX;
      let anchorY;
      if (left > 382) {
        portX = left;
        portY = midY;
        anchorX = 384;
        anchorY = 486;
        const elbowX = Math.min(portX - 10, anchorX + Math.abs(portY - anchorY) * 1.15);
        path = `M ${portX.toFixed(1)} ${portY.toFixed(1)} L ${elbowX.toFixed(1)} ${portY.toFixed(1)} L ${anchorX} ${anchorY}`;
      } else {
        portX = Math.max(left + 22, Math.min(right - 22, 503));
        portY = top;
        anchorX = 503;
        anchorY = 417;
        const elbowY = Math.max(436, portY - 24);
        path = `M ${portX.toFixed(1)} ${portY.toFixed(1)} L ${portX.toFixed(1)} ${elbowY.toFixed(1)} L ${anchorX} ${anchorY}`;
      }
      crestTetherFamily.setAttribute('d', path);
      if (crestPortFamily) {
        crestPortFamily.setAttribute('cx', portX.toFixed(1));
        crestPortFamily.setAttribute('cy', portY.toFixed(1));
      }
      setDiamond(crestSocketFamily, anchorX, anchorY);
    }
  };
  const measure = () => {
    const width = shell.clientWidth;
    if (!width || !shell.offsetHeight) return;
    const heroBox = box(hero);
    const surfaceBox = box(surface);
    const orbit = root.querySelector('.observatory-orbit');
    const orbitBox = orbit ? box(orbit) : heroBox;
    const railX = width < 620 ? 7 : 22;
    const points = headings.map(node => {
      const bounds = box(node);
      return { node, y: bounds.y + bounds.height / 2 };
    });
    const cardLayouts = cards.map(node => ({ node, ...box(node) }));
    const sectionLayouts = scrollSections.map(node => ({ node, ...box(node) }));
    const branchPoints = cardLayouts.map(bounds => ({ y: bounds.y - 16, bounds }));
    const anchors = [...points, ...branchPoints].sort((a, b) => a.y - b.y);
    const startX = orbitBox.x + orbitBox.width / 2;
    const startY = heroBox.y + heroBox.height - 65;
    const firstY = Math.max(startY + 110, anchors[0] ? anchors[0].y : startY + 240);
    let path = `M ${startX} ${startY} C ${startX} ${startY + 100} ${railX} ${firstY - 90} ${railX} ${firstY}`;
    let previousY = firstY;
    for (const anchor of anchors) {
      const nextY = Math.max(previousY, anchor.y);
      const gap = nextY - previousY;
      if (gap > 1) path += ` C ${railX + 9} ${previousY + gap * .35} ${railX - 9} ${nextY - gap * .35} ${railX} ${nextY}`;
      previousY = nextY;
    }
    svg.setAttribute('viewBox', `0 0 ${width} ${shell.offsetHeight}`);
    for (const node of [flow, bloom, track]) node.setAttribute('d', path);
    const length = flow.getTotalLength();
    const samples = [];
    for (let i = 0; i <= 160; i++) {
      const at = flow.getPointAtLength(length * i / 160);
      samples.push({ x: at.x, y: at.y, fraction: i / 160 });
    }
    branches.replaceChildren();
    for (const point of branchPoints) {
      const bounds = point.bounds;
      const endX = bounds.x + 20;
      point.path = makeSvg('path', { d: `M ${railX} ${point.y} C ${railX + 24} ${point.y} ${endX} ${point.y} ${endX} ${bounds.y + 3}`, pathLength: 1 });
      branches.appendChild(point.path);
    }
    ripples.replaceChildren();
    for (const point of points) {
      point.ripple = makeSvg('polygon', {
        points: hexPoints(0, 0, railX < 10 ? 7 : 11),
        transform: `translate(${railX} ${point.y.toFixed(1)})`,
      });
      point.mark = makeSvg('polygon', {
        points: hexPoints(railX, point.y, railX < 10 ? 2.8 : 3.6),
        fill: '#d6f76d',
        opacity: '.22',
      });
      ripples.append(point.ripple, point.mark);
    }
    head.querySelector('circle').setAttribute('r', railX < 10 ? '13' : '22');
    const shellRect = shell.getBoundingClientRect();
    layout = {
      width, railX,
      pageX: shellRect.left || 0,
      pageY: shellRect.top + window.scrollY,
      hero: heroBox,
      orbit: orbitBox,
      startY,
      endY: previousY,
      samples,
      points,
      branches: branchPoints,
      cards: cardLayouts,
      sections: sectionLayouts,
      surface: surfaceBox,
    };
    updateCrestTethers();
    lastWidth = width;
    dirty = false;
    root.classList.add('water-ready');
  };
  // A cached lookup keeps the drawn end precisely aligned with the viewport.
  const atY = y => {
    const samples = layout.samples;
    let low = 0, high = samples.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (samples[mid].y < y) low = mid + 1;
      else high = mid;
    }
    const next = samples[low], previous = samples[Math.max(0, low - 1)];
    const blend = clamp((y - previous.y) / Math.max(.001, next.y - previous.y));
    return { x: previous.x + (next.x - previous.x) * blend, y: previous.y + (next.y - previous.y) * blend, fraction: previous.fraction + (next.fraction - previous.fraction) * blend };
  };
  const updateWave = progress => {
    const ease = smoothstep(progress);
    const crest = 118 - ease * 34;
    const depth = 80 - ease * 38;
    const curve = `M -20 ${crest} C 280 ${crest - depth} 580 ${crest + depth} 850 ${crest - 8} S 1220 ${crest - 45} 1460 ${crest - 18}`;
    waveBody.setAttribute('d', curve + ' L 1460 280 L -20 280 Z');
    waveEdge.setAttribute('d', curve);
    waveBack.setAttribute('d', `M -20 ${crest - 27} C 320 ${crest - depth - 24} 530 ${crest + depth - 32} 810 ${crest - 34} S 1170 ${crest - 88} 1460 ${crest - 55} L 1460 280 L -20 280 Z`);
    echoes.forEach((node, i) => {
      node.setAttribute('d', curve);
      node.setAttribute('transform', `translate(0 ${(i + 1) * (20 - ease * 5)})`);
    });
    surface.style.setProperty('--water-lift', (-ease * 24).toFixed(2) + 'px');
    surface.style.setProperty('--water-sheen', (ease * 36).toFixed(2) + 'px');
  };
  const applyCrestMode = () => {
    const mode = previewCrestMode || lockedCrestMode;
    if (orbitSystem) {
      if (mode) orbitSystem.setAttribute('data-crest-mode', mode);
      else orbitSystem.removeAttribute?.('data-crest-mode');
    }
    crestChips.forEach(chip => {
      const chipMode = chip.getAttribute('data-crest-mode');
      chip.setAttribute('aria-pressed', String(Boolean(lockedCrestMode && chipMode === lockedCrestMode)));
    });
    crestWave?.setMode?.(mode);
    if (crestWave && crestInView()) {
      crestWave.wake?.();
      schedule();
    }
  };
  const clearPulseTimer = () => {
    if (!pulseTimer) return;
    window.clearTimeout?.(pulseTimer);
    pulseTimer = 0;
  };
  const triggerCrestPulse = (nx = 0, ny = 0) => {
    if (orbitSystem) {
      orbitSystem.classList.remove('is-pulsing');
      clearPulseTimer();
      window.requestAnimationFrame(() => {
        if (!active()) return;
        orbitSystem.classList.add('is-pulsing');
        if (window.setTimeout) {
          pulseTimer = window.setTimeout(() => {
            orbitSystem.classList.remove('is-pulsing');
            pulseTimer = 0;
          }, 720);
        }
      });
    }
    if (preference.matches) return;
    if (crestWave) {
      crestWave.pulse?.(nx, ny);
      schedule();
    } else if (emblem && orbitSystem && !crestFailed && !crestLoading) {
      crestVisible = true;
      prepareCrestWave({ nx, ny });
    }
  };
  const disposeCrestWave = () => {
    clearPulseTimer();
    crestWave?.dispose();
    crestWave = null;
  };
  const crestInView = () => crestVisible && active() && !preference.matches;
  const prepareCrestWave = async initialPulse => {
    if (!emblem || !orbitSystem || crestLoading || crestFailed) return;
    crestLoading = true;
    try {
      const [{ createCrestWave }] = await Promise.all([
        import('./home-crest-wave.js?v=20261231-hex-polish'),
        emblem.decode(),
      ]);
      if (!crestInView()) return;
      crestWave = createCrestWave({ emblem, orbitSystem });
      if (!crestWave) {
        crestFailed = true;
        return;
      }
      crestWave.resize();
      crestWave.setScroll?.(heroScrollProgress);
      const mode = previewCrestMode || lockedCrestMode;
      if (mode) crestWave.setMode?.(mode);
      if (initialPulse) crestWave.pulse?.(initialPulse.nx, initialPulse.ny);
      schedule();
    } catch {
      crestFailed = true;
      disposeCrestWave();
    } finally {
      crestLoading = false;
    }
  };
  const render = time => {
    frame = 0;
    if (!active()) return;
    if (dirty) {
      measure();
      crestWave?.resize();
    }
    if (!layout) return;
    const reduced = preference.matches;
    if (crestWave) {
      if (crestInView() && crestWave.draw(time)) schedule();
    } else if (emblem && orbitSystem && crestInView() && !crestFailed && !crestLoading) {
      prepareCrestWave();
    }
    if (pointerDirty && orbitSystem) {
      const bounds = layout.hero;
      const enabled = pointer && finePointer.matches && !reduced;
      const x = enabled ? clamp((pointer.x - layout.pageX - bounds.x) / Math.max(1, bounds.width)) * 2 - 1 : 0;
      const y = enabled ? clamp((pointer.y + window.scrollY - layout.pageY - bounds.y) / Math.max(1, bounds.height)) * 2 - 1 : 0;
      orbitSystem.style.setProperty('--orbit-shift-x', (x * 9).toFixed(2) + 'px');
      orbitSystem.style.setProperty('--orbit-shift-y', (y * 7).toFixed(2) + 'px');
      orbitSystem.style.setProperty('--orbit-rotate-x', (-y * 6).toFixed(2) + 'deg');
      orbitSystem.style.setProperty('--orbit-rotate-y', (x * 8).toFixed(2) + 'deg');
      hero.style.setProperty('--hero-light-x', ((x * .5 + .5) * 100).toFixed(1) + '%');
      hero.style.setProperty('--hero-light-y', ((y * .5 + .5) * 100).toFixed(1) + '%');
      if (crestWave) {
        const ob = layout.orbit || bounds;
        const ox = enabled ? clamp((pointer.x - layout.pageX - ob.x) / Math.max(1, ob.width)) * 2 - 1 : 0;
        const oy = enabled ? clamp((pointer.y + window.scrollY - layout.pageY - ob.y) / Math.max(1, ob.height)) * 2 - 1 : 0;
        crestWave.setPointer?.(ox, oy, Boolean(enabled));
      }
      pointerDirty = false;
    }
    // The scroll-driven paths stay untouched on pointer and crest frames.
    if (!scrollDirty) return;
    scrollDirty = false;
    const viewY = window.scrollY - layout.pageY;
    const height = Math.max(1, window.innerHeight);

    // Dynamic scroll progression across the hero stage (0 at top -> 1 leaving hero).
    const heroSpan = Math.max(260, layout.hero.height * .85);
    const nextHeroScroll = reduced ? 0 : clamp(window.scrollY / heroSpan);
    heroScrollProgress = nextHeroScroll;
    hero.style.setProperty('--hero-scroll', nextHeroScroll.toFixed(4));
    if (orbitSystem) orbitSystem.style.setProperty('--hero-scroll', nextHeroScroll.toFixed(4));
    if (!reduced && crestWave) {
      crestWave.setScroll?.(nextHeroScroll);
      if (crestInView()) schedule();
    }

    const focusY = viewY + height * .68;
    const cursor = atY(focusY);
    for (const node of [flow, bloom]) {
      node.setAttribute('stroke-dasharray', reduced ? 'none' : '1');
      node.setAttribute('stroke-dashoffset', reduced ? '0' : (1 - cursor.fraction).toFixed(5));
    }
    head.setAttribute('transform', `translate(${cursor.x.toFixed(2)} ${cursor.y.toFixed(2)})`);
    svg.style.setProperty('--water-head-opacity', reduced || focusY < layout.startY || focusY > layout.endY + 80 ? '0' : '.85');
    for (const point of layout.branches) {
      point.path.setAttribute('stroke-dasharray', reduced ? 'none' : '1');
      point.path.setAttribute('stroke-dashoffset', reduced ? '0' : (1 - clamp((focusY - point.y + 20) / 140)).toFixed(3));
    }
    for (const point of layout.points) {
      const arrival = clamp((focusY - point.y + 50) / 220);
      const ring = Math.sin(arrival * Math.PI);
      const scale = .72 + arrival * (layout.railX < 10 ? .7 : 1.55);
      const rot = arrival * 30;
      point.ripple.setAttribute('transform', `translate(${layout.railX} ${point.y.toFixed(1)}) rotate(${rot.toFixed(1)}) scale(${scale.toFixed(3)})`);
      point.ripple.style.opacity = reduced ? '0' : (ring * .44).toFixed(3);
      point.mark.setAttribute('opacity', reduced ? '.25' : (.18 + arrival * .72).toFixed(3));
    }
    if (reduced || (layout.surface.y + layout.surface.height > viewY && layout.surface.y < viewY + height)) {
      updateWave(reduced ? .5 : clamp((viewY + height * .9 - layout.surface.y) / (layout.surface.height + height * .42)));
    }
    // Smooth non-blocking scroll choreography for every Home section.
    for (const section of layout.sections) {
      const inBand = reduced || (section.y + section.height > viewY - 120 && section.y < viewY + height + 140);
      if (!inBand) continue;
      const enter = reduced ? 1 : smoothstep(clamp((viewY + height * .94 - section.y) / Math.min(340, height * .42)));
      const mid = section.y + Math.min(section.height * .48, height * .42);
      const focus = reduced ? .5 : clamp(1 - Math.abs(mid - (viewY + height * .52)) / Math.max(220, height * .72));
      const progress = reduced ? 1 : clamp((viewY + height * .82 - section.y) / Math.max(200, Math.min(section.height * .8, height * .85)));
      section.node.style.setProperty('--section-reveal', enter.toFixed(3));
      section.node.style.setProperty('--section-focus', focus.toFixed(3));
      section.node.style.setProperty('--section-progress', smoothstep(progress).toFixed(3));
    }
    const driftScale = layout.width < 640 ? 5 : 10;
    for (const bounds of layout.cards) {
      if (!reduced && !visibleCards.has(bounds.node)) continue;
      const distance = Math.max(-1, Math.min(1, (bounds.y + bounds.height / 2 - viewY - height / 2) / height));
      const enter = reduced ? 1 : smoothstep(clamp((viewY + height * .96 - bounds.y) / Math.min(280, height * .36)));
      const flowProgress = reduced ? 1 : smoothstep(clamp((viewY + height * .82 - bounds.y) / Math.max(160, bounds.height * .56)));
      bounds.node.style.setProperty('--life-enter', enter.toFixed(3));
      bounds.node.style.setProperty('--life-drift', reduced ? '0px' : (distance * driftScale).toFixed(2) + 'px');
      bounds.node.style.setProperty('--life-focus', reduced ? '.5' : (1 - Math.abs(distance)).toFixed(3));
      bounds.node.style.setProperty('--life-flow', flowProgress.toFixed(3));
    }
  };
  const schedule = () => {
    if (!frame && active() && (dirty || !preference.matches)) frame = window.requestAnimationFrame(render);
  };
  const invalidate = () => {
    dirty = true;
    scrollDirty = true;
    root.classList.toggle('is-home-active', active());
    if (!active()) {
      disposeCrestWave();
      if (frame) { window.cancelAnimationFrame(frame); frame = 0; }
    } else if (crestWave && crestVisible) {
      crestWave.wake?.();
    }
    schedule();
  };
  const syncMotion = () => {
    if (observer) observer.disconnect();
    observer = null;
    crestVisible = false;
    if (preference.matches) disposeCrestWave();
    visibleCards.clear();
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    root.classList.toggle('water-motion-reduced', preference.matches);
    if (story) story.classList.toggle('life-motion-ready', !preference.matches);
    if (family) family.classList.toggle('family-motion-ready', !preference.matches);
    pointer = null;
    pointerDirty = true;
    const targets = [...cards, root.querySelector('.landing-rhythm__intro'), hero, family].filter(Boolean);
    if (preference.matches || !window.IntersectionObserver) {
      targets.forEach(node => node.classList.add('is-life-revealed', 'is-life-in-view'));
      hero.classList.add('is-hero-in-view');
      if (family) family.classList.add('is-family-in-view');
    } else {
      observer = new window.IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.target === emblem) {
            const wasVisible = crestVisible;
            crestVisible = entry.isIntersecting && entry.intersectionRatio >= .15;
            if (crestVisible && !wasVisible) crestWave?.wake?.();
            continue;
          }
          if (entry.isIntersecting) entry.target.classList.add('is-life-revealed');
          if (entry.target === hero) hero.classList.toggle('is-hero-in-view', entry.isIntersecting);
          if (entry.target === family) family.classList.toggle('is-family-in-view', entry.isIntersecting);
          if (!cardSet.has(entry.target)) continue;
          entry.target.classList.toggle('is-life-in-view', entry.isIntersecting);
          if (entry.isIntersecting) visibleCards.add(entry.target);
          else visibleCards.delete(entry.target);
        }
        scrollDirty = true;
        schedule();
      }, { threshold: [.08, .15, .55] });
      targets.forEach(node => observer.observe(node));
      if (emblem && orbitSystem) observer.observe(emblem);
    }
    invalidate();
  };

  if (crestTrigger) {
    crestTrigger.addEventListener('click', event => {
      if (!active()) return;
      let nx = 0, ny = 0;
      if (layout?.orbit && event.clientX) {
        const ob = layout.orbit;
        nx = ((event.clientX - layout.pageX - ob.x) / Math.max(1, ob.width) - .5) * .88;
        ny = ((event.clientY + window.scrollY - layout.pageY - ob.y) / Math.max(1, ob.height) - .5) * .88;
      }
      triggerCrestPulse(nx, ny);
    });
  }
  for (const chip of crestChips) {
    const mode = chip.getAttribute('data-crest-mode');
    chip.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch' || !finePointer.matches || !active()) return;
      previewCrestMode = mode;
      applyCrestMode();
    }, { passive: true });
    chip.addEventListener('pointerleave', () => {
      if (previewCrestMode !== mode) return;
      previewCrestMode = '';
      applyCrestMode();
    }, { passive: true });
    chip.addEventListener('click', () => {
      if (!active()) return;
      lockedCrestMode = lockedCrestMode === mode ? '' : mode;
      previewCrestMode = '';
      applyCrestMode();
      triggerCrestPulse(mode === 'war' ? -0.22 : 0.22, mode === 'war' ? -0.18 : 0.18);
    });
  }

  const replay = root.querySelector('[data-war-replay]');
  if (replay) {
    let loading;
    let pendingControl;
    let nearReplay;
    const loadReplay = () => {
      loading ??= import('./home-war-replay.js?v=20261211-replay-view').then(({ mountWarReplay }) => {
        const activate = mountWarReplay(replay);
        nearReplay?.disconnect();
        replay.removeEventListener('click', handleReplayClick);
        if (pendingControl) activate(pendingControl);
        return true;
      }).catch(() => {
        loading = null;
        return false;
      });
      return loading;
    };
    const handleReplayClick = async event => {
      const control = event.target.closest('[data-war-control]');
      if (!control || replay.getAttribute('aria-busy') === 'true') return;
      pendingControl = control.dataset.warControl;
      replay.setAttribute('aria-busy', 'true');
      if (!await loadReplay()) {
        replay.dataset.beat = '2';
        replay.querySelector('[data-war-beat="0"]').hidden = true;
        replay.querySelector('[data-war-beat="2"]').hidden = false;
        replay.querySelector('[data-war-before]').hidden = true;
        replay.querySelector('[data-war-after]').hidden = false;
        replay.querySelector('[data-war-control="play"] b').textContent = 'Try replay again';
      }
      pendingControl = null;
      replay.removeAttribute('aria-busy');
    };
    replay.addEventListener('click', handleReplayClick);
    if (window.IntersectionObserver) {
      nearReplay = new window.IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        nearReplay.disconnect();
        loadReplay();
      }, { rootMargin: '160px 0px' });
      nearReplay.observe(replay);
    } else loadReplay();
  }

  const finder = root.querySelector('[data-clan-finder]');
  if (finder) {
    let loading = false;
    const loadFinder = async () => {
      if (loading) return;
      loading = true;
      try {
        const { mountClanFinder } = await import('./home-clan-finder.js?v=20261231-hex-polish');
        mountClanFinder(finder);
        finder.removeEventListener('focusin', loadFinder);
        finder.removeEventListener('change', loadFinder);
      } catch {
        finder.querySelector('[data-finder-title]').textContent = 'Find a fit on Discord';
        finder.querySelector('[data-finder-reason]').textContent = 'Share your player tag and goal on Discord.';
        finder.querySelector('[data-finder-actions]').hidden = false;
      } finally {
        loading = false;
      }
    };
    finder.addEventListener('focusin', loadFinder);
    finder.addEventListener('change', loadFinder);
  }

  if (orbitSystem) {
    hero.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch' || preference.matches || !finePointer.matches || !active()) return;
      pointer = { x: event.clientX, y: event.clientY };
      pointerDirty = true;
      schedule();
    }, { passive: true });
    hero.addEventListener('pointerleave', () => {
      if (!pointer) return;
      pointer = null;
      pointerDirty = true;
      schedule();
    }, { passive: true });
  }
  window.addEventListener('scroll', () => { scrollDirty = true; schedule(); }, { passive: true });
  window.addEventListener('resize', () => {
    if (shell.clientWidth !== lastWidth) dirty = true;
    scrollDirty = true;
    schedule();
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    root.classList.toggle('is-home-active', active());
    if (document.hidden) {
      if (frame) { window.cancelAnimationFrame(frame); frame = 0; }
    } else {
      crestWave?.wake?.();
      scrollDirty = true;
      schedule();
    }
  });
  if (preference.addEventListener) preference.addEventListener('change', syncMotion);
  else if (preference.addListener) preference.addListener(syncMotion);
  if (window.ResizeObserver) {
    const resize = new window.ResizeObserver(invalidate);
    resize.observe(shell);
    // Loading notices and header wrapping can move Home without resizing it.
    if (publicShell) resize.observe(publicShell);
  }
  if (window.MutationObserver && publicShell) {
    new window.MutationObserver(invalidate).observe(publicShell, { attributes: true, attributeFilter: ['data-active-view'] });
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(invalidate);
  window.addEventListener('pageshow', invalidate, { passive: true });
  syncMotion();
})();
