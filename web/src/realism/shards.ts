/**
 * Broken glass: what's left of a drink that went over the edge. Pieces fly,
 * bounce on the floor, skid and lie there a while. Each client throws its own.
 */
import * as THREE from 'three';

/** How far the floor seems to be below the tabletop. (A real floor would be
 * hidden behind the table, from where we're looking.) */
export const GROUND = -4;
const LIE_MS = 45_000;
const FADE_MS = 4000;
const MAX_SMASHES = 10;
const GLASS = 0.72;
const WET = 0.38;

interface Piece {
  mesh: THREE.Mesh;
  v: THREE.Vector3;
  axis: THREE.Vector3;
  spin: number;
}

interface Smash {
  group: THREE.Group;
  pieces: Piece[];
  born: number;
  flying: boolean;
  mats: THREE.Material[];
  /** Lands on the table, if it's over it. */
  high: boolean;
  lie: number;
}

/** A flat, sharp, slightly thick splinter. */
function splinter(size: number): THREE.BufferGeometry {
  const n = 3 + Math.floor(Math.random() * 3);
  const start = Math.random() * 7;
  const shape = new THREE.Shape();
  for (let i = 0; i < n; i++) {
    const a = start + ((i + Math.random() * 0.6) / n) * Math.PI * 2;
    const r = size * (0.45 + Math.random() * 0.75);
    shape[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r * 0.75);
  }
  return new THREE.ExtrudeGeometry(shape, { depth: 0.05, bevelEnabled: false });
}

/** What was in it, all over the floor. */
function splat(color: string, size: number): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  const blob = (x: number, y: number, r: number) => {
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fill();
  };
  for (let i = 0; i < 26; i++) {
    const a = Math.random() * 7;
    const d = Math.random() ** 0.7 * 62;
    blob(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, 14 + Math.random() * 22);
  }
  for (let i = 0; i < 30; i++) {
    const a = Math.random() * 7;
    const d = 70 + Math.random() * 52;
    blob(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, 1.5 + Math.random() * 4);
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map, color: '#8a8a8a', transparent: true, opacity: WET, depthWrite: false }));
}

export class Shards {
  private smashes: Smash[] = [];

  constructor(private readonly scene: THREE.Scene, private readonly gravity: number, private readonly wake: () => void) {}

  get any(): boolean {
    return this.smashes.length > 0;
  }

  /** Pieces in the air, or on their way out? */
  lively(now: number): boolean {
    return this.smashes.some((s) => s.flying || now - s.born > s.lie);
  }

  /** Bits of plastic, from something that went off on the table. */
  scatter(at: THREE.Vector3, color: string): void {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, transparent: true, opacity: 1, side: THREE.DoubleSide, flatShading: true });
    const pieces = Array.from({ length: 16 }, (): Piece => {
      const mesh = new THREE.Mesh(splinter(0.1 + Math.random() * 0.22), mat);
      mesh.position.copy(at);
      mesh.quaternion.random();
      mesh.renderOrder = 4;
      group.add(mesh);
      const a = Math.random() * Math.PI * 2;
      const fast = 10 + Math.random() * 26;
      return { mesh, axis: new THREE.Vector3().randomDirection(), spin: (Math.random() - 0.5) * 60, v: new THREE.Vector3(Math.cos(a) * fast, Math.sin(a) * fast, 10 + Math.random() * 26) };
    });
    this.add(group, pieces, [mat], true, 9000);
  }

  smash(at: THREE.Vector3, v: THREE.Vector3, glass: string, size: number, spilled: { color: string; amount: number } | null): void {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: glass, roughness: 0.12, transparent: true, opacity: GLASS, envMapIntensity: 2.2, side: THREE.DoubleSide, flatShading: true,
    });
    const mats: THREE.Material[] = [mat];
    const pieces: Piece[] = [];
    const s = (k: number) => (Math.random() - 0.5) * k;
    for (let i = 0; i < 46; i++) {
      const big = i < 14;
      const mesh = new THREE.Mesh(splinter(size * (big ? 0.4 + Math.random() * 0.4 : 0.1 + Math.random() * 0.16)), mat);
      mesh.position.set(at.x + s(0.8), at.y + s(0.8), GROUND + 0.1 + Math.random() * 0.8);
      mesh.quaternion.random();
      mesh.renderOrder = 4;
      group.add(mesh);
      const a = Math.random() * Math.PI * 2;
      const fast = (big ? 5 : 11) * (0.3 + Math.random());
      pieces.push({
        mesh, axis: new THREE.Vector3().randomDirection(), spin: s(50),
        v: new THREE.Vector3(Math.cos(a) * fast + v.x * 0.25, Math.sin(a) * fast + v.y * 0.25, 8 + Math.random() * (big ? 8 : 18)),
      });
    }
    if (spilled && spilled.amount > 0.03) {
      const pool = splat(spilled.color, 3 + 4 * Math.sqrt(spilled.amount));
      pool.position.set(at.x, at.y, GROUND + 0.01);
      pool.rotation.z = Math.random() * 7;
      group.add(pool);
      mats.push(pool.material);
    }
    this.add(group, pieces, mats, false, LIE_MS);
  }

  private add(group: THREE.Group, pieces: Piece[], mats: THREE.Material[], high: boolean, lie: number): void {
    if (this.smashes.length >= MAX_SMASHES) this.clear(this.smashes[0]);
    this.scene.add(group);
    const smash: Smash = { group, pieces, born: performance.now(), flying: true, mats, high, lie };
    this.smashes.push(smash);
    // The table goes to sleep in the meantime.
    setTimeout(() => this.smashes.includes(smash) && this.wake(), lie + 50);
    this.wake();
  }

  step(dt: number, now: number): void {
    for (const s of [...this.smashes]) {
      if (s.flying) {
        s.flying = false;
        for (const p of s.pieces) {
          const { mesh, v } = p;
          if (!v.lengthSq()) continue;
          s.flying = true;
          v.z -= this.gravity * 0.6 * dt;
          mesh.position.addScaledVector(v, dt);
          mesh.rotateOnWorldAxis(p.axis, p.spin * dt);
          const { x, y, z } = mesh.position;
          const floor = (s.high && z > -0.5 && x > 0 && x < 24 && y < 0 && y > -24 ? 0 : GROUND) + 0.03;
          if (z > floor || v.z > 0) continue;
          mesh.position.z = floor;
          v.set(v.x * 0.6, v.y * 0.6, -v.z * 0.35);
          p.spin *= 0.5;
          if (v.z > 2) continue;
          // Down: lie flat, whichever way it's turned.
          v.set(0, 0, 0);
          mesh.rotation.set((Math.random() - 0.5) * 0.3, (Math.random() - 0.5) * 0.3, Math.random() * 7);
        }
      }
      const age = now - s.born - s.lie;
      if (age > FADE_MS) this.clear(s);
      else if (age > 0) s.mats.forEach((m, i) => (m.opacity = (i ? WET : s.high ? 1 : GLASS) * (1 - age / FADE_MS)));
    }
  }

  clear(only?: Smash): void {
    for (const s of only ? [only] : [...this.smashes]) {
      this.scene.remove(s.group);
      s.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      for (const m of s.mats) {
        (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      }
      this.smashes.splice(this.smashes.indexOf(s), 1);
    }
  }
}
