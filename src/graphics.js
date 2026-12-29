// Visual upgrades for render.js. Every technique here is separate and has its
// own flag, so any one of them can be turned off without touching the others.
// Nothing in this file affects physics, hit detection or netcode.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import * as P from "./physics.js";

const HIGH = {
  models: true, //    detailed ships, cratered moons, rocky debris, distant asteroid belt
  lighting: true, //  PBR materials lit by the star, plus bounced fill light
  star: true, //      animated star surface and swirling accretion disk
  sky: true, //       nebula and round stars
  boundary: true, //  arena edge that brightens as you get close to it
  particles: true, // engine trails, sparks, shockwaves, flash lighting
  speed: true, //     dust streaks and edge-only motion blur
  grade: true, //     tone mapping and color grade, always last
  belt: 700, dust: 420, skySize: 1024, msaa: 4, maxPixelRatio: 2, bloomScale: 1,
};

export const GRAPHICS_PRESETS = {
  high: HIGH,
  medium: { ...HIGH, belt: 300, dust: 220, skySize: 512, msaa: 2, maxPixelRatio: 1.5, bloomScale: 0.5 },
  low: { ...HIGH, belt: 0, dust: 100, skySize: 256, msaa: 0, maxPixelRatio: 1, bloomScale: 0.5, speed: false },
  classic: {
    models: false, lighting: false, star: false, sky: false, boundary: false, particles: false, speed: false, grade: false,
    belt: 0, dust: 0, skySize: 0, msaa: 0, maxPixelRatio: 2, bloomScale: 1,
  },
};

// "auto" picks medium on touch devices and high elsewhere. An object is
// treated as overrides on top of high.
export function resolveGraphics(quality = "auto") {
  if (quality && typeof quality === "object") return { ...HIGH, ...quality };
  if (GRAPHICS_PRESETS[quality]) return GRAPHICS_PRESETS[quality];
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  return touch ? GRAPHICS_PRESETS.medium : GRAPHICS_PRESETS.high;
}

const NOISE = /* glsl */ `
  float hash(vec3 p){ p = fract(p*vec3(.1031,.1030,.0973)); p += dot(p, p.yxz+33.33); return fract((p.x+p.y)*p.z); }
  float noise(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
    return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
               mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z); }
  float fbm(vec3 p){ float a=.5,s=0.; for(int i=0;i<OCT;i++){ s+=a*noise(p); p=p*2.03+17.1; a*=.5; } return s; }
`;

function radialSprite(stops, size = 128) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, color] of stops) grad.addColorStop(at, color);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// --- nebula -----------------------------------------------------------------
// Baked once into a cubemap, so the noise costs nothing per frame. The same
// cubemap then lights the ships (bounced light and metal reflections).
export function createSky(renderer, scene, size) {
  const target = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    defines: { OCT: 6 },
    uniforms: { seed: { value: new THREE.Vector3(Math.random() * 40, Math.random() * 40, Math.random() * 40) } },
    vertexShader: `varying vec3 d; void main(){ d=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec3 d; uniform vec3 seed; ${NOISE}
      void main(){
        vec3 p=normalize(d);
        vec3 q=p*1.7+seed;
        vec3 w=vec3(fbm(q),fbm(q+5.2),fbm(q+9.7));
        float cloud=fbm(q+2.2*w);
        float band=exp(-pow((p.y+.35*p.x-.15*(w.x-.5))*1.9,2.));
        float gas=smoothstep(.38,.86,cloud)*(.22+.95*band);
        float dust=smoothstep(.42,.72,fbm(q*2.3+w*1.6))*band;
        vec3 col=vec3(.0022,.0028,.0075);
        col+=gas*mix(vec3(.045,.035,.19),vec3(.21,.045,.20),smoothstep(.35,.65,w.y));
        col+=pow(gas,3.)*mix(vec3(.10,.26,.42),vec3(.55,.22,.12),smoothstep(.42,.6,w.z))*.7;
        col*=1.-.72*dust;
        gl_FragColor=vec4(col,1.);
      }`,
  });
  const bakeScene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 24), mat);
  bakeScene.add(mesh);
  const cam = new THREE.CubeCamera(0.1, 20, target);
  cam.update(renderer, bakeScene);
  mesh.geometry.dispose();
  mat.dispose();
  scene.background = target.texture;

  const count = 2600;
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const v = new THREE.Vector3();
  const tints = [[1, 1, 1], [0.65, 0.78, 1], [1, 0.8, 0.6], [0.8, 0.9, 1]];
  for (let i = 0; i < count; i++) {
    v.randomDirection().multiplyScalar(3000);
    pos.set([v.x, v.y, v.z], i * 3);
    const bright = Math.pow(Math.random(), 5);
    const t = tints[(Math.random() * tints.length) | 0];
    const b = 0.2 + bright * 0.7; // kept below the bloom threshold: tiny blooming dots turn into square halos
    col.set([t[0] * b, t[1] * b, t[2] * b], i * 3);
    sizes[i] = 1.5 + bright * 4.5;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("size", new THREE.BufferAttribute(sizes, 1));
  const stars = new THREE.Points(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { ratio: { value: renderer.getPixelRatio() } },
    vertexShader: `attribute float size; attribute vec3 color; uniform float ratio; varying vec3 c;
      void main(){ c=color; gl_PointSize=size*ratio; gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*position,1.); }`,
    fragmentShader: `varying vec3 c; void main(){ float r=length(gl_PointCoord-.5)*2.; gl_FragColor=vec4(c*smoothstep(1.,.1,r),1.); }`,
  }));
  stars.frustumCulled = false;
  scene.add(stars);
  return target.texture;
}

// --- light ------------------------------------------------------------------
// One hard key light at the star, and soft violet fill so the shaded side of a
// ship or moon never goes fully black: a hazard must stay visible.
export function createLighting(renderer, scene, skyTexture) {
  const key = new THREE.PointLight(0xffd2a0, 3.4, 0, 0); // decay 0: same strength across the whole arena
  scene.add(key);
  scene.add(new THREE.HemisphereLight(0x8fa8ff, 0x6a4a90, 1.6));
  if (skyTexture) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromCubemap(skyTexture).texture;
    pmrem.dispose();
  }
}

// --- star and disk ----------------------------------------------------------
export function createStar(scene) {
  const time = { value: 0 };
  const star = new THREE.Mesh(
    new THREE.SphereGeometry(P.WELL_RADIUS, 48, 32),
    new THREE.ShaderMaterial({
      defines: { OCT: 4 },
      uniforms: { time },
      vertexShader: `varying vec3 p; varying vec3 n; varying vec3 v;
        void main(){ p=normalize(position); vec4 m=modelViewMatrix*vec4(position,1.); n=normalMatrix*normal; v=-m.xyz; gl_Position=projectionMatrix*m; }`,
      fragmentShader: `varying vec3 p; varying vec3 n; varying vec3 v; uniform float time; ${NOISE}
        void main(){
          float w=fbm(p*3.+vec3(0,time*.10,0));
          float g=fbm(p*7.+w*2.6-vec3(time*.16));
          float cells=smoothstep(.28,.72,g);
          float rim=1.-max(dot(normalize(n),normalize(v)),0.);
          vec3 c=mix(vec3(.95,.20,.02),vec3(2.4,1.25,.36),cells);
          c+=vec3(1.6,.55,.12)*pow(rim,2.5);
          gl_FragColor=vec4(c,1.);
        }`,
    })
  );
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialSprite([[0, "rgba(255,190,110,0.85)"], [0.26, "rgba(255,150,70,0.42)"], [0.5, "rgba(255,95,50,0.12)"], [1, "rgba(120,30,60,0)"]]),
    blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
  }));
  glow.scale.setScalar(P.WELL_RADIUS * 6.4);

  const inner = P.WELL_RADIUS * 1.35;
  const outer = P.WELL_RADIUS * 4.2;
  const disk = new THREE.Mesh(
    new THREE.RingGeometry(inner, outer, 128, 1),
    new THREE.ShaderMaterial({
      side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      defines: { OCT: 4 },
      uniforms: { time, inner: { value: inner }, outer: { value: outer } },
      vertexShader: `varying vec2 p; void main(){ p=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      // Inner gas orbits faster than outer gas. Left alone that would wind the
      // pattern up forever, so two copies fade in and out half a cycle apart.
      fragmentShader: `varying vec2 p; uniform float time,inner,outer; ${NOISE}
        float layer(float r,float ph){ float a=-ph*7./pow(r,1.5); float c=cos(a),s=sin(a); vec2 q=mat2(c,-s,s,c)*p/inner;
          float rr=length(q); return fbm(vec3(q*1.5,rr*5.)); }
        void main(){
          float rad=length(p); float r=rad/inner; float t=(rad-inner)/(outer-inner);
          float a=fract(time*.05), b=fract(time*.05+.5);
          float n=mix(layer(r,b*20.*.35),layer(r,a*20.*.35),1.-abs(2.*a-1.));
          float rings=.65+.35*noise(vec3(r*16.,1.,1.));
          float dens=smoothstep(.30,.68,n)*rings;
          vec3 c=mix(vec3(2.1,1.15,.5),vec3(1.05,.32,.09),smoothstep(0.,.32,t));
          c=mix(c,vec3(.34,.12,.62),smoothstep(.34,.85,t));
          float fade=smoothstep(0.,.05,t)*pow(1.-t,1.5);
          gl_FragColor=vec4(c*dens*fade*1.25,1.);
        }`,
    })
  );
  disk.rotation.x = Math.PI / 2.6;
  scene.add(star, glow, disk);
  return (dt, elapsed) => {
    time.value += dt;
    star.scale.setScalar(1 + 0.012 * Math.sin(elapsed * 2.2));
    glow.scale.setScalar(P.WELL_RADIUS * (6.4 + 0.25 * Math.sin(elapsed * 1.5)));
  };
}

// --- models -----------------------------------------------------------------
function jsNoise(seed) {
  const h = (x, y, z) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed) * 43758.5453;
    return s - Math.floor(s);
  };
  const mix = (a, b, t) => a + (b - a) * t;
  const n = (x, y, z) => {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    let u = x - i, v = y - j, w = z - k;
    u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w);
    return mix(
      mix(mix(h(i, j, k), h(i + 1, j, k), u), mix(h(i, j + 1, k), h(i + 1, j + 1, k), u), v),
      mix(mix(h(i, j, k + 1), h(i + 1, j, k + 1), u), mix(h(i, j + 1, k + 1), h(i + 1, j + 1, k + 1), u), v), w);
  };
  return (x, y, z, oct = 4) => {
    let a = 0.5, s = 0;
    for (let o = 0; o < oct; o++) { s += a * n(x, y, z); x *= 2.03; y *= 2.03; z *= 2.03; a *= 0.5; }
    return s;
  };
}

// Real craters pushed into the geometry. Relief stays within about 6% of the
// physics radius, so what you see is still what you crash into.
export function buildMoon(radius, baseHex, darkHex, index, lit) {
  const fbm = jsNoise(index * 19.7 + 3);
  const craters = [];
  const c = new THREE.Vector3();
  for (let i = 0; i < 46; i++) {
    c.randomDirection();
    craters.push({ x: c.x, y: c.y, z: c.z, size: 0.07 + Math.pow(Math.random(), 2.6) * 0.36 });
  }
  const sample = (x, y, z) => {
    let h = (fbm(x * 2.2 + 9, y * 2.2, z * 2.2) - 0.47) * 0.05 + (fbm(x * 9, y * 9, z * 9, 3) - 0.44) * 0.016;
    let floor = 0;
    for (const k of craters) {
      const dot = x * k.x + y * k.y + z * k.z;
      if (dot < 0.8) continue;
      const d = Math.acos(Math.min(1, dot)) / k.size;
      if (d > 1.6) continue;
      const depth = k.size * 0.13;
      if (d < 1) { h -= (1 - d * d) * depth; floor = Math.max(floor, 1 - d * d); }
      h += Math.exp(-((d - 1) * (d - 1)) / 0.035) * depth * 0.55;
    }
    return { h: Math.max(-0.06, Math.min(0.055, h)), floor };
  };
  const geo = new THREE.SphereGeometry(1, 112, 72);
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  const base = new THREE.Color(baseHex), dark = new THREE.Color(darkHex), out = new THREE.Color();
  const p = new THREE.Vector3(), t1 = new THREE.Vector3(), t2 = new THREE.Vector3(), q = new THREE.Vector3(), up = new THREE.Vector3();
  const e = 0.02;
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).normalize();
    up.set(0, 1, 0);
    if (Math.abs(p.y) > 0.9) up.set(1, 0, 0);
    t1.crossVectors(up, p).normalize();
    t2.crossVectors(p, t1);
    const s = sample(p.x, p.y, p.z);
    q.copy(p).addScaledVector(t1, e).normalize();
    const dx = (sample(q.x, q.y, q.z).h - s.h) / e;
    q.copy(p).addScaledVector(t2, e).normalize();
    const dy = (sample(q.x, q.y, q.z).h - s.h) / e;
    q.copy(p).addScaledVector(t1, -dx * 1.6).addScaledVector(t2, -dy * 1.6).normalize();
    nor.setXYZ(i, q.x, q.y, q.z);
    const r = radius * (1 + s.h);
    pos.setXYZ(i, p.x * r, p.y * r, p.z * r);
    const tone = fbm(p.x * 3 + 4, p.y * 3, p.z * 3) * 1.1 + s.floor * 0.45 - s.h * 3;
    out.copy(base).lerp(dark, Math.max(0, Math.min(1, tone)));
    col.set([out.r, out.g, out.b], i * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(geo, lit
    ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 })
    : new THREE.MeshBasicMaterial({ vertexColors: true }));
  // Thin rim glow keeps the silhouette readable against dark sky.
  mesh.add(new THREE.Mesh(new THREE.SphereGeometry(radius * 1.09, 40, 28), rimMaterial(baseHex, 0.5)));
  return mesh;
}

function rimMaterial(color, strength, power = 2.2) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { color: { value: new THREE.Color(color) }, strength: { value: strength }, power: { value: power } },
    vertexShader: `varying vec3 n,v; void main(){ vec4 m=modelViewMatrix*vec4(position,1.); n=normalMatrix*normal; v=-m.xyz; gl_Position=projectionMatrix*m; }`,
    fragmentShader: `uniform vec3 color; uniform float strength,power; varying vec3 n,v;
      void main(){ float f=1.-max(dot(normalize(n),normalize(v)),0.); gl_FragColor=vec4(color*strength*pow(f,power)*smoothstep(1.,.72,f),1.); }`,
  });
}

let panelMaps = null;
function getPanelMaps() {
  if (panelMaps) return panelMaps;
  const S = 256;
  const make = (draw) => {
    const c = document.createElement("canvas");
    c.width = c.height = S;
    draw(c.getContext("2d"));
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  };
  const panels = [];
  for (let y = 0; y < S; y += 32) for (let x = 0; x < S;) {
    const w = 16 + ((Math.random() * 4) | 0) * 16;
    panels.push([x, y, w, 32, Math.random()]);
    x += w;
  }
  const map = make((g) => {
    for (const [x, y, w, h, r] of panels) {
      const v = 190 + r * 60;
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(x, y, w, h);
      g.strokeStyle = "rgba(20,24,34,0.75)";
      g.strokeRect(x + 0.5, y + 0.5, w, h);
    }
    // Paint worn through to bare metal along panel edges.
    for (let i = 0; i < 90; i++) {
      const p = panels[(Math.random() * panels.length) | 0];
      g.fillStyle = `rgba(255,255,255,${0.2 + Math.random() * 0.5})`;
      g.fillRect(p[0] + Math.random() * p[2], p[1] + (Math.random() < 0.5 ? 1 : 29), 2 + Math.random() * 7, 1.5);
    }
  });
  map.colorSpace = THREE.SRGBColorSpace;
  const rough = make((g) => {
    for (const [x, y, w, h, r] of panels) {
      const v = 90 + r * 110;
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(x, y, w, h);
    }
  });
  const bump = make((g) => {
    g.fillStyle = "#888";
    g.fillRect(0, 0, S, S);
    for (const [x, y, w, h, r] of panels) {
      const v = 120 + r * 40;
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(x + 1, y + 1, w - 2, h - 2);
    }
  });
  return (panelMaps = { map, rough, bump });
}

function wing(points, thickness, scaleUv) {
  const s = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, z)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thickness, bevelEnabled: true, bevelThickness: thickness * 0.5, bevelSize: thickness * 0.6, bevelSegments: 2 });
  g.translate(0, 0, -thickness / 2);
  g.rotateX(Math.PI / 2);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * scaleUv, uv.getY(i) * scaleUv);
  return g;
}

const plain = (g) => (g.index ? g.toNonIndexed() : g);

// Nose at -Z and engines at +Z, the same convention as render.js. Overall
// length and wingspan match the old model, so ships are as easy to hit as they look.
export function buildShipParts() {
  const R = P.SHIP_RADIUS;
  const profile = [[0, -2.0], [0.1, -1.82], [0.22, -1.4], [0.36, -0.8], [0.47, -0.1], [0.52, 0.5], [0.48, 1.1], [0.36, 1.6], [0.3, 1.75], [0, 1.75]];
  const fuselage = new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r * R, z * R)), 20);
  fuselage.rotateX(Math.PI / 2);
  fuselage.scale(1.12, 0.78, 1);

  const main = [[0.3, -0.5], [0.62, -0.32], [1.55, 0.95], [1.6, 1.35], [1.3, 1.32], [0.9, 1.05], [0.3, 1.2]].map(([x, z]) => [x * R, z * R]);
  const canard = [[0.2, -1.2], [0.62, -0.88], [0.62, -0.74], [0.25, -0.8]].map(([x, z]) => [x * R, z * R]);
  const mirror = (pts) => pts.map(([x, z]) => [-x, z]).reverse();
  const uvS = 1 / (R * 2.4);
  const hull = [fuselage, wing(main, 0.09 * R, uvS), wing(mirror(main), 0.09 * R, uvS), wing(canard, 0.05 * R, uvS), wing(mirror(canard), 0.05 * R, uvS)];
  const dark = [];
  const trim = [];
  for (const s of [1, -1]) {
    const pod = new THREE.CylinderGeometry(0.2 * R, 0.25 * R, 1.35 * R, 16);
    pod.rotateX(Math.PI / 2);
    pod.translate(s * 0.62 * R, 0.02 * R, 1.05 * R);
    dark.push(pod);
    const lip = new THREE.TorusGeometry(0.25 * R, 0.045 * R, 8, 20);
    lip.translate(s * 0.62 * R, 0.02 * R, 1.73 * R);
    dark.push(lip);
    const gun = new THREE.CylinderGeometry(0.045 * R, 0.06 * R, 1.0 * R, 8);
    gun.rotateX(Math.PI / 2);
    gun.translate(s * 1.02 * R, -0.03 * R, 0.0);
    dark.push(gun);
    const fin = wing([[0, 0.55 * R], [0.55 * R, 1.25 * R], [0.55 * R, 1.55 * R], [0, 1.45 * R]], 0.05 * R, uvS);
    fin.rotateZ(Math.PI / 2 - s * 0.38);
    fin.translate(s * 0.34 * R, 0.24 * R, 0);
    hull.push(fin);
    const strip = new THREE.BoxGeometry(0.05 * R, 0.06 * R, 1.35 * R);
    strip.rotateY(s * 0.63);
    strip.translate(s * 1.12 * R, 0.03 * R, 0.3 * R);
    trim.push(strip);
    const tip = new THREE.SphereGeometry(0.075 * R, 8, 6);
    tip.translate(s * 1.6 * R, 0, 1.18 * R);
    trim.push(tip);
  }
  const spine = new THREE.BoxGeometry(0.09 * R, 0.05 * R, 1.0 * R);
  spine.translate(0, 0.4 * R, 0.75 * R);
  trim.push(spine);

  const canopy = new THREE.SphereGeometry(0.3 * R, 20, 14);
  canopy.scale(0.82, 0.72, 2.1);
  canopy.translate(0, 0.24 * R, -0.62 * R);

  const flame = new THREE.ConeGeometry(0.2 * R, 1, 14, 1, true);
  flame.rotateX(Math.PI / 2);
  flame.translate(0, 0, 0.5); // base at the origin, so scaling Z stretches it backwards

  return { hull: mergeGeometries(hull.map(plain)), dark: mergeGeometries(dark.map(plain)), trim: mergeGeometries(trim.map(plain)), canopy, flame, shield: new THREE.SphereGeometry(R * 2.3, 28, 20) };
}

let engineGlowMap = null;
export function createDetailedShip(parts, hullColor, initialEngineColor, lit) {
  const R = P.SHIP_RADIUS;
  const { map, rough, bump } = getPanelMaps();
  engineGlowMap ??= radialSprite([[0, "rgba(255,255,255,1)"], [0.18, "rgba(255,255,255,0.75)"], [0.5, "rgba(255,255,255,0.14)"], [1, "rgba(255,255,255,0)"]], 64);
  const group = new THREE.Group();
  const team = new THREE.Color(hullColor);
  // Hull keeps the team color, and carries a little of it as self-light, so
  // friend or foe reads instantly even on the shaded side.
  const hullMat = lit
    ? new THREE.MeshStandardMaterial({ color: team.clone().lerp(new THREE.Color(0xffffff), 0.18), map, roughnessMap: rough, roughness: 0.75, bumpMap: bump, bumpScale: 1.5, metalness: 0.45, emissive: team, emissiveIntensity: 0.12, side: THREE.DoubleSide })
    : new THREE.MeshBasicMaterial({ color: team, map, side: THREE.DoubleSide });
  const darkMat = lit
    ? new THREE.MeshStandardMaterial({ color: 0x4a5162, roughness: 0.42, metalness: 0.85 })
    : new THREE.MeshBasicMaterial({ color: 0x3a4152 });
  const glassMat = lit
    ? new THREE.MeshStandardMaterial({ color: 0x0a1020, roughness: 0.08, metalness: 0.9, emissive: 0x16324a, emissiveIntensity: 0.6 })
    : new THREE.MeshBasicMaterial({ color: 0x101a2c });
  const trimMat = new THREE.MeshBasicMaterial({ color: team.clone().multiplyScalar(2.4) });
  group.add(new THREE.Mesh(parts.hull, hullMat), new THREE.Mesh(parts.dark, darkMat), new THREE.Mesh(parts.canopy, glassMat), new THREE.Mesh(parts.trim, trimMat));

  const shield = new THREE.Mesh(parts.shield, rimMaterial(0xbfe6ff, 0.75, 4.0));
  shield.visible = false;
  group.add(shield);

  let engineColor = initialEngineColor;
  const flameMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const glowMat = new THREE.SpriteMaterial({ map: engineGlowMap, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const flames = [], glows = [];
  for (const s of [1, -1]) {
    const f = new THREE.Mesh(parts.flame, flameMat);
    f.position.set(s * 0.62 * R, 0.02 * R, 1.74 * R);
    const g = new THREE.Sprite(glowMat);
    g.position.set(s * 0.62 * R, 0.02 * R, 1.86 * R);
    group.add(f, g);
    flames.push(f);
    glows.push(g);
  }
  let intensity = 0.3, overheated = false, invulnerable = false;
  const paint = () => {
    const c = new THREE.Color(overheated ? 0xff3d5a : engineColor);
    flameMat.color.copy(c).lerp(new THREE.Color(0xffffff), 0.25).multiplyScalar(0.9);
    glowMat.color.copy(c).multiplyScalar(0.75);
  };
  paint();
  const model = {
    group,
    thrusting: false,
    get trailColor() { return overheated ? 0xff3d5a : engineColor; },
    enginePositions: flames.map((f) => f.position),
    setInvulnerable(on) {
      if (on === invulnerable) return;
      invulnerable = on;
      shield.visible = on;
      if (lit) { hullMat.emissive.set(on ? 0xffffff : hullColor); hullMat.emissiveIntensity = on ? 0.4 : 0.12; }
      else hullMat.color.set(on ? 0xffffff : hullColor);
    },
    setThrusting(on) {
      model.thrusting = on;
      intensity += ((on ? 1 : 0.18) - intensity) * 0.15;
      const flicker = 0.88 + Math.random() * 0.24;
      for (const f of flames) f.scale.set(0.8 + intensity * 0.25, 0.8 + intensity * 0.25, R * (0.3 + intensity * 1.6) * flicker);
      for (const g of glows) g.scale.setScalar(R * (0.45 + intensity * 0.75) * flicker);
      flameMat.opacity = 0.2 + intensity * 0.5;
    },
    setOverheated(on) { if (on !== overheated) { overheated = on; paint(); } },
    setEngineColor(c) { if (c !== engineColor) { engineColor = c; paint(); } },
  };
  return model;
}

function rockGeometry(radius, detail) {
  const g = new THREE.IcosahedronGeometry(radius, detail);
  const f = jsNoise(Math.random() * 100);
  const a = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < a.count; i++) {
    v.fromBufferAttribute(a, i);
    const k = v.clone().normalize();
    v.multiplyScalar(0.72 + f(k.x * 1.7 + 7, k.y * 1.7, k.z * 1.7) * 0.62);
    a.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

export function buildDebrisCore(lit) {
  return {
    geometry: rockGeometry(P.DEBRIS_RADIUS * 1.05, 3),
    material: lit
      ? new THREE.MeshStandardMaterial({ color: 0x8a8376, roughness: 0.6, metalness: 0.55, flatShading: true, emissive: 0xff3a14, emissiveIntensity: 0.05 })
      : new THREE.MeshBasicMaterial({ color: 0x716c60 }),
  };
}

// Hundreds of rocks in one draw call. The belt sits well outside the arena
// wall, so it can never be mistaken for something you could hit.
export function createBelt(scene, count, lit) {
  if (!count) return () => {};
  const mat = lit ? new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true }) : new THREE.MeshBasicMaterial({ color: 0x555566 });
  const mesh = new THREE.InstancedMesh(rockGeometry(1, 2), mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 720 + (Math.random() + Math.random()) * 230;
    p.set(Math.cos(a) * r, (Math.random() + Math.random() - 1) * 70, Math.sin(a) * r);
    e.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    const k = 2 + Math.pow(Math.random(), 7) * 24;
    s.set(k, k * (0.6 + Math.random() * 0.5), k * (0.7 + Math.random() * 0.5));
    mesh.setMatrixAt(i, m.compose(p, q.setFromEuler(e), s));
    mesh.setColorAt(i, c.setHSL(0.06 + Math.random() * 0.06, 0.1 + Math.random() * 0.12, 0.05 + Math.random() * 0.07));
  }
  const tilt = new THREE.Group();
  tilt.rotation.set(0.2, 0, -0.14);
  tilt.add(mesh);
  mesh.frustumCulled = false;
  scene.add(tilt);
  return (dt) => { mesh.rotation.y += dt * 0.006; };
}

// --- arena edge -------------------------------------------------------------
export function createBoundary(scene) {
  const uniforms = { eye: { value: new THREE.Vector3() } };
  const src = new THREE.IcosahedronGeometry(P.ARENA_RADIUS, 23);
  const mesh = new THREE.LineSegments(new THREE.EdgesGeometry(src, 0), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms,
    vertexShader: `varying vec3 w; void main(){ w=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform vec3 eye; varying vec3 w;
      void main(){ float n=smoothstep(210.,20.,distance(eye,w)); gl_FragColor=vec4(vec3(.16,.42,1.)*(.02+n*n*.42),1.); }`,
  }));
  src.dispose();
  scene.add(mesh);
  return (cameraPos) => uniforms.eye.value.copy(cameraPos);
}

// --- particles --------------------------------------------------------------
// One fixed-size pool drawn in one call. When it is full the oldest particle
// is reused, so a busy fight can't slow the game down.
export function createParticles(scene, renderer, size = 1600) {
  const pos = new Float32Array(size * 3), col = new Float32Array(size * 3), data = new Float32Array(size * 2);
  const vel = new Float32Array(size * 3), life = new Float32Array(size), max = new Float32Array(size), scale = new Float32Array(size), drag = new Float32Array(size);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("data", new THREE.BufferAttribute(data, 2).setUsage(THREE.DynamicDrawUsage));
  const uniforms = { px: { value: 600 } };
  const points = new THREE.Points(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms,
    vertexShader: `attribute vec3 color; attribute vec2 data; uniform float px; varying vec3 c;
      void main(){ c=color*data.y; vec4 m=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*m;
        gl_PointSize=data.y<=0.?0.:clamp(data.x*px/max(1.,-m.z),0.,90.); }`,
    fragmentShader: `varying vec3 c; void main(){ float r=length(gl_PointCoord-.5)*2.; float a=max(0.,1.-r); gl_FragColor=vec4(c*a*a,1.); }`,
  }));
  points.frustumCulled = false;
  scene.add(points);
  let next = 0;
  const tint = new THREE.Color();
  function emit(x, y, z, vx, vy, vz, color, gain, s, l, d) {
    const i = next;
    next = (next + 1) % size;
    pos.set([x, y, z], i * 3);
    vel.set([vx, vy, vz], i * 3);
    tint.set(color);
    col.set([tint.r * gain, tint.g * gain, tint.b * gain], i * 3);
    scale[i] = s; life[i] = max[i] = l; drag[i] = d;
  }

  // Lights are created once and reused: adding a light mid-match would force
  // every material to recompile and cause a visible hitch.
  const lights = [0, 1, 2].map(() => {
    const l = new THREE.PointLight(0xffffff, 0, 320, 1.1);
    scene.add(l);
    return { l, t: 0, dur: 1, peak: 0 };
  });
  function flash(p, color, peak, dur) {
    const slot = lights.reduce((a, b) => (b.t < a.t ? b : a));
    slot.l.position.set(p.x, p.y, p.z);
    slot.l.color.set(color);
    slot.t = slot.dur = dur;
    slot.peak = peak;
  }

  const ringMap = radialSprite([[0, "rgba(255,255,255,0)"], [0.62, "rgba(255,255,255,0)"], [0.84, "rgba(255,255,255,0.9)"], [0.9, "rgba(255,255,255,0.25)"], [1, "rgba(255,255,255,0)"]], 128);
  const rings = [0, 1, 2, 3].map(() => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringMap, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    s.visible = false;
    scene.add(s);
    return { s, t: 0 };
  });

  const d = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
  return {
    flash,
    trail(model, dt) {
      if (!model.thrusting || !model.group.visible) return;
      model.trailDebt = Math.min(6, (model.trailDebt ?? 0) + dt * 55);
      model.group.updateMatrixWorld();
      while (model.trailDebt >= 1) {
        model.trailDebt -= 1;
        for (const p of model.enginePositions) {
          a.copy(p).applyMatrix4(model.group.matrixWorld);
          b.set(0, 0, 1).transformDirection(model.group.matrixWorld);
          const sp = 22 + Math.random() * 22;
          emit(a.x, a.y, a.z, b.x * sp + (Math.random() - 0.5) * 7, b.y * sp + (Math.random() - 0.5) * 7, b.z * sp + (Math.random() - 0.5) * 7, model.trailColor, 0.32, 3.0, 0.35 + Math.random() * 0.4, 1.2);
        }
      }
    },
    explode(p, color) {
      for (let i = 0; i < 90; i++) {
        d.randomDirection();
        const sp = 30 + Math.pow(Math.random(), 2) * 210;
        emit(p.x, p.y, p.z, d.x * sp, d.y * sp, d.z * sp, i % 3 ? color : 0xfff0d0, 2.6, 2 + Math.random() * 2.5, 0.5 + Math.random() * 0.9, 1.6);
      }
      for (let i = 0; i < 22; i++) {
        d.randomDirection();
        emit(p.x + d.x * 4, p.y + d.y * 4, p.z + d.z * 4, d.x * 26, d.y * 26, d.z * 26, i % 2 ? 0xff7a30 : color, 0.3, 24 + Math.random() * 18, 0.35 + Math.random() * 0.45, 1.5);
      }
      flash(p, color, 60, 0.5);
      const r = rings.reduce((x, y) => (y.t < x.t ? y : x));
      r.t = 0.6;
      r.s.visible = true;
      r.s.position.set(p.x, p.y, p.z);
      r.s.material.color.set(color);
    },
    update(dt) {
      uniforms.px.value = renderer.domElement.height * 0.65;
      for (let i = 0; i < size; i++) {
        if (life[i] <= 0) continue;
        life[i] -= dt;
        const k = Math.max(0, life[i] / max[i]);
        const f = Math.exp(-drag[i] * dt);
        const j = i * 3;
        vel[j] *= f; vel[j + 1] *= f; vel[j + 2] *= f;
        pos[j] += vel[j] * dt; pos[j + 1] += vel[j + 1] * dt; pos[j + 2] += vel[j + 2] * dt;
        data[i * 2] = scale[i] * (0.45 + 0.55 * k);
        data[i * 2 + 1] = k;
      }
      geo.attributes.position.needsUpdate = geo.attributes.color.needsUpdate = geo.attributes.data.needsUpdate = true;
      for (const s of lights) {
        s.t = Math.max(0, s.t - dt);
        s.l.intensity = s.peak * Math.pow(s.t / s.dur, 2);
      }
      for (const r of rings) {
        if (r.t <= 0) continue;
        r.t -= dt;
        const k = Math.max(0, r.t / 0.6);
        r.s.scale.setScalar(12 + (1 - k * k) * 130);
        r.s.material.opacity = k * 0.8;
        if (r.t <= 0) r.s.visible = false;
      }
    },
  };
}

// --- sense of speed ---------------------------------------------------------
// Dust that wraps around the camera and stretches along its motion. This is
// the main cue for how fast you are going, since open space has no ground.
export function createDust(scene, count) {
  const box = 260;
  const p = new Float32Array(count * 6), end = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const v = [Math.random() * box, Math.random() * box, Math.random() * box];
    p.set(v, i * 6);
    p.set(v, i * 6 + 3);
    end[i * 2 + 1] = 1;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(p, 3));
  geo.setAttribute("tail", new THREE.BufferAttribute(end, 1));
  const uniforms = { eye: { value: new THREE.Vector3() }, vel: { value: new THREE.Vector3() }, box: { value: box } };
  const mesh = new THREE.LineSegments(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms,
    vertexShader: `attribute float tail; uniform vec3 eye,vel; uniform float box; varying float a;
      void main(){ vec3 q=mod(position-eye+box*.5,box)-box*.5; float d=length(q);
        a=(1.-tail*.85)*smoothstep(box*.5,box*.3,d)*smoothstep(8.,30.,d)*clamp(length(vel)/160.,.0,1.);
        gl_Position=projectionMatrix*viewMatrix*vec4(q+eye+vel*tail*.035+vec3(.0,tail*.12,.0),1.); }`,
    fragmentShader: `varying float a; void main(){ gl_FragColor=vec4(vec3(.55,.68,1.)*a*.55,1.); }`,
  }));
  mesh.frustumCulled = false;
  scene.add(mesh);
  return (eye, velocity) => { uniforms.eye.value.copy(eye); uniforms.vel.value.copy(velocity); };
}

// --- final color ------------------------------------------------------------
// Runs last, on the finished image. The blur only touches the outer edge of
// the frame, so your target and crosshair always stay sharp.
export const GradeShader = {
  uniforms: { tDiffuse: { value: null }, speed: { value: 0 }, time: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float speed,time; varying vec2 vUv;
    void main(){
      vec2 c=vUv-.5; float r=length(c);
      vec3 col=texture2D(tDiffuse,vUv).rgb;
      float amt=speed*smoothstep(.3,.75,r)*.055;
      if(amt>.0005){ for(int i=1;i<7;i++) col+=texture2D(tDiffuse,vUv-c*amt*float(i)/6.).rgb; col/=7.; }
      float l=dot(col,vec3(.2126,.7152,.0722));
      col=mix(vec3(l),col,1.10);
      col+=mix(vec3(-.004,.002,.018),vec3(.022,.006,-.018),smoothstep(.12,.75,l));
      col=mix(col,col*col*(3.-2.*col),.28);
      col*=1.-.34*smoothstep(.42,.9,r);
      col+=(fract(sin(dot(vUv+time,vec2(12.9898,78.233)))*43758.5453)-.5)/200.;
      gl_FragColor=vec4(clamp(col,0.,1.),1.);
    }`,
};
