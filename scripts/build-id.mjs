import { execFileSync } from "node:child_process";

// Build id baked into the bundle as `__YUI_BUILD_ID__` (DOC-04): `YUI_BUILD_ID` override wins,
// otherwise `<short git sha>-<UTC YYYY-MM-DD>`, otherwise `local-<UTC YYYYMMDD-HHmm>` (a payload
// build runs from a source archive without `.git`, so the clock is the only thing that still names
// the build). Kept apart from vite.config.ts so unit tests pass their own git/clock probe.

export function readGitSha(cwd = process.cwd()) {
  // stderr ignored: a non-git directory (packed release build) is an expected miss, not a crash.
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  if (!sha) throw new Error("empty git sha");
  return sha;
}

export function resolveBuildId({
  env = process.env,
  gitSha = readGitSha,
  now = () => new Date(),
} = {}) {
  const override = env.YUI_BUILD_ID?.trim();
  if (override) return override;
  // One clock read: toISOString is UTC, so two machines building the same commit on the same UTC
  // day agree, and the fallback stamp matches the date half of the git form.
  const at = now().toISOString();
  const date = at.slice(0, 10);
  try {
    return `${gitSha()}-${date}`;
  } catch {
    const day = date.replaceAll("-", "");
    const minute = at.slice(11, 16).replace(":", "");
    return `local-${day}-${minute}`;
  }
}
