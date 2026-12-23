/** One dance file pair (VRMA clip + optional audio) as the library, scanner and store read it. */
export interface DanceEntry {
  id: string;
  source?: "builtin" | "user";
  stem?: string;
  name: string;
  vrmaPath: string;
  audioPath: string | null;
  clipDurationS?: number | null;
  durationS: number | null;
}
