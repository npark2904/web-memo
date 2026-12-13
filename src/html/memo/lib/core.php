<?php
if (!defined('MEMO_APP')) {
    http_response_code(403);
    exit('Forbidden');
}

require_once __DIR__ . '/../../auth/sdk.php';
require_once __DIR__ . '/limits.php';
require_once __DIR__ . '/sanitize.php';

class MemoError extends Exception {
    public $status;
    public $errorCode;

    public function __construct($status, $errorCode, $message) {
        parent::__construct($message);
        $this->status = $status;
        $this->errorCode = $errorCode;
    }
}

function memo_now($offset = 0) {
    return gmdate('Y-m-d\TH:i:s\Z', time() + $offset);
}

function memo_length($value) {
    return (int) preg_match_all('/./us', $value);
}

function memo_size_label($bytes) {
    if ($bytes < 1024 * 1024) {
        return max(1, (int) round($bytes / 1024)) . 'KB';
    }
    return round($bytes / 1048576, 1) . 'MB';
}

function memo_files_dir() {
    return dothome_auth_sdk_get_private_dir() . '/data/memo_files';
}

function memo_db() {
    static $db = null;
    if ($db === null) {
        // 공용 auth의 열기 함수를 쓴다(폴더 생성, 접근 차단 .htaccess, WAL, busy_timeout).
        $db = dothome_auth_open_sqlite(dothome_auth_sdk_get_private_dir() . '/data/memo.sqlite');
        foreach (explode(';', file_get_contents(__DIR__ . '/schema.sql')) as $statement) {
            if (trim($statement) !== '') {
                $db->exec($statement);
            }
        }
    }
    return $db;
}

function memo_query($sql, $params = []) {
    $statement = memo_db()->prepare($sql);
    $statement->execute($params);
    return $statement;
}

function memo_is_admin($user) {
    $ctx = dothome_auth_sdk_init();
    return dothome_auth_is_admin($ctx['config'], $user);
}

function memo_usage($userId, $isAdmin) {
    $used = (int) memo_query('SELECT COALESCE(SUM(size), 0) FROM attachments WHERE user_id = ? AND complete = 1', [$userId])->fetchColumn();
    $usage = ['used' => $used];
    if ($isAdmin) {
        $usage['monthDownload'] = (int) memo_query(
            'SELECT COALESCE(SUM(download_bytes), 0) FROM usage_monthly WHERE month = ?',
            [gmdate('Y-m')]
        )->fetchColumn();
    }
    return $usage;
}

function memo_present($rows) {
    if (!$rows) {
        return [];
    }
    $ids = [];
    foreach ($rows as $row) {
        $ids[] = (int) $row['id'];
    }
    $files = [];
    $query = memo_query('SELECT id, memo_id, orig_name, size, download_count FROM attachments WHERE complete = 1 AND memo_id IN ('
        . implode(',', $ids) . ') ORDER BY id');
    foreach ($query->fetchAll() as $file) {
        $files[(int) $file['memo_id']][] = [
            'id' => (int) $file['id'],
            'name' => $file['orig_name'],
            'size' => (int) $file['size'],
            'downloads' => (int) $file['download_count'],
        ];
    }
    $memos = [];
    foreach ($rows as $row) {
        $id = (int) $row['id'];
        $memos[] = [
            'id' => $id,
            'title' => $row['title'],
            'format' => $row['format'],
            'body' => $row['body'],
            'createdAt' => $row['created_at'],
            'updatedAt' => $row['updated_at'],
            'files' => isset($files[$id]) ? $files[$id] : [],
        ];
    }
    return $memos;
}

function memo_list($userId, $search, $beforeTime, $beforeId) {
    $pageSize = 20;
    $sql = 'SELECT * FROM memos WHERE user_id = :uid';
    $params = [':uid' => $userId];
    if ($search !== '') {
        $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $search) . '%';
        $sql .= " AND (title LIKE :q1 ESCAPE '\\' OR body_text LIKE :q2 ESCAPE '\\')";
        $params[':q1'] = $like;
        $params[':q2'] = $like;
    }
    if ($beforeTime !== '' && $beforeId > 0) {
        $sql .= ' AND (created_at < :t1 OR (created_at = :t2 AND id < :bid))';
        $params[':t1'] = $beforeTime;
        $params[':t2'] = $beforeTime;
        $params[':bid'] = $beforeId;
    }
    $sql .= ' ORDER BY created_at DESC, id DESC LIMIT ' . ($pageSize + 1);
    $rows = memo_query($sql, $params)->fetchAll();
    $hasMore = count($rows) > $pageSize;
    return ['memos' => memo_present(array_slice($rows, 0, $pageSize)), 'hasMore' => $hasMore];
}

function memo_find($userId, $memoId) {
    $row = memo_query('SELECT * FROM memos WHERE id = ? AND user_id = ?', [$memoId, $userId])->fetch();
    if (!$row) {
        throw new MemoError(404, 'memo_not_found', '메모를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.');
    }
    return $row;
}

function memo_input_string($input, $key) {
    $value = isset($input[$key]) && is_string($input[$key]) ? $input[$key] : '';
    if (preg_match('//u', $value) !== 1) {
        throw new MemoError(400, 'bad_encoding', '글자 인코딩이 올바르지 않습니다.');
    }
    return str_replace("\0", '', str_replace("\r\n", "\n", $value));
}

function memo_save($userId, $limits, $input) {
    $id = isset($input['id']) ? (int) $input['id'] : 0;
    $format = isset($input['format']) && $input['format'] === 'html' ? 'html' : 'text';
    $title = trim(memo_input_string($input, 'title'));
    $body = memo_input_string($input, 'body');

    if (memo_length($title) > $limits['titleMax']) {
        throw new MemoError(413, 'title_too_long', '제목은 ' . $limits['titleMax'] . '자까지 입력할 수 있습니다.');
    }
    if ($format === 'html') {
        if (strlen($body) > $limits['htmlMax']) {
            throw new MemoError(413, 'body_too_long', '에디터 내용이 너무 큽니다. ' . memo_size_label($limits['htmlMax']) . '까지 저장할 수 있습니다.');
        }
        $result = memo_sanitize_html($body);
        $body = $result[0];
        $bodyText = $result[1];
        $isEmpty = $bodyText === '' && !preg_match('/<(img|hr|table)\b/', $body);
    } else {
        if (memo_length($body) > $limits['textMax']) {
            throw new MemoError(413, 'body_too_long', '내용은 ' . number_format($limits['textMax']) . '자까지 입력할 수 있습니다.');
        }
        $bodyText = $body;
        $isEmpty = trim($body) === '';
    }

    // 첨부할 수 없는 계정은 이미 첨부가 있는 메모를 고칠 때만 "파일 있음"으로 본다.
    $hasFiles = !empty($input['hasFiles']) && ($limits['canAttach']
        || ($id > 0 && memo_query('SELECT COUNT(*) FROM attachments WHERE memo_id = ? AND user_id = ?', [$id, $userId])->fetchColumn() > 0));
    if ($title === '' && $isEmpty && !$hasFiles) {
        throw new MemoError(400, 'empty_memo', '제목이나 내용을 입력해 주세요.');
    }

    $now = memo_now();
    if ($id > 0) {
        memo_find($userId, $id);
        memo_query(
            'UPDATE memos SET title = ?, format = ?, body = ?, body_text = ?, updated_at = ? WHERE id = ? AND user_id = ?',
            [$title, $format, $body, $bodyText, $now, $id, $userId]
        );
    } else {
        memo_query(
            'INSERT INTO memos (user_id, title, format, body, body_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [$userId, $title, $format, $body, $bodyText, $now, $now]
        );
        $id = (int) memo_db()->lastInsertId();
    }
    $memos = memo_present([memo_find($userId, $id)]);
    return $memos[0];
}

function memo_remove_files($rows) {
    foreach ($rows as $row) {
        $path = memo_files_dir() . '/' . $row['stored_path'];
        if (is_file($path)) {
            @unlink($path);
        }
    }
}

function memo_delete($userId, $memoId) {
    memo_find($userId, $memoId);
    $files = memo_query('SELECT stored_path FROM attachments WHERE memo_id = ? AND user_id = ?', [$memoId, $userId])->fetchAll();
    memo_query('DELETE FROM attachments WHERE memo_id = ? AND user_id = ?', [$memoId, $userId]);
    memo_query('DELETE FROM memos WHERE id = ? AND user_id = ?', [$memoId, $userId]);
    memo_remove_files($files);
}

function memo_attachment($userId, $attachmentId) {
    $row = memo_query('SELECT * FROM attachments WHERE id = ? AND user_id = ?', [$attachmentId, $userId])->fetch();
    if (!$row) {
        throw new MemoError(404, 'file_not_found', '첨부파일을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.');
    }
    return $row;
}

function memo_delete_attachment($userId, $attachmentId) {
    $row = memo_attachment($userId, $attachmentId);
    memo_query('DELETE FROM attachments WHERE id = ? AND user_id = ?', [$attachmentId, $userId]);
    memo_remove_files([$row]);
}

/** DB에 없는 파일(회원 탈퇴 뒤 남은 파일 등)과 중단된 업로드를 정리한다. */
function memo_sweep() {
    $stale = memo_query('SELECT id, stored_path FROM attachments WHERE complete = 0 AND created_at < ?', [memo_now(-3600)])->fetchAll();
    foreach ($stale as $row) {
        memo_query('DELETE FROM attachments WHERE id = ?', [$row['id']]);
    }
    memo_remove_files($stale);

    $known = array_flip(memo_query('SELECT stored_path FROM attachments')->fetchAll(PDO::FETCH_COLUMN));
    $base = memo_files_dir();
    $paths = glob($base . '/*/*/*');
    foreach ($paths ? $paths : [] as $path) {
        $relative = substr(str_replace('\\', '/', $path), strlen(str_replace('\\', '/', $base)) + 1);
        if (is_file($path) && !isset($known[$relative]) && filemtime($path) < time() - 3600) {
            @unlink($path);
        }
    }
}

function memo_require_attach($limits) {
    if (!$limits['canAttach']) {
        throw new MemoError(403, 'attach_not_allowed', '일반 회원은 파일을 첨부할 수 없습니다.');
    }
}

function memo_upload_init($userId, $limits, $input) {
    memo_require_attach($limits);
    $memoId = isset($input['memoId']) ? (int) $input['memoId'] : 0;
    $size = isset($input['size']) ? (int) $input['size'] : 0;
    $name = memo_input_string($input, 'name');
    $name = trim(preg_replace('/[\x00-\x1F\x7F\/\\\\]/u', '_', $name));
    if ($name === '') {
        $name = 'file';
    }
    if (memo_length($name) > 200) {
        preg_match('/.{0,20}$/us', $name, $tail);
        preg_match('/^.{0,180}/us', $name, $head);
        $name = $head[0] . $tail[0];
    }

    memo_sweep();

    if ($size <= 0) {
        throw new MemoError(400, 'empty_file', '빈 파일(0바이트)은 첨부할 수 없습니다: ' . $name);
    }
    if ($size > $limits['fileMax']) {
        throw new MemoError(413, 'file_too_large', $name . ' (' . memo_size_label($size) . '): 파일 하나는 ' . memo_size_label($limits['fileMax']) . '까지 첨부할 수 있습니다.');
    }

    $dir = memo_files_dir() . '/' . $userId . '/' . gmdate('Ym');
    if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
        throw new MemoError(507, 'disk_full', '서버에 파일을 저장할 수 없습니다. 저장 공간이 부족할 수 있습니다.');
    }
    $free = function_exists('disk_free_space') ? @disk_free_space($dir) : false;
    if ($free !== false && $free < $size) {
        throw new MemoError(507, 'disk_full', '서버 저장 공간이 부족해 첨부할 수 없습니다.');
    }

    $db = memo_db();
    $db->exec('BEGIN IMMEDIATE'); // 동시에 올려도 상한을 넘지 않게 확인과 예약을 묶는다
    try {
        memo_find($userId, $memoId);
        $count = (int) memo_query('SELECT COUNT(*) FROM attachments WHERE memo_id = ? AND user_id = ?', [$memoId, $userId])->fetchColumn();
        if ($count >= $limits['filesPerMemo']) {
            throw new MemoError(413, 'too_many_files', '메모 하나에는 첨부파일을 ' . $limits['filesPerMemo'] . '개까지 넣을 수 있습니다: ' . $name);
        }
        $used = (int) memo_query('SELECT COALESCE(SUM(size), 0) FROM attachments WHERE user_id = ?', [$userId])->fetchColumn();
        if ($used + $size > $limits['totalMax']) {
            throw new MemoError(413, 'quota_exceeded', '첨부 전체 용량 ' . memo_size_label($limits['totalMax']) . '를 넘어 ' . $name
                . ' 파일을 올릴 수 없습니다. 남은 용량: ' . ($limits['totalMax'] > $used ? memo_size_label($limits['totalMax'] - $used) : '없음'));
        }
        $stored = $userId . '/' . gmdate('Ym') . '/' . bin2hex(random_bytes(16));
        memo_query(
            'INSERT INTO attachments (user_id, memo_id, orig_name, stored_path, size, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [$userId, $memoId, $name, $stored, $size, memo_now()]
        );
        $id = (int) $db->lastInsertId();
        $db->exec('COMMIT');
    } catch (Exception $e) {
        $db->exec('ROLLBACK');
        throw $e;
    }
    return ['uploadId' => $id, 'chunkSize' => $limits['chunkSize']];
}

function memo_upload_chunk($userId, $limits, $uploadId, $offset, $data) {
    memo_require_attach($limits);
    $row = memo_attachment($userId, $uploadId);
    if ((int) $row['complete'] === 1) {
        throw new MemoError(409, 'upload_done', '이미 업로드가 끝난 파일입니다.');
    }
    $length = strlen($data);
    if ($length === 0 || $length > $limits['chunkSize']) {
        throw new MemoError(413, 'chunk_rejected', '서버가 파일 조각을 받지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
    $path = memo_files_dir() . '/' . $row['stored_path'];
    $handle = @fopen($path, 'c+b');
    if (!$handle) {
        throw new MemoError(507, 'disk_full', '서버에 파일을 저장할 수 없습니다. 저장 공간이 부족할 수 있습니다.');
    }
    flock($handle, LOCK_EX);
    $stat = fstat($handle);
    $current = (int) $stat['size'];
    if ($offset !== $current || $current + $length > (int) $row['size']) {
        fclose($handle);
        throw new MemoError(409, 'bad_offset', '업로드 순서가 어긋났습니다. 파일을 다시 첨부해 주세요.');
    }
    fseek($handle, $current);
    $written = @fwrite($handle, $data);
    if ($written !== $length || !fflush($handle)) {
        ftruncate($handle, $current);
        fclose($handle);
        throw new MemoError(507, 'disk_full', '서버 저장 공간이 부족해 파일을 끝까지 저장하지 못했습니다.');
    }
    fclose($handle);

    $received = $current + $length;
    if ($received === (int) $row['size']) {
        memo_query('UPDATE attachments SET complete = 1 WHERE id = ?', [$uploadId]);
        return [
            'received' => $received,
            'file' => ['id' => (int) $row['id'], 'name' => $row['orig_name'], 'size' => (int) $row['size'], 'downloads' => 0],
        ];
    }
    return ['received' => $received];
}
