// The movement twins: the same four models as the C# SDK, in float32 (Math.fround after every
// + − × ÷ √, in the same order), so client prediction and the server agree within the golden file's 1e-4.

const f = Math.fround;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
/** Moves `c` towards `t` by at most `d`, never past it. */
const towards = (c: number, t: number, d: number) => (c < t ? Math.min(f(c + d), t) : c > t ? Math.max(f(c - d), t) : t);

export type MovementState = Record<string, number | boolean>;
export type MovementInput = Record<string, number | boolean>;
export type MovementParams = Record<string, number>;

export type MovementModel = {
  params: string[];
  state: string[];
  input: string[];
  /** Returns a new state; the argument is left alone. */
  step(state: MovementState, input: MovementInput, params: MovementParams, dt: number): MovementState;
};

const num = (o: Record<string, number | boolean>, k: string) => f(Number(o[k] ?? 0));

/** TopDown2D on any pair of axes. */
function planar(x: number, y: number, vx: number, vy: number, moveX: number, moveY: number, p: MovementParams, dt: number) {
  let mx = clamp(moveX, -1, 1);
  let my = clamp(moveY, -1, 1);
  const len2 = f(f(mx * mx) + f(my * my));
  if (len2 > 1) {
    const len = f(Math.sqrt(len2));
    mx = f(mx / len);
    my = f(my / len);
  }
  const maxSpeed = f(p.maxSpeed);
  const d = f((len2 > 0 ? f(p.accel) : f(p.decel)) * dt);
  const nvx = towards(vx, f(mx * maxSpeed), d);
  const nvy = towards(vy, f(my * maxSpeed), d);
  return { x: f(x + f(nvx * dt)), y: f(y + f(nvy * dt)), vx: nvx, vy: nvy };
}

/** Platformer2D's vertical step: jump, gravity, fall cap, ground at y = 0. */
function vertical(y: number, vy: number, grounded: boolean, jump: boolean, p: MovementParams, dt: number) {
  if (jump && grounded) vy = f(p.jumpSpeed);
  vy = f(vy - f(f(p.gravity) * dt));
  const maxFall = f(p.maxFallSpeed);
  if (vy < -maxFall) vy = -maxFall;
  y = f(y + f(vy * dt));
  if (y <= 0) return { y: 0, vy: vy < 0 ? 0 : vy, grounded: true };
  return { y, vy, grounded: false };
}

export const MOVEMENT_MODELS: Record<string, MovementModel> = {
  TopDown2D: {
    params: ["maxSpeed", "accel", "decel"],
    state: ["x", "y", "vx", "vy"],
    input: ["moveX", "moveY"],
    step(s, i, p, dt) {
      return planar(num(s, "x"), num(s, "y"), num(s, "vx"), num(s, "vy"), num(i, "moveX"), num(i, "moveY"), p, f(dt));
    },
  },
  Platformer2D: {
    params: ["maxSpeed", "accel", "decel", "gravity", "jumpSpeed", "maxFallSpeed"],
    state: ["x", "y", "vx", "vy", "grounded"],
    input: ["moveX", "jump"],
    step(s, i, p, dt) {
      dt = f(dt);
      const mx = clamp(num(i, "moveX"), -1, 1);
      const vx = towards(num(s, "vx"), f(mx * f(p.maxSpeed)), f((mx !== 0 ? f(p.accel) : f(p.decel)) * dt));
      const x = f(num(s, "x") + f(vx * dt));
      const v = vertical(num(s, "y"), num(s, "vy"), s.grounded === true, i.jump === true, p, dt);
      return { x, y: v.y, vx, vy: v.vy, grounded: v.grounded };
    },
  },
  Walker3D: {
    params: ["maxSpeed", "accel", "decel", "gravity", "jumpSpeed", "maxFallSpeed"],
    state: ["x", "y", "z", "vx", "vy", "vz", "grounded"],
    input: ["moveX", "moveZ", "jump"],
    step(s, i, p, dt) {
      dt = f(dt);
      const flat = planar(num(s, "x"), num(s, "z"), num(s, "vx"), num(s, "vz"), num(i, "moveX"), num(i, "moveZ"), p, dt);
      const v = vertical(num(s, "y"), num(s, "vy"), s.grounded === true, i.jump === true, p, dt);
      return { x: flat.x, y: v.y, z: flat.y, vx: flat.vx, vy: v.vy, vz: flat.vy, grounded: v.grounded };
    },
  },
  ArcadeCar: {
    params: ["maxSpeed", "maxReverseSpeed", "accel", "brake", "drag", "turnRate"],
    state: ["x", "z", "dirX", "dirZ", "speed"],
    input: ["throttle", "steer"],
    step(s, i, p, dt) {
      dt = f(dt);
      const t = clamp(num(i, "throttle"), -1, 1);
      const steer = clamp(num(i, "steer"), -1, 1);
      const maxSpeed = f(p.maxSpeed);
      let speed = num(s, "speed");
      if (t > 0) speed = f(speed + f(f(t * (speed < 0 ? f(p.brake) : f(p.accel))) * dt));
      else if (t < 0) speed = f(speed + f(f(t * (speed > 0 ? f(p.brake) : f(p.accel))) * dt));
      else speed = towards(speed, 0, f(f(p.drag) * dt));
      speed = clamp(speed, -f(p.maxReverseSpeed), maxSpeed);
      // Turn by a (positive turns right, from +z towards +x) with float32 Taylor terms for cos and sin.
      const a = f(f(f(steer * f(p.turnRate)) * dt) * f(speed / maxSpeed));
      const a2 = f(a * a);
      const c = f(f(1 - f(a2 * 0.5)) + f(f(a2 * a2) / 24));
      const sn = f(a - f(f(a2 * a) / 6));
      const dirX = num(s, "dirX");
      const dirZ = num(s, "dirZ");
      const nx = f(f(dirX * c) + f(dirZ * sn));
      const nz = f(f(dirZ * c) - f(dirX * sn));
      const len = f(Math.sqrt(f(f(nx * nx) + f(nz * nz))));
      const dx = f(nx / len);
      const dz = f(nz / len);
      return { x: f(num(s, "x") + f(f(dx * speed) * dt)), z: f(num(s, "z") + f(f(dz * speed) * dt)), dirX: dx, dirZ: dz, speed };
    },
  },
};
