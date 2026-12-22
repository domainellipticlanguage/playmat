/**
 * The cat. A kitten, to be accurate: a real cat would take up most of the
 * table. This is what it looks like and how it holds itself; what it gets up
 * to is in the engine (see think).
 */
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import * as THREE from 'three';
import { canvasTexture, mesh, shifted, boxHull, solid, type Model } from './models';

/** How it's holding itself. Sent as a prop's `wear`, in eighths. */
export const STAND = 0;
export const SIT = 1;
export const LOAF = 2;
export const BAT = 3;
/** Head down: eating, or lapping something up. */
export const EAT = 4;
/** Washing: a paw (and an ear with it), a hind leg, its back. */
export const PAW = 5;
export const LEG_UP = 6;
export const BACK = 7;
export const JUMP = 8;
export const poseOf = (wear: number): number => Math.round(wear * 8);
export const wearOf = (pose: number): number => pose / 8;
/** A cat's `fill` is its mood: 0 legless, 0.5 itself, 1 wired. */
export const SOBER = 0.5;
export const drunkOf = (fill: number): number => Math.max(0, 1 - fill * 2);
export const wiredOf = (fill: number): number => Math.max(0, fill * 2 - 1);
export const washing = (pose: number): boolean => pose >= PAW && pose <= BACK;
/** From its middle to its mouth, with its head down. */
export const REACH = 2.1;

const HALF = 1.5;
const LEG = 1.55;

/** Fur, and the markings on it; `bib` for paws, chest and muzzle. */
const COATS = [
  { fur: '#c9782c', mark: '#8a4510', bib: '#f3e3cd', stripes: true, eyes: '#c9a21a' },
  { fur: '#22201f', mark: '#22201f', bib: '#22201f', stripes: false, eyes: '#d9b21f' },
  { fur: '#7d7a76', mark: '#3d3a38', bib: '#e9e4dc', stripes: true, eyes: '#6fa03a' },
  { fur: '#2a2726', mark: '#2a2726', bib: '#f4f1ea', stripes: false, eyes: '#6fa03a' },
  { fur: '#ece6da', mark: '#c9782c', bib: '#f7f4ee', stripes: false, eyes: '#5b93b8' },
];

export interface CatRig {
  sprayHit(from: THREE.Vector3, to: THREE.Vector3): boolean;
  /** Move the body to suit. Speeds in units/s. */
  update(dt: number, s: { speed: number; rise?: number; pose: number; held: boolean; content: boolean; drunk: number; wired: number }): void;
}

export function buildCat(id: string): Model {
  let seed = 7;
  for (const ch of id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const coat = COATS[seed % COATS.length];
  const patchy = seed % COATS.length === 4;

  // Paint across the spine. The lathe's V axis runs from rump to neck.
  const fur = canvasTexture(256, 384, (g) => {
    g.fillStyle = coat.fur;
    g.fillRect(0, 0, 256, 384);
    if (coat.stripes) {
      g.fillStyle = coat.mark;
      for (let i = 0; i < 9; i++) {
        const y = i * 44;
        for (const s of [-1, 1]) {
          g.save();
          g.translate(128, y);
          g.scale(s, 1);
          g.beginPath();
          g.moveTo(0, -10);
          g.bezierCurveTo(25, -12, 32, 12, 68 + 13 * Math.sin(i), 5);
          g.bezierCurveTo(38, 26, 20, 9, 0, 12);
          g.fill();
          g.restore();
        }
      }
    }
    if (patchy) {
      for (let i = 0; i < 8; i++) {
        g.fillStyle = i % 2 ? '#2c2725' : coat.mark;
        g.beginPath();
        g.ellipse(72 + ((i * 83) % 120), 30 + ((i * 61) % 340), 40, 54, i, 0, 7);
        g.fill();
      }
    }
    const shade = g.createLinearGradient(0, 0, 256, 0);
    shade.addColorStop(0, coat.bib);
    shade.addColorStop(0.32, 'rgba(255,225,185,0)');
    shade.addColorStop(0.5, 'rgba(255,225,185,0.09)');
    shade.addColorStop(0.68, 'rgba(255,225,185,0)');
    shade.addColorStop(1, coat.bib);
    g.fillStyle = shade;
    g.fillRect(0, 0, 256, 384);
  });
  const coatMat = solid(coat.fur, 0.92);
  const bib = solid(coat.bib, 0.95);
  const pink = solid('#ee9691', 0.7);
  const object = new THREE.Group();
  const oval = (r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, n = 12) =>
    new THREE.SphereGeometry(r, n, Math.round(n * 0.7)).scale(sx, sy, sz).translate(x, y, z);

  const body = new THREE.Group();
  object.add(body);
  const along = new THREE.SplineCurve([[0, -0.78], [0.48, -0.66], [0.74, -0.2], [0.72, 0.25], [0.61, 0.95], [0.67, 1.6], [0.62, 2.1], [0.48, 2.55], [0.34, 2.85], [0, 2.95]].map(([r, x]) => new THREE.Vector2(r, x)));
  const torso = new THREE.LatheGeometry(along.getPoints(28).map((v) => new THREE.Vector2(Math.max(0, v.x), v.y)), 24, Math.PI);
  body.add(mesh(torso.rotateZ(-Math.PI / 2).scale(1, 0.91, 1), solid('#ffffff', 0.95, { map: fur })));
  body.add(mesh(oval(0.46, 2.42, 0, -0.12, 0.8, 0.95, 1.1), bib));

  const head = new THREE.Group();
  body.add(head);
  // Batch the little facial features by finish. All coordinates are local to the head.
  const face: THREE.BufferGeometry[] = [oval(0.72, 0, 0, 0, 0.94, 1.09, 0.94, 24)];
  const muzzle = [];
  const blush: THREE.BufferGeometry[] = [oval(0.085, 0.817, 0, 0.012, 0.8, 1.28, 0.7)];
  const eyes = [], pupils = [], glints = [], lids = [];
  for (const s of [-1, 1]) {
    const ear = (r: number, h: number, x: number) => new THREE.ConeGeometry(r, h, 8)
      .rotateX(Math.PI / 2).scale(0.62, 1, 1).translate(x, s * 0.39, 0.69).rotateX(-s * 0.31);
    face.push(ear(0.36, 0.82, -0.07));
    blush.push(ear(0.24, 0.56, 0.033));
    muzzle.push(oval(0.25, 0.585, s * 0.155, -0.093, 1, 1, 0.8));
    eyes.push(oval(0.18, 0.554, s * 0.32, 0.186, 0.73, 1, 1, 16));
    pupils.push(oval(0.125, 0.631, s * 0.344, 0.215, 0.57, 0.67, 1.23));
    glints.push(oval(0.042, 0.688, s * 0.344 - 0.024, 0.304, 1, 1, 1, 8));
    lids.push(oval(0.20, 0.56, s * 0.32, 0.19, 0.76, 1, 1));
  }
  head.add(mesh(mergeGeometries(face), coatMat), mesh(mergeGeometries(muzzle), bib), mesh(mergeGeometries(blush), pink));
  const gaze = new THREE.Group();
  gaze.add(mesh(mergeGeometries(eyes), solid(coat.eyes, 0.23)),
    mesh(mergeGeometries(pupils), solid('#100c12', 0.25)),
    mesh(mergeGeometries(glints), new THREE.MeshBasicMaterial({ color: 0xffffff }), false));
  const closed = mesh(mergeGeometries(lids), coatMat);
  head.add(gaze, closed);
  if (coat.stripes || patchy) {
    const marks = [-1, 0, 1].map(s => oval(0.1, 0.18, s * 0.19, s ? 0.603 : 0.638, 3.2, 0.75, 0.32)
      .translate(-0.18, 0, -0.62).rotateY(0.29).translate(0.18, 0, 0.62));
    head.add(mesh(mergeGeometries(marks), solid(coat.mark), false));
  }
  const whiskers: THREE.Vector3[] = [];
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) {
    const mid = new THREE.Vector3(0.76 + k * 0.06, s * 0.69, -0.04 + k * 0.09);
    whiskers.push(new THREE.Vector3(0.74, s * 0.21, -0.066), mid, mid, new THREE.Vector3(0.63 + k * 0.14, s * 1.08, -0.13 + k * 0.2));
  }
  head.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(whiskers), new THREE.LineBasicMaterial({ color: '#fff6db', transparent: true, opacity: 0.66 })));

  // Legs hang from a pivot at the top and are stretched to reach the table.
  const leg = (parent: THREE.Object3D, x: number, y: number, z: number, thick: number) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.add(mesh(new THREE.CylinderGeometry(thick, thick * 0.72, LEG, 14).rotateX(Math.PI / 2).translate(0, 0, -LEG / 2), coatMat));
    g.add(mesh(oval(thick, 0.1, 0, -LEG + 0.12, 1.4, 1, 0.75), bib));
    parent.add(g);
    return g;
  };
  const front = [-1, 1].map((s) => leg(body, 2.05, s * 0.34, -0.2, 0.2));
  const hind = [-1, 1].map((s) => leg(object, -1.15, s * 0.4, 0.05, 0.25));

  // One continuous taper, with a ring at each joint and a rounded tip.
  const sides = 10;
  const rings = 12;
  const tube = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(rings * sides * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const normals = pos.clone();
  const colors = [], indices = [];
  for (let i = 0; i < rings; i++) {
    const color = new THREE.Color(i >= 9 ? coat.bib : coat.stripes && i % 2 ? coat.mark : coat.fur);
    for (let j = 0; j < sides; j++) {
      colors.push(color.r, color.g, color.b);
      const a = i * sides + j, b = i * sides + (j + 1) % sides;
      if (i) indices.push(a - sides, a, b, a - sides, b, b - sides);
    }
  }
  tube.setIndex(indices);
  tube.setAttribute('position', pos);
  tube.setAttribute('normal', normals);
  tube.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  tube.boundingSphere = new THREE.Sphere(new THREE.Vector3(-1.75, 0, 0), 4.5);
  object.add(mesh(tube, solid('#ffffff', 0.94, { vertexColors: true })));
  const axes = Array.from({length: sides}, (_, j) => new THREE.Vector3(0, Math.cos(j * 2 * Math.PI / sides), Math.sin(j * 2 * Math.PI / sides)));
  const joint = new THREE.Vector3(), normal = new THREE.Vector3();
  const orientation = new THREE.Quaternion(), turn = new THREE.Quaternion(), angles = new THREE.Euler();

  let sit = 0;
  let loaf = 0;
  let bat = 0;
  let eat = 0;
  let chew = 0;
  let paw = 0;
  let legUp = 0;
  let back = 0;
  let dangle = 0;
  let stride = 0;
  let airborne = 0;
  let wag = seed % 7;
  let swipe = 0;
  // Follow the animated back and head, including when the cat lies down.
  // Only compute world positions when a jet passes nearby.
  const hitPoints = Array.from({ length: 5 }, () => new THREE.Vector3());
  const stream = new THREE.Line3();
  const nearest = new THREE.Vector3();
  let current = false;
  const rig: CatRig = {
    sprayHit(from, to) {
      if (!current) {
        body.updateWorldMatrix(true, false);
        for (let i = 0; i < 4; i++) hitPoints[i].set(i * 0.74, 0, 0).applyMatrix4(body.matrixWorld);
        hitPoints[4].copy(head.position).applyMatrix4(body.matrixWorld);
        current = true;
      }
      stream.set(from, to);
      for (const point of hitPoints) {
        if (stream.closestPointToPoint(point, true, nearest).distanceToSquared(point) < 0.8 ** 2) return true;
      }
      return false;
    },
    update(dt, { speed, rise = 0, pose, held, content, drunk, wired }) {
      current = false;
      const jumping = !held && pose === JUMP;
      const ease = 1 - Math.exp(-dt * (jumping ? 24 : 7));
      airborne += ((jumping ? 1 : 0) - airborne) * ease;
      const climb = THREE.MathUtils.clamp(rise / 22, -1, 1);
      sit += ((!held && (pose === SIT || pose === BAT || washing(pose)) ? 1 : 0) - sit) * ease;
      loaf += ((!held && pose === LOAF ? 1 : 0) - loaf) * ease;
      bat += ((!held && pose === BAT ? 1 : 0) - bat) * ease;
      eat += ((!held && pose === EAT ? 1 : 0) - eat) * ease;
      paw += ((!held && pose === PAW ? 1 : 0) - paw) * ease;
      legUp += ((!held && pose === LEG_UP ? 1 : 0) - legUp) * ease;
      back += ((!held && pose === BACK ? 1 : 0) - back) * ease;
      chew += dt * 13;
      dangle += ((held ? 1 : 0) - dangle) * ease;
      stride += dt * Math.min(22, speed * 2.4);
      wag += dt * (held ? 9 : 2.2 + wired * 9);
      swipe += dt * 9;

      const pitch = airborne * climb * 0.24 + sit * 0.78 - eat * 0.22 - legUp * 0.4 - back * 0.2;
      // Long strokes; and now and then the wet paw goes over an ear.
      const lick = Math.sin(chew * 0.62);
      const wipe = paw * THREE.MathUtils.smoothstep(Math.sin(chew * 0.11), 0.1, 0.5);
      const drop = sit * 0.72 + loaf * 0.8;
      body.position.set(-1.1, 0, 0.1 - drop + Math.abs(Math.sin(stride)) * 0.06 * Math.min(1, speed));
      // It can feel its own whiskers.
      body.position.y = Math.sin(wag * 5.3) * 0.035 * wired;
      body.rotation.y = -pitch;
      body.rotation.x = Math.sin(wag * 1.1) * 0.16 * drunk * (1 - loaf);
      head.position.set(2.62 - sit * 0.25 - loaf * 0.15 + eat * 0.1, 0, 0.62 - loaf * 0.12 - eat * 0.7 - legUp * 0.35);
      head.position.x -= back * 0.35 + legUp * 0.2;
      head.position.y = back * 0.5 + legUp * 0.25;
      head.rotation.y = pitch * 0.85 + (content ? 0.15 : 0) + eat * (0.75 + Math.sin(chew) * 0.12)
        + paw * (0.4 + lick * 0.16 * (1 - wipe)) + legUp * (0.85 + lick * 0.2) + back * (0.6 + lick * 0.16);
      head.rotation.z = paw * (0.28 + wipe * 0.25) + legUp * 0.55 + back * (2.15 + lick * 0.14);
      head.rotation.x = Math.sin(wag * 0.8) * 0.35 * drunk - wipe * 0.3;
      // Happy, or out cold.
      closed.visible = content || washing(pose) || (pose === LOAF && drunk > 0.6);

      gaze.visible = !closed.visible;
      const swing = Math.min(1, speed / 3) * 0.6 * (1 - airborne);
      front.forEach((g, i) => {
        const up = i === 1 ? bat : 0;
        // Straight down whatever the body's doing, and long enough to reach.
        const z = body.position.z + g.position.x * Math.sin(pitch) + g.position.z * Math.cos(pitch);
        g.scale.z = THREE.MathUtils.lerp((z + HALF) / LEG, 0.8, Math.max(up, dangle));
        const wash = i === 1 ? paw : 0;
        g.scale.z = THREE.MathUtils.lerp(g.scale.z, 0.5 + wipe * 0.28, wash);
        g.rotation.y = pitch + Math.sin(stride + i * Math.PI) * swing * (1 - dangle) - up * (1.25 + Math.sin(swipe) * 0.5) - dangle * 0.35
          - wash * (pitch + 1.25 + lick * 0.1 + wipe * (0.55 + Math.sin(chew * 0.5) * 0.25));
        // Reach forward, then lower the forepaws to meet the floor.
        g.scale.z = THREE.MathUtils.lerp(g.scale.z, 0.92, airborne);
        g.rotation.y -= airborne * (0.88 + 0.45 * climb);
        g.rotation.x = wash * wipe * 0.25;
      });
      hind.forEach((g, i) => {
        g.position.z = 0.05 - drop * 0.9;
        g.scale.z = Math.max(0.15, (g.position.z + HALF) / LEG);
        g.rotation.y = Math.sin(stride + (1 - i) * Math.PI) * swing * (1 - dangle) + dangle * 0.5 - sit * 0.3;
        // One of them stuck straight up, as only a cat can.
        const high = i === 1 ? legUp : 0;
        g.scale.z = THREE.MathUtils.lerp(g.scale.z, 1, high);
        g.rotation.y -= high * (1.75 + lick * 0.05);
        g.scale.z = THREE.MathUtils.lerp(g.scale.z, 0.82 + 0.16 * climb, airborne);
        g.rotation.y += airborne * (0.98 + 0.32 * climb);
        g.rotation.x = high * 0.45;
      });
      const curl = sit * 0.28 + loaf * 0.36;
      joint.set(-1.75, 0, 0.25 - drop * 1.25);
      orientation.identity();
      for (let i = 0; i < rings; i++) {
        if (i < 9) {
          const pitch = (1 - Math.max(sit, loaf, airborne)) * (!i ? 0.55 : i < 5 ? 0.16 : -0.22);
          const yaw = curl + Math.sin(wag - i * 0.45) * (i > 4 ? 0.16 : 0.06);
          orientation.multiply(turn.setFromEuler(angles.set(0, pitch, yaw)));
        }
        const radius = i === 11 ? 0 : i === 10 ? 0.095 : 0.19 - i * 0.006;
        for (let j = 0; j < sides; j++) {
          normal.copy(axes[j]);
          if (i > 9) normal.setX(i === 10 ? -1 : -100).normalize();
          normal.applyQuaternion(orientation);
          const k = i * sides + j;
          normals.setXYZ(k, normal.x, normal.y, normal.z);
          pos.setXYZ(k, joint.x + normal.x * radius, joint.y + normal.y * radius, joint.z + normal.z * radius);
        }
        joint.add(normal.set(i < 9 ? -0.3 : -0.06, 0, 0).applyQuaternion(orientation));
      }
      pos.needsUpdate = normals.needsUpdate = true;
    },
  };
  rig.update(1, { speed: 0, pose: STAND, held: false, content: false, drunk: 0, wired: 0 });
  return {
    object, half: HALF, radius: 2.9, cat: rig,
    hulls: [shifted(boxHull(1.9, 0.5, 1.4), 0.1, 0, -0.1)], density: 1.6, bounce: 0, friction: 0.3,
  };
}
