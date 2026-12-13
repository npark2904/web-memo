// src/html/memo -> release/html/memo 클린 복사. DB·로그·설정 파일은 넣지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'src', 'html', 'memo');
const TARGET = path.join(ROOT, 'release', 'html', 'memo');
export const FORBIDDEN = /(^config\.php$|^\.DS_Store$|^Thumbs\.db$|\.(sqlite3?|db|log|wal|shm)$|-(wal|shm|journal)$)/i;

fs.rmSync(path.join(ROOT, 'release'), { recursive: true, force: true });
fs.cpSync(SOURCE, TARGET, { recursive: true, filter: (from) => !FORBIDDEN.test(path.basename(from)) });
const count = fs.readdirSync(TARGET, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
console.log(`[build] release/html/memo/ (${count}개 파일)`);
