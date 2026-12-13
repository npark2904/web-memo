<?php
/**
 * 옛 메모 한 번 가져오기. _app_private/data/memo_import.json 이 있으면 처음 접속한 관리자 계정에 넣고 파일을 지운다.
 * 파일은 scripts/convert-old-memo.mjs 로 만든다.
 */
if (!defined('MEMO_APP')) {
    http_response_code(403);
    exit('Forbidden');
}

function memo_import_pending($userId) {
    $path = dothome_auth_sdk_get_private_dir() . '/data/memo_import.json';
    if (!is_file($path)) {
        return;
    }
    // 이름을 먼저 바꿔 선점한다. 동시에 접속하거나 삭제에 실패해도 두 번 넣지 않는다.
    $claimed = $path . '.importing';
    if (!@rename($path, $claimed)) {
        return;
    }
    $db = memo_db();
    $db->exec('BEGIN IMMEDIATE');
    try {
        $items = json_decode((string) file_get_contents($claimed), true);
        if (!is_array($items)) {
            throw new RuntimeException('memo_import.json 형식 오류');
        }
        foreach ($items as $item) {
            $format = isset($item['format']) && $item['format'] === 'html' ? 'html' : 'text';
            $body = memo_input_string($item, 'body');
            $bodyText = $body;
            if ($format === 'html') {
                $clean = memo_sanitize_html($body);
                $body = $clean[0];
                $bodyText = $clean[1];
            }
            $time = memo_input_string($item, 'createdAt');
            memo_query(
                'INSERT INTO memos (user_id, title, format, body, body_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [$userId, memo_input_string($item, 'title'), $format, $body, $bodyText, $time, $time]
            );
        }
        $db->exec('COMMIT');
    } catch (Exception $e) {
        $db->exec('ROLLBACK');
        @rename($claimed, $path);
        throw $e;
    }
    @unlink($claimed);
}
