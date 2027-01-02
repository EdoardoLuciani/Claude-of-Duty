import { Line3, Vector3 } from 'three';

/** The dust cloud a heavy blast raises, as fractions of its radius. Nobody sees through it: FX
 * fills this volume and the AI tests sight lines against it. */
export const STRIKE_DUST = {
  radius: 0.42,
  /** Its centre above the impact. */
  height: 0.17,
  /** How long it stays opaque. */
  seconds: 6,
} as const;

/** Every cloud that still blocks sight. */
export class StrikeDust {
  private clouds: { center: Vector3; radius: number; until: number }[] = [];
  private readonly line = new Line3();
  private readonly near = new Vector3();

  raise({ x, y, z }: Vector3, blast: number, now: number): void {
    this.clouds = this.clouds.filter(({ until }): boolean => until > now);
    this.clouds.push({
      center: new Vector3(x, y + blast * STRIKE_DUST.height, z),
      radius: blast * STRIKE_DUST.radius,
      until: now + STRIKE_DUST.seconds,
    });
  }
  clear(): void {
    this.clouds.length = 0;
  }
  /** Whether a cloud hides two points from each other, unless they are face to face. */
  hides(from: Vector3, to: Vector3, now: number): boolean {
    if (!this.clouds.length || from.distanceTo(to) < 4.5) return false;
    this.line.set(from, to);
    return this.clouds.some(
      ({ center, radius, until }): boolean =>
        now < until &&
        this.line.closestPointToPoint(center, true, this.near).distanceTo(center) < radius
    );
  }
}
