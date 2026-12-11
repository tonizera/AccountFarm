/**
 * O atalho da área de trabalho aponta para dist-out/win-unpacked.
 * build:main só atualiza dist-electron na raiz — este script copia para o pacote do atalho.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'dist-electron');
const dst = path.join(root, 'dist-out', 'win-unpacked', 'resources', 'app', 'dist-electron');
const rendererSrc = path.join(root, 'dist-renderer');
const rendererDst = path.join(root, 'dist-out', 'win-unpacked', 'resources', 'app', 'dist-renderer');
const marker = path.join(dst, 'main', 'core', 'press-hold.js');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name);
    const b = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

if (!fs.existsSync(src)) {
  console.error('dist-electron ausente. Rode npm run build:main antes.');
  process.exit(1);
}
if (!fs.existsSync(path.join(root, 'dist-out', 'win-unpacked', 'AccountFarm.exe'))) {
  console.error('win-unpacked ausente. Rode npm run dist:win pelo menos uma vez.');
  process.exit(1);
}

copyDir(src, dst);
if (fs.existsSync(rendererSrc)) {
  fs.rmSync(rendererDst, { recursive: true, force: true });
  copyDir(rendererSrc, rendererDst);
  console.log('Renderer atualizado:', rendererDst);
}
const js = fs.readFileSync(marker, 'utf8');
if (!js.includes('pressHoldClearSignal') && !js.includes('holdUntilPressClears')) {
  console.error('Cópia parece incompleta:', marker);
  process.exit(1);
}
console.log('Atalho atualizado:', dst);
console.log('press-hold.js:', fs.statSync(marker).mtime.toISOString());
