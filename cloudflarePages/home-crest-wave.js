// Living WebGL carapace, arcane mist, interactive 2.5D crest portal, and scroll-reactive tide.
// Optimized for single-pass mobile GPU efficiency (no atan/exp loops, adaptive tiering).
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
  uniform float uTime;
  uniform float uIntro;
  uniform float uDiscRadius;
  uniform float uMode;
  uniform float uQuality;
  uniform float uScroll;
  uniform float uScrollVel;
  uniform vec2 uPointer;
  uniform float uPointerActive;
  uniform vec2 uPulseOrigin;
  uniform float uPulseAge;
  uniform vec2 uPulse2Origin;
  uniform float uPulse2Age;
  varying mediump vec2 uv;

  float envelope(float d, float inner, float outer) {
    return 1. - smoothstep(inner, outer, abs(d));
  }

  // Exact regular hexagon grid: returns (cellCenterXY, distFromEdge, cellHash)
  vec4 hexGrid(vec2 p) {
    const vec2 s = vec2(1., 1.7320508);
    vec2 h = s * .5;
    vec2 a = mod(p, s) - h;
    vec2 b = mod(p - h, s) - h;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    vec2 id = p - gv;
    vec2 q = abs(gv);
    float d = max(dot(q, vec2(.5, .8660254)), q.x);
    float hash = fract(sin(dot(id, vec2(127.1, 311.7))) * 43758.5453);
    return vec4(id, .5 - d, hash);
  }

  // Lightweight 2-octave trigonometric fluid flow for arcane mist & tidal caustics
  float fluidWave(vec2 p, float t) {
    vec2 q = p * 5.0;
    q.x += sin(q.y * 1.15 - t * .72) * .60;
    q.y += cos(q.x * 1.05 + t * .52) * .50;
    float w1 = sin(q.x * 1.42 + q.y * .88 - t * .92);
    float w2 = cos(q.x * 2.05 - q.y * 1.82 + t * 1.18);
    return (w1 * .58 + w2 * .42) * .5 + .5;
  }

  void main() {
    vec2 p = uv - .5;
    float r2 = dot(p, p);
    if (r2 > .2401) discard; // r > 0.49
    float r = sqrt(r2);

    float discR = uDiscRadius;
    float scroll = clamp(uScroll, 0., 1.);
    float scrollEnergy = clamp(abs(uScrollVel), 0., 1.);
    float warBias = clamp(-uMode, 0., 1.);
    float familyBias = clamp(uMode, 0., 1.);

    vec3 limeCol = vec3(.839, .969, .427);
    vec3 emeraldCol = vec3(.19, .78, .59);
    vec3 cyanCol = vec3(.43, .92, .79);
    vec3 violetCol = vec3(.63, .34, .98);
    vec3 lavenderCol = vec3(.78, .66, 1.);
    vec3 amberCol = vec3(1., .79, .44);

    // As the user scrolls toward the water wave, tidal emerald-lime surges through the stage.
    vec3 primaryAccent = mix(limeCol, lavenderCol, familyBias * .76);
    primaryAccent = mix(primaryAccent, vec3(.88, 1., .52), warBias * .35);
    primaryAccent = mix(primaryAccent, mix(limeCol, cyanCol, .32), scroll * .55);
    vec3 secondaryAccent = mix(violetCol, emeraldCol, warBias * .74);
    secondaryAccent = mix(secondaryAccent, vec3(.72, .44, 1.), familyBias * .35);
    secondaryAccent = mix(secondaryAccent, emeraldCol, scroll * .62);

    // Up to 2 overlapping interactive shockwave pulses
    float pulse1 = 0.;
    float pulse1Outer = 0.;
    vec2 pulse1Dir = vec2(0., 1.);
    if (uPulseAge >= 0. && uPulseAge < 1.) {
      vec2 dp = p - uPulseOrigin;
      float d = length(dp);
      pulse1Dir = d > .001 ? dp / d : vec2(0., -1.);
      float rad = uPulseAge * .64;
      float fade = (1. - uPulseAge) * smoothstep(0., .06, uPulseAge);
      pulse1 = envelope(d - rad, .006, .045) * fade;
      pulse1Outer = envelope(d - rad, .012, .082) * fade;
    }

    float pulse2 = 0.;
    float pulse2Outer = 0.;
    vec2 pulse2Dir = vec2(0., 1.);
    if (uPulse2Age >= 0. && uPulse2Age < 1.) {
      vec2 dp = p - uPulse2Origin;
      float d = length(dp);
      pulse2Dir = d > .001 ? dp / d : vec2(0., -1.);
      float rad = uPulse2Age * .64;
      float fade = (1. - uPulse2Age) * smoothstep(0., .06, uPulse2Age);
      pulse2 = envelope(d - rad, .006, .045) * fade;
      pulse2Outer = envelope(d - rad, .012, .082) * fade;
    }

    // Dynamic scroll-scrubbed energy ring expanding cleanly from medallion to outer carapace
    float scrollRingRadius = mix(discR - .015, .455, scroll);
    float scrollRing = smoothstep(.01, .12, scroll) * (1. - smoothstep(.86, 1., scroll))
      * envelope(r - scrollRingRadius, .008, .056);

    float totalPulseOuter = min(1.15, pulse1Outer + pulse2Outer + scrollRing * .46 + scrollEnergy * .22);

    // Opening caustic sweep across the stage
    float introActive = step(.001, uIntro) * step(uIntro, .999);
    vec2 introNormal = vec2(.54, .84);
    vec2 introTangent = vec2(.84, -.54);
    float introAcross = dot(p, introTangent);
    float introDist = dot(p, introNormal) + .30 * introAcross * introAcross - mix(-.52, .56, uIntro);
    float introHalo = introActive * envelope(introDist, .018, .095) * sin(uIntro * 3.14159);

    // Light vector orbits smoothly with time and accelerates / sweeps down on scroll
    float lightPhase = uTime * .45 + scroll * 2.15;
    vec2 idleLight = vec2(cos(lightPhase) * .28, sin(lightPhase * .78) * .24 - .06 + scroll * .18);
    vec2 lightPos = mix(idleLight, uPointer * .40, uPointerActive);
    vec2 pDir = r > .0001 ? p / r : vec2(0., -1.);
    vec2 lDir = normalize(lightPos + vec2(.0001));
    float rimAlign = .5 + .5 * dot(pDir, lDir);
    float rimAlign2 = rimAlign * rimAlign;
    float rimAlign4 = rimAlign2 * rimAlign2;

    // Silky radial vignette guaranteed to hit exact 0.0 well before canvas edge
    float edgeFade = 1. - smoothstep(.27, .482, r);
    edgeFade = edgeFade * edgeFade;
    float outerMask = edgeFade * smoothstep(discR - .010, discR + .016, r);

    vec3 outRgb = vec3(0.);
    float outAlpha = 0.;

    // =========================================================================
    // OUTER FIELD: Scroll-Rotating Hexagonal Carapace, Arcane Mist & Caustics
    // =========================================================================
    if (r > discR - .012 && outerMask > .0005) {
      // Smooth scroll-driven carapace rotation + radial expansion like an opening iris
      float rotAngle = scroll * .52; // ~30 deg rotation across scroll
      float cs = cos(rotAngle);
      float sn = sin(rotAngle);
      vec2 rotP = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs);
      float hexScale = mix(13.0, 10.6, scroll);

      vec2 hexSample = rotP - (pulse1Dir * pulse1Outer * .009 + pulse2Dir * pulse2Outer * .009);
      vec4 hx = hexGrid(hexSample * hexScale);
      vec2 cellPos = hx.xy / hexScale;
      float hexEdgeDist = hx.z;
      float cellHash = hx.w;

      float hexLine = 1. - smoothstep(.008, .034, hexEdgeDist);
      float hexBevel = (1. - smoothstep(.030, .105, hexEdgeDist)) * smoothstep(.006, .030, hexEdgeDist);

      // Slow ambient tide + direct scroll-driven vertical energy sweep through hex plates
      float tideSin = .5 + .5 * sin(dot(cellPos, vec2(.58, .81)) * 7.2 - uTime * .85 - scroll * 5.2 + cellHash * 1.8);
      float tide2 = tideSin * tideSin;
      float tide = tide2 * tide2;

      vec2 ptrPos = uPointer * .40;
      vec2 rotPtr = vec2(ptrPos.x * cs - ptrPos.y * sn, ptrPos.x * sn + ptrPos.y * cs);
      vec2 dCellPtr = cellPos - rotPtr;
      vec2 dPixPtr = rotP - rotPtr;
      float cursorCell = uPointerActive * max(0., 1. - dot(dCellPtr, dCellPtr) * 14.0);
      cursorCell *= cursorCell;
      float cursorExact = uPointerActive * max(0., 1. - dot(dPixPtr, dPixPtr) * 20.0);
      cursorExact *= cursorExact;

      vec2 rotIdle = vec2(idleLight.x * cs - idleLight.y * sn, idleLight.x * sn + idleLight.y * cs);
      vec2 dCellIdle = cellPos - rotIdle * 1.15;
      float idleSpot = (1. - uPointerActive * .65) * max(0., 1. - dot(dCellIdle, dCellIdle) * 11.0);
      idleSpot *= idleSpot;

      float pulseHex = totalPulseOuter * (.78 + .48 * cellHash) + introHalo * .95;

      // Vertical chromatic tide rises higher up the carapace as you scroll toward the water
      float verticalMix = smoothstep(-.24 - scroll * .28, .26 - scroll * .14, p.y);
      vec3 hexTint = mix(secondaryAccent, primaryAccent, verticalMix * .74 + tide * .26);
      hexTint = mix(hexTint, primaryAccent, clamp(cursorCell + pulseHex * .55, 0., 1.));

      float baseHex = .15 + .08 * cellHash + .22 * tide + .20 * idleSpot + scroll * .09;
      float activeHex = cursorCell * .64 + cursorExact * .34 + pulseHex * .74;
      float lineGlow = hexLine * min(1.15, baseHex + activeHex) * outerMask;
      float facetGlow = hexBevel * min(.52, .05 + .09 * tide + .11 * idleSpot + scrollRing * .18 + cursorCell * .22 + pulseHex * .20) * outerMask;

      outRgb += hexTint * (lineGlow * .98 + facetGlow * .74);

      // Volumetric Arcane Elixir Plume (top) & Tidal Caustic Wake (bottom, surging on scroll)
      float flowT = uTime * .82 + scroll * 2.8;
      float mistFlow = fluidWave(vec2(p.x, p.y + uTime * .055 - scroll * .28), flowT);
      float mistFlow2 = fluidWave(vec2(p.x * 1.32 + .7, p.y * 1.12 - uTime * .04 - scroll * .34), uTime * .60 + scroll * 2.2);

      float upperBand = smoothstep(.10, -.36, p.y) * max(0., 1. - abs(p.x) * 3.1);
      float elixirWisp = mistFlow * mistFlow * upperBand * outerMask * (.56 + .28 * familyBias) * (1. - scroll * .35);
      outRgb += mix(violetCol, lavenderCol, mistFlow2) * elixirWisp * .92;

      float lowerBand = smoothstep(-.06 - scroll * .22, .38, p.y) * max(0., 1. - abs(p.x) * (2.7 - scroll * .65));
      float caustic = mistFlow2 * mistFlow2 * lowerBand * outerMask * (.54 + .32 * warBias + scroll * .55 + scrollEnergy * .28);
      outRgb += mix(emeraldCol, limeCol, caustic) * caustic * .96;

      // Soft ambient breathing halo right around the medallion
      float haloDist = max(0., r - discR);
      float haloBand = max(0., 1. - haloDist * 6.5);
      haloBand = haloBand * haloBand * smoothstep(discR - .006, discR + .005, r) * edgeFade;
      vec3 haloCol = mix(secondaryAccent, primaryAccent, verticalMix);
      outRgb += haloCol * haloBand * (.30 + .12 * mistFlow + .20 * rimAlign2 + scroll * .14);

      // Crisp expanding shockwave & scroll-scrubbed ring across outer carapace
      if (totalPulseOuter > .001) {
        vec3 waveCol = mix(primaryAccent, lavenderCol, .35 + .35 * familyBias - scroll * .25);
        outRgb += waveCol * (pulse1 + pulse2 + scrollRing * .36) * .54 * outerMask;
      }

      // Drifting bioluminescent & torch-amber citadel motes (accelerated / pulled down on scroll)
      if (r < .455) {
        float moteCount = uQuality > .5 ? 8. : 5.;
        for (int i = 0; i < 8; i++) {
          float fi = float(i);
          if (fi >= moteCount) break;
          float seed = fract(sin(fi * 91.7 + 13.3) * 43758.5453);
          float life = fract(uTime * (.052 + seed * .042) + scroll * (.28 + seed * .18) + seed * 5.17);
          float angle = fi * 2.39996 + (uTime * (.075 + seed * .045) + scroll * .95) * (mod(fi, 2.) > .5 ? 1. : -1.);
          float radM = mix(discR + .028, .43, fract(seed * 3.7 + life * .28 + scroll * .12));
          vec2 mPos = vec2(cos(angle), sin(angle)) * radM;
          mPos.y -= (life - .5) * .08 - scroll * .055;

          vec2 fromPtr = mPos - ptrPos;
          float pNear = max(0., 1. - dot(fromPtr, fromPtr) * 18.0);
          mPos += normalize(fromPtr + vec2(.001)) * uPointerActive * pNear * .016;

          float md = length(p - mPos);
          float core = max(0., 1. - md * 92.0);
          float halo = max(0., 1. - md * 28.0);
          float spark = core * core * core * 1.15 + halo * halo * .24;
          float fadeLife = sin(life * 3.14159);
          vec3 moteCol = mod(fi, 3.) < .5 ? primaryAccent : (mod(fi, 3.) < 1.5 ? lavenderCol : amberCol);
          outRgb += moteCol * spark * fadeLife * outerMask * (1. + totalPulseOuter * .95 + scrollEnergy * .65);
        }
      }
    }

    // =========================================================================
    // REFINED JEWEL RIM SEAL (Tracks light & charges with scroll)
    // =========================================================================
    float rimDist = abs(r - discR);
    float rimThin = max(0., 1. - rimDist * 145.0);
    rimThin = rimThin * rimThin;
    float rimSoft = max(0., 1. - rimDist * 42.0);
    rimSoft = rimSoft * rimSoft;
    float specArc = rimAlign4 * (.58 + .55 * uPointerActive + scroll * .35);
    vec3 rimColor = mix(secondaryAccent, primaryAccent, rimAlign2);
    rimColor = mix(rimColor, vec3(.96, 1., .92), specArc * .52);
    vec3 rimLight = rimColor * (rimThin * (.28 + specArc * .68 + totalPulseOuter * .52) + rimSoft * (.09 + specArc * .15));

    // =========================================================================
    // INSIDE MEDALLION: 2.5D Relief Parallax, Smoke Shimmer & Scroll/Tap Refraction
    // =========================================================================
    float discMask = 1. - smoothstep(discR - .004, discR + .0015, r);
    vec3 innerRgb = vec3(0.);
    float innerAlpha = 0.;

    if (discMask > .001) {
      vec2 discLocal = p / discR;
      float localR2 = dot(discLocal, discLocal);
      float localR = sqrt(localR2);
      vec2 baseImgUv = vec2(.5, .483) + discLocal * (.5 / 1.105);

      // Opening caustic refraction wave
      float introWake = 0.;
      float introLip = 0.;
      float introEcho = 0.;
      vec2 introBend = vec2(0.);
      if (introActive > .5) {
        float srcRim = envelope(length(baseImgUv - vec2(.5, .483)) - .438, .014, .052);
        float faceApprox = 1. - smoothstep(.52, 1.05, length((discLocal - vec2(0., .04)) / vec2(.56, .60)));
        float aAcross = dot(discLocal * .5, introTangent);
        float d = dot(discLocal * .5, introNormal) + .26 * aAcross * aAcross - mix(-.58, .62, uIntro) + .032 * srcRim + .014 * faceApprox;
        introWake = envelope(d + .02, .022, .112);
        if (introWake > .001) {
          float strength = .52 + .24 * faceApprox + .28 * srcRim;
          float lens = sin((d + .01) * 50.) * introWake * strength;
          float shear = sin(aAcross * 20. + d * 40.) * introWake;
          introBend = introNormal * lens * .022 + introTangent * shear * .0036;
          introLip = envelope(d - .012, .0015, .013);
          introEcho = envelope(d + .046, .001, .015);
        }
      }

      // Dynamic scroll-scrubbed caustic band gliding smoothly across the medallion
      float scrollBandDist = discLocal.y + .18 * discLocal.x * discLocal.x - mix(-1.25, 1.25, scroll);
      float scrollWake = smoothstep(.015, .10, scroll) * (1. - smoothstep(.88, 1., scroll))
        * envelope(scrollBandDist, .04, .28) * (.32 + .68 * scrollEnergy);
      float scrollLip = scrollWake * envelope(scrollBandDist, .005, .055);
      vec2 scrollBend = vec2(0., sin(scrollBandDist * 26.) * scrollWake * .011);

      // Interactive tap/click refractive shockwave inside medallion
      float tapWave = 0.;
      float tapLip = 0.;
      vec2 tapBend = vec2(0.);
      if (pulse1 > .001) {
        float ripple = sin((length(p - uPulseOrigin) - uPulseAge * .64) * 112.) * pulse1;
        tapBend += pulse1Dir * ripple * .022;
        tapWave = max(tapWave, pulse1);
        tapLip = max(tapLip, pulse1 * pulse1);
      }
      if (pulse2 > .001) {
        float ripple = sin((length(p - uPulse2Origin) - uPulse2Age * .64) * 112.) * pulse2;
        tapBend += pulse2Dir * ripple * .022;
        tapWave = max(tapWave, pulse2);
        tapLip = max(tapLip, pulse2 * pulse2);
      }

      float anyRefraction = clamp(max(max(introWake, tapWave), scrollWake), 0., 1.);

      // Spherical dome normal for subtle glass sheen & iridescent fresnel edge
      float domeZ = sqrt(max(.06, 1. - min(.94, localR2)));
      vec3 N = normalize(vec3(discLocal * .70, domeZ));
      vec3 L = normalize(vec3(lightPos * 2.3, 1.38));
      vec3 H = normalize(L + vec3(0., 0., 1.));
      float ndh = max(0., dot(N, H));
      float ndh2 = ndh * ndh;
      float ndh4 = ndh2 * ndh2;
      float ndh8 = ndh4 * ndh4;
      float spec = ndh8 * ndh8 * ndh4;
      float f1 = 1. - N.z;
      float fresnel = f1 * f1 * f1;

      if (uQuality > .5 || anyRefraction > .005) {
        vec2 sampleUv = baseImgUv;
        float parallaxMag = uQuality > .5 ? max(uPointerActive, scroll * .55) : 0.;

        float faceMask = 1. - smoothstep(.35, .86, length((discLocal - vec2(0., .06)) / vec2(.56, .62)));
        vec3 probe = texture2D(artwork, clamp(baseImgUv, .01, .99)).rgb;
        float greenPop = clamp((probe.g - max(probe.r, probe.b) * .82) * 3.0, 0., 1.) * faceMask;
        float smokeMask = clamp(((probe.r + probe.b) * .52 - probe.g) * 2.6, 0., 1.)
          * smoothstep(.24, .88, abs(discLocal.y)) * (1. - smoothstep(.36, .66, abs(discLocal.x)))
          * (1. - smoothstep(.78, .92, localR));

        if (uQuality > .5) {
          float depth = mix(-.55, 1.0, clamp(faceMask * .55 + greenPop * .65, 0., 1.));
          vec2 combinedParallax = uPointer * uPointerActive + vec2(0., scroll * .55);
          sampleUv -= combinedParallax * depth * .014;
          vec2 smokeDrift = vec2(
            sin(baseImgUv.y * 22. - uTime * 1.45 - scroll * 4.5 + baseImgUv.x * 8.) * .0034,
            cos(baseImgUv.x * 16. - uTime * 1.1 - scroll * 3.2) * .0024
          );
          sampleUv += smokeDrift * smokeMask;
        }

        vec2 refracted = clamp(sampleUv + introBend + tapBend + scrollBend, .005, .995);
        vec3 texCol = texture2D(artwork, refracted).rgb;

        float fringe = introLip * .0065 + tapLip * .0075 + scrollLip * .005 + anyRefraction * .0025;
        if (fringe > .0004) {
          vec2 fDir = tapWave > introWake ? pulse1Dir : (scrollWake > introWake ? vec2(0., 1.) : introNormal);
          texCol.r = texture2D(artwork, clamp(refracted + fDir * fringe, .005, .995)).r;
          texCol.b = texture2D(artwork, clamp(refracted - fDir * fringe, .005, .995)).b;
        }

        if (uQuality > .5) {
          float warmTorch = clamp((texCol.r - texCol.b) * texCol.g * 2.4, 0., 1.);
          texCol += amberCol * warmTorch * (.04 + .03 * sin(uTime * 1.9 + localR * 5.));
        }

        float shimmer = .8 + .2 * sin(introAcross * 26. + localR * 12.);
        texCol = mix(texCol, vec3(.86, .98, 1.), introLip * .36 * shimmer);
        texCol = mix(texCol, primaryAccent, tapLip * .32 + scrollLip * .24);
        texCol = mix(texCol, lavenderCol, introEcho * .16);

        float fullCover = uQuality > .5 ? max(anyRefraction, max(parallaxMag * .95, smokeMask * .88)) : anyRefraction;
        innerAlpha = discMask * clamp(fullCover, 0., 1.);
        innerRgb = texCol * innerAlpha;
      }

      vec3 glassHighlight = mix(vec3(.92, .98, 1.), primaryAccent, .40) * spec * (.09 + .13 * uPointerActive + scroll * .10);
      vec3 edgeIridescence = mix(secondaryAccent, primaryAccent, rimAlign) * fresnel * (.12 + .16 * uPointerActive + totalPulseOuter * .30);
      innerRgb += (glassHighlight + edgeIridescence) * discMask;
    }

    vec3 finalRgb = innerRgb + outRgb + rimLight;
    float finalAlpha = clamp(innerAlpha + outAlpha, 0., 1.);
    gl_FragColor = vec4(finalRgb, finalAlpha);
  }
`;

const introStart = 60;
const introDuration = 1280;
const pulseDuration = 1120;
const ease = v => v * v * (3 - 2 * v);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function detectLowPower() {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches || window.matchMedia?.('(max-width: 640px)').matches;
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const lowCores = typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 4;
  const lowMem = typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0 && nav.deviceMemory <= 4;
  const saveData = Boolean(nav.connection?.saveData);
  return Boolean(coarse || lowCores || lowMem || saveData);
}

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
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      gl.deleteProgram(program);
      return null;
    }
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
  const gl = canvas.getContext('webgl', {
    antialias: false,
    depth: false,
    stencil: false,
    alpha: true,
    premultipliedAlpha: true,
    powerPreference: 'default',
  });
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

  const uniforms = {
    time: gl.getUniformLocation(program, 'uTime'),
    intro: gl.getUniformLocation(program, 'uIntro'),
    discRadius: gl.getUniformLocation(program, 'uDiscRadius'),
    mode: gl.getUniformLocation(program, 'uMode'),
    quality: gl.getUniformLocation(program, 'uQuality'),
    scroll: gl.getUniformLocation(program, 'uScroll'),
    scrollVel: gl.getUniformLocation(program, 'uScrollVel'),
    pointer: gl.getUniformLocation(program, 'uPointer'),
    pointerActive: gl.getUniformLocation(program, 'uPointerActive'),
    pulseOrigin: gl.getUniformLocation(program, 'uPulseOrigin'),
    pulseAge: gl.getUniformLocation(program, 'uPulseAge'),
    pulse2Origin: gl.getUniformLocation(program, 'uPulse2Origin'),
    pulse2Age: gl.getUniformLocation(program, 'uPulse2Age'),
  };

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

  gl.clearColor(0, 0, 0, 0);

  canvas.className = 'crest-wave-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  orbitSystem.appendChild(canvas);
  orbitSystem.classList.add('has-crest-stage');

  const medallion = emblem.closest('.crest-stage__medallion') || emblem;
  let lowPower = detectLowPower();
  let hasSize = false;
  let discRadius = 0.25;
  let startTime;
  let lastDrawTime = 0;
  let slowFrames = 0;
  let targetPointerX = 0;
  let targetPointerY = 0;
  let pointerX = 0;
  let pointerY = 0;
  let targetPointerActive = 0;
  let pointerActive = 0;
  let targetMode = 0;
  let mode = 0;
  let targetScroll = 0;
  let scroll = 0;
  let scrollVel = 0;
  let activeUntil = 0;
  const pulses = [
    { x: 0, y: 0, start: -1e9 },
    { x: 0, y: 0, start: -1e9 },
  ];
  let nextPulseSlot = 0;

  function resize() {
    const stageSize = Math.min(orbitSystem.offsetWidth || 0, orbitSystem.offsetHeight || 0);
    const medallionSize = medallion.offsetWidth || emblem.offsetWidth || 0;
    hasSize = stageSize > 0 && medallionSize > 0;
    if (!hasSize) return;

    const cssSize = stageSize * 1.16;
    discRadius = clamp((medallionSize * 0.5) / cssSize, 0.18, 0.36);
    const maxPixels = lowPower ? 360 : 620;
    const maxDpr = lowPower ? 1.2 : 1.55;
    const density = Math.min(window.devicePixelRatio || 1, maxDpr, maxPixels / cssSize);
    const px = Math.max(128, Math.round(cssSize * density));
    if (canvas.width !== px) canvas.width = px;
    if (canvas.height !== px) canvas.height = px;
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function setPointer(x, y, active) {
    targetPointerX = clamp(x, -1, 1);
    targetPointerY = clamp(y, -1, 1);
    targetPointerActive = active ? 1 : 0;
    if (active) activeUntil = performance.now() + 10000;
  }

  function setMode(nextMode) {
    const value = nextMode === 'war' ? -1 : nextMode === 'family' ? 1 : 0;
    targetMode = value;
    activeUntil = performance.now() + 10000;
  }

  function setScroll(nextScroll) {
    const clamped = clamp(nextScroll, 0, 1);
    const delta = clamped - targetScroll;
    if (Math.abs(delta) > 0.0005) {
      targetScroll = clamped;
      scrollVel = clamp(scrollVel + Math.abs(delta) * 5.5, 0, 1);
      activeUntil = performance.now() + 5000;
    }
  }

  function pulse(nx = 0, ny = 0) {
    const now = performance.now();
    const slot = pulses[nextPulseSlot];
    nextPulseSlot = (nextPulseSlot + 1) % pulses.length;
    slot.x = clamp(nx, -0.35, 0.35);
    slot.y = clamp(ny, -0.35, 0.35);
    slot.start = now;
    activeUntil = now + 10000;
  }

  function wake() {
    activeUntil = performance.now() + 10000;
    lastDrawTime = 0;
  }

  function draw(time) {
    if (!hasSize || gl.isContextLost()) return false;
    startTime ??= time;
    if (!activeUntil) activeUntil = time + (lowPower ? 9000 : 18000);

    const elapsed = time - startTime;
    const introRaw = elapsed < introStart ? 0 : clamp((elapsed - introStart) / introDuration, 0, 1);
    const introActive = introRaw > 0 && introRaw < 1;

    const p0Age = (time - pulses[0].start) / pulseDuration;
    const p1Age = (time - pulses[1].start) / pulseDuration;
    const hasPulse = (p0Age >= 0 && p0Age < 1) || (p1Age >= 0 && p1Age < 1);
    const scrollMoving = Math.abs(targetScroll - scroll) > 0.002 || scrollVel > 0.015;

    // On mobile/low-power, cap idle ambient to ~28fps and settle after idle,
    // while keeping scroll morphs, opening sweep, and tap ripples crisp.
    if (lowPower && !introActive && !hasPulse && !scrollMoving) {
      if (time > activeUntil) return false;
      if (lastDrawTime && time - lastDrawTime < 34) return true;
    }

    if (!lowPower && lastDrawTime) {
      const dt = time - lastDrawTime;
      if (dt > 55 && dt < 280) {
        slowFrames++;
        if (slowFrames >= 14) {
          lowPower = true;
          resize();
        }
      } else if (dt <= 34 && slowFrames > 0) {
        slowFrames--;
      }
    }

    const dtSec = lastDrawTime ? clamp((time - lastDrawTime) * 0.001, 0.001, 0.08) : 0.016;
    lastDrawTime = time;

    const smooth = 1 - Math.exp(-dtSec * 8.5);
    const modeSmooth = 1 - Math.exp(-dtSec * 5.5);
    const scrollSmooth = 1 - Math.exp(-dtSec * 12.0);
    pointerX += (targetPointerX - pointerX) * smooth;
    pointerY += (targetPointerY - pointerY) * smooth;
    pointerActive += (targetPointerActive - pointerActive) * smooth;
    mode += (targetMode - mode) * modeSmooth;
    scroll += (targetScroll - scroll) * scrollSmooth;
    scrollVel *= Math.exp(-dtSec * 4.5);
    if (scrollVel < 0.002) scrollVel = 0;

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uniforms.time, (elapsed * 0.001) % 600);
    gl.uniform1f(uniforms.intro, introRaw > 0 && introRaw < 1 ? ease(introRaw) : 0);
    gl.uniform1f(uniforms.discRadius, discRadius);
    gl.uniform1f(uniforms.mode, mode);
    gl.uniform1f(uniforms.quality, lowPower ? 0 : 1);
    gl.uniform1f(uniforms.scroll, scroll);
    gl.uniform1f(uniforms.scrollVel, scrollVel);
    gl.uniform2f(uniforms.pointer, pointerX, pointerY);
    gl.uniform1f(uniforms.pointerActive, pointerActive);
    gl.uniform2f(uniforms.pulseOrigin, pulses[0].x, pulses[0].y);
    gl.uniform1f(uniforms.pulseAge, p0Age >= 0 && p0Age < 1 ? ease(p0Age) : -1);
    gl.uniform2f(uniforms.pulse2Origin, pulses[1].x, pulses[1].y);
    gl.uniform1f(uniforms.pulse2Age, p1Age >= 0 && p1Age < 1 ? ease(p1Age) : -1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (!canvas.classList.contains('is-ready')) canvas.classList.add('is-ready');
    return true;
  }

  function dispose() {
    orbitSystem.classList.remove('has-crest-stage');
    canvas.remove();
    release();
  }

  return { resize, draw, dispose, setPointer, setMode, setScroll, pulse, wake };
}
