import { execFileSync } from "node:child_process";

// Build id baked into the bundle as `__YUI_BUILD_ID__` (DOC-04): `YUI_BUILD_ID` override wins,
// otherwise `<short git sha>-<UTC YYYY-MM-DD>`, otherwise `unknown` (no git checkout, shallow CI
// tarball). Kept apart from vite.config.ts so unit tests pass their own git/clock probe.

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
  try {
    // toISOString is UTC, so two machines building the same commit on the same UTC day agree.
    return `${gitSha()}-${now().toISOString().slice(0, 10)}`;
  } catch {
    return "unknown";
  }
}
