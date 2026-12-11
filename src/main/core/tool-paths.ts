import fs from 'node:fs';
import path from 'node:path';

export interface ResolvedToolPaths {
  adbPath: string;
  scrcpyPath: string;
}

function firstExisting(candidates: (string | undefined)[]): string | null {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Resolve adb.exe e scrcpy.exe de forma portável:
 * 1. Recursos embutidos no instalador Electron (`process.resourcesPath/tools/...`)
 * 2. Pasta local do repositório (`resources/tools/...`)
 * 3. Instalação local `C:\AutoTokTools\...` (fallback de dev)
 * 4. Variáveis de ambiente / PATH do sistema
 */
export function resolveToolPaths(options?: {
  resourcesPath?: string;
  cwd?: string;
}): ResolvedToolPaths {
  const resPath =
    options?.resourcesPath ??
    (typeof process !== 'undefined' && 'resourcesPath' in process
      ? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
      : undefined);
  const cwd = options?.cwd ?? process.cwd();

  const adbFound = firstExisting([
    process.env.ADB_PATH,
    resPath ? path.join(resPath, 'tools', 'adb', 'adb.exe') : undefined,
    path.join(cwd, 'resources', 'tools', 'adb', 'adb.exe'),
    'C:\\AutoTokTools\\adb\\adb.exe'
  ]);

  const scrcpyFound = firstExisting([
    process.env.SCRCPY_PATH,
    resPath ? path.join(resPath, 'tools', 'scrcpy', 'scrcpy.exe') : undefined,
    path.join(cwd, 'resources', 'tools', 'scrcpy', 'scrcpy.exe'),
    'C:\\AutoTokTools\\scrcpy\\scrcpy.exe'
  ]);

  return {
    adbPath: adbFound ?? 'adb',
    scrcpyPath: scrcpyFound ?? 'scrcpy'
  };
}
