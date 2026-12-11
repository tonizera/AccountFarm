import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const ENV_PATH = path.join(ROOT_DIR, '.env');

export function loadEnv(envPath = ENV_PATH) {
  const vars = {};
  if (!fs.existsSync(envPath)) return vars;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
  return vars;
}

export function saveEnvValues(updates, envPath = ENV_PATH) {
  let content = '';
  if (fs.existsSync(envPath)) {
    content = fs.readFileSync(envPath, 'utf8');
  } else if (fs.existsSync(path.join(ROOT_DIR, '.env.example'))) {
    content = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
  }

  const lines = content ? content.split(/\r?\n/) : [];
  const handled = new Set();

  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) return line;
    const key = line.slice(0, eqIdx).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      handled.add(key);
      const val = updates[key] ?? '';
      process.env[key] = String(val);
      return `${key}=${val}`;
    }
    return line;
  });

  for (const [key, val] of Object.entries(updates)) {
    if (!handled.has(key)) {
      const safe = val ?? '';
      process.env[key] = String(safe);
      nextLines.push(`${key}=${safe}`);
    }
  }

  fs.writeFileSync(envPath, nextLines.join('\n').replace(/\n*$/, '\n'), 'utf8');
}
