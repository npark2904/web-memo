<?php
define('MEMO_APP', true);

header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store, max-age=0');
ini_set('display_errors', '0');

function memo_json($status, $body) {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function memo_read_json() {
    $raw = file_get_contents('php://input');
    $declared = isset($_SERVER['CONTENT_LENGTH']) ? (int) $_SERVER['CONTENT_LENGTH'] : 0;
    // 서버의 post_max_size를 넘으면 본문이 비어서 온다.
    if ($declared > 2 * 1024 * 1024 || ($raw === '' && $declared > 0)) {
        throw new MemoError(413, 'post_too_large', '내용이 너무 커서 서버가 받지 못했습니다. 내용을 줄여 주세요.');
    }
    $input = json_decode($raw, true);
    if (!is_array($input)) {
        throw new MemoError(400, 'bad_request', '요청 형식이 올바르지 않습니다.');
    }
    return $input;
}

function memo_download($userId, $attachmentId) {
    $row = memo_attachment($userId, $attachmentId);
    $path = memo_files_dir() . '/' . $row['stored_path'];
    if ((int) $row['complete'] !== 1 || !is_file($path)) {
        throw new MemoError(404, 'file_not_found', '첨부파일을 찾을 수 없습니다.');
    }
    if ($_SERVER['REQUEST_METHOD'] !== 'HEAD') {
        memo_query('UPDATE attachments SET download_count = download_count + 1 WHERE id = ?', [$attachmentId]);
        memo_query('INSERT OR IGNORE INTO usage_monthly (month, download_bytes) VALUES (?, 0)', [gmdate('Y-m')]);
        memo_query('UPDATE usage_monthly SET download_bytes = download_bytes + ? WHERE month = ?', [(int) $row['size'], gmdate('Y-m')]);
    }
    header('Content-Type: application/octet-stream');
    header('Content-Length: ' . filesize($path));
    header("Content-Disposition: attachment; filename=\"download\"; filename*=UTF-8''" . rawurlencode($row['orig_name']));
    while (ob_get_level() > 0) {
        ob_end_clean();
    }
    if ($_SERVER['REQUEST_METHOD'] !== 'HEAD') {
        readfile($path);
    }
    exit;
}

try {
    require __DIR__ . '/lib/core.php';

    $action = isset($_GET['action']) ? (string) $_GET['action'] : '';
    $method = $_SERVER['REQUEST_METHOD'];

    $user = dothome_auth_sdk_current_user();
    if ($user === null) {
        memo_json(401, ['error' => '로그인이 만료되었습니다. 다시 로그인해 주세요.', 'code' => 'login_required']);
    }
    $userId = (int) $user['id'];
    $isAdmin = memo_is_admin($user);
    $limits = memo_limits($isAdmin);

    if ($method === 'POST' && !dothome_auth_sdk_verify_csrf()) {
        memo_json(403, ['error' => '보안 확인에 실패했습니다. 페이지를 새로고침해 주세요.', 'code' => 'csrf']);
    }
    session_write_close(); // 업로드·내려받기 중에도 다른 요청이 막히지 않게 한다

    if ($method === 'GET' || $method === 'HEAD') {
        if ($action === 'list') {
            $result = memo_list(
                $userId,
                $limits,
                isset($_GET['q']) ? trim((string) $_GET['q']) : '',
                isset($_GET['beforeTime']) ? (string) $_GET['beforeTime'] : '',
                isset($_GET['beforeId']) ? (int) $_GET['beforeId'] : 0
            );
            $result['usage'] = memo_usage($userId, $isAdmin);
            memo_json(200, $result);
        }
        if ($action === 'download') {
            // 다른 사이트의 링크가 내려받기(트래픽)를 일으키지 못하게 한다.
            if (isset($_SERVER['HTTP_SEC_FETCH_SITE']) && $_SERVER['HTTP_SEC_FETCH_SITE'] === 'cross-site') {
                memo_json(403, ['error' => '메모 화면에서 내려받아 주세요.', 'code' => 'cross_site']);
            }
            memo_require_attach($limits);
            memo_download($userId, isset($_GET['id']) ? (int) $_GET['id'] : 0);
        }
    } elseif ($method === 'POST') {
        if ($action === 'upload_chunk') {
            $result = memo_upload_chunk(
                $userId,
                $limits,
                isset($_GET['uploadId']) ? (int) $_GET['uploadId'] : 0,
                isset($_GET['offset']) ? (int) $_GET['offset'] : -1,
                (string) file_get_contents('php://input')
            );
            $result['usage'] = memo_usage($userId, $isAdmin);
            memo_json(200, $result);
        }
        $input = memo_read_json();
        $id = isset($input['id']) ? (int) $input['id'] : 0;
        if ($action === 'save') {
            memo_json(200, ['memo' => memo_save($userId, $limits, $input), 'usage' => memo_usage($userId, $isAdmin)]);
        }
        if ($action === 'delete') {
            memo_delete($userId, $id);
            memo_json(200, ['ok' => true, 'usage' => memo_usage($userId, $isAdmin)]);
        }
        if ($action === 'upload_init') {
            memo_json(200, memo_upload_init($userId, $limits, $input));
        }
        if ($action === 'delete_attachment') {
            memo_require_attach($limits);
            memo_delete_attachment($userId, $id);
            memo_json(200, ['ok' => true, 'usage' => memo_usage($userId, $isAdmin)]);
        }
    }
    memo_json(404, ['error' => '알 수 없는 요청입니다.', 'code' => 'unknown_action']);
} catch (Exception $e) {
    if (class_exists('MemoError', false) && $e instanceof MemoError) {
        memo_json($e->status, ['error' => $e->getMessage(), 'code' => $e->errorCode]);
    }
    error_log('[memo] ' . $e->getMessage());
    if (stripos($e->getMessage(), 'disk is full') !== false) {
        memo_json(507, ['error' => '서버 저장 공간이 가득 차 저장할 수 없습니다.', 'code' => 'disk_full']);
    }
    memo_json(500, ['error' => '서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.', 'code' => 'server_error']);
}
