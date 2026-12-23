import { Color, type ShaderMaterial } from 'three';
import { LIQUIDS, type Blend, type Liquid } from './catalog';

type Name = keyof typeof LIQUIDS;

/** Fractions travel with a pour, even when it came from another mixed drink. */
export function blend(previous: Blend, incoming: Blend, share: number): Blend {
  if (share >= 1) return incoming;
  const result: Blend = {};
  for (const name of Object.keys(previous) as Name[]) result[name] = previous[name]! * (1 - share);
  for (const name of Object.keys(incoming) as Name[]) result[name] = (result[name] ?? 0) + incoming[name]! * share;
  return result;
}

/** Both the side and the top of the liquid have their own color in the shader. */
export function colorDrink(material: ShaderMaterial, contents: Blend) {
  const u = material.uniforms;
  const body = new Color(0), foam = new Color(0);
  const absorb: Liquid['absorb'] = [0, 0, 0];
  let head = 0, clear = 0, fizz = false;
  for (const name of Object.keys(contents) as Name[]) {
    const liquid: Liquid = LIQUIDS[name];
    const fraction = contents[name]!;
    body.add(new Color(liquid.body).multiplyScalar(fraction));
    foam.add(new Color(liquid.foam ?? liquid.body).multiplyScalar(fraction * (liquid.foam ? 1 : 1.5)));
    for (let i = 0; i < 3; i++) absorb[i] += liquid.absorb[i] * fraction;
    if (liquid.foam) head += fraction;
    if (liquid.fizz && fraction > 0.001) fizz = true;
    if (['gin', 'water', 'clubsoda', 'everclear', 'bongwater'].includes(name)) clear += fraction;
  }
  u.body.value.copy(body);
  u.foam.value.copy(foam);
  u.head.value = head > 0.05 ? 0.42 * head : 0;
  u.solid.value = 0.95 - 0.4 * clear;
  if (!fizz) u.fizz.value = 0;
  return { contents, absorb, fizz };
}

/** Horizontal slope of the surface normal. A change in speed kicks the
 * spring once, even when the whole stop falls between two frames. */
export class Slosh {
  x = 0;
  y = 0;
  private vx = 0;
  private vy = 0;
  private lastX = 0;
  private lastY = 0;

  step(x: number, y: number, dt: number) {
    if (dt <= 0) return;
    this.vx += (x - this.lastX) * 0.48;
    this.vy += (y - this.lastY) * 0.48;
    this.lastX = x;
    this.lastY = y;
    const limit = Math.max(1, Math.hypot(this.vx, this.vy) / 22);
    this.vx /= limit;
    this.vy /= limit;
    const steps = Math.ceil(dt * 120);
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.vx -= (170 * this.x + 7 * this.vx) * h;
      this.vy -= (170 * this.y + 7 * this.vy) * h;
      this.x += this.vx * h;
      this.y += this.vy * h;
    }
  }
}

/** Gentle surface motion stays in the cup. A breaking wave sheds just
 * a fraction of the flow of a deliberately tipped glass. */
export function sloshLoss(slope: number, over: number, flow: number, dt: number) {
  if (over <= 0.02 || slope <= 0.32) return 0;
  return Math.min(0.38, over * 0.65, slope - 0.32) * flow * dt;
}
