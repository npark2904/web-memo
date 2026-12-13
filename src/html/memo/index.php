<?php
define('MEMO_APP', true);
ini_set('display_errors', '0');

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store, max-age=0');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');
header("Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    . "img-src 'self' data: https: http:; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'self'; frame-ancestors 'self'");

$boot = ['user' => null];
try {
    require __DIR__ . '/lib/core.php';
    $user = dothome_auth_sdk_current_user();
    if ($user !== null) {
        $isAdmin = memo_is_admin($user);
        $limits = memo_limits($isAdmin);
        if ($isAdmin) {
            memo_import_pending((int) $user['id']);
        }
        $boot = memo_list((int) $user['id'], $limits, '', '', 0);
        $boot['user'] = ['id' => (int) $user['id'], 'email' => $user['email']];
        $boot['isAdmin'] = $isAdmin;
        $boot['csrf'] = dothome_auth_sdk_csrf_token();
        $boot['limits'] = $limits;
        $boot['usage'] = memo_usage((int) $user['id'], $isAdmin);
    }
} catch (Exception $e) {
    error_log('[memo] ' . $e->getMessage());
    $boot = ['user' => null, 'error' => '서버 설정 문제로 메모장을 열 수 없습니다.'];
}

function memo_asset($name) {
    return $name . '?v=' . filemtime(__DIR__ . '/' . $name);
}
?><!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#e9ecef">
<title>메모</title>
<link rel="stylesheet" href="<?php echo memo_asset('style.css'); ?>">
</head>
<body>
<main class="wrap">
    <header class="top">
        <h1>메모</h1>
        <div id="usage" class="usage"></div>
        <button type="button" id="account" class="iconButton" aria-label="내 정보" aria-haspopup="dialog" hidden>
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 20a6 6 0 0 0-12 0"/><circle cx="12" cy="10" r="4"/><circle cx="12" cy="12" r="10"/></svg>
        </button>
    </header>

    <div id="banner" class="banner" role="alert" hidden></div>

    <section id="auth" class="auth" hidden>
        <div class="row between">
            <p id="authMessage"></p>
            <button type="button" id="authBack" class="closeButton" aria-label="닫기" hidden>×</button>
        </div>
        <div id="authMount"></div>
    </section>

    <div id="app" hidden>
        <section id="composer" class="box"></section>
        <input type="search" id="search" class="search" placeholder="제목·내용 검색" aria-label="검색">
        <section id="list" class="box list"></section>
        <button type="button" id="more" hidden>더 보기</button>
    </div>
</main>

<dialog id="accountDialog" class="accountDialog" aria-labelledby="accountTitle">
    <div class="row between">
        <h2 id="accountTitle">내 정보</h2>
        <button type="button" id="accountClose" class="closeButton" aria-label="닫기">×</button>
    </div>
    <div id="accountMount"></div>
</dialog>

<div id="toast" class="toast" role="status" hidden></div>

<dialog id="warning" class="warning">
    <h2 id="warningTitle">⚠ 확인해 주세요</h2>
    <ul id="warningList"></ul>
    <div class="row end">
        <button type="button" id="warningAction" hidden></button>
        <button type="button" id="warningClose" class="primary">닫기</button>
    </div>
</dialog>

<template id="composerTemplate">
    <form class="composer" novalidate>
        <input type="text" class="title" autocomplete="off" placeholder="제목" aria-label="제목">
        <div class="row between">
            <label class="switch"><input type="checkbox" class="modeToggle" autocomplete="off"> 에디터 모드 (붙여넣은 서식 유지)</label>
            <span class="counter"></span>
        </div>
        <div class="toolbar" hidden></div>
        <textarea class="plain" rows="6" placeholder="내용" aria-label="내용"></textarea>
        <div class="editor rich" contenteditable="true" role="textbox" aria-multiline="true" aria-label="내용" hidden></div>
<?php if (!empty($boot['limits']['canAttach'])): ?>
        <div class="attach">
            <label class="fileButton">📎 파일 첨부<input type="file" class="fileInput" multiple></label>
            <span class="fileRule"></span>
        </div>
        <p class="traffic">⚠ 트래픽 제한이 낮습니다! 첨부파일은 <strong>꼭 필요할 때만</strong> 내려받아 주세요.</p>
        <ul class="pending"></ul>
<?php endif; ?>
        <progress class="progress" max="100" value="0" hidden></progress>
        <div class="row">
            <button type="submit" class="primary save">저장</button>
            <button type="button" class="cancel" hidden>취소</button>
        </div>
    </form>
</template>

<script type="application/json" id="boot"><?php echo json_encode($boot, JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP); ?></script>
<script src="<?php echo memo_asset('rich.js'); ?>"></script>
<script src="<?php echo memo_asset('app.js'); ?>"></script>
</body>
</html>
