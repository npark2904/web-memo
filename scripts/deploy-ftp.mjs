// release/html/memo 를 FTP로 올린다. 접속 정보는 toy 안에서 공유하는 .env 에서 읽는다.
// 서버의 파일은 지우지 않는다. 사용법: node scripts/deploy-ftp.mjs [--dry-run]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = path.join(ROOT, 'release', 'html', 'memo');
const ENV_FILES = ['.env', '../.env', '../dothome-auth/.env', '../lottoPGC/.env'].map((p) => path.resolve(ROOT, p));

function readEnv() {
  const file = ENV_FILES.find((candidate) => fs.existsSync(candidate));
  const values = {};
  if (file) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (!match) continue;
      const quoted = /^(["'])(.*)\1$/.exec(match[2]);
      values[match[1]] = quoted ? quoted[2] : match[2].replace(/\s+#.*$/, '');
    }
    console.log(`[deploy] 접속 정보: ${path.relative(ROOT, file)}`);
  }
  return { ...values, ...process.env };
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  if (!fs.existsSync(path.join(RELEASE, 'index.php'))) {
    throw new Error('빌드 결과가 없습니다. 먼저 node scripts/build-release.mjs 를 실행하세요.');
  }
  const env = readEnv();
  if (!env.FTPURL || !env.FTPID || !env.FTPPW) {
    throw new Error('.env 에 FTPURL, FTPID, FTPPW 가 필요합니다. (.env.example 참고)');
  }
  const url = new URL(/:\/\//.test(env.FTPURL) ? env.FTPURL : `ftp://${env.FTPURL}`);
  const tls = url.protocol === 'ftps:' || /^(1|true)$/i.test(env.FTP_TLS || '');
  // 공유 .env 의 FTP_REMOTE_DIR 은 다른 프로젝트용일 수 있어 쓰지 않는다.
  const remoteDir = `/${(env.FTP_HTML_MEMO_DIR || '/html/memo').replace(/^\/+|\/+$/g, '')}`;

  const files = fs.readdirSync(RELEASE, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((full) => ({ full, relative: path.relative(RELEASE, full).split(path.sep).join('/') }))
    // index.php 가 새 파일들을 참조하므로 마지막에 올린다.
    .sort((a, b) => Number(a.relative === 'index.php') - Number(b.relative === 'index.php') || a.relative.localeCompare(b.relative));

  for (const [index, file] of files.entries()) {
    const remote = `${url.protocol === 'ftps:' ? 'ftps' : 'ftp'}://${url.host}${remoteDir}/${file.relative}`;
    if (dryRun) {
      console.log(`  (dry-run) ${file.relative} -> ${remoteDir}/${file.relative}`);
      continue;
    }
    const escape = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    // 비밀번호가 프로세스 인자에 보이지 않게 설정을 stdin 으로 넘긴다.
    const config = [
      `user = "${escape(env.FTPID)}:${escape(env.FTPPW)}"`,
      'ftp-create-dirs', 'connect-timeout = 15', 'max-time = 60', 'retry = 2',
      tls ? 'ssl-reqd' : '',
      `url = "${escape(remote)}"`,
      `upload-file = "${escape(file.full)}"`,
    ].join('\n');
    const curl = process.platform === 'win32' ? 'curl.exe' : 'curl';
    const result = spawnSync(curl, ['--silent', '--show-error', '--fail', '--config', '-'], { input: `${config}\n`, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`${file.relative} 업로드 실패: ${(result.stderr || result.error?.message || '').trim()}`);
    }
    console.log(`  [${index + 1}/${files.length}] ${file.relative}`);
  }
  console.log(dryRun ? `[deploy] dry-run 완료 (${files.length}개)` : `[deploy] 업로드 완료 (${files.length}개 -> ${remoteDir}/)`);
}

try {
  main();
} catch (error) {
  console.error('[deploy] 실패:', error.message);
  process.exit(1);
}
