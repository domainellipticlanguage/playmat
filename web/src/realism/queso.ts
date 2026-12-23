import * as THREE from 'three';
import { hollow, mesh, ringHull, solid, type Model } from './models';
import { cupPaper } from './soft';

// A held snack can slide over the paper rim without shoving the cup.
const cupLayer = 0x0020ffff;
export const heldSnackLayer = 0x0001ffdf;
const cheese = () => solid('#ff9d15', 0.28, { envMapIntensity: 0.55 });
export const level = (fill: number) => -0.55 + fill * 0.98;
const half = 0.66;

/** Both halves meet along the same uneven fracture until the first dip. */
export function chipHalf(tip: boolean) {
  const ring = new THREE.RingGeometry(0.001, 1.15, 20, 10, tip ? -Math.PI / 2 : Math.PI / 2, Math.PI);
  const p = ring.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) * 0.82;
    const x = p.getX(i) + (Math.abs(p.getX(i)) < 0.001 ? 0.075 * Math.sin(23 * y) : 0);
    p.setXYZ(i, x, y, 0.13 * x * x - 0.15 * y * y + 0.02 * Math.sin(x * 9 + y * 4));
  }
  ring.computeVertexNormals();
  return mesh(ring, solid('#e9b94c', 0.6, { side: THREE.DoubleSide }));
}

/** A damped surface in the cup's frame. Gravity and acceleration push the
 * high side up, and a chip displaces a little mound around the contact. */
export class Queso {
  private surface = new THREE.RingGeometry(0.001, 1, 64, 14);
  private rest = this.surface.attributes.position.clone();
  private velocity = new Float32Array(this.rest.count);
  private sauce = mesh(this.surface, cheese());
  private peppers = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.075, 0.045), solid('#ffffff'), 17);
  private last = new THREE.Vector3();
  private matrix = new THREE.Matrix4();
  private rotation = new THREE.Quaternion();
  private scale = new THREE.Vector3();
  private position = new THREE.Vector3();

  private chips: THREE.Mesh[] = [];

  constructor(private group: THREE.Group) {
    group.add(this.sauce, this.peppers);
    this.peppers.frustumCulled = false;
    for (let i = 0; i < this.peppers.count; i++) {
      this.peppers.setColorAt(i, new THREE.Color(['#bd3811', '#61791f', '#ec641b'][i % 3]));
    }
  }

  // The broken pieces stick in the thick dip until the cup is refilled.
  step(dt: number, fill: number, q: THREE.Quaternion, velocity: THREE.Vector3, dip?: THREE.Vector3, wear = 0) {
    const count = Math.round(wear * 6);
    while (this.chips.length < count) {
      const piece = chipHalf(true);
      const a = this.chips.length * 2.4;
      piece.rotation.set(0, 0.55, a, 'ZYX');
      piece.position.set(-0.18 * Math.cos(a), -0.18 * Math.sin(a), level(fill) + 0.4);
      this.chips.push(piece);
      this.group.add(piece);
    }
    let settling = false;
    this.chips.forEach((piece, i) => {
      piece.visible = i < count;
      if (!piece.visible) return;
      const target = Math.max(-0.09, level(fill) + 0.24 - (count - i - 1) * 0.09);
      piece.position.z = THREE.MathUtils.damp(piece.position.z, target, 12, dt);
      settling ||= Math.abs(piece.position.z - target) > 0.005;
    });
    this.peppers.visible = this.sauce.visible = fill > 0;
    if (!fill || !dt) return settling;
    const force = velocity.clone().sub(this.last).divideScalar(dt).clampLength(0, 70);
    this.last.copy(velocity);
    force.z += 95;
    force.applyQuaternion(q.clone().invert());
    const p = this.surface.attributes.position;
    const radius = 1.14 + 0.22 * fill;
    let moving = settling;
    const h = Math.min(0.035, dt);
    for (let i = 0; i < p.count; i++) {
      const u = this.rest.getX(i), v = this.rest.getY(i);
      const x = radius * u, y = radius * v;
      const d2 = dip ? (x - dip.x) ** 2 + (y - dip.y) ** 2 : Infinity;
      const wake = 0.23 * Math.exp(-3 * d2) - 0.34 * Math.exp(-16 * d2);
      const slope = -(x * force.x + y * force.y) / Math.max(45, force.z);
      const curl = 0.055 * (u * u + v * v) ** 6 + 0.022 * Math.sin(x * 6) * Math.cos(y * 7);
      const target = THREE.MathUtils.clamp(level(fill) + slope + wake + curl, -0.57, half);
      const delta = target - p.getZ(i);
      this.velocity[i] += (120 * delta - 15 * this.velocity[i]) * h;
      const z = p.getZ(i) + this.velocity[i] * h;
      // Match the taper of the pleated paper at the edge.
      const r = (1.275 + 0.246 * z) * (1 + 0.018 * Math.sin(24 * Math.atan2(v, u)));
      p.setXYZ(i, u * r, v * r, z);
      moving ||= Math.abs(delta) > 0.006 || Math.abs(this.velocity[i]) > 0.02;
    }
    p.needsUpdate = true;
    this.surface.computeVertexNormals();
    for (let i = 0; i < this.peppers.count; i++) {
      const j = (4 + i * 7 % 10) * 65 + i * 23 % 64;
      this.position.fromBufferAttribute(p, j);
      this.rotation.setFromEuler(new THREE.Euler(0.2, 0.15, i * 2.4));
      this.scale.setScalar(0.6 + (i % 4) * 0.17);
      this.peppers.setMatrixAt(i, this.matrix.compose(this.position, this.rotation, this.scale));
    }
    this.peppers.instanceMatrix.needsUpdate = true;
    return moving;
  }
}

export function queso(): Model {
  const object = new THREE.Group();
  object.add(mesh(cupPaper(0.74).scale(1.31, 1.31, half / 0.74), solid('#fff4de', 0.9, { side: THREE.DoubleSide })));
  const walls = hollow([[1.1, 0], [1.44, 1.32]], [[1.04, 0.09], [1.36, 1.32]], half);
  const sauce = new Queso(object);
  sauce.step(1 / 30, 1, new THREE.Quaternion(), new THREE.Vector3());
  return { object, queso: sauce, layer: cupLayer, half, radius: 1.62, density: 1.1, bounce: 0.04, friction: 0.86,
    hulls: [ringHull([[1.08, 0], [1.1, 0.11]], half), ...walls] };
}

export function dollop(): Model {
  const object = new THREE.Group();
  const g = new THREE.SphereGeometry(1, 36, 16);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getY(i), p.getX(i));
    const r = 0.83 + 0.06 * Math.sin(3 * a) + 0.05 * Math.cos(5 * a);
    p.setXYZ(i, p.getX(i) * r, p.getY(i) * r * 0.86, Math.max(-0.06, p.getZ(i) * 0.11));
  }
  g.computeVertexNormals();
  object.add(mesh(g, cheese()));
  return { object, half: 0.06, radius: 0.92, density: 0.38, bounce: 0, friction: 1.2,
    hulls: [ringHull([[0.62, 0], [0.62, 0.12]], 0.06)] };
}

/** Rounded triangular corn chip with blisters and toasted specks. */
export function tortilla(): Model {
  const object = new THREE.Group();
  const vertices = [new THREE.Vector2(1.42, 0), new THREE.Vector2(-0.71, 1.21), new THREE.Vector2(-0.71, -1.21)];
  const pts: THREE.Vector3[] = [];
  const faces: number[] = [];
  const colors: number[] = [];
  const n = 38;
  for (let row = 0; row <= n; row++) {
    for (let col = 0; col <= row; col++) {
      const a = row / n, b = col / n;
      const v = vertices[0].clone().multiplyScalar(1 - a).addScaledVector(vertices[1], a - b).addScaledVector(vertices[2], b);
      v.clampLength(0, 1.29);
      const { x, y } = v;
      const fleck = Math.abs(Math.sin(x * 179 + y * 511) * 239.31) % 1;
      const bubble = Math.max(0, Math.sin(x * 19 + y * 5) * Math.sin(y * 16)) ** 3;
      const z = 0.12 * y * y - 0.075 * x * x + 0.055 * bubble + 0.018 * fleck;
      const i = pts.push(new THREE.Vector3(x, y, z)) - 1;
      const c = new THREE.Color('#ffd477').lerp(new THREE.Color('#914211'), fleck < 0.068 ? 0.82 : 0.21 * fleck + 0.42 * bubble);
      colors.push(c.r, c.g, c.b);
      if (col) faces.push(i - row - 1, i - 1, i);
      if (col && col < row) faces.push(i - row - 1, i, i - row);
    }
  }
  const g = new THREE.BufferGeometry().setFromPoints(pts);
  g.setIndex(faces);
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  object.add(mesh(g, solid('#ffffff', 0.85, { side: THREE.DoubleSide, vertexColors: true })));
  const hull = new Float32Array(vertices.flatMap(({ x, y }) => [x, y, -0.13, x, y, 0.13]));
  return { object, half: 0.13, radius: 1.42, hulls: [hull], density: 0.18, bounce: 0.17, friction: 0.7 };
}

/** A coating stays with the food. The strand narrows as it stretches. */
export class Dip {
  readonly tip: THREE.Vector3;
  readonly coating = new THREE.Group();
  private strand = mesh(new THREE.CylinderGeometry(1, 1, 1, 10, 12), cheese());
  private axis = new THREE.Vector3(0, 1, 0);
  from?: string;

  constructor(object: THREE.Group, kind: string) {
    const puff = kind === 'cheeto', knot = kind === 'pretzel';
    this.tip = new THREE.Vector3(knot ? 1.47 : puff ? 0.89 : 1.08, puff ? 0.14 : 0, kind === 'tortilla' ? -0.09 : 0);
    const sauce = cheese();
    const cap = new THREE.SphereGeometry(1, 28, 18).scale(0.48, puff ? 0.32 : 0.53, puff || knot ? 0.35 : 0.22);
    const puffs = cap.attributes.position;
    for (let i = 0; i < puffs.count; i++) {
      const x = puffs.getX(i), y = puffs.getY(i), z = puffs.getZ(i);
      const r = 1 + 0.06 * Math.sin(x * 17 + y * 8) + 0.08 * Math.cos(14 * y + 7 * z);
      puffs.setXYZ(i, x * r, y * r, z * r);
    }
    cap.computeVertexNormals();
    cap.translate(-0.18, 0, kind === 'chip' ? 0.11 : 0);
    this.coating.add(mesh(cap, sauce));
    this.coating.add(mesh(new THREE.SphereGeometry(0.145, 16, 12).scale(1, 1, 1.5).translate(0.1, -0.09, -0.17), sauce));
    if (kind === 'tortilla') {
      this.coating.add(mesh(new THREE.BoxGeometry(0.1, 0.07, 0.045).rotateZ(0.4).translate(-0.26, 0.13, 0.2), solid('#ad381a')));
      this.coating.add(mesh(new THREE.BoxGeometry(0.08, 0.06, 0.04).rotateZ(-0.8).translate(-0.12, -0.18, 0.2), solid('#587126')));
    }
    if (kind === 'chip') this.coating.scale.setScalar(0.76);
    this.coating.position.copy(this.tip);
    const p = this.strand.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const r = 0.28 + 0.72 * (2 * p.getY(i)) ** 6;
      p.setXYZ(i, p.getX(i) * r, p.getY(i), p.getZ(i) * r);
    }
    this.strand.geometry.computeVertexNormals();
    this.coating.visible = this.strand.visible = false;
    object.add(this.coating, this.strand);
  }

  stretch(end?: THREE.Vector3) {
    this.strand.visible = false;
    if (!end || end.distanceTo(this.tip) > 3.6) {
      this.from = undefined;
      return;
    }
    const d = end.clone().sub(this.tip);
    const length = d.length();
    if (length < 0.16) return;
    this.strand.visible = true;
    this.strand.position.lerpVectors(this.tip, end, 0.5);
    this.strand.quaternion.setFromUnitVectors(this.axis, d.normalize());
    const radius = 0.23 / Math.sqrt(1 + length);
    this.strand.scale.set(radius, length, radius);
  }
}
