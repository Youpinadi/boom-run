// Car and world constants.

export const MAX_BOMBS = 8;         // must match the warnings array size in the shaders
// Car model: Kenney "SUV Luxury" (CC0). Model units -> meters, model faces -Z.
export const K = 0.78;                        // overall car size factor (1 = the previous, bigger car)
export const CAR_SCALE = 1.2 * K;

// ---- Rigid-body vehicle (raycast suspension). car.pos is the center of mass.
export const MASS = 1000;
export const COM_Y = 0.55 * K;                    // center of mass above the model's ground plane
// Look: bigger wheels on a wider track, body squashed for a lower profile
export const WS = 1.12;                           // wheel scale
export const TRACK = 0.05;                        // extra track width per side (model units)
export const BODY_SY = 0.84;                      // body height scale, about the axle line (model y = 0.3)
export const BODY_UP = 0.05;                      // body raised (model units) so the arches clear the bigger wheels
export const WHEEL_R = 0.3 * CAR_SCALE * WS;
export const REST = 0.52 * K;                     // suspension length at full droop (long travel)
export const STATIC = 0.27 * K;                   // suspension length when parked (wheels where the model has them)
export const K_SPRING = MASS * 9.81 / 4 / (REST - STATIC);
export const C_DAMP = 2 * Math.sqrt(K_SPRING * MASS / 4) * 0.8;   // well damped: settles, doesn't bounce
export const K_ANTIROLL = 11000;
export const MU = 1.35;                       // tire grip
// Box inertia (pitch, yaw, roll) of a 1.8 x 1.4 x 3.4 m body, a bit heavier for stability
export const INERTIA = [MASS / 12 * (1.96 + 11.56) * 1.2 * K * K, MASS / 12 * (3.24 + 11.56) * 1.2 * K * K, MASS / 12 * (3.24 + 1.96) * 1.2 * K * K];
