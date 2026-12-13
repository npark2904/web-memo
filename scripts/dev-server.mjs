// 로컬 확인용 서버. 서버와 같은 폴더 구조(html/auth, html/memo, _app_private)를 .tmp 아래에 만들어 PHP 내장 서버로 띄운다.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUTH_SRC = path.resolve(ROOT, '..', 'dothome-auth', 'src');
export const TEST_ADMIN = 'admin@example.com';
export const TEST_ADMIN2 = 'admin2@example.com'; // 관리자끼리도 서로의 첨부를 볼 수 없는지 검사용

export function findPhp() {
  const shared = path.resolve(ROOT, '..', '_tools', 'php');
  const exe = path.join(shared, process.platform === 'win32' ? 'php.exe' : 'php');
  if (process.env.PHP_BIN) return { bin: process.env.PHP_BIN, args: [] };
  if (fs.existsSync(exe)) return { bin: exe, args: ['-c', path.join(shared, 'php.ini')] };
  return { bin: 'php', args: [] };
}

export function prepareSite(siteDir) {
  const html = path.join(siteDir, 'html');
  const privateDir = path.join(siteDir, '_app_private');
  fs.rmSync(html, { recursive: true, force: true });
  fs.cpSync(path.join(AUTH_SRC, 'html'), html, { recursive: true });
  fs.cpSync(path.join(ROOT, 'src', 'html'), html, { recursive: true });
  fs.cpSync(path.join(AUTH_SRC, '_app_private', 'lib'), path.join(privateDir, 'lib'), { recursive: true });
  fs.copyFileSync(path.join(AUTH_SRC, '_app_private', 'schema.sql'), path.join(privateDir, 'schema.sql'));
  const config = path.join(privateDir, 'config.php');
  if (!fs.existsSync(config)) {
    fs.writeFileSync(config, `<?php
return [
    'pepper' => '${randomBytes(32).toString('hex')}',
    'db' => ['sqlite_path' => __DIR__ . '/data/auth.sqlite'],
    'mail' => ['driver' => 'log', 'log_path' => __DIR__ . '/data/mail_debug.log'],
    'admin' => ['admin_emails' => ['${TEST_ADMIN}', '${TEST_ADMIN2}']],
];
`);
  }
  return { html, privateDir };
}

export function startServer(siteDir, port) {
  const { html, privateDir } = prepareSite(siteDir);
  const php = findPhp();
  return spawn(php.bin, [...php.args, '-S', `127.0.0.1:${port}`, '-t', html], {
    env: { ...process.env, DOTHOME_AUTH_PRIVATE_DIR: privateDir },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8787;
  const siteDir = path.join(ROOT, '.tmp', 'dev-site');
  const server = startServer(siteDir, port);
  server.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (/PHP |\[memo\]|\[[45]\d\d\]/.test(text)) process.stderr.write(text);
  });
  server.on('exit', (code) => process.exit(code ?? 0));
  const source = path.join(ROOT, 'src', 'html');
  fs.watch(source, { recursive: true }, () => {
    try {
      fs.cpSync(source, path.join(siteDir, 'html'), { recursive: true });
    } catch { /* 저장 중인 파일은 다음 변경 때 복사된다 */ }
  });
  console.log(`http://127.0.0.1:${port}/memo/  (관리자 시험 계정 이메일: ${TEST_ADMIN})`);
}
