<?php
if (!defined('MEMO_APP')) {
    http_response_code(403);
    exit('Forbidden');
}

// 화면과 서버가 함께 쓰는 제한값. 파일 이름을 config.php로 바꾸지 않는다(배포에서 제외된다).
function memo_limits($isAdmin) {
    $mb = 1024 * 1024;
    return [
        'canAttach' => (bool) $isAdmin,             // 첨부는 관리자만
        'fileMax' => $isAdmin ? 20 * $mb : 0,
        'totalMax' => $isAdmin ? 200 * $mb : 0,     // 계정 하나의 첨부 합계
        'filesPerMemo' => 5,
        'titleMax' => 100,
        'textMax' => 100000,          // 일반 텍스트 글자 수
        'htmlMax' => 500 * 1024,      // 에디터 모드 HTML 바이트
        'chunkSize' => $mb,           // 첨부 조각 크기 (서버 업로드 설정과 무관하게 올리기 위함)
        'monthlyTraffic' => 15 * 1024 * $mb, // 호스팅 월 트래픽 (관리자 화면 경고용)
    ];
}
