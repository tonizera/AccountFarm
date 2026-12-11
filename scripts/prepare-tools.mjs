import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// Encerra daemon adb embutido caso esteja segurando arquivo em dist-out/
try {
  execFileSync('taskkill', ['/F', '/IM', 'adb.exe'], { stdio: 'ignore' });
} catch {
  // sem adb rodando
}

const SOURCE_ADB_DIR = process.env.SOURCE_ADB_DIR || 'C:\\AutoTokTools\\adb';
const SOURCE_SCRCPY_DIR = process.env.SOURCE_SCRCPY_DIR || 'C:\\AutoTokTools\\scrcpy';

const DEST_ADB_DIR = path.join(ROOT, 'resources', 'tools', 'adb');
const DEST_SCRCPY_DIR = path.join(ROOT, 'resources', 'tools', 'scrcpy');

const ADB_FILES = [
  'adb.exe',
  'AdbWinApi.dll',
  'AdbWinUsbApi.dll',
  'libwinpthread-1.dll',
  'NOTICE.txt'
];

function copySelected(srcDir, destDir, filterFn) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Diretório de ferramentas não encontrado: ${srcDir}`);
  }
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir);
  let count = 0;
  for (const name of entries) {
    if (!filterFn(name)) continue;
    const src = path.join(srcDir, name);
    if (!fs.statSync(src).isFile()) continue;
    fs.copyFileSync(src, path.join(destDir, name));
    count++;
  }
  return count;
}

const adbCount = copySelected(SOURCE_ADB_DIR, DEST_ADB_DIR, (name) =>
  ADB_FILES.includes(name)
);

const scrcpyCount = copySelected(SOURCE_SCRCPY_DIR, DEST_SCRCPY_DIR, (name) => {
  return (
    name === 'scrcpy.exe' ||
    name === 'scrcpy-server' ||
    name.endsWith('.dll') ||
    name.endsWith('.png')
  );
});

if (!fs.existsSync(path.join(DEST_ADB_DIR, 'adb.exe'))) {
  throw new Error('adb.exe não foi copiado para resources/tools/adb/.');
}
if (!fs.existsSync(path.join(DEST_SCRCPY_DIR, 'scrcpy.exe'))) {
  throw new Error('scrcpy.exe não foi copiado para resources/tools/scrcpy/.');
}

console.log(
  `[prepare-tools] OK — ADB (${adbCount} arquivos) e scrcpy (${scrcpyCount} arquivos) prontos em resources/tools/.`
);
