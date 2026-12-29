import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import * as P from "./physics.js";
import * as G from "./graphics.js";

const TRAJECTORY_PREVIEW_TICKS = 120; // ~4s forward, purely visual -- never affects the real shot

// Colors are deliberately punchy/saturated (not physically toned-down) --
// UnrealBloomPass's threshold means only bright, saturated materials glow,
// so the "which things read as energy/light sources" palette choice here is
// what actually drives the bloom look, not scene lighting (there is none;
// everything gameplay-relevant is self-lit MeshBasicMaterial, same reasoning
// as the original build -- see the r155+ physical-light-units note below).
const OWN_COLOR = 0x5be8ff;
const DEFAULT_ENEMY_COLOR = 0xff3d5a;
// A red-green-colorblind-safe alternative to DEFAULT_ENEMY_COLOR -- a
// distinctly orange hue reads clearly against OWN_COLOR's cyan/blue for
// protanopia/deuteranopia (the two most common forms), unlike red vs. blue
// which the rarer tritanopia can also confuse. Opted into via Settings,
// not auto-detected (there's no reliable way to detect colorblindness from
// the browser).
const COLORBLIND_ENEMY_COLOR = 0xff8c1a;
const WELL_COLOR = 0xffb454;
const PICKUP_COLORS = { speed: 0xffe066, shield: 0x4fd1ff, vent: 0xff7a3d };
const DEBRIS_COLOR = 0x716c60;
const DEBRIS_GLOW_COLOR = 0xff5a3d; // a faint hot-metal rim, so it reads as a hazard, not just inert rock

function makeCanvasTexture(size, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  draw(ctx, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// A cheap equirectangular-style gradient + soft color blobs + baked dust,
// mapped onto the inside of a giant BackSide sphere -- a standard low-cost
// skybox trick that avoids fetching any external texture asset (keeping the
// same zero-external-asset ethos as the inline SVG favicon).
function makeNebulaTexture() {
  return makeCanvasTexture(512, (ctx, size) => {
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, "#050308");
    grad.addColorStop(0.32, "#140b2e");
    grad.addColorStop(0.5, "#2c1656");
    grad.addColorStop(0.68, "#160c34");
    grad.addColorStop(1, "#040308");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const blobColors = ["rgba(124,58,237,0.28)", "rgba(56,140,255,0.20)", "rgba(255,120,90,0.10)"];
    for (let i = 0; i < 16; i++) {
      const cx = Math.random() * size;
      const cy = size * 0.2 + Math.random() * size * 0.6;
      const r = 40 + Math.random() * 150;
      const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      rg.addColorStop(0, blobColors[i % blobColors.length]);
      rg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    for (let i = 0; i < 240; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const s = Math.random() < 0.15 ? 1.6 : 0.7;
      ctx.globalAlpha = 0.25 + Math.random() * 0.5;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x, y, s, s);
    }
    ctx.globalAlpha = 1;
  });
}

// A cratered-moon look baked entirely into the texture (base albedo blotches
// + a soft directional shade band + craters) rather than real lighting --
// there is no light source anywhere in this scene (see the well's own
// MeshBasicMaterial note), so a moon reads as a moon through surface detail
// alone, the same trick used for the nebula backdrop.
function makeMoonTexture(baseColor, craterColor) {
  return makeCanvasTexture(256, (ctx, size) => {
    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, size, size);

    const shade = ctx.createLinearGradient(0, 0, size, 0);
    shade.addColorStop(0, "rgba(255,255,255,0.22)");
    shade.addColorStop(0.5, "rgba(255,255,255,0)");
    shade.addColorStop(1, "rgba(0,0,0,0.5)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = craterColor;
    for (let i = 0; i < 30; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const r = 4 + Math.random() * 16;
      ctx.globalAlpha = 0.2 + Math.random() * 0.35;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  });
}

function makeStarfield(count, minR, maxR) {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const palette = [
    [1, 1, 1],
    [0.72, 0.82, 1],
    [1, 0.86, 0.72],
    [0.78, 0.92, 1],
  ];
  for (let i = 0; i < count; i++) {
    const u = Math.random();
    const v = Math.random();
    const theta = 2 * Math.PI * u;
    const phi = Math.acos(2 * v - 1);
    const r = minR + Math.random() * (maxR - minR);
    positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
    positions[i * 3 + 2] = r * Math.cos(phi);
    const c = palette[(Math.random() * palette.length) | 0];
    const b = 0.5 + Math.random() * 0.5;
    colors[i * 3] = c[0] * b;
    colors[i * 3 + 1] = c[1] * b;
    colors[i * 3 + 2] = c[2] * b;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({
    size: 3.2,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  return new THREE.Points(geometry, material);
}

// One flat delta-wing triangle, authored directly in the ship's own local
// space (nose at -Z, tail at +Z -- see the body/tail geometry rotation notes
// below for why that convention was chosen). `sign` mirrors it to the
// opposite side.
function makeWingGeometry(sign) {
  const R = P.SHIP_RADIUS;
  const verts = new Float32Array([
    sign * 0.15 * R, 0, -0.2 * R,
    sign * 1.6 * R, 0, 0.9 * R,
    sign * 0.15 * R, 0, 1.3 * R,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(verts, 3));
  return geometry;
}

// Object3D.lookAt() fully overwrites the object's rotation, so a mesh's own
// `.rotation` would be lost. Orientation is baked into the GEOMETRY instead,
// with every nose at -Z and every tail/engine at +Z.
//
// Careful: for ordinary objects lookAt() points local +Z at the target (only
// cameras and lights use -Z). Looking at a point BEHIND the object is what
// puts the -Z nose forward. Always go through this helper.
function aimNoseAlong(object, dx, dy, dz) {
  const { x, y, z } = object.position;
  object.lookAt(x - dx, y - dy, z - dz);
}

function buildShipGeometries() {
  const body = new THREE.ConeGeometry(P.SHIP_RADIUS * 0.65, P.SHIP_RADIUS * 3.4, 6);
  body.rotateX(-Math.PI / 2);
  const tail = new THREE.CylinderGeometry(P.SHIP_RADIUS * 0.5, P.SHIP_RADIUS * 0.58, P.SHIP_RADIUS * 1.1, 6);
  tail.rotateX(Math.PI / 2);
  const engine = new THREE.SphereGeometry(P.SHIP_RADIUS * 0.42, 10, 10);
  return { body, tail, engine, wingL: makeWingGeometry(1), wingR: makeWingGeometry(-1) };
}

const MOON_TEXTURES = [
  ["#9c9aa8", "#5c5a68"],
  ["#b06a4a", "#6e3f2c"],
  ["#7fa8b0", "#3f5c62"],
];

function buildMoonMeshes() {
  return P.MOON_SPECS.map((spec, i) => {
    const [base, crater] = MOON_TEXTURES[i % MOON_TEXTURES.length];
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(spec.radius, 24, 24),
      new THREE.MeshBasicMaterial({ map: makeMoonTexture(base, crater) })
    );
    return mesh;
  });
}

// One glowing octahedron per physics.js's PICKUP_SPAWN_POINTS, fixed in
// place (unlike moons, pickups don't orbit) and color-coded by type. Kept in
// a map keyed by pickup id, not an array, since updatePickups matches the
// server snapshot's pickups (also id-keyed) back to these meshes every frame.
function buildPickupMeshes() {
  const geo = new THREE.OctahedronGeometry(10, 0);
  const entries = {};
  for (const spec of P.PICKUP_SPAWN_POINTS) {
    const mat = new THREE.MeshBasicMaterial({
      color: PICKUP_COLORS[spec.type],
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(spec.pos.x, spec.pos.y, spec.pos.z);
    entries[spec.id] = { mesh, mat };
  }
  return entries;
}

// A jagged chunk of wreckage: a low-poly icosahedron with each vertex
// nudged by a random amount so it reads as busted debris rather than a
// clean gem, wrapped in a faint additive glow shell (same "hazard, not
// scenery" cue pickups get from their own glow) -- computed once and shared
// by every piece of debris (like buildBoltGeometries below), never per
// instance, since createDebrisVisual only ever builds meshes that reference
// these same shared geometry/material objects.
function buildDebrisGeometry() {
  const geo = new THREE.IcosahedronGeometry(P.DEBRIS_RADIUS, 0);
  const posAttr = geo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const scale = 0.75 + Math.random() * 0.5;
    posAttr.setXYZ(i, posAttr.getX(i) * scale, posAttr.getY(i) * scale, posAttr.getZ(i) * scale);
  }
  geo.computeVertexNormals();
  return geo;
}

function createDebrisVisual(coreGeo, glowGeo, coreMat, glowMat) {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(coreGeo, coreMat), new THREE.Mesh(glowGeo, glowMat));
  // Each piece tumbles around its own fixed random axis, at its own fixed
  // random rate -- picked once at creation and held for the piece's whole
  // visible lifetime, not re-rolled every frame, so the tumble reads as
  // continuous motion rather than a jitter.
  group.userData.spinAxis = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
  group.userData.spinSpeed = 0.6 + Math.random() * 1.2;
  return group;
}

// A "blaster bolt" built from three parts sharing the same lookAt-safe
// long-axis-on-Z convention as the ship: a small hot-white core (reads
// clearly and blooms hard regardless of team color), a larger translucent
// additive glow shell in the owner's color, and a tapering streak trailing
// behind for a sense of motion -- replacing the original bare colored
// cylinder.
function buildBoltGeometries() {
  const core = new THREE.CapsuleGeometry(P.PROJECTILE_RADIUS * 0.9, P.PROJECTILE_RADIUS * 3.2, 4, 8);
  core.rotateX(Math.PI / 2);
  const glow = new THREE.CapsuleGeometry(P.PROJECTILE_RADIUS * 1.8, P.PROJECTILE_RADIUS * 4.2, 4, 8);
  glow.rotateX(Math.PI / 2);
  const streak = new THREE.ConeGeometry(P.PROJECTILE_RADIUS * 1.1, P.PROJECTILE_RADIUS * 9, 6, 1, true);
  streak.rotateX(Math.PI / 2);
  return { core, glow, streak };
}

function createBoltMaterials(color) {
  return {
    core: new THREE.MeshBasicMaterial({ color: 0xffffff }),
    glow: new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false }),
    streak: new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }),
  };
}

function createBoltVisual(boltGeo, mats) {
  const group = new THREE.Group();
  const core = new THREE.Mesh(boltGeo.core, mats.core);
  const glow = new THREE.Mesh(boltGeo.glow, mats.glow);
  const streak = new THREE.Mesh(boltGeo.streak, mats.streak);
  // +Z is the "tail" under this module's lookAt convention (see the
  // body/tail geometry notes in buildShipGeometries) -- the streak trails
  // behind the direction of travel, not in front of it.
  streak.position.z = P.PROJECTILE_RADIUS * 6;
  group.add(core, glow, streak);
  return group;
}

function createShipModel(geo, hullColor, initialEngineColor) {
  const group = new THREE.Group();

  const hullMat = new THREE.MeshBasicMaterial({ color: hullColor });
  const invulnMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const wingMat = new THREE.MeshBasicMaterial({ color: hullColor, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
  const invulnWingMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });

  const body = new THREE.Mesh(geo.body, hullMat);
  const tail = new THREE.Mesh(geo.tail, hullMat);
  tail.position.z = P.SHIP_RADIUS * 1.6;
  const wingL = new THREE.Mesh(geo.wingL, wingMat);
  const wingR = new THREE.Mesh(geo.wingR, wingMat);

  // Mutable (not just the constructor arg) so setEngineColor below can
  // update it later -- needed for the spectator camera, which reuses this
  // SAME self-ship-model instance (built once at renderer creation, from
  // the LOCAL viewer's own equipped cosmetic) to represent whichever
  // player's ship it's currently following, each of whom may have a
  // different one equipped.
  let engineColor = initialEngineColor;
  const engineMat = new THREE.MeshBasicMaterial({
    color: engineColor,
    transparent: true,
    opacity: 0.6,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const engine = new THREE.Mesh(geo.engine, engineMat);
  engine.position.z = P.SHIP_RADIUS * 2.15;

  group.add(body, tail, wingL, wingR, engine);

  let engineIntensity = 0.35;
  let isOverheated = false;
  return {
    group,
    setInvulnerable(isInvuln) {
      const solidMat = isInvuln ? invulnMat : hullMat;
      const flatMat = isInvuln ? invulnWingMat : wingMat;
      body.material = solidMat;
      tail.material = solidMat;
      wingL.material = flatMat;
      wingR.material = flatMat;
    },
    setThrusting(isThrusting) {
      const target = isThrusting ? 1 : 0.3;
      engineIntensity += (target - engineIntensity) * 0.15;
      engine.scale.setScalar(0.7 + engineIntensity * 0.85);
      engineMat.opacity = 0.3 + engineIntensity * 0.65;
    },
    // A dead engine (thrusting always false while overheated, see match.js)
    // already dims via setThrusting above -- this adds the actual "why" cue,
    // a hard color swap to the same warning red as the HUD's heat gauge, so
    // an overheated opponent reads as overheated and not just idle.
    setOverheated(overheated) {
      if (overheated === isOverheated) return;
      isOverheated = overheated;
      engineMat.color.set(overheated ? 0xff3d5a : engineColor);
    },
    setEngineColor(color) {
      if (color === engineColor) return;
      engineColor = color;
      if (!isOverheated) engineMat.color.set(engineColor);
    },
  };
}

export function createRenderer(canvas, selfEngineColor = 0xffffff, colorblindMode = false, quality = "auto") {
  const gfx = G.resolveGraphics(quality);
  // Shadows the module-level default on purpose -- every other reference
  // to ENEMY_COLOR below is inside this function's closure, so this one
  // local rebinding is all that's needed to thread the setting through
  // opponent ships, blaster bolts, and muzzle flashes alike.
  const ENEMY_COLOR = colorblindMode ? COLORBLIND_ENEMY_COLOR : DEFAULT_ENEMY_COLOR;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05050a);

  const camera = new THREE.PerspectiveCamera(75, canvas.clientWidth / canvas.clientHeight, 0.5, 4200);
  const baseFov = camera.fov;

  // preserveDrawingBuffer: true -- without it, headless browser automation
  // (screenshots, canvas.toDataURL() readback) can capture an already-
  // cleared buffer instead of the just-rendered frame, since the browser is
  // otherwise free to clear the drawing buffer immediately after each
  // frame's presentation. Confirmed by direct pixel sampling during this
  // project's earlier verification passes.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, gfx.maxPixelRatio));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // --- backdrop: nebula skybox + starfield --------------------------------
  const nebulaMesh = new THREE.Mesh(
    new THREE.SphereGeometry(3200, 32, 24),
    new THREE.MeshBasicMaterial({ map: makeNebulaTexture(), side: THREE.BackSide, depthWrite: false })
  );
  let skyTexture = null;
  if (gfx.sky) {
    skyTexture = G.createSky(renderer, scene, gfx.skySize);
  } else {
    scene.add(nebulaMesh);
    scene.add(makeStarfield(3500, 900, 3000));
  }
  if (gfx.lighting) G.createLighting(renderer, scene, skyTexture);
  const updateBelt = gfx.models ? G.createBelt(scene, gfx.belt, gfx.lighting) : null;

  // --- gravity well: core + corona + a tilted, layered accretion disk ----
  // Deliberately MeshBasicMaterial (unlit), not an emissive MeshStandardMaterial
  // -- Three.js r155+ switched point/directional lights to physically-correct
  // (candela) intensity units by default, which made old-style low intensity
  // values (2-3) render as near-total black; rather than chase exact physical
  // unit conversions for a stylized arcade game, every gameplay-critical
  // object here is fully self-lit so visibility never depends on getting
  // scene lighting tuned right.
  const wellMesh = new THREE.Mesh(
    new THREE.SphereGeometry(P.WELL_RADIUS, 32, 32),
    new THREE.MeshBasicMaterial({ color: WELL_COLOR })
  );
  const updateStar = gfx.star ? G.createStar(scene) : null;
  if (!updateStar) scene.add(wellMesh);

  const coronaMesh = new THREE.Mesh(
    new THREE.SphereGeometry(P.WELL_RADIUS * 1.35, 24, 24),
    new THREE.MeshBasicMaterial({
      color: 0xff9944,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  if (!updateStar) scene.add(coronaMesh);

  const diskGroup = new THREE.Group();
  diskGroup.rotation.x = Math.PI / 2.6;
  const ringSpecs = [
    { inner: 1.3, outer: 1.9, color: 0xffcf8a, opacity: 0.55 },
    { inner: 1.9, outer: 2.8, color: 0xff9a4d, opacity: 0.3 },
    { inner: 2.8, outer: 4.2, color: 0xb066ff, opacity: 0.14 },
  ];
  for (const { inner, outer, color, opacity } of ringSpecs) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(P.WELL_RADIUS * inner, P.WELL_RADIUS * outer, 64),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    diskGroup.add(mesh);
  }
  if (!updateStar) scene.add(diskGroup);

  // Arena boundary, for spatial reference only -- a faint energy-dome read
  // rather than a plain wireframe ball.
  const arenaMesh = new THREE.Mesh(
    new THREE.SphereGeometry(P.ARENA_RADIUS, 32, 20),
    new THREE.MeshBasicMaterial({ color: 0x4488ff, wireframe: true, transparent: true, opacity: 0.08 })
  );
  const updateBoundary = gfx.boundary ? G.createBoundary(scene) : null;
  if (!updateBoundary) scene.add(arenaMesh);

  // Moons on fixed orbits (see physics.js's MOON_SPECS) -- real gravity
  // sources and collision hazards, not just scenery, so their on-screen
  // position must track the same simTime the server's physics uses (driven
  // via updateMoons(tick) each frame, not an independent client-side clock).
  const moonMeshes = gfx.models
    ? P.MOON_SPECS.map((spec, i) => G.buildMoon(spec.radius, ...MOON_TEXTURES[i % MOON_TEXTURES.length], i, gfx.lighting))
    : buildMoonMeshes();
  for (const mesh of moonMeshes) scene.add(mesh);

  function updateMoons(tick) {
    const simTime = (tick ?? 0) * P.TICK_DT;
    P.MOON_SPECS.forEach((spec, i) => {
      const pos = P.moonPosition(spec, simTime);
      moonMeshes[i].position.set(pos.x, pos.y, pos.z);
      moonMeshes[i].rotation.y += 0.002 * (i + 1); // slow self-spin, purely cosmetic
    });
  }

  // Fixed-position pickups (see physics.js's PICKUP_SPAWN_POINTS) -- position
  // never changes, so unlike updateMoons this only needs to track
  // active/inactive from the latest server snapshot. The actual per-frame
  // rotate/pulse animation happens in render() below, from latestPickups.
  const pickupMeshes = buildPickupMeshes();
  for (const { mesh } of Object.values(pickupMeshes)) scene.add(mesh);
  let latestPickups = [];
  function updatePickups(pickups) {
    latestPickups = pickups ?? [];
  }

  // All ships share the same geometry set. The local player's own ship is
  // only ever visible in third-person mode (in first person it's always
  // exactly at the camera) -- see updateCamera. Every other seat (1-3 of
  // them, free-for-all) gets its own pooled model, created lazily the first
  // time that player id is seen and disposed once they're gone (same
  // create-on-sight/dispose-on-absence lifecycle as projectileMeshes below).
  const shipGeo = gfx.models ? G.buildShipParts() : buildShipGeometries();
  const makeShip = (hullColor, engineColor) =>
    gfx.models ? G.createDetailedShip(shipGeo, hullColor, engineColor, gfx.lighting) : createShipModel(shipGeo, hullColor, engineColor);
  const selfShipModel = makeShip(OWN_COLOR, selfEngineColor);
  selfShipModel.group.visible = false;
  scene.add(selfShipModel.group);
  const opponentShips = new Map(); // playerId -> ship model

  // engineColor is fixed for a ship's whole lifetime (see net.js), so it's
  // only ever needed at creation time, not on every update.
  function getOrCreateOpponentShip(id, engineColor) {
    let model = opponentShips.get(id);
    if (!model) {
      model = makeShip(ENEMY_COLOR, engineColor ?? 0xffffff);
      scene.add(model.group);
      opponentShips.set(id, model);
    }
    return model;
  }

  // Projectiles: a glowing "blaster bolt" (core + glow + trailing streak,
  // see buildBoltGeometries/createBoltVisual) oriented along its own
  // velocity, one visual per live projectile id, created/disposed as they
  // appear/vanish. Counts stay small, so no pooling is needed.
  const boltGeo = buildBoltGeometries();
  const ownBoltMats = createBoltMaterials(OWN_COLOR);
  const enemyBoltMats = createBoltMaterials(ENEMY_COLOR);
  const projectileMeshes = new Map();

  // Debris: wreckage left behind by every ship death (see physics.js's
  // DEBRIS_RADIUS/match.js's stepMatch) -- same create-on-sight/dispose-on-
  // absence lifecycle as projectileMeshes above, one tumbling chunk per live
  // debris id. Geometry/materials are shared across every instance (see
  // buildDebrisGeometry/createDebrisVisual's own comments), so removal never
  // needs to dispose anything, same as projectileMeshes.
  const detailedDebris = gfx.models ? G.buildDebrisCore(gfx.lighting) : null;
  const debrisCoreGeo = detailedDebris?.geometry ?? buildDebrisGeometry();
  const debrisGlowGeo = new THREE.IcosahedronGeometry(P.DEBRIS_RADIUS * 1.4, 0);
  const debrisCoreMat = detailedDebris?.material ?? new THREE.MeshBasicMaterial({ color: DEBRIS_COLOR });
  const debrisGlowMat = new THREE.MeshBasicMaterial({
    color: DEBRIS_GLOW_COLOR,
    transparent: true,
    opacity: gfx.models ? 0.05 : 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const debrisMeshes = new Map();

  function updateDebris(debris) {
    const seen = new Set();
    for (const d of debris ?? []) {
      seen.add(d.id);
      let visual = debrisMeshes.get(d.id);
      if (!visual) {
        visual = createDebrisVisual(debrisCoreGeo, debrisGlowGeo, debrisCoreMat, debrisGlowMat);
        scene.add(visual);
        debrisMeshes.set(d.id, visual);
      }
      visual.position.set(d.pos[0], d.pos[1], d.pos[2]);
    }
    for (const [id, visual] of debrisMeshes) {
      if (seen.has(id)) continue;
      scene.remove(visual);
      debrisMeshes.delete(id);
    }
  }

  // Trajectory preview: a dashed ghost line showing where the LOCAL ship
  // would drift under current input, forward-simulated client-side with the
  // exact same integrator the server uses. Purely visual -- the real shot is
  // independently simulated server-side regardless of what this line shows.
  const trajectoryGeometry = new THREE.BufferGeometry();
  const trajectoryMaterial = new THREE.LineDashedMaterial({ color: OWN_COLOR, dashSize: 8, gapSize: 5, transparent: true, opacity: 0.5 });
  const trajectoryLine = new THREE.Line(trajectoryGeometry, trajectoryMaterial);
  scene.add(trajectoryLine);

  // --- particle VFX: muzzle flashes + death explosions --------------------
  const particles = gfx.particles ? G.createParticles(scene, renderer) : null;
  const muzzleFlashes = [];
  const explosionBursts = [];

  function spawnMuzzleFlash(pos, color) {
    particles?.flash(pos, color, 14, 0.18);
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(P.SHIP_RADIUS * 0.9, 8, 8),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    mesh.position.copy(pos);
    scene.add(mesh);
    muzzleFlashes.push({ mesh, age: 0, life: 0.15 });
  }

  function spawnExplosion(pos, color) {
    if (particles) {
      particles.explode(pos, color);
      return;
    }
    const count = 46;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const dir = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      positions[i * 3] = pos.x;
      positions[i * 3 + 1] = pos.y;
      positions[i * 3 + 2] = pos.z;
      dir.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
      const speed = 40 + Math.random() * 100;
      velocities[i * 3] = dir.x * speed;
      velocities[i * 3 + 1] = dir.y * speed;
      velocities[i * 3 + 2] = dir.z * speed;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      color,
      size: 5,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(geometry, material);
    scene.add(points);
    explosionBursts.push({ points, positions, velocities, age: 0, life: 0.9, material });
  }

  function updateMuzzleFlashes(dt) {
    for (let i = muzzleFlashes.length - 1; i >= 0; i--) {
      const f = muzzleFlashes[i];
      f.age += dt;
      const t = f.age / f.life;
      if (t >= 1) {
        scene.remove(f.mesh);
        f.mesh.geometry.dispose();
        f.mesh.material.dispose();
        muzzleFlashes.splice(i, 1);
        continue;
      }
      f.mesh.scale.setScalar(1 + t * 1.5);
      f.mesh.material.opacity = 1 - t;
    }
  }

  function updateExplosions(dt) {
    for (let i = explosionBursts.length - 1; i >= 0; i--) {
      const b = explosionBursts[i];
      b.age += dt;
      const t = b.age / b.life;
      if (t >= 1) {
        scene.remove(b.points);
        b.points.geometry.dispose();
        b.material.dispose();
        explosionBursts.splice(i, 1);
        continue;
      }
      for (let j = 0; j < b.positions.length; j += 3) {
        b.positions[j] += b.velocities[j] * dt;
        b.positions[j + 1] += b.velocities[j + 1] * dt;
        b.positions[j + 2] += b.velocities[j + 2] * dt;
        b.velocities[j] *= 0.94;
        b.velocities[j + 1] *= 0.94;
        b.velocities[j + 2] *= 0.94;
      }
      b.points.geometry.attributes.position.needsUpdate = true;
      b.material.opacity = 1 - t;
    }
  }

  // --- camera: base transform + additive shake + thrust FOV kick ---------
  const baseCamPos = new THREE.Vector3();
  const baseCamFacing = new THREE.Vector3(0, 0, 1);
  const CHASE_DISTANCE = 70;
  const CHASE_HEIGHT = 22;
  const CHASE_LOOKAHEAD = 40;
  let shakeTrauma = 0;
  let localThrusting = false;

  // First person: camera sits exactly at the ship (which is why the local
  // player's own ship is never rendered in that mode -- it's always right
  // behind the lens). Third person: a chase camera offset up and behind the
  // ship along its own facing, looking toward a point ahead of it -- and the
  // self ship model becomes visible so there's actually something to see.
  function updateCamera(selfShip, thirdPerson, thrusting) {
    const pos = new THREE.Vector3(selfShip.pos[0], selfShip.pos[1], selfShip.pos[2]);
    const f = P.facingFromYawPitch(selfShip.yaw, selfShip.pitch);
    const facing = new THREE.Vector3(f.x, f.y, f.z);

    selfShipModel.group.visible = !!thirdPerson;
    if (thirdPerson) {
      selfShipModel.group.position.copy(pos);
      aimNoseAlong(selfShipModel.group, f.x, f.y, f.z);
      selfShipModel.setInvulnerable(!!selfShip.invulnerable);
      selfShipModel.setThrusting(!!thrusting);
      selfShipModel.setOverheated(!!selfShip.overheated);
      // A no-op for a normal player (always their own equipped color) --
      // only matters for the spectator camera, which reuses this same
      // model to represent whichever ship it's currently following.
      if (selfShip.engineColor !== undefined) selfShipModel.setEngineColor(selfShip.engineColor);

      const chaseOffset = facing.clone().multiplyScalar(-CHASE_DISTANCE);
      chaseOffset.y += CHASE_HEIGHT;
      baseCamPos.copy(pos).add(chaseOffset);
      const lookTarget = pos.clone().add(facing.clone().multiplyScalar(CHASE_LOOKAHEAD));
      baseCamFacing.copy(lookTarget).sub(baseCamPos);
      if (baseCamFacing.lengthSq() < 1e-6) baseCamFacing.set(0, 0, 1);
    } else {
      baseCamPos.copy(pos);
      baseCamFacing.copy(facing);
    }
  }

  function triggerShake(amount) {
    shakeTrauma = Math.min(1, shakeTrauma + amount);
  }

  function setLocalThrust(isThrusting) {
    localThrusting = isThrusting;
  }

  // `ships` is the full server snapshot (selfId included) -- this filters
  // selfId out itself so callers can just pass the whole snapshot through.
  function updateOpponents(ships, selfId) {
    const seen = new Set();
    for (const [id, ship] of Object.entries(ships)) {
      if (id === selfId) continue;
      seen.add(id);
      const model = getOrCreateOpponentShip(id, ship.engineColor);
      model.group.position.set(ship.pos[0], ship.pos[1], ship.pos[2]);
      const facing = P.facingFromYawPitch(ship.yaw, ship.pitch);
      aimNoseAlong(model.group, facing.x, facing.y, facing.z);
      model.setInvulnerable(!!ship.invulnerable);
      model.setThrusting(!!ship.thrusting);
      model.setOverheated(!!ship.overheated);
    }
    // Drop any pooled model for a player no longer in the snapshot (they
    // disconnected, or the match ended and a new roster is coming).
    for (const [id, model] of opponentShips) {
      if (seen.has(id)) continue;
      scene.remove(model.group);
      opponentShips.delete(id);
    }
  }

  function updateProjectiles(projectiles, selfId, onSpawn) {
    const seen = new Set();
    for (const p of projectiles) {
      seen.add(p.id);
      let visual = projectileMeshes.get(p.id);
      const isOwn = p.ownerId === selfId;
      if (!visual) {
        visual = createBoltVisual(boltGeo, isOwn ? ownBoltMats : enemyBoltMats);
        scene.add(visual);
        projectileMeshes.set(p.id, visual);
        const pos = new THREE.Vector3(p.pos[0], p.pos[1], p.pos[2]);
        spawnMuzzleFlash(pos, isOwn ? OWN_COLOR : ENEMY_COLOR);
        onSpawn?.(p);
      }
      visual.position.set(p.pos[0], p.pos[1], p.pos[2]);
      if (p.vel) {
        const vLenSq = p.vel[0] * p.vel[0] + p.vel[1] * p.vel[1] + p.vel[2] * p.vel[2];
        if (vLenSq > 1e-6) {
          aimNoseAlong(visual, p.vel[0], p.vel[1], p.vel[2]);
        }
      }
    }
    for (const [id, visual] of projectileMeshes) {
      if (seen.has(id)) continue;
      scene.remove(visual);
      projectileMeshes.delete(id);
    }
  }

  function updateTrajectoryPreview(selfShip, thrusting, tick) {
    let sim = {
      pos: { x: selfShip.pos[0], y: selfShip.pos[1], z: selfShip.pos[2] },
      vel: { x: selfShip.vel[0], y: selfShip.vel[1], z: selfShip.vel[2] },
    };
    const input = { aimYaw: selfShip.yaw, aimPitch: selfShip.pitch, thrusting };
    // Advances simTime forward across the preview window (not a frozen
    // snapshot) so the moons' pull is accounted for at the position they'll
    // actually be in by the time the projected path gets there -- over the
    // ~4s preview window a moon can swing a real number of degrees along its
    // orbit, so freezing it at the current instant would visibly diverge
    // from what actually happens once real time catches up.
    let simTime = (tick ?? 0) * P.TICK_DT;
    const points = [new THREE.Vector3(sim.pos.x, sim.pos.y, sim.pos.z)];
    for (let i = 0; i < TRAJECTORY_PREVIEW_TICKS; i++) {
      const stepped = P.integrateShip(sim, P.TICK_DT, input, simTime);
      sim = { pos: stepped.pos, vel: stepped.vel };
      simTime += P.TICK_DT;
      points.push(new THREE.Vector3(sim.pos.x, sim.pos.y, sim.pos.z));
    }
    trajectoryGeometry.setFromPoints(points);
    trajectoryLine.computeLineDistances();
  }

  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
  }

  // The composer draws to its own buffer, which ignores the canvas's
  // antialias setting, so edge smoothing has to be requested here.
  const composer = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: gfx.msaa })
  );
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(canvas.clientWidth || 1, canvas.clientHeight || 1),
    gfx.grade ? 0.5 : 0.85, // strength
    0.55, // radius
    gfx.grade ? 0.95 : 0.72 // threshold -- only saturated/bright self-lit materials bloom, not the dim starfield/nebula backdrop
  );
  if (gfx.bloomScale !== 1) {
    const setBloomSize = bloomPass.setSize.bind(bloomPass);
    bloomPass.setSize = (w, h) => setBloomSize(w * gfx.bloomScale, h * gfx.bloomScale);
  }
  composer.addPass(bloomPass);
  let gradePass = null;
  if (gfx.grade) {
    composer.addPass(new OutputPass()); // tone mapping + sRGB conversion
    gradePass = new ShaderPass(G.GradeShader);
    composer.addPass(gradePass);
  }

  const updateDust = gfx.speed ? G.createDust(scene, gfx.dust) : null;
  const lastCamPos = new THREE.Vector3();
  const camVelocity = new THREE.Vector3();
  const frameVelocity = new THREE.Vector3();
  let hasLastCam = false;

  function updateSpeedCues(dt) {
    if (hasLastCam && dt > 0) {
      frameVelocity.copy(baseCamPos).sub(lastCamPos).divideScalar(dt);
      // A respawn or camera switch teleports the camera; that isn't speed.
      if (frameVelocity.length() > 1500) frameVelocity.set(0, 0, 0);
      camVelocity.lerp(frameVelocity, 1 - Math.exp(-dt * 8));
    }
    lastCamPos.copy(baseCamPos);
    hasLastCam = true;
    updateDust?.(baseCamPos, camVelocity);
    if (gradePass) gradePass.uniforms.speed.value = gfx.speed ? Math.min(1, Math.max(0, camVelocity.length() - 120) / 380) : 0;
  }

  const clock = new THREE.Clock();

  // Slowdown protection: if frames stay slow for a couple of seconds, render
  // at a lower internal resolution. It only ever steps down, so it can't
  // flicker back and forth, and a single hitch is ignored.
  let slowTime = 0;
  let resolutionScale = 1;
  function protectFrameRate(rawDt) {
    if (rawDt > 0.25) return; // tab was in the background
    slowTime = rawDt > 1 / 45 ? slowTime + rawDt : Math.max(0, slowTime - rawDt * 2);
    if (slowTime < 2 || resolutionScale <= 0.5) return;
    slowTime = 0;
    resolutionScale = Math.max(0.5, resolutionScale - 0.2);
    const ratio = Math.min(window.devicePixelRatio, gfx.maxPixelRatio) * resolutionScale;
    renderer.setPixelRatio(ratio);
    composer.setPixelRatio(ratio);
  }

  function render() {
    const rawDt = clock.getDelta();
    if (gfx.grade) protectFrameRate(rawDt);
    const dt = Math.min(rawDt, 0.1);
    const elapsed = clock.getElapsedTime();

    diskGroup.rotation.z += dt * 0.15;
    wellMesh.scale.setScalar(1 + 0.03 * Math.sin(elapsed * 2.2));
    coronaMesh.scale.setScalar(1 + 0.06 * Math.sin(elapsed * 1.5));

    for (const p of latestPickups) {
      const entry = pickupMeshes[p.id];
      if (!entry) continue;
      entry.mesh.rotation.y = elapsed * 1.4;
      entry.mesh.rotation.x = elapsed * 0.9;
      const pulse = 1 + 0.18 * Math.sin(elapsed * 3.2);
      entry.mesh.scale.setScalar(p.active ? pulse : 0.45); // shrinks and dims while on cooldown, instead of vanishing outright
      entry.mat.opacity = p.active ? 0.85 : 0.15;
    }

    for (const visual of debrisMeshes.values()) {
      visual.rotateOnAxis(visual.userData.spinAxis, visual.userData.spinSpeed * dt);
    }

    updateMuzzleFlashes(dt);
    updateExplosions(dt);
    updateStar?.(dt, elapsed);
    updateBelt?.(dt);
    updateBoundary?.(baseCamPos);
    if (particles) {
      if (gfx.models) {
        particles.trail(selfShipModel, dt);
        for (const model of opponentShips.values()) particles.trail(model, dt);
      }
      particles.update(dt);
    }
    updateSpeedCues(dt);
    if (gradePass) gradePass.uniforms.time.value = elapsed % 10;

    shakeTrauma = Math.max(0, shakeTrauma - dt * 2.2);
    if (shakeTrauma > 0) {
      const mag = shakeTrauma * shakeTrauma * 14;
      camera.position.set(
        baseCamPos.x + (Math.random() * 2 - 1) * mag,
        baseCamPos.y + (Math.random() * 2 - 1) * mag,
        baseCamPos.z + (Math.random() * 2 - 1) * mag
      );
    } else {
      camera.position.copy(baseCamPos);
    }
    camera.lookAt(baseCamPos.x + baseCamFacing.x, baseCamPos.y + baseCamFacing.y, baseCamPos.z + baseCamFacing.z);

    const targetFov = localThrusting ? baseFov + 6 : baseFov;
    camera.fov += (targetFov - camera.fov) * 0.08;
    camera.updateProjectionMatrix();

    composer.render();
  }

  return {
    resize,
    updateCamera,
    updateOpponents,
    updateProjectiles,
    updateTrajectoryPreview,
    updateMoons,
    updatePickups,
    updateDebris,
    spawnExplosion,
    triggerShake,
    setLocalThrust,
    render,
  };
}
