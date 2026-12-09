using System;

namespace NimbleFox.Multiplayer
{
    /// <summary>A movement model shared by the client's predictor and the room script.</summary>
    public interface IMovementModel<TState, TInput>
    {
        TState Step(TState s, TInput i, float dt);
    }

    // The four shipped twins. Their arithmetic is exactly, so the TS twin in room.ts and
    // these agree within 1e-4 over 600 steps: every + − × ÷ √ is rounded to float in the stated order. The explicit
    // (float) casts force that rounding where a runtime may keep wider intermediates. Ground is y = 0.

    public struct TopDown2DState { public float X, Y, Vx, Vy; }
    public struct TopDown2DInput { public float MoveX, MoveY; }

    public sealed class TopDown2D : IMovementModel<TopDown2DState, TopDown2DInput>
    {
        public float MaxSpeed, Accel, Decel;

        public TopDown2DState Step(TopDown2DState s, TopDown2DInput i, float dt)
        {
            var flat = Twin.Flat(s.X, s.Y, s.Vx, s.Vy, i.MoveX, i.MoveY, MaxSpeed, Accel, Decel, dt);
            return new TopDown2DState { X = flat.x, Y = flat.y, Vx = flat.vx, Vy = flat.vy };
        }
    }

    public struct Platformer2DState { public float X, Y, Vx, Vy; public bool Grounded; }
    public struct Platformer2DInput { public float MoveX; public bool Jump; }

    public sealed class Platformer2D : IMovementModel<Platformer2DState, Platformer2DInput>
    {
        public float MaxSpeed, Accel, Decel, Gravity, JumpSpeed, MaxFallSpeed;

        public Platformer2DState Step(Platformer2DState s, Platformer2DInput i, float dt)
        {
            float mx = Twin.Clamp(i.MoveX, -1f, 1f);
            float vx = Twin.Towards(s.Vx, (float)(mx * MaxSpeed), (float)((mx != 0f ? Accel : Decel) * dt));
            float x = (float)(s.X + (float)(vx * dt));
            var v = Twin.Vertical(s.Y, s.Vy, s.Grounded, i.Jump, Gravity, JumpSpeed, MaxFallSpeed, dt);
            return new Platformer2DState { X = x, Y = v.y, Vx = vx, Vy = v.vy, Grounded = v.grounded };
        }
    }

    public struct Walker3DState { public float X, Y, Z, Vx, Vy, Vz; public bool Grounded; }
    public struct Walker3DInput { public float MoveX, MoveZ; public bool Jump; }

    public sealed class Walker3D : IMovementModel<Walker3DState, Walker3DInput>
    {
        public float MaxSpeed, Accel, Decel, Gravity, JumpSpeed, MaxFallSpeed;

        public Walker3DState Step(Walker3DState s, Walker3DInput i, float dt)
        {
            var flat = Twin.Flat(s.X, s.Z, s.Vx, s.Vz, i.MoveX, i.MoveZ, MaxSpeed, Accel, Decel, dt);
            var v = Twin.Vertical(s.Y, s.Vy, s.Grounded, i.Jump, Gravity, JumpSpeed, MaxFallSpeed, dt);
            return new Walker3DState { X = flat.x, Y = v.y, Z = flat.y, Vx = flat.vx, Vy = v.vy, Vz = flat.vy, Grounded = v.grounded };
        }
    }

    public struct ArcadeCarState { public float X, Z, DirX, DirZ, Speed; }
    public struct ArcadeCarInput { public float Throttle, Steer; }

    /// <summary>A car on the xz plane; positive steer turns right, from +z towards +x.</summary>
    public sealed class ArcadeCar : IMovementModel<ArcadeCarState, ArcadeCarInput>
    {
        public float MaxSpeed, MaxReverseSpeed, Accel, Brake, Drag, TurnRate;

        public ArcadeCarState Step(ArcadeCarState s, ArcadeCarInput i, float dt)
        {
            float t = Twin.Clamp(i.Throttle, -1f, 1f), steer = Twin.Clamp(i.Steer, -1f, 1f);
            float speed = s.Speed;
            if (t > 0f) speed = (float)(speed + (float)((float)(t * (speed < 0f ? Brake : Accel)) * dt));
            else if (t < 0f) speed = (float)(speed + (float)((float)(t * (speed > 0f ? Brake : Accel)) * dt));
            else speed = Twin.Towards(speed, 0f, (float)(Drag * dt));
            speed = Twin.Clamp(speed, -MaxReverseSpeed, MaxSpeed);

            // Rotate the heading by a, with a's Taylor series for cos and sin (the same bits as the TS twin's).
            float a = (float)((float)((float)(steer * TurnRate) * dt) * (float)(speed / MaxSpeed));
            float a2 = (float)(a * a);
            float c = (float)((float)(1f - (float)(a2 * 0.5f)) + (float)((float)(a2 * a2) / 24f));
            float sn = (float)(a - (float)((float)(a2 * a) / 6f));
            float nx = (float)((float)(s.DirX * c) + (float)(s.DirZ * sn));
            float nz = (float)((float)(s.DirZ * c) - (float)(s.DirX * sn));
            float l = MathF.Sqrt((float)((float)(nx * nx) + (float)(nz * nz)));
            float dirX = (float)(nx / l), dirZ = (float)(nz / l);
            return new ArcadeCarState
            {
                X = (float)(s.X + (float)((float)(dirX * speed) * dt)),
                Z = (float)(s.Z + (float)((float)(dirZ * speed) * dt)),
                DirX = dirX,
                DirZ = dirZ,
                Speed = speed,
            };
        }
    }

    static class Twin
    {
        internal static float Clamp(float v, float lo, float hi) => v < lo ? lo : v > hi ? hi : v;

        internal static float Towards(float current, float target, float maxDelta)
        {
            if (current < target) return Math.Min((float)(current + maxDelta), target);
            if (current > target) return Math.Max((float)(current - maxDelta), target);
            return target;
        }

        /// <summary>TopDown2D's step on any plane: the move vector is clamped, normalised when longer than 1.</summary>
        internal static (float x, float y, float vx, float vy) Flat(float x, float y, float vx, float vy, float moveX, float moveY,
            float maxSpeed, float accel, float decel, float dt)
        {
            float mx = Clamp(moveX, -1f, 1f), my = Clamp(moveY, -1f, 1f);
            float len2 = (float)((float)(mx * mx) + (float)(my * my));
            if (len2 > 1f)
            {
                float len = MathF.Sqrt(len2);
                mx = (float)(mx / len);
                my = (float)(my / len);
            }
            float d = (float)((len2 > 0f ? accel : decel) * dt);
            vx = Towards(vx, (float)(mx * maxSpeed), d);
            vy = Towards(vy, (float)(my * maxSpeed), d);
            return ((float)(x + (float)(vx * dt)), (float)(y + (float)(vy * dt)), vx, vy);
        }

        /// <summary>Jump, gravity capped at the fall speed, and landing on y = 0.</summary>
        internal static (float y, float vy, bool grounded) Vertical(float y, float vy, bool grounded, bool jump,
            float gravity, float jumpSpeed, float maxFallSpeed, float dt)
        {
            if (jump && grounded) vy = jumpSpeed;
            vy = Math.Max((float)(vy - (float)(gravity * dt)), -maxFallSpeed);
            y = (float)(y + (float)(vy * dt));
            if (y <= 0f) return (0f, Math.Max(vy, 0f), true);
            return (y, vy, false);
        }
    }
}
