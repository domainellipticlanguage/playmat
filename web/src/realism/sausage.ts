import * as THREE from 'three';
import { mesh, ringHull, solid, type Model } from './models';

export const COOKED = 0.4;
export const SPLIT = 0.64;
export const BURNT = 0.78;
// A link has no volume to pour. Its synced fill records the marinade.
export const WINE = 0.5;
export const BEER = 0.75;

export function sausage(coin: boolean): Model {
  const object = new THREE.Group();
  const skin = solid('#ec9380', 0.32, { vertexColors: true });
  const half = coin ? 0.19 : 0.55;
  const shell = coin
    ? new THREE.CylinderGeometry(0.53, 0.53, 2 * half, 40, 5).rotateX(Math.PI / 2)
    : new THREE.CapsuleGeometry(0.55, 2.16, 10, 40, 32);
  const p = shell.attributes.position;
  const colors = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
  shell.setAttribute('color', colors);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const fleck = Math.sin(34 * x + 11 * y) * Math.sin(45 * y + 19 * z);
    const shade = 0.92 + 0.14 * fleck + 0.045 * Math.cos(19 * y);
    colors.setXYZ(i, shade, shade, shade);
    if (!coin) p.setXYZ(i, x * (1 + 0.012 * fleck) + 0.12 * y * y - 0.11, y, z * (1 + 0.018 * fleck));
  }
  shell.computeVertexNormals();
  object.add(mesh(shell, skin));
  const split = new THREE.Group();
  const toast = colors.array.slice();
  for (let i = 0; i < p.count; i++) {
    const band = Math.cos(10.5 * p.getY(i) - 4 * p.getX(i) + p.getZ(i));
    const mark = coin ? 1 : 1 - 0.64 * THREE.MathUtils.smoothstep(band, 0.67, 1);
    toast[i * 3] *= mark;
    toast[i * 3 + 1] *= mark * mark;
    toast[i * 3 + 2] *= mark * mark;
  }
  const raw = colors.array.slice();
  const meat = coin ? solid('#ef8994', 0.57, { side: THREE.DoubleSide }) : null;
  if (meat) {
    // Both faces show pale fat and pepper in the cut meat, inside a fried rim.
    const cut = new THREE.CircleGeometry(0.465, 40);
    const specks = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 6),
      solid('#ffffff', 0.66, { side: THREE.DoubleSide }), 90);
    for (const sign of [-1, 1]) {
      const face = mesh(cut, meat);
      face.position.z = sign * (half + 0.002);
      object.add(face);
    }
    for (let i = 0; i < specks.count; i++) {
      const a = i * 2.4, r = 0.41 * Math.sqrt((i % 45) / 45);
      const size = 0.016 + 0.025 * Math.sin(i * 5) ** 2;
      specks.setMatrixAt(i, new THREE.Matrix4().makeRotationZ(a).scale(new THREE.Vector3(size, size * 0.68, 1))
        .setPosition(Math.cos(a) * r, Math.sin(a) * r, (i < 45 ? -1 : 1) * (half + 0.004)));
      specks.setColorAt(i, new THREE.Color(i % 5 ? '#ffd3a2' : '#933b20'));
    }
    object.add(specks);
  } else {
    const casing = solid('#c36748', 0.45);
    for (const end of [-1, 1]) {
      const knot = mesh(new THREE.CylinderGeometry(0.155, 0.047, 0.2, 7), casing);
      knot.position.set(0.23, end * 1.69, 0);
      knot.rotation.z = end < 0 ? Math.PI + 0.32 : -0.32;
      object.add(knot);
    }
    for (let i = -1; i <= 1; i++) {
      const slit = mesh(new THREE.SphereGeometry(1, 18, 10), solid('#ffae67', 0.5));
      slit.scale.set(0.32, 0.057, 0.042);
      slit.rotation.z = 0.43;
      slit.position.set(-0.1 + 0.06 * i * i, i * 0.65, 0.532);
      split.add(slit);
    }
    object.add(split);
  }
  const hull = coin ? ringHull([[0.49, 0], [0.53, half], [0.49, 2 * half]], half)
    : new Float32Array(new THREE.CapsuleGeometry(0.54, 2.14, 4, 12).attributes.position.array);
  let last = -1, marinade = -1;
  return {
    object, half, layer: 0x0004fff7, radius: coin ? 0.53 : 1.68, hulls: [hull], density: 0.92, bounce: 0.19, friction: 0.74,
    cookSausage(wear, fill) {
      if (last === wear && marinade === fill) return;
      last = wear;
      marinade = fill;
      const brown = THREE.MathUtils.smoothstep(wear, 0.04, COOKED);
      const char = THREE.MathUtils.smoothstep(wear, COOKED + 0.06, 0.87);
      skin.color.set(fill === WINE ? '#b4435d' : '#f29d8d')
        .lerp(new THREE.Color(fill === WINE ? '#842035' : fill === BEER ? '#e58825' : '#c4531c'), brown)
        .lerp(new THREE.Color('#29150f'), char);
      skin.roughness = 0.36 - 0.07 * brown + 0.5 * char;
      if (meat) {
        meat.color.set('#ef8994').lerp(new THREE.Color('#ffa768'), brown).lerp(new THREE.Color('#522312'), char);
      } else {
        colors.array.set(wear >= COOKED ? toast : raw);
        colors.needsUpdate = true;
      }
      split.visible = wear >= SPLIT;
      if (!coin) object.scale.set(1, 1 - 0.07 * brown - 0.06 * char, 1);
    },
  };
}
