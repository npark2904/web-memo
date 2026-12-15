(function () {
  'use strict';

  const boot = JSON.parse(document.getElementById('boot').textContent);
  const Rich = window.MemoRich;
  const $ = (selector, root) => (root || document).querySelector(selector);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const sizeLabel = (bytes) => {
    if (bytes >= 1024 * 1024 * 1024) return (bytes / 1073741824).toFixed(1) + 'GB';
    if (bytes >= 1024 * 1024) return +(bytes / 1048576).toFixed(1) + 'MB';
    return (bytes ? Math.max(1, Math.round(bytes / 1024)) : 0) + 'KB';
  };

  /* ---------- 알림 ---------- */
  const dialog = $('#warning');
  let warningHandler = null;

  function warn(lines, action) {
    const list = $('#warningList');
    if (!dialog.open) list.textContent = '';
    for (const line of lines) list.appendChild(el('li', '', line));
    const button = $('#warningAction');
    button.hidden = !action;
    warningHandler = action ? action.run : null;
    if (action) button.textContent = action.label;
    if (!dialog.open) dialog.showModal();
  }
  $('#warningClose').addEventListener('click', () => dialog.close());
  $('#warningAction').addEventListener('click', () => {
    dialog.close();
    if (warningHandler) warningHandler();
  });

  let toastTimer = 0;
  function toast(message) {
    const node = $('#toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, 2500);
  }

  /* ---------- 로그인 화면 (필요할 때만 불러온다) ---------- */
  let authLoading = null;
  function loadAuthUI() {
    if (!authLoading) {
      authLoading = new Promise((resolve, reject) => {
        const link = el('link');
        link.rel = 'stylesheet';
        link.href = '/auth/auth-ui.css';
        document.head.appendChild(link);
        const script = el('script');
        script.src = '/auth/auth-ui.js';
        script.onload = () => resolve(window.DothomeAuthUI);
        script.onerror = () => { authLoading = null; reject(new Error('load')); };
        document.head.appendChild(script);
      });
    }
    return authLoading;
  }
  /** 로그인 화면은 팝업이 아니라 본문 자리에 그린다. 메모 화면은 숨길 뿐이라 작성 중인 내용이 남는다. */
  function mountAuth(mount, onChange) {
    return loadAuthUI()
      .then((ui) => ui.mountInline(mount, { onAuthChange: onChange }))
      .catch(() => warn(['로그인 화면을 불러오지 못했습니다. 네트워크를 확인하고 새로고침해 주세요.']));
  }
  function showAuth(message, onChange, canGoBack) {
    $('#app').hidden = true;
    $('#auth').hidden = false;
    $('#authMessage').textContent = message;
    $('#authBack').hidden = !canGoBack;
    mountAuth($('#authMount'), onChange);
  }
  function hideAuth() {
    $('#auth').hidden = true;
    $('#authMount').textContent = '';
    $('#app').hidden = false;
  }
  $('#authBack').addEventListener('click', hideAuth);

  if (!boot.user) {
    if (boot.error) {
      $('#auth').hidden = false;
      $('#authMessage').textContent = boot.error;
      return;
    }
    showAuth('로그인하면 메모를 쓸 수 있습니다.', (data) => { if (data && data.authenticated) location.reload(); }, false);
    return;
  }

  const limits = boot.limits;
  let csrf = boot.csrf;
  let usage = boot.usage;

  $('#app').hidden = false;
  $('#account').hidden = false;
  // 내 정보는 레이어 팝업으로 띄우고 × (또는 Esc)로 닫는다.
  const accountDialog = $('#accountDialog');
  $('#account').title = '내 정보 (' + boot.user.email + ')';
  $('#account').addEventListener('click', () => {
    accountDialog.showModal();
    mountAuth($('#accountMount'), (data) => {
      if (data && data.authenticated === false) location.reload();
    });
  });
  $('#accountClose').addEventListener('click', () => accountDialog.close());
  // 닫을 때 비워 입력하던 비밀번호가 남지 않게 한다.
  accountDialog.addEventListener('close', () => { $('#accountMount').textContent = ''; });

  /* ---------- 서버 요청 ---------- */
  class ApiError extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }

  async function api(action, options) {
    const { query = {}, json, body } = options || {};
    const url = 'api.php?' + new URLSearchParams({ action, ...query });
    const init = { credentials: 'same-origin', headers: {} };
    if (json !== undefined || body !== undefined) {
      init.method = 'POST';
      init.headers['X-CSRF-Token'] = csrf;
      init.headers['Content-Type'] = json !== undefined ? 'application/json' : 'application/octet-stream';
      init.body = json !== undefined ? JSON.stringify(json) : body;
    }
    let response;
    try {
      response = await fetch(url, init);
    } catch (e) {
      throw new ApiError('네트워크에 연결할 수 없습니다. 연결을 확인하고 다시 시도해 주세요.', 'network');
    }
    let data = null;
    try {
      data = await response.json();
    } catch (e) { /* 서버나 호스팅이 JSON이 아닌 응답을 보낸 경우 */ }
    if (!response.ok || !data) {
      if (data && data.error) throw new ApiError(data.error, data.code);
      if (response.status === 413) throw new ApiError('서버가 받을 수 있는 크기를 넘었습니다.', 'post_too_large');
      throw new ApiError('서버가 요청을 처리하지 못했습니다 (' + response.status + '). 트래픽이나 저장 공간 제한일 수 있습니다.', 'server');
    }
    return data;
  }

  /** 로그인이 만료되면 같은 화면에서 다시 로그인해 작성하던 내용을 잃지 않게 한다. */
  function showError(error, prefix) {
    const lines = [(prefix ? prefix + ' ' : '') + (error.message || '알 수 없는 오류가 발생했습니다.')];
    let action = null;
    if (error.code === 'login_required' || error.code === 'csrf') {
      action = {
        label: '다시 로그인',
        run: () => showAuth('다시 로그인하면 작성하던 내용을 이어서 저장할 수 있습니다.', (data) => {
          if (!data || !data.authenticated) return;
          if (data.user && data.user.id !== boot.user.id) { location.reload(); return; }
          csrf = data.csrfToken;
          hideAuth();
          toast('다시 로그인했습니다. 저장을 한 번 더 눌러 주세요.');
        }, true),
      };
    }
    warn(lines, action);
  }

  /* ---------- 사용량 ---------- */
  function renderUsage(next) {
    if (next) usage = next;
    const total = limits.totalMax;
    let text = limits.canAttach ? '첨부 ' + sizeLabel(usage.used) + ' / ' + sizeLabel(total) : '';
    const warnings = [];
    if (boot.isAdmin) {
      text += ' · 이번 달 내려받기 ' + sizeLabel(usage.monthDownload || 0) + ' / ' + sizeLabel(limits.monthlyTraffic);
      if ((usage.monthDownload || 0) >= limits.monthlyTraffic * 0.8) {
        warnings.push('⚠ 이번 달 첨부 내려받기가 월 트래픽의 80%를 넘었습니다.');
      }
    }
    if (limits.canAttach && usage.used >= total) warnings.push('⚠ 첨부 용량을 모두 사용했습니다. 메모의 첨부파일을 지워야 새로 올릴 수 있습니다.');
    else if (limits.canAttach && usage.used >= total * 0.9) warnings.push('⚠ 첨부 용량이 ' + sizeLabel(total - usage.used) + ' 남았습니다.');
    $('#usage').textContent = text;
    $('#banner').textContent = warnings.join(' ');
    $('#banner').hidden = !warnings.length;
  }

  /* ---------- 입력 상자 (새 메모와 수정이 함께 쓴다) ---------- */
  const draftKey = 'memoDraft:' + boot.user.id;
  let busyCount = 0;
  window.addEventListener('beforeunload', (event) => {
    if (busyCount) { event.preventDefault(); event.returnValue = ''; }
  });

  function createComposer(container, options) {
    const form = $('#composerTemplate').content.firstElementChild.cloneNode(true);
    const title = $('.title', form);
    const toggle = $('.modeToggle', form);
    const plain = $('.plain', form);
    const editor = $('.editor', form);
    const toolbar = $('.toolbar', form);
    const counter = $('.counter', form);
    const pendingList = $('.pending', form);
    const fileInput = $('.fileInput', form);
    const save = $('.save', form);
    const progress = $('.progress', form);
    let memo = options.memo || null;
    let pending = [];
    const removed = new Set();

    // 첨부할 수 없는 계정에는 첨부 영역 자체가 페이지에 없다.
    if (limits.canAttach) {
      $('.fileRule', form).textContent = '파일당 ' + sizeLabel(limits.fileMax) + ' · 메모당 ' + limits.filesPerMemo + '개 · 전체 ' + sizeLabel(limits.totalMax);
    }
    Rich.createToolbar(toolbar, editor, warn);

    const isHtml = () => toggle.checked;
    const htmlValue = () => Rich.toHtml(Rich.sanitize(editor.innerHTML).fragment);

    function setMode(html) {
      toggle.checked = html;
      plain.hidden = html;
      editor.hidden = !html;
      toolbar.hidden = !html;
    }

    function measure() {
      const titleLength = Array.from(title.value).length;
      const length = isHtml() ? new TextEncoder().encode(editor.innerHTML).length : Array.from(plain.value).length;
      const max = isHtml() ? limits.htmlMax : limits.textMax;
      const format = (n) => (isHtml() ? sizeLabel(n) : n.toLocaleString() + '자');
      counter.textContent = (titleLength > limits.titleMax ? '제목 ' + titleLength + '/' + limits.titleMax + '자 · ' : '')
        + format(length) + ' / ' + format(max);
      const over = titleLength > limits.titleMax || length > max;
      counter.classList.toggle('over', over);
      return over;
    }

    let draftTimer = 0;
    function changed() {
      const wasOver = counter.classList.contains('over');
      const over = measure();
      if (over && !wasOver) {
        warn(['입력 제한을 넘었습니다. 제목은 ' + limits.titleMax + '자, 내용은 '
          + (isHtml() ? sizeLabel(limits.htmlMax) : limits.textMax.toLocaleString() + '자') + '까지 저장할 수 있습니다.']);
      }
      if (!options.draft) return;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(storeDraft, 500);
    }

    function storeDraft() {
      try {
        const body = isHtml() ? editor.innerHTML : plain.value;
        if (!title.value && !(isHtml() ? editor.textContent || $('img', editor) : body)) localStorage.removeItem(draftKey);
        else localStorage.setItem(draftKey, JSON.stringify({ title: title.value, format: isHtml() ? 'html' : 'text', body }));
      } catch (e) { /* 브라우저 저장 공간이 없으면 임시 보관만 건너뛴다 */ }
    }

    function fill(data) {
      title.value = data.title;
      setMode(data.format === 'html');
      if (data.format === 'html') editor.replaceChildren(Rich.sanitize(data.body).fragment);
      else plain.value = data.body;
      measure();
    }

    toggle.addEventListener('change', () => {
      if (toggle.checked) {
        editor.innerHTML = plain.value ? Rich.textToHtml(plain.value) : '';
        setMode(true);
        editor.focus();
      } else {
        const styled = editor.querySelector('b,strong,i,em,u,s,a,img,table,ul,ol,h1,h2,h3,blockquote,pre,font,mark,[style]:not(div)');
        if (styled && !window.confirm('일반 텍스트로 바꾸면 서식, 이미지, 표가 사라집니다. 바꿀까요?')) {
          toggle.checked = true;
          return;
        }
        plain.value = Rich.toText(editor);
        setMode(false);
        plain.focus();
      }
      changed();
    });

    /* 첨부 */
    const keptCount = () => (memo ? memo.files.filter((f) => !removed.has(f.id)).length : 0);
    const removedBytes = () => (memo ? memo.files.filter((f) => removed.has(f.id)).reduce((sum, f) => sum + f.size, 0) : 0);

    function addFiles(files) {
      if (!limits.canAttach) {
        warn(['파일은 첨부할 수 없습니다.']);
        return;
      }
      const problems = [];
      for (const file of files) {
        const name = file.name || 'file';
        const queued = pending.reduce((sum, f) => sum + f.size, 0);
        if (!file.size) {
          problems.push(name + ': 빈 파일(0바이트)은 첨부할 수 없습니다.');
        } else if (file.size > limits.fileMax) {
          problems.push(name + ' (' + sizeLabel(file.size) + '): 파일 하나는 ' + sizeLabel(limits.fileMax) + '까지 첨부할 수 있습니다.');
        } else if (keptCount() + pending.length >= limits.filesPerMemo) {
          problems.push(name + ': 메모 하나에는 첨부파일을 ' + limits.filesPerMemo + '개까지 넣을 수 있습니다.');
        } else if (usage.used - removedBytes() + queued + file.size > limits.totalMax) {
          const left = Math.max(0, limits.totalMax - usage.used + removedBytes() - queued);
          problems.push(name + ' (' + sizeLabel(file.size) + '): 첨부 전체 용량 ' + sizeLabel(limits.totalMax) + '를 넘습니다. 남은 용량 ' + sizeLabel(left));
        } else {
          pending.push(file);
        }
      }
      renderPending();
      if (problems.length) warn(problems);
    }

    function fileRow(name, size, label, onClick) {
      const row = el('li');
      row.appendChild(el('span', 'name', name));
      row.appendChild(el('span', 'meta', sizeLabel(size)));
      const button = el('button', 'small', label);
      button.type = 'button';
      button.addEventListener('click', onClick);
      row.appendChild(button);
      return row;
    }

    function renderPending() {
      if (!pendingList) return;
      pendingList.textContent = '';
      for (const file of memo ? memo.files : []) {
        const gone = removed.has(file.id);
        const row = fileRow(file.name, file.size, gone ? '되돌리기' : '빼기', () => {
          if (gone) {
            if (keptCount() + pending.length >= limits.filesPerMemo) {
              warn(['메모 하나에는 첨부파일을 ' + limits.filesPerMemo + '개까지 넣을 수 있습니다.']);
              return;
            }
            removed.delete(file.id);
          } else {
            removed.add(file.id);
          }
          renderPending();
        });
        if (gone) row.classList.add('gone');
        pendingList.appendChild(row);
      }
      pending.forEach((file) => {
        pendingList.appendChild(fileRow(file.name || 'file', file.size, '빼기', () => {
          pending = pending.filter((f) => f !== file);
          renderPending();
        }));
      });
    }

    if (fileInput) {
      fileInput.addEventListener('change', () => {
        addFiles(Array.from(fileInput.files));
        fileInput.value = '';
      });
    }
    form.addEventListener('dragover', (event) => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    });
    form.addEventListener('drop', (event) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      addFiles(Array.from(event.dataTransfer.files));
    });

    function paste(event) {
      const data = event.clipboardData;
      const html = data.getData('text/html');
      const images = Array.from(data.files).filter((f) => f.type.startsWith('image/'));
      // 화면 캡처처럼 그림만 복사한 경우는 첨부파일로 넣는다. (엑셀처럼 글도 함께 있으면 글을 넣는다)
      if (images.length && !data.getData('text/plain')) {
        event.preventDefault();
        addFiles(images.map((image, i) => new File([image], '붙여넣은그림_' + Date.now() + '_' + i + '.png', { type: image.type })));
        return;
      }
      if (!isHtml() || !html) return;
      event.preventDefault();
      const clean = Rich.sanitize(html);
      document.execCommand('insertHTML', false, Rich.toHtml(clean.fragment));
      if (clean.droppedImages) {
        warn(['본문에 직접 담긴 그림 ' + clean.droppedImages + '개는 넣지 않았습니다. '
          + (limits.canAttach ? '그림 파일은 첨부파일로 올려 주세요.' : '웹 주소로 된 그림만 넣을 수 있습니다.')]);
      }
      changed();
    }
    plain.addEventListener('paste', paste);
    editor.addEventListener('paste', paste);
    // 일반 입력창에서 Ctrl+←는 줄 맨 앞에서 멈추는 브라우저가 있다. 줄 경계에서만 직접 이전·다음 줄로 넘겨 준다.
    // (에디터 모드와 같은 위치: 이전 줄 끝 / 다음 줄 앞. 줄 안에서의 단어 이동은 브라우저에 맡긴다.)
    plain.addEventListener('keydown', (event) => {
      const left = event.key === 'ArrowLeft';
      if ((!left && event.key !== 'ArrowRight') || !event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      const collapsed = plain.selectionStart === plain.selectionEnd;
      const backward = !collapsed && plain.selectionDirection === 'backward';
      const focus = backward ? plain.selectionStart : plain.selectionEnd;
      const anchor = backward ? plain.selectionEnd : plain.selectionStart;
      const value = plain.value;
      let next = -1;
      if (left && focus > 0 && value[focus - 1] === '\n') next = focus - 1;
      else if (!left && focus < value.length && value[focus] === '\n') next = focus + 1;
      if (next < 0 || (!collapsed && !event.shiftKey)) return;
      event.preventDefault();
      if (event.shiftKey) plain.setSelectionRange(Math.min(anchor, next), Math.max(anchor, next), next < anchor ? 'backward' : 'forward');
      else plain.setSelectionRange(next, next);
      // 캐럿이 보이는 영역 밖으로 나가면 따라가 준다
      const lineHeight = parseFloat(getComputedStyle(plain).lineHeight) || 20;
      const line = value.slice(0, next).split('\n').length - 1;
      if (line * lineHeight < plain.scrollTop) plain.scrollTop = line * lineHeight;
      else if ((line + 1) * lineHeight > plain.scrollTop + plain.clientHeight) plain.scrollTop = (line + 1) * lineHeight - plain.clientHeight;
    });
    title.addEventListener('input', changed);
    plain.addEventListener('input', changed);
    editor.addEventListener('input', changed);
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        form.requestSubmit();
      }
    });

    async function upload(memoId, file) {
      const started = await api('upload_init', { json: { memoId, name: file.name || 'file', size: file.size } });
      let offset = 0;
      try {
        while (offset < file.size) {
          const chunk = file.slice(offset, offset + started.chunkSize);
          const result = await api('upload_chunk', { query: { uploadId: started.uploadId, offset }, body: chunk });
          offset = result.received;
          progress.value = (offset / file.size) * 100;
          if (result.file) {
            renderUsage(result.usage);
            return result.file;
          }
        }
        throw new ApiError('파일을 끝까지 올리지 못했습니다.', 'upload');
      } catch (error) {
        await api('delete_attachment', { json: { id: started.uploadId } }).catch(() => {});
        throw error;
      }
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      if (measure()) {
        warn(['입력 제한을 넘어 저장할 수 없습니다. 제목(' + limits.titleMax + '자)과 내용 길이를 확인해 주세요.']);
        return;
      }
      const format = isHtml() ? 'html' : 'text';
      const body = isHtml() ? htmlValue() : plain.value;
      const hasFiles = pending.length > 0 || keptCount() > 0;
      const empty = isHtml() ? !editor.textContent.trim() && !$('img,hr,table', editor) : !body.trim();
      if (!title.value.trim() && empty && !hasFiles) {
        warn(['제목이나 내용을 입력해 주세요.']);
        return;
      }

      save.disabled = true;
      busyCount += 1;
      try {
        const saved = await api('save', { json: { id: memo ? memo.id : 0, title: title.value, format, body, hasFiles } });
        const result = saved.memo;
        renderUsage(saved.usage);
        memo = result;
        clearTimeout(draftTimer);
        if (options.draft) localStorage.removeItem(draftKey);

        const failures = [];
        for (const id of Array.from(removed)) {
          try {
            const done = await api('delete_attachment', { json: { id } });
            renderUsage(done.usage);
            result.files = result.files.filter((f) => f.id !== id);
            removed.delete(id);
          } catch (error) {
            failures.push(error.message);
          }
        }
        for (const file of pending.slice()) {
          progress.hidden = false;
          progress.value = 0;
          try {
            result.files.push(await upload(result.id, file));
            pending = pending.filter((f) => f !== file);
          } catch (error) {
            failures.push(error.message);
            if (error.code === 'login_required' || error.code === 'csrf') { showError(error); break; }
          }
        }
        options.onSaved(result);
        if (failures.length) {
          renderPending();
          warn(['메모 글은 저장됐지만 첨부파일 처리에 실패했습니다. 저장을 다시 누르면 남은 파일을 다시 시도합니다.', ...failures]);
        } else {
          toast('저장했습니다.');
          if (options.draft) {
            memo = null;
            form.reset();
            editor.textContent = '';
            setMode(false);
            renderPending();
            measure();
          } else {
            options.onClose();
          }
        }
      } catch (error) {
        showError(error, '저장하지 못했습니다.');
      } finally {
        save.disabled = false;
        progress.hidden = true;
        busyCount -= 1;
      }
    });

    if (options.onClose) {
      const cancel = $('.cancel', form);
      cancel.hidden = false;
      cancel.addEventListener('click', options.onClose);
    }

    container.replaceChildren(form);
    if (memo) {
      fill(memo);
    } else {
      let draft = null;
      try { draft = JSON.parse(localStorage.getItem(draftKey)); } catch (e) { /* 손상된 임시 보관은 무시 */ }
      if (draft && typeof draft.body === 'string') {
        // 에디터 모드는 기억하지 않는다. 에디터에서 쓰던 임시 보관은 글자만 일반 텍스트로 되살린다.
        fill(draft.format === 'html'
          ? { title: draft.title, format: 'text', body: Rich.toText(Rich.sanitize(draft.body).fragment) }
          : draft);
        toast('저장하지 않은 내용을 불러왔습니다.');
      } else {
        measure();
      }
    }
    renderPending();
  }

  /* ---------- 목록 ---------- */
  const list = $('#list');
  const more = $('#more');
  const search = $('#search');
  let memos = [];

  function formatDate(iso) {
    const date = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return date.getFullYear() + '/' + pad(date.getMonth() + 1) + '/' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  async function copyMemo(body, memo) {
    const text = memo.format === 'html' ? Rich.toText(body) : memo.body;
    try {
      if (memo.format === 'html' && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([body.innerHTML], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        })]);
      } else {
        await navigator.clipboard.writeText(text);
      }
      toast('복사했습니다.');
    } catch (e) {
      window.getSelection().selectAllChildren(body);
      warn(['자동 복사를 할 수 없어 내용을 선택해 두었습니다. Ctrl+C로 복사해 주세요.']);
    }
  }

  async function download(memo, file, countNode) {
    const message = file.name + ' (' + sizeLabel(file.size) + ')을 내려받습니다.\n'
      + '지금까지 ' + file.downloads + '번 내려받았습니다. 트래픽 제한이 낮으니 꼭 필요할 때만 받아 주세요.';
    if (!window.confirm(message)) return;
    try {
      // 로그인 만료나 삭제된 파일이면 화면이 오류 페이지로 바뀌지 않게 먼저 확인한다.
      const current = await api('list', { query: { beforeTime: '', beforeId: 0 } });
      renderUsage(current.usage);
    } catch (error) {
      showError(error, '내려받지 못했습니다.');
      return;
    }
    const link = el('a');
    link.href = 'api.php?action=download&id=' + file.id;
    link.download = file.name;
    link.click();
    file.downloads += 1;
    countNode.textContent = sizeLabel(file.size) + ' · 내려받기 ' + file.downloads + '회';
    if (boot.isAdmin) renderUsage({ ...usage, monthDownload: (usage.monthDownload || 0) + file.size });
  }

  // 메모별 확대 비율. 화면을 새로 열면 100%로 돌아간다.
  const ZOOMS = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
  const zooms = new Map();

  function renderMemo(memo) {
    const item = el('article', 'item');
    const head = el('div', 'head');
    head.appendChild(el('time', 'date', formatDate(memo.createdAt)));
    head.appendChild(el('span', 'subject', memo.title));
    const actions = el('span', 'actions');
    head.appendChild(actions);
    item.appendChild(head);

    const body = el('div', memo.format === 'html' ? 'body rich' : 'body text');
    if (memo.format === 'html') body.appendChild(Rich.sanitize(memo.body).fragment);
    else body.textContent = memo.body;
    item.appendChild(body);

    if (memo.files.length) {
      const files = el('ul', 'files');
      for (const file of memo.files) {
        const row = el('li');
        row.appendChild(el('span', 'name', '📎 ' + file.name));
        const meta = el('span', 'meta', sizeLabel(file.size) + ' · 내려받기 ' + file.downloads + '회');
        row.appendChild(meta);
        const button = el('button', 'small', '내려받기');
        button.type = 'button';
        button.addEventListener('click', () => download(memo, file, meta));
        row.appendChild(button);
        files.appendChild(row);
      }
      item.appendChild(files);
    }

    const action = (label, title, run) => {
      const button = el('button', 'small', label);
      button.type = 'button';
      button.title = title;
      button.addEventListener('click', run);
      actions.appendChild(button);
    };
    if (memo.body) {
      // 글자 크기 대신 zoom 을 써서 붙여넣은 서식의 고정 크기 글자, 표, 이미지까지 함께 커진다.
      body.style.zoom = zooms.get(memo.id) || 1;
      const zoom = (step) => {
        const index = ZOOMS.indexOf(zooms.get(memo.id) || 1) + step;
        const next = ZOOMS[Math.min(Math.max(index, 0), ZOOMS.length - 1)];
        zooms.set(memo.id, next);
        body.style.zoom = next;
        toast('내용 크기 ' + Math.round(next * 100) + '%');
      };
      action('A−', '내용 축소', () => zoom(-1));
      action('A+', '내용 확대', () => zoom(1));
    }
    action('복사', '내용 복사', () => copyMemo(body, memo));
    action('수정', '메모 수정', () => {
      const holder = el('div', 'item editing');
      item.replaceWith(holder);
      let latest = memo;
      createComposer(holder, {
        memo,
        onSaved: (next) => {
          latest = next;
          memos = memos.map((m) => (m.id === next.id ? next : m));
        },
        onClose: () => holder.replaceWith(renderMemo(latest)),
      });
    });
    action('X', '삭제', async () => {
      const label = memo.title || memo.body.slice(0, 20);
      if (!window.confirm('삭제하시겠습니까?' + (memo.files.length ? ' 첨부파일도 함께 지워집니다.' : '') + '\n\n' + label)) return;
      try {
        const result = await api('delete', { json: { id: memo.id } });
        renderUsage(result.usage);
        memos = memos.filter((m) => m.id !== memo.id);
        item.remove();
        if (!list.querySelector('.item')) renderList();
        toast('삭제했습니다.');
      } catch (error) {
        showError(error, '삭제하지 못했습니다.');
      }
    });
    return item;
  }

  function renderList() {
    list.textContent = '';
    if (!memos.length) list.appendChild(el('p', 'empty', search.value.trim() ? '검색 결과가 없습니다.' : '메모가 없습니다.'));
    for (const memo of memos) list.appendChild(renderMemo(memo));
  }

  let requestNumber = 0;
  let shownQuery = ''; // 지금 보이는 목록의 검색어. 이어 불러오기는 이 검색어를 쓴다.
  let reloading = false; // 검색 중에는 이어 불러오지 않는다
  async function load(append) {
    const number = ++requestNumber;
    const query = append ? shownQuery : search.value.trim();
    const last = append && memos.length ? memos[memos.length - 1] : null;
    try {
      const result = await api('list', {
        query: { q: query, beforeTime: last ? last.createdAt : '', beforeId: last ? last.id : 0 },
      });
      if (number !== requestNumber) return true; // 늦게 도착한 이전 검색 결과는 버린다
      renderUsage(result.usage);
      more.hidden = !result.hasMore;
      if (append) {
        memos = memos.concat(result.memos);
        for (const memo of result.memos) list.appendChild(renderMemo(memo));
      } else {
        shownQuery = query;
        memos = result.memos;
        renderList();
        reloading = false;
        watchMore();
      }
      return true;
    } catch (error) {
      if (!append && number === requestNumber) reloading = false;
      showError(error, '목록을 불러오지 못했습니다.');
      return false;
    }
  }

  /* 목록 끝이 가까워지면 자동으로 이어 불러온다. 실패하면 멈추고 "더 보기"를 눌러 다시 시도한다. */
  let loadingMore = false;
  let autoPaused = false;
  async function loadMore() {
    if (loadingMore || reloading || more.hidden) return;
    loadingMore = true;
    more.disabled = true;
    more.textContent = '불러오는 중…';
    const ok = await load(true);
    loadingMore = false;
    more.disabled = false;
    more.textContent = '더 보기';
    autoPaused = !ok;
    if (ok) watchMore();
  }
  const moreObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
      if (!autoPaused && entries.some((entry) => entry.isIntersecting)) loadMore();
    }, { rootMargin: '300px 0px' })
    : null;
  // 다시 관찰하면 버튼이 계속 화면 안에 있어도 한 번 더 알려 준다.
  function watchMore() {
    if (!moreObserver) return;
    moreObserver.unobserve(more);
    moreObserver.observe(more);
  }

  let searchTimer = 0;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    reloading = true;
    searchTimer = setTimeout(() => load(false), 300);
  });
  more.addEventListener('click', loadMore);

  createComposer($('#composer'), {
    draft: true,
    onSaved: (saved) => {
      const exists = memos.some((m) => m.id === saved.id);
      memos = exists ? memos.map((m) => (m.id === saved.id ? saved : m)) : [saved, ...memos];
      renderList();
    },
  });
  memos = boot.memos;
  more.hidden = !boot.hasMore;
  renderList();
  renderUsage();
  watchMore();
})();
