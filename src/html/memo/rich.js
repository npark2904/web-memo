/* 에디터 모드: HTML 정화, 텍스트 변환, 도구 막대. 정화 규칙은 lib/sanitize.php와 같게 유지한다. */
(function () {
  'use strict';

  const words = (s) => new Set(s.split(' '));
  const ALLOWED = words('p div br span b strong i em u s strike del ins sub sup h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code a img '
    + 'table thead tbody tfoot tr th td caption colgroup col hr font mark small big dl dt dd figure figcaption');
  const DROPPED = words('script style iframe frame frameset object embed applet form input button textarea select option svg math '
    + 'noscript template meta link head title base audio video source canvas');
  const BLOCKS = words('p div h1 h2 h3 h4 h5 h6 li blockquote pre tr table ul ol hr dl dt dd figure figcaption caption');
  const STYLES = ['color', 'background-color', 'font-size', 'font-weight', 'font-style', 'font-family', 'text-decoration',
    'text-align', 'margin-left', 'padding-left', 'padding', 'border', 'border-top', 'border-bottom', 'border-left', 'border-right',
    'border-collapse', 'width', 'height', 'white-space', 'vertical-align', 'line-height', 'list-style-type'];
  const BAD_VALUE = /url\s*\(|expression|javascript:|[\\<>@{}]|\/\*/i;

  function cleanAttributes(from, to, tag) {
    for (const prop of STYLES) {
      const value = from.style ? from.style.getPropertyValue(prop) : '';
      if (!value || value.length > 200 || BAD_VALUE.test(value)) continue;
      if ((prop === 'margin-left' || prop.startsWith('padding')) && value.includes('-')) continue;
      to.style.setProperty(prop, value);
    }
    if (tag === 'a') {
      const href = (from.getAttribute('href') || '').trim();
      if (/^(https?:\/\/|mailto:)/i.test(href)) {
        to.setAttribute('href', href);
        to.setAttribute('target', '_blank');
        to.setAttribute('rel', 'noopener noreferrer');
      }
    }
    if (tag === 'img') {
      to.setAttribute('referrerpolicy', 'no-referrer');
      to.setAttribute('loading', 'lazy');
      to.setAttribute('src', from.getAttribute('src').trim());
      if (from.getAttribute('alt')) to.setAttribute('alt', from.getAttribute('alt'));
    }
    const numeric = { td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'], img: ['width', 'height'],
      col: ['span', 'width'], colgroup: ['span', 'width'], ol: ['start'] }[tag] || [];
    for (const name of numeric) {
      const value = from.getAttribute(name) || '';
      if (/^\d{1,4}%?$/.test(value)) to.setAttribute(name, value);
    }
    if (tag === 'font') {
      for (const name of ['color', 'size', 'face']) {
        const value = from.getAttribute(name) || '';
        if (value && /^[#\w ,\-+'"가-힣]{1,100}$/.test(value)) to.setAttribute(name, value);
      }
    }
  }

  function walk(from, to, depth, report) {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        to.appendChild(document.createTextNode(node.nodeValue));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.localName;
      if (DROPPED.has(tag) || depth > 60) continue;
      if (tag === 'img' && !/^https?:\/\//i.test((node.getAttribute('src') || '').trim())) {
        report.droppedImages += 1;
        continue;
      }
      if (!ALLOWED.has(tag)) {
        walk(node, to, depth + 1, report);
        continue;
      }
      const copy = document.createElement(tag);
      cleanAttributes(node, copy, tag);
      walk(node, copy, depth + 1, report);
      to.appendChild(copy);
    }
  }

  /** 문자열 HTML을 실행되지 않는 문서에서 해석한 뒤, 허용한 것만으로 새 노드를 만든다. */
  function sanitize(html) {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const holder = document.createElement('div');
    const report = { droppedImages: 0 };
    walk(parsed.body, holder, 0, report);
    const fragment = document.createDocumentFragment();
    while (holder.firstChild) fragment.appendChild(holder.firstChild);
    return { fragment, droppedImages: report.droppedImages };
  }

  function toHtml(fragment) {
    const holder = document.createElement('div');
    holder.appendChild(fragment);
    return holder.innerHTML;
  }

  function toText(node) {
    let out = '';
    (function visit(parent) {
      for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          out += child.nodeValue;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const tag = child.localName;
          if (tag === 'br') { out += '\n'; continue; }
          if (BLOCKS.has(tag) && out && !out.endsWith('\n')) out += '\n';
          visit(child);
          if (BLOCKS.has(tag) && !out.endsWith('\n')) out += '\n';
          else if (tag === 'td' || tag === 'th') out += '\t';
        }
      }
    })(node);
    return out.replace(/ /g, ' ').replace(/\n+$/, '');
  }

  function textToHtml(text) {
    const holder = document.createElement('div');
    for (const line of text.split('\n')) {
      const div = document.createElement('div');
      div.style.whiteSpace = 'pre-wrap';
      if (line) div.textContent = line;
      else div.appendChild(document.createElement('br'));
      holder.appendChild(div);
    }
    return holder.innerHTML;
  }

  function createToolbar(bar, editor, warn) {
    let saved = null;
    const remember = () => {
      const selection = window.getSelection();
      if (selection.rangeCount && editor.contains(selection.anchorNode)) saved = selection.getRangeAt(0).cloneRange();
    };
    const restore = () => {
      editor.focus();
      if (!saved) return;
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(saved);
    };
    const run = (command, value) => {
      restore();
      document.execCommand('styleWithCSS', false, true);
      document.execCommand(command, false, value);
      remember();
      editor.dispatchEvent(new Event('input'));
    };
    editor.addEventListener('keyup', remember);
    editor.addEventListener('mouseup', remember);
    editor.addEventListener('blur', remember);

    const button = (label, title, action) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = label;
      el.title = title;
      el.setAttribute('aria-label', title);
      el.addEventListener('mousedown', (event) => event.preventDefault()); // 선택 영역 유지
      el.addEventListener('click', action);
      bar.appendChild(el);
      return el;
    };
    const color = (label, command, initial) => {
      const wrap = document.createElement('label');
      wrap.className = 'color';
      wrap.title = label;
      wrap.textContent = label;
      const input = document.createElement('input');
      input.type = 'color';
      input.value = initial;
      input.addEventListener('input', () => run(command, input.value));
      wrap.appendChild(input);
      bar.appendChild(wrap);
    };

    button('↶', '실행 취소 (Ctrl+Z)', () => run('undo'));
    button('↷', '다시 실행 (Ctrl+Y)', () => run('redo'));
    const block = document.createElement('select');
    block.setAttribute('aria-label', '문단 모양');
    for (const [value, label] of [['', '문단'], ['div', '본문'], ['h2', '큰 제목'], ['h3', '작은 제목'], ['blockquote', '인용'], ['pre', '코드']]) {
      block.add(new Option(label, value));
    }
    block.addEventListener('change', () => {
      if (block.value) run('formatBlock', block.value);
      block.value = '';
    });
    bar.appendChild(block);
    button('B', '굵게 (Ctrl+B)', () => run('bold')).style.fontWeight = 'bold';
    button('I', '기울임 (Ctrl+I)', () => run('italic')).style.fontStyle = 'italic';
    button('U', '밑줄 (Ctrl+U)', () => run('underline')).style.textDecoration = 'underline';
    button('S', '취소선', () => run('strikeThrough')).style.textDecoration = 'line-through';
    button('• 목록', '글머리 목록', () => run('insertUnorderedList'));
    button('1. 목록', '번호 목록', () => run('insertOrderedList'));
    color('글자색', 'foreColor', '#d00000');
    color('형광펜', 'hiliteColor', '#fff176');
    button('링크', '링크 넣기', () => {
      remember();
      const url = window.prompt('링크 주소 (https://...)', 'https://');
      if (!url || url === 'https://') return;
      if (!/^(https?:\/\/|mailto:)/i.test(url)) {
        warn(['링크는 http://, https://, mailto: 주소만 넣을 수 있습니다.']);
        return;
      }
      restore();
      if (window.getSelection().isCollapsed) {
        const a = document.createElement('a');
        a.href = url;
        a.textContent = url;
        run('insertHTML', a.outerHTML);
      } else {
        run('createLink', url);
      }
    });
    button('서식 지움', '선택한 부분의 서식 지우기', () => run('removeFormat'));
  }

  window.MemoRich = { sanitize, toHtml, toText, textToHtml, createToolbar };
})();
