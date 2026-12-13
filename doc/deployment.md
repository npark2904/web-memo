# 배포

## 순서
```powershell
npm.cmd run verify
```
```powershell
npm.cmd run deploy:ftp -- --dry-run
```
```powershell
npm.cmd run deploy:ftp
```

- 모든 프로젝트를 한 번에 올릴 때는 `toy/deploy-all.sh`를 쓴다.
- 접속 정보는 `toy` 안의 `.env`를 함께 쓴다(`memo/.env` → `toy/.env` → `dothome-auth/.env` → `lottoPGC/.env` 순).
- 올라가는 곳은 `/html/memo`(바꾸려면 `FTP_HTML_MEMO_DIR`). 서버의 파일은 지우지 않는다.
- `dothome-auth`가 먼저 배포되어 있어야 한다.

## 옛 메모 파일
서버에 옛 `data.txt`, `save.php`, `delete.php`가 남아 있어도 새 `.htaccess`가 접근을 막는다.
배포 직후 `/memo/data.txt`를 열어 **거부되는지 확인한다.** 열리면 서버에서 바로 파일을 옮기거나 지운다(먼저 내려받아 보관).

## 옛 메모 가져오기
```powershell
node scripts/convert-old-memo.mjs <옛 data.txt 경로> .tmp/memo_import.json
```
만든 `memo_import.json`을 서버의 `_app_private/data/`에 올리면, 관리자 계정으로 `/memo/`에 처음 접속할 때 그 계정으로 들어가고 파일은 지워진다. 두 번 올리면 두 번 들어간다. 개인 메모이므로 저장소에 넣지 않고, 올린 뒤 PC의 사본(`.tmp/`)도 지운다.

## 서버 설정 (직접 편집, 최초 1회)
`_app_private/config.php`의 `registered_apps`에 아래를 더한다. 회원 탈퇴 때 메모가 함께 지워진다.

```php
'memo' => [
    'label' => '메모',
    'sqlite_path' => __DIR__ . '/data/memo.sqlite',
    'tables' => ['attachments', 'memos'],
],
```

첨부(파일당 20MB, 합계 200MB)는 같은 파일 `admin.admin_emails`에 있는 계정에 적용된다.

## 배포 후 확인
1. `/memo/`에서 로그인, 메모 저장, 첨부 올리기와 내려받기.
2. `/memo/lib/limits.php`, `/memo/data.txt` 접근이 거부되는지.
3. 관리자 계정에는 첨부 안내가 "파일당 20MB · 전체 200MB"로 보이고, 일반 회원에게는 첨부 단추가 없는지.
4. 에디터 모드로 저장이 되는지(서버 PHP의 DOM 기능 확인).
