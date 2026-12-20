import { expect, it } from 'vitest';
import * as THREE from 'three';
import { buildModel } from './models';

function sample() {
  const { object, mallow } = buildModel('marshmallow');
  const geometry = (object.children[0] as THREE.Mesh).geometry;
  const step = (heat = 0) => {
    mallow!.step(1 / 60, object.quaternion, heat);
    geometry.computeBoundingBox();
    return geometry.boundingBox!.getSize(new THREE.Vector3());
  };
  return { mallow: mallow!, step };
}

it('compresses on landing and recovers without oscillation', () => {
  const { mallow, step } = sample();
  const rest = step();
  mallow.press(16);
  let last = step().z;
  expect(last).toBeLessThan(rest.z * 0.85);
  for (let i = 0; i < 60; i++) {
    const height = step().z;
    expect(height).toBeGreaterThanOrEqual(last);
    expect(height).toBeLessThanOrEqual(rest.z);
    last = height;
  }
  expect(last).toBeCloseTo(rest.z, 2);
});

it('puffs up before slumping when heated', () => {
  const { step } = sample();
  const rest = step();
  const puffed = step(0.18);
  expect(puffed.x).toBeGreaterThan(rest.x * 1.1);
  expect(puffed.z).toBeGreaterThan(rest.z * 1.2);
  const melted = step(0.55);
  expect(melted.x).toBeGreaterThan(rest.x * 1.3);
  expect(melted.z).toBeLessThan(rest.z * 0.7);
});

it('shares vertices on both sides of every edge, including the lathe seam', () => {
  const { object } = buildModel('marshmallow');
  const indices = (object.children[0] as THREE.Mesh).geometry.index!.array;
  const edges = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = indices[i + j], b = indices[i + (j + 1) % 3];
      const key = [Math.min(a, b), Math.max(a, b)].join('/');
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  expect(new Set(edges.values())).toEqual(new Set([2]));
});
