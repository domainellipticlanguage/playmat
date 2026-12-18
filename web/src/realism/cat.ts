/**
 * The cat. A kitten, to be accurate: a real cat would take up most of the
 * table. This is what it looks like and how it holds itself; what it gets up
 * to is in the engine (see think).
 */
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
export const poseOf = (wear: number): number => Math.round(wear * 8);
export const wearOf = (pose: number): number => pose / 8;
/** A cat's `fill` is its mood: 0 legless, 0.5 itself, 1 wired. */
export const SOBER = 0.5;
export const drunkOf = (fill: number): number => Math.max(0, 1 - fill * 2);
export const wiredOf = (fill: number): number => Math.max(0, fill * 2 - 1);
export const washing = (pose: number): boolean => pose >= PAW;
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
  /** Move the body to suit. Speeds in units/s. */
  update(dt: number, s: { speed: number; pose: number; held: boolean; content: boolean; drunk: number; wired: number }): void;
}

export function buildCat(id: string): Model {
  let seed = 7;
  for (const ch of id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const coat = COATS[seed % COATS.length];
  const patchy = seed % COATS.length === 4;

  const fur = canvasTexture(256, 256, (g) => {
    g.fillStyle = coat.fur;
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = coat.mark;
    if (coat.stripes) {
      for (let i = 0; i < 11; i++) {
        g.beginPath();
        for (let y = 0; y <= 256; y += 8) g.lineTo(i * 24 + Math.sin(y * 0.05 + i) * 6, y);
        for (let y = 256; y >= 0; y -= 8) g.lineTo(i * 24 + 8 + Math.sin(y * 0.05 + i) * 6 + 4 * Math.sin(y * 0.11), y);
        g.fill();
      }
    }
    if (patchy) {
      for (let i = 0; i < 6; i++) {
        g.fillStyle = i % 2 ? '#2c2725' : coat.mark;
        g.beginPath();
        g.ellipse(40 + ((i * 83) % 220), 30 + ((i * 61) % 200), 34, 24, i, 0, 7);
        g.fill();
      }
    }
    // Hairs.
    for (let i = 0; i < 2600; i++) {
      g.strokeStyle = i % 2 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.09)';
      const x = Math.random() * 256;
      const y = Math.random() * 256;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + 5, y + (Math.random() - 0.5) * 5);
      g.stroke();
    }
  });
  const coatMat = solid('#ffffff', 0.95, { map: fur });
  const bib = solid(coat.bib, 0.95);
  const pink = solid('#d98f8c', 0.7);

  const object = new THREE.Group();
  const ball = (r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, m: THREE.Material = coatMat) =>
    mesh(new THREE.SphereGeometry(r, 24, 18).scale(sx, sy, sz).translate(x, y, z), m);

  // Pivots at the hips, so that the front comes up when it sits.
  const body = new THREE.Group();
  object.add(body);
  // Rump to neck in one piece: haunches, a bit of a waist, shoulders.
  const along = new THREE.SplineCurve([[0, -0.78], [0.42, -0.66], [0.68, -0.2], [0.7, 0.25], [0.63, 0.95], [0.64, 1.6], [0.62, 2.1], [0.48, 2.55], [0.34, 2.85], [0, 2.95]].map(([r, x]) => new THREE.Vector2(r, x)));
  const torso = new THREE.LatheGeometry(along.getPoints(44).map((v) => new THREE.Vector2(Math.max(0, v.x), v.y)), 30);
  body.add(mesh(torso.rotateZ(-Math.PI / 2).scale(1, 0.86, 1), coatMat));
  body.add(ball(0.42, 2.45, 0, -0.12, 0.8, 0.95, 1.1, bib));

  const head = new THREE.Group();
  body.add(head);
  head.add(ball(0.66, 0, 0, 0, 0.94, 1.02, 0.9));
  head.add(ball(0.27, 0.5, 0.13, -0.14, 1, 0.9, 0.75, bib), ball(0.27, 0.5, -0.13, -0.14, 1, 0.9, 0.75, bib));
  head.add(ball(0.08, 0.76, 0, -0.02, 0.8, 1.2, 0.8, pink));
  const lids: THREE.Mesh[] = [];
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.33, 0.66, 4).rotateX(Math.PI / 2).scale(0.55, 1, 1);
    head.add(mesh(ear.translate(-0.08, s * 0.4, 0.66).rotateX(-s * 0.12), coatMat));
    head.add(mesh(new THREE.ConeGeometry(0.21, 0.44, 4).rotateX(Math.PI / 2).scale(0.4, 1, 1).translate(0.05, s * 0.4, 0.65).rotateX(-s * 0.12), pink));
    head.add(ball(0.15, 0.5, s * 0.27, 0.12, 0.6, 1, 1, solid(coat.eyes, 0.15)));
    head.add(ball(0.075, 0.585, s * 0.275, 0.12, 0.5, 0.45, 1.5, solid('#050505', 0.1)));
    const lid = ball(0.17, 0.5, s * 0.27, 0.12, 0.65, 1, 1);
    lid.visible = false;
    lids.push(lid);
    head.add(lid);
  }
  const whiskers: THREE.Vector3[] = [];
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) whiskers.push(new THREE.Vector3(0.6, s * 0.2, -0.14), new THREE.Vector3(0.55, s * 0.95, -0.14 + k * 0.16));
  head.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(whiskers), new THREE.LineBasicMaterial({ color: '#f2efe8', transparent: true, opacity: 0.6 })));

  // Legs hang from a pivot at the top and are stretched to reach the table.
  const leg = (parent: THREE.Object3D, x: number, y: number, z: number, thick: number) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.add(mesh(new THREE.CylinderGeometry(thick, thick * 0.72, LEG, 14).rotateX(Math.PI / 2).translate(0, 0, -LEG / 2), coatMat));
    g.add(ball(thick * 0.95, 0.1, 0, -LEG + 0.12, 1.4, 1, 0.75, bib));
    parent.add(g);
    return g;
  };
  const front = [-1, 1].map((s) => leg(body, 2.05, s * 0.34, -0.2, 0.2));
  const hind = [-1, 1].map((s) => leg(object, -1.15, s * 0.4, 0.05, 0.25));

  const tail: THREE.Group[] = [];
  let at: THREE.Object3D = object;
  for (let i = 0; i < 9; i++) {
    const g = new THREE.Group();
    g.position.set(i ? -0.3 : -1.75, 0, i ? 0 : 0.25);
    g.add(ball(0.17 - i * 0.006, -0.15, 0, 0, 2.1, 1, 1, i === 8 && !coat.stripes ? bib : coatMat));
    at.add(g);
    tail.push(g);
    at = g;
  }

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
  let wag = seed % 7;
  let swipe = 0;
  const rig: CatRig = {
    update(dt, { speed, pose, held, content, drunk, wired }) {
      const ease = 1 - Math.exp(-dt * 7);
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

      const pitch = sit * 0.78 - eat * 0.22 - legUp * 0.4 - back * 0.2;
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
      for (const l of lids) l.visible = content || washing(pose) || (pose === LOAF && drunk > 0.6);

      const swing = Math.min(1, speed / 3) * 0.6;
      front.forEach((g, i) => {
        const up = i === 1 ? bat : 0;
        // Straight down whatever the body's doing, and long enough to reach.
        const z = body.position.z + g.position.x * Math.sin(pitch) + g.position.z * Math.cos(pitch);
        g.scale.z = THREE.MathUtils.lerp((z + HALF) / LEG, 0.8, Math.max(up, dangle));
        const wash = i === 1 ? paw : 0;
        g.scale.z = THREE.MathUtils.lerp(g.scale.z, 0.5 + wipe * 0.28, wash);
        g.rotation.y = pitch + Math.sin(stride + i * Math.PI) * swing * (1 - dangle) - up * (1.25 + Math.sin(swipe) * 0.5) - dangle * 0.35
          - wash * (pitch + 1.25 + lick * 0.1 + wipe * (0.55 + Math.sin(chew * 0.5) * 0.25));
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
        g.rotation.x = high * 0.45;
      });
      const curl = sit * 0.28 + loaf * 0.36;
      tail.forEach((g, i) => {
        if (!i) g.position.z = 0.25 - drop * 1.25;
        // Up when it's walking, round its feet when it isn't.
        g.rotation.y = i ? (1 - Math.max(sit, loaf)) * (i < 5 ? 0.16 : -0.22) : (1 - Math.max(sit, loaf)) * 0.55;
        g.rotation.z = curl + Math.sin(wag - i * 0.45) * (i > 4 ? 0.16 : 0.06);
      });
    },
  };
  rig.update(1, { speed: 0, pose: STAND, held: false, content: false, drunk: 0, wired: 0 });
  return {
    object, half: HALF, radius: 2.9, cat: rig,
    hulls: [shifted(boxHull(1.9, 0.5, 1.4), 0.1, 0, -0.1)], density: 1.6, bounce: 0, friction: 0.3,
  };
}
