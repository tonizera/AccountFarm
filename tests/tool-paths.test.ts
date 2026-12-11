import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveToolPaths } from '../src/main/core/tool-paths.js';

describe('Portable tool path resolution (installed .exe simulation)', () => {
  it('prefers process.resourcesPath/tools over cwd and C:\\AutoTokTools', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-res-'));
    try {
      const adbDir = path.join(tmp, 'tools', 'adb');
      const scrcpyDir = path.join(tmp, 'tools', 'scrcpy');
      fs.mkdirSync(adbDir, { recursive: true });
      fs.mkdirSync(scrcpyDir, { recursive: true });
      const adbBin = path.join(adbDir, 'adb.exe');
      const scrcpyBin = path.join(scrcpyDir, 'scrcpy.exe');
      fs.writeFileSync(adbBin, '');
      fs.writeFileSync(scrcpyBin, '');

      const prevAdb = process.env.ADB_PATH;
      const prevScrcpy = process.env.SCRCPY_PATH;
      delete process.env.ADB_PATH;
      delete process.env.SCRCPY_PATH;
      try {
        const resolved = resolveToolPaths({ resourcesPath: tmp, cwd: tmp });
        expect(resolved.adbPath).toBe(adbBin);
        expect(resolved.scrcpyPath).toBe(scrcpyBin);
      } finally {
        if (prevAdb) process.env.ADB_PATH = prevAdb;
        if (prevScrcpy) process.env.SCRCPY_PATH = prevScrcpy;
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
