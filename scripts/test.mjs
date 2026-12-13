// 실제 PHP 서버를 띄워 API를 검사한다. 빈 임시 DB를 쓰므로 개발 데이터에 영향이 없다.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { convert } from './convert-old-memo.mjs';
import { ROOT, TEST_ADMIN, TEST_ADMIN2, startServer } from './dev-server.mjs';

const MB = 1024 * 1024;
const PORT = 8798;
const BASE = `http://127.0.0.1:${PORT}`;
const siteDir = path.join(ROOT, '.tmp', 'test-site');

function client() {
  const jar = new Map();
  let csrf = '';
  const request = async (url, init = {}) => {
    const headers = { ...init.headers, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    const response = await fetch(BASE + url, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return response;
  };
  const json = async (url, init) => {
    const response = await request(url, init);
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`JSON이 아닌 응답 ${response.status}: ${text.slice(0, 500)}`);
    }
    return { status: response.status, data };
  };
  const post = (action, body, query = '') => json(`/memo/api.php?action=${action}${query}`, {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
    body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  return {
    request,
    json,
    post,
    get: (query) => json(`/memo/api.php?${query}`),
    async register(email) {
      const password = `T3st!${randomBytes(8).toString('hex')}`;
      await json('/auth/api.php?action=register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: BASE },
        body: JSON.stringify({ email, password, passwordConfirm: password }),
      });
      const me = await json('/auth/api.php?action=me');
      assert.equal(me.data.authenticated, true, '가입과 로그인');
      csrf = me.data.csrfToken;
    },
  };
}

const save = (who, fields) => who.post('save', { id: 0, title: '', format: 'text', body: '', ...fields });
const init = (who, memoId, size, name = 'a.bin') => who.post('upload_init', { memoId, size, name });

async function uploadAll(who, memoId, data, name) {
  const started = await init(who, memoId, data.length, name);
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const { uploadId, chunkSize } = started.data;
  let offset = 0;
  let last;
  while (offset < data.length) {
    last = await who.post('upload_chunk', data.subarray(offset, offset + chunkSize), `&uploadId=${uploadId}&offset=${offset}`);
    assert.equal(last.status, 200, JSON.stringify(last.data));
    offset = last.data.received;
  }
  return last.data.file;
}

const storedFiles = () => {
  const dir = path.join(siteDir, '_app_private', 'data', 'memo_files');
  return fs.existsSync(dir)
    ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length
    : 0;
};

const tests = [];
const test = (name, run) => tests.push({ name, run });
const admin = client();
const admin2 = client();
const alice = client();
const bob = client();
const guest = client();
let aliceMemo;

test('로그인하지 않으면 API는 401', async () => {
  assert.equal((await guest.get('action=list')).status, 401);
  assert.equal((await guest.get('action=download&id=1')).status, 401);
  assert.equal((await guest.post('save', { title: 'x' })).status, 401);
});

test('CSRF 토큰이 없으면 저장 거절', async () => {
  const result = await alice.json('/memo/api.php?action=save', { method: 'POST', body: '{"title":"x"}' });
  assert.equal(result.status, 403);
  assert.equal(result.data.code, 'csrf');
});

test('특수문자가 그대로 저장되고 다시 읽힌다', async () => {
  const body = '따옴표 " \' `\n역슬래시 \\ \\n \\\\\n<script>alert(1)</script> </textarea> &amp; &lt;b&gt;\n'
    + '{"id":"1"}, %s %d _ ?>  <?php\n\t탭    여러 칸\n이모지 😀👨‍👩‍👧 한자 漢字 끝';
  const title = '"제목" <b>&\\ 😀';
  const result = await save(alice, { title, body });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  aliceMemo = result.data.memo;
  const listed = (await alice.get('action=list')).data.memos[0];
  assert.equal(listed.body, body);
  assert.equal(listed.title, title);
});

test('첫 화면에 담은 데이터가 script 태그를 깨지 않는다', async () => {
  const response = await alice.request('/memo/index.php');
  const html = await response.text();
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
  const json = html.split('<script type="application/json" id="boot">')[1].split('</script>')[0];
  assert.ok(!json.includes('<'), '< 문자는 모두 이스케이프');
  assert.equal(JSON.parse(json).memos[0].id, aliceMemo.id);
});

test('검색은 %와 _를 글자 그대로 찾는다', async () => {
  await save(alice, { title: '100% 확실' });
  await save(alice, { title: '1000 확실' });
  const found = (await alice.get(`action=list&q=${encodeURIComponent('100%')}`)).data.memos;
  assert.deepEqual(found.map((m) => m.title), ['100% 확실']);
});

test('에디터 HTML은 위험한 것을 지우고 서식은 남긴다', async () => {
  const body = '<p style="color: rgb(255, 0, 0); position: fixed; background-image: url(http://x/y)">빨강</p>'
    + '<img src="x" onerror="alert(1)"><img src="data:image/png;base64,AAAA"><img src="https://example.com/a.png" onload="alert(1)">'
    + '<a href="javascript:alert(1)" onclick="alert(1)">나쁜 링크</a><a href="https://example.com/">좋은 링크</a>'
    + '<script>alert(1)</script><iframe src="https://example.com"></iframe><svg><script>alert(1)</script></svg>'
    + '<div class="top" id="app"><b>굵게</b> &lt;태그&gt; 한글</div></body></html><p>뒤</p><table><tr><td colspan="2">칸</td></tr></table>';
  const result = await save(alice, { title: 'html', format: 'html', body });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const clean = result.data.memo.body;
  for (const bad of ['script', 'onerror', 'onload', 'onclick', 'javascript:', 'iframe', 'svg', 'position', 'url(', 'data:', 'class=', 'id=']) {
    assert.ok(!clean.toLowerCase().includes(bad), `남으면 안 됨: ${bad} -> ${clean}`);
  }
  for (const good of ['color: rgb(255, 0, 0)', '<b>굵게</b>', '&lt;태그&gt; 한글', 'href="https://example.com/"', 'src="https://example.com/a.png"', 'colspan="2"', '뒤']) {
    assert.ok(clean.includes(good), `남아야 함: ${good} -> ${clean}`);
  }
});

test('다른 회원은 보거나 고치거나 지우거나 첨부할 수 없다', async () => {
  const adminMemo = (await save(admin, { title: '관리자 메모' })).data.memo;
  const file = await uploadAll(admin, adminMemo.id, Buffer.from('secret'), 'secret.txt');
  assert.equal((await bob.get('action=list')).data.memos.length, 0);
  assert.equal((await save(bob, { id: aliceMemo.id, title: 'x' })).status, 404);
  assert.equal((await bob.post('delete', { id: aliceMemo.id })).status, 404);
  assert.equal((await admin2.get(`action=download&id=${file.id}`)).status, 404);
  assert.equal((await admin2.post('delete_attachment', { id: file.id })).status, 404);
  assert.equal((await init(admin2, adminMemo.id, 10)).status, 404);
  await admin.post('delete', { id: adminMemo.id });
});

test('조각 업로드, 내려받기 내용·이름·횟수, 메모 삭제 시 파일 삭제', async () => {
  const before = storedFiles();
  const memo = (await save(admin, { title: '첨부' })).data.memo;
  const data = randomBytes(2 * MB + 12345);
  const file = await uploadAll(admin, memo.id, data, '한글 "이름".bin');
  const response = await admin.request(`/memo/api.php?action=download&id=${file.id}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /^attachment;.*%ED%95%9C/);
  assert.equal(response.headers.get('content-type'), 'application/octet-stream');
  const downloaded = Buffer.from(await response.arrayBuffer());
  const hash = (b) => createHash('sha256').update(b).digest('hex');
  assert.equal(hash(downloaded), hash(data));
  await admin.request(`/memo/api.php?action=download&id=${file.id}`, { method: 'HEAD' });
  const listed = (await admin.get('action=list')).data.memos.find((m) => m.id === memo.id);
  assert.equal(listed.files[0].downloads, 1, 'HEAD는 세지 않는다');
  const cross = await admin.request(`/memo/api.php?action=download&id=${file.id}`, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(cross.status, 403);
  await admin.post('delete', { id: memo.id });
  assert.equal(storedFiles(), before);
});

test('업로드 순서가 틀리거나 선언한 크기를 넘으면 거절', async () => {
  const memo = (await save(admin, { title: 'offset' })).data.memo;
  const { uploadId } = (await init(admin, memo.id, 10)).data;
  assert.equal((await admin.post('upload_chunk', Buffer.alloc(4), `&uploadId=${uploadId}&offset=5`)).status, 409);
  assert.equal((await admin.post('upload_chunk', Buffer.alloc(11), `&uploadId=${uploadId}&offset=0`)).status, 409);
  assert.equal((await admin.post('upload_chunk', Buffer.alloc(0), `&uploadId=${uploadId}&offset=0`)).status, 413);
  await admin.post('delete', { id: memo.id });
});

test('일반 회원은 첨부할 수 없다', async () => {
  const memo = (await save(bob, { title: 'm' })).data.memo;
  const started = await init(bob, memo.id, 10);
  assert.equal(started.status, 403);
  assert.equal(started.data.code, 'attach_not_allowed');
  assert.equal((await bob.post('upload_chunk', Buffer.alloc(4), '&uploadId=1&offset=0')).data.code, 'attach_not_allowed');
  assert.equal((await save(bob, { hasFiles: true })).data.code, 'empty_memo');
  assert.equal((await bob.get('action=download&id=1')).data.code, 'attach_not_allowed');
  assert.equal((await bob.post('delete_attachment', { id: 1 })).data.code, 'attach_not_allowed');
  const page = async (who) => (await who.request('/memo/index.php')).text();
  for (const marker of ['fileInput', '파일 첨부', '트래픽 제한']) {
    assert.ok(!(await page(bob)).includes(marker), `일반 회원 화면에 없어야 함: ${marker}`);
    assert.ok((await page(admin)).includes(marker), `관리자 화면에 있어야 함: ${marker}`);
  }
});

test('관리자: 파일 20MB, 메모당 5개, 전체 200MB', async () => {
  const memos = [];
  for (let i = 0; i < 3; i += 1) memos.push((await save(admin, { title: `a${i}` })).data.memo.id);
  assert.equal((await init(admin, memos[0], 20 * MB + 1)).data.code, 'file_too_large');
  assert.equal((await init(admin, memos[0], 0)).data.code, 'empty_file');
  for (let i = 0; i < 10; i += 1) {
    const result = await init(admin, memos[Math.floor(i / 5)], 20 * MB);
    assert.equal(result.status, 200, `${i + 1}번째: ${JSON.stringify(result.data)}`);
  }
  assert.equal((await init(admin, memos[0], 1)).data.code, 'too_many_files');
  const over = await init(admin, memos[2], 1);
  assert.equal(over.data.code, 'quota_exceeded');
  assert.match(over.data.error, /200MB/);
});

test('길이 제한과 빈 메모', async () => {
  assert.equal((await save(alice, {})).data.code, 'empty_memo');
  assert.equal((await save(alice, { format: 'html', body: '<div><br></div>' })).data.code, 'empty_memo');
  assert.equal((await save(alice, { title: '가'.repeat(100) })).status, 200);
  assert.equal((await save(alice, { title: '가'.repeat(101) })).data.code, 'title_too_long');
  assert.equal((await save(alice, { body: '😀'.repeat(100000) })).status, 200);
  assert.equal((await save(alice, { body: 'a'.repeat(100001) })).data.code, 'body_too_long');
  assert.equal((await save(alice, { format: 'html', body: 'a'.repeat(500 * 1024 + 1) })).data.code, 'body_too_long');
  assert.equal((await save(alice, { body: 'a'.repeat(3 * MB) })).data.code, 'post_too_large');
});

test('20개씩 빠짐없이 이어서 불러온다', async () => {
  const carol = client();
  await carol.register('carol@example.com');
  for (let i = 0; i < 45; i += 1) await save(carol, { title: `n${i}` });
  const seen = [];
  let page = (await carol.get('action=list')).data;
  seen.push(...page.memos);
  while (page.hasMore) {
    const last = seen[seen.length - 1];
    page = (await carol.get(`action=list&beforeTime=${encodeURIComponent(last.createdAt)}&beforeId=${last.id}`)).data;
    seen.push(...page.memos);
  }
  assert.deepEqual(seen.map((m) => m.title), Array.from({ length: 45 }, (_, i) => `n${44 - i}`));
});

test('옛 메모 변환과 가져오기: 관리자에게 한 번만', async () => {
  const old = '{"id":"1", "title":"따옴표 "제목"", "data":"a &amp;lt; &quot;b&quot;\\n둘째 줄", "date":"2020/01/02 03:04:05"},\n'
    + '{"id":"2", "title":"[html]서식", "data":"&lt;b&gt;굵게&lt;/b&gt;", "date":"2021/01/02 12:00:00"}';
  const { items, unparsed } = convert(old);
  assert.equal(unparsed, 0);
  assert.deepEqual(items.map((i) => [i.title, i.format, i.body, i.createdAt]), [
    ['따옴표 "제목"', 'text', 'a &lt; "b"\n둘째 줄', '2020-01-01T18:04:05Z'],
    ['서식', 'html', '<b>굵게</b>', '2021-01-02T03:00:00Z'],
  ]);
  const file = path.join(siteDir, '_app_private', 'data', 'memo_import.json');
  fs.writeFileSync(file, JSON.stringify(items));
  await bob.request('/memo/index.php');
  assert.ok(fs.existsSync(file), '일반 회원 접속으로는 가져오지 않는다');
  const count = async () => (await admin2.get('action=list&q=' + encodeURIComponent('둘째 줄'))).data.memos.length;
  await admin2.request('/memo/index.php');
  assert.ok(!fs.existsSync(file), '가져온 파일은 지운다');
  await admin2.request('/memo/index.php');
  assert.equal(await count(), 1);
});

async function main() {
  fs.rmSync(siteDir, { recursive: true, force: true });
  const server = startServer(siteDir, PORT);
  let log = '';
  server.stderr.on('data', (chunk) => { log += chunk; });
  let failed = 0;
  try {
    for (let i = 0; ; i += 1) {
      try {
        await fetch(`${BASE}/memo/style.css`);
        break;
      } catch (error) {
        if (i > 50) throw new Error(`PHP 서버를 시작하지 못했습니다.\n${log}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await admin.register(TEST_ADMIN);
    await admin2.register(TEST_ADMIN2);
    await alice.register('alice@example.com');
    await bob.register('bob@example.com');
    for (const { name, run } of tests) {
      try {
        await run();
        console.log(`  통과  ${name}`);
      } catch (error) {
        failed += 1;
        console.log(`  실패  ${name}\n${error.message}`);
      }
    }
  } finally {
    server.kill();
  }
  const phpErrors = log.split('\n').filter((line) => /PHP (Warning|Notice|Fatal|Deprecated|Parse)|\[memo\]/.test(line));
  if (phpErrors.length) console.log(`PHP 경고·오류:\n${phpErrors.slice(0, 10).join('\n')}`);
  console.log(`테스트 ${tests.length}개 중 ${tests.length - failed}개 통과`);
  if (failed || phpErrors.length) process.exitCode = 1;
}

main();
