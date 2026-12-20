/** Three quick strokes back and forth, measured in screen pixels so zoom
 * and frame rate don't affect the gesture. One detector per grab. */
export class Shake {
  private dx = 0;
  private dy = 0;
  private turns = 0;

  constructor(private x: number, private y: number, private since: number) {}

  move(x: number, y: number, now: number): boolean {
    const dx = x - this.x, dy = y - this.y;
    if (now - this.since > 230) {
      this.dx = this.dy = this.turns = 0;
    } else {
      const distance = Math.hypot(dx, dy);
      if (distance < 24) return false;
      const dot = (dx * this.dx + dy * this.dy) / distance;
      this.turns = dot < -0.65 ? this.turns + 1 : dot > 0.65 ? this.turns : 0;
      this.dx = dx / distance;
      this.dy = dy / distance;
    }
    this.x = x;
    this.y = y;
    this.since = now;
    if (this.turns < 2) return false;
    this.turns = 0;
    return true;
  }
}
