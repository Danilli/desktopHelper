/**
 * ARKit face channels → VRM expression presets (spec §4).
 *
 * The targets are three-vrm's VRM 1.0 preset names: YUI promotes VRM 0.x presets to these on load
 * (`prepareVrm`), so `blink_l` is `blinkLeft`, `a` is `aa`, `u` is `ou`, `joy` is `happy`,
 * `sorrow` is `sad`. A preset the loaded model lacks is skipped by the writer.
 */

export const ARKIT_PRESET_ALIASES: Readonly<Record<string, string>> = {
  blink: "blink",
  blink_l: "blinkLeft",
  blink_r: "blinkRight",
  a: "aa",
  u: "ou",
  joy: "happy",
  sorrow: "sad",
  angry: "angry",
};

/** Expression keys the neuro-face layer writes while active. */
export const NEURO_FACE_WRITE_KEYS = [
  "blinkLeft",
  "blinkRight",
  "aa",
  "ou",
  "happy",
  "sad",
  "angry",
] as const;

/** Expression keys reserved for the neuro-face layer while active (spec §4 lease). */
export const NEURO_FACE_LEASE_KEYS = ["blink", ...NEURO_FACE_WRITE_KEYS] as const;

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const channel = (face: Readonly<Record<string, number>>, name: string): number =>
  clamp01(face[name] ?? 0);

/**
 * Maps an ARKit channel vector to all seven target preset weights (canonical VRM 1.0 keys).
 * Unknown and unreadable channels are ignored; missing channels read as 0.
 */
export function mapArkitToVrmPresets(
  face: Readonly<Record<string, number>>,
): Record<(typeof NEURO_FACE_WRITE_KEYS)[number], number> {
  const funnel = channel(face, "mouthFunnel");
  const pucker = channel(face, "mouthPucker");
  return {
    blinkLeft: channel(face, "eyeBlinkLeft"),
    blinkRight: channel(face, "eyeBlinkRight"),
    aa: Math.min(1, channel(face, "jawOpen")),
    ou: Math.min(1, Math.max(funnel, pucker)),
    happy: 0.9 * ((channel(face, "mouthSmileLeft") + channel(face, "mouthSmileRight")) / 2),
    sad: 0.8 * ((channel(face, "mouthFrownLeft") + channel(face, "mouthFrownRight")) / 2),
    angry: 0.8 * ((channel(face, "browDownLeft") + channel(face, "browDownRight")) / 2),
  };
}
