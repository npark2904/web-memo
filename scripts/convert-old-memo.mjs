// 옛 메모의 data.txt 를 가져오기용 JSON 으로 바꾼다. 내용은 화면에 출력하지 않는다.
// 사용법: node scripts/convert-old-memo.mjs <data.txt> <결과.json>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 옛 코드는 제목을 그대로 끼워 넣어 올바른 JSON 이 아닐 수 있으므로 항목 모양으로 잘라 읽는다.
const RECORD = /\{"id":"(\d*)", "title":"([\s\S]*?)", "data":"([\s\S]*?)", "date":"(\d{4})\/(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d)"\}/g;

/** 옛 화면이 eval 로 읽던 것과 같게 문자열의 역슬래시 표기를 푼다. */
const unescapeString = (value) => value.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r?\n|[\s\S])/g, (_, c) => {
  if (c.length > 2 && (c[0] === 'u' || c[0] === 'x')) return String.fromCharCode(parseInt(c.slice(1), 16));
  return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '\n': '', '\r\n': '' }[c] ?? c;
});

const ENTITIES = { '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>' };
const decodeEntities = (value) => value.replace(/&(amp|quot|lt|gt);/g, (m) => ENTITIES[m]);

export function convert(text) {
  const items = [];
  const rest = text.replace(RECORD, (_, id, rawTitle, rawData, y, mo, d, h, mi, s) => {
    let title = unescapeString(rawTitle);
    let body = decodeEntities(unescapeString(rawData)).replace(/\r\n/g, '\n');
    let format = 'text';
    if (title.startsWith('[html]')) {
      title = title.slice('[html]'.length).trim();
      // 스크립트나 입력 요소가 있으면 정화할 때 사라지므로 원문을 그대로 보이는 일반 텍스트로 옮긴다.
      if (!/<(script|style|iframe|object|embed|form|input|button|textarea|select|svg)\b|\son\w+\s*=/i.test(body)) format = 'html';
    }
    // 옛 시각은 한국 시간이다.
    const createdAt = new Date(Date.UTC(+y, +mo - 1, +d, +h - 9, +mi, +s)).toISOString().replace('.000Z', 'Z');
    items.push({ title, format, body, createdAt });
    return '';
  });
  return { items, unparsed: rest.replace(/[\s,]/g, '').length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, target] = process.argv.slice(2);
  if (!source || !target) {
    console.error('사용법: node scripts/convert-old-memo.mjs <data.txt> <결과.json>');
    process.exit(1);
  }
  const bytes = fs.readFileSync(source);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const { items, unparsed } = convert(text);
  fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(items));
  const count = (test) => items.filter(test).length;
  console.log(`항목 ${items.length}개 (원본의 "id" ${text.split('"id":"').length - 1}개), 읽지 못하고 남은 글자 ${unparsed}자`);
  console.log(`에디터 형식 ${count((i) => i.format === 'html')}개, "undefined"가 든 항목 ${count((i) => i.body.includes('undefined'))}개, 빈 본문 ${count((i) => !i.body.trim())}개`);
  if (unparsed) process.exitCode = 1;
}
