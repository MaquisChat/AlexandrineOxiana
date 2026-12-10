/** Consume the desktop executable's launch option. Other service children must never inherit the descriptor. */
export function takeStartupDownloadLocation(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const key = "AO_EXTERNAL_DOWNLOAD_LOCATION";
  const descriptor = platform === "darwin" ? env[key] : undefined;
  for (const name of Object.keys(env)) {
    if (name.toUpperCase() === key) delete env[name];
  }
  return descriptor;
}
