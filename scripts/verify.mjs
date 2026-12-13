// 문법 검사 -> 서버 PHP 호환 검사 -> 릴리스 빌드 -> API 테스트
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, findPhp } from './dev-server.mjs';

const files = (dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.join(entry.parentPath, entry.name));

function run(label, command, args, quiet = true) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit' });
  if (result.status !== 0) {
    console.error(`[verify] 실패: ${label}\n${result.stdout || ''}${result.stderr || result.error?.message || ''}`);
    process.exit(1);
  }
}

const php = findPhp();
const sources = files('src');
for (const file of sources.filter((f) => f.endsWith('.php'))) {
  run(`PHP 문법 ${file}`, php.bin, [...php.args, '-l', file]);
  const code = fs.readFileSync(file, 'utf8');
  // auth와 같은 PHP 7.0 문법을 유지한다.
  const banned = /\bfn\s*\(|\?\?=|\bstr_(contains|starts_with|ends_with)\s*\(|\)\s*:\s*\?\w+|\bmatch\s*\(\$/.exec(code);
  if (banned) {
    console.error(`[verify] 실패: PHP 7.0에서 쓸 수 없는 문법 "${banned[0]}" (${file})`);
    process.exit(1);
  }
}
for (const file of [...sources, ...files('scripts')].filter((f) => /\.m?js$/.test(f))) {
  run(`JS 문법 ${file}`, process.execPath, ['--check', file]);
}
console.log('[verify] 문법 검사 통과');
run('릴리스 빌드', process.execPath, ['scripts/build-release.mjs'], false);
run('API 테스트', process.execPath, ['scripts/test.mjs'], false);
console.log('[verify] 모두 통과');
