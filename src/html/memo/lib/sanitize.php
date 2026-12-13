<?php
/**
 * 에디터 모드 HTML 정화. 허용 목록에 있는 태그·속성·스타일만 남기고 문서를 새로 조립한다.
 * 화면(rich.js)의 규칙과 같게 유지한다.
 */
if (!defined('MEMO_APP')) {
    http_response_code(403);
    exit('Forbidden');
}

function memo_allowed_tags() {
    return array_flip(explode(' ', 'p div br span b strong i em u s strike del ins sub sup h1 h2 h3 h4 h5 h6 ul ol li '
        . 'blockquote pre code a img table thead tbody tfoot tr th td caption colgroup col hr font mark small big dl dt dd '
        . 'figure figcaption'));
}

function memo_dropped_tags() {
    return array_flip(explode(' ', 'script style iframe frame frameset object embed applet form input button textarea select '
        . 'option svg math noscript template meta link head title base audio video source canvas'));
}

function memo_block_tags() {
    return array_flip(explode(' ', 'p div h1 h2 h3 h4 h5 h6 li blockquote pre tr table ul ol hr dl dt dd figure figcaption caption'));
}

function memo_clean_style($style) {
    $allowed = array_flip(explode(' ', 'color background-color font-size font-weight font-style font-family text-decoration '
        . 'text-decoration-line text-align margin-left padding-left padding border border-top border-bottom border-left '
        . 'border-right border-collapse width height white-space vertical-align line-height list-style-type'));
    $out = [];
    foreach (explode(';', $style) as $decl) {
        $pos = strpos($decl, ':');
        if ($pos === false) {
            continue;
        }
        $prop = strtolower(trim(substr($decl, 0, $pos)));
        $value = trim(substr($decl, $pos + 1));
        if (!isset($allowed[$prop]) || $value === '' || strlen($value) > 200) {
            continue;
        }
        if (preg_match('/url\s*\(|expression|javascript:|[\\\\<>@{}]|\/\*/i', $value)) {
            continue;
        }
        if (($prop === 'margin-left' || $prop === 'padding-left' || $prop === 'padding') && strpos($value, '-') !== false) {
            continue;
        }
        $out[] = $prop . ': ' . $value;
    }
    return implode('; ', $out);
}

function memo_escape($value) {
    return htmlspecialchars($value, ENT_QUOTES, 'UTF-8');
}

function memo_clean_attributes($node, $tag) {
    $attrs = '';
    $style = memo_clean_style($node->getAttribute('style'));
    if ($style !== '') {
        $attrs .= ' style="' . memo_escape($style) . '"';
    }
    if ($tag === 'a') {
        $href = trim($node->getAttribute('href'));
        if (preg_match('/^(https?:\/\/|mailto:)/i', $href)) {
            $attrs .= ' href="' . memo_escape($href) . '" target="_blank" rel="noopener noreferrer"';
        }
    }
    if ($tag === 'img') {
        $attrs .= ' src="' . memo_escape(trim($node->getAttribute('src'))) . '" referrerpolicy="no-referrer" loading="lazy"';
        if ($node->getAttribute('alt') !== '') {
            $attrs .= ' alt="' . memo_escape($node->getAttribute('alt')) . '"';
        }
    }
    $numeric = [];
    if ($tag === 'td' || $tag === 'th') {
        $numeric = ['colspan', 'rowspan'];
    } elseif ($tag === 'img') {
        $numeric = ['width', 'height'];
    } elseif ($tag === 'col' || $tag === 'colgroup') {
        $numeric = ['span', 'width'];
    } elseif ($tag === 'ol') {
        $numeric = ['start'];
    }
    foreach ($numeric as $name) {
        $value = $node->getAttribute($name);
        if (preg_match('/^\d{1,4}%?$/', $value)) {
            $attrs .= ' ' . $name . '="' . $value . '"';
        }
    }
    if ($tag === 'font') {
        foreach (['color', 'size', 'face'] as $name) {
            $value = $node->getAttribute($name);
            if ($value !== '' && preg_match('/^[#\w ,\-+\'"가-힣]{1,100}$/u', $value)) {
                $attrs .= ' ' . $name . '="' . memo_escape($value) . '"';
            }
        }
    }
    return $attrs;
}

function memo_walk_html($node, $depth, &$html, &$text) {
    foreach ($node->childNodes as $child) {
        if ($child->nodeType === XML_TEXT_NODE || $child->nodeType === XML_CDATA_SECTION_NODE) {
            $html .= memo_escape($child->nodeValue);
            $text .= $child->nodeValue;
            continue;
        }
        if ($child->nodeType !== XML_ELEMENT_NODE) {
            continue;
        }
        $tag = strtolower($child->nodeName);
        $dropped = memo_dropped_tags();
        if (isset($dropped[$tag]) || $depth > 60) {
            continue;
        }
        $allowed = memo_allowed_tags();
        if ($tag === 'img' && !preg_match('/^https?:\/\//i', trim($child->getAttribute('src')))) {
            continue;
        }
        if (!isset($allowed[$tag])) {
            memo_walk_html($child, $depth + 1, $html, $text);
            continue;
        }
        $html .= '<' . $tag . memo_clean_attributes($child, $tag) . '>';
        if ($tag === 'br' || $tag === 'img' || $tag === 'hr' || $tag === 'col') {
            if ($tag === 'br') {
                $text .= "\n";
            }
            continue;
        }
        // <pre> 바로 뒤의 줄바꿈 하나는 HTML 규칙상 사라지므로 하나를 더 넣어 보존한다.
        if ($tag === 'pre' && $child->firstChild && substr((string) $child->textContent, 0, 1) === "\n") {
            $html .= "\n";
        }
        memo_walk_html($child, $depth + 1, $html, $text);
        $html .= '</' . $tag . '>';
        $blocks = memo_block_tags();
        if (isset($blocks[$tag]) && substr($text, -1) !== "\n") {
            $text .= "\n";
        } elseif (($tag === 'td' || $tag === 'th')) {
            $text .= "\t";
        }
    }
}

/** @return array [정화된 HTML, 검색·복사용 텍스트] */
function memo_sanitize_html($input) {
    if (!class_exists('DOMDocument')) {
        throw new MemoError(500, 'no_dom', '서버에서 에디터 모드를 처리할 수 없습니다. 일반 텍스트로 저장해 주세요.');
    }
    $doc = new DOMDocument();
    $previous = libxml_use_internal_errors(true);
    $doc->loadHTML('<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body>'
        . str_replace("\0", '', $input) . '</body></html>');
    libxml_clear_errors();
    libxml_use_internal_errors($previous);

    $html = '';
    $text = '';
    // 입력에 </body></html>이 섞여 있으면 뒤 내용이 루트 밖에 놓일 수 있어 문서 전체를 훑는다.
    memo_walk_html($doc, 0, $html, $text);
    return [$html, trim($text)];
}
