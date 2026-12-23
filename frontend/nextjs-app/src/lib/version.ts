import { APP_VERSION } from "./clientErrors";

/** "0.1.0+a1b2c3d" -> "v0.1.0 · a1b2c3d"; a version without a SHA -> "v0.1.0"; "dev" stays "dev". */
export function formatVersion(raw: string = APP_VERSION): string {
  const [version, sha] = raw.split("+");
  const label = /^\d/.test(version) ? `v${version}` : version;
  return sha ? `${label} · ${sha}` : label;
}
