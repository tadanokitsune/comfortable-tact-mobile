#!/usr/bin/env python3
"""
Comfortable TACT Mobile ビルドスクリプト

core/comfortable-tact.js と core/comfortable-tact.css を結合し、以下を自動生成します:
  1. dist/comfortable-tact.user.js                 (iOS Safari / Firefox 用 Userscript)
  2. android/app/src/main/assets/comfortable-tact.js (Android WebView 組み込み用)
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE_JS = ROOT / "core" / "comfortable-tact.js"
CORE_CSS = ROOT / "core" / "comfortable-tact.css"

DIST_USERSCRIPT = ROOT / "dist" / "comfortable-tact.user.js"
ANDROID_ASSET = ROOT / "android" / "app" / "src" / "main" / "assets" / "comfortable-tact.js"

USERSCRIPT_HEADER = """// ==UserScript==
// @name         Comfortable TACT Mobile
// @namespace    https://tact.ac.thers.ac.jp/
// @version      1.4.1
// @description  東海国立大学機構 TACT のモバイル表示向けに、科目一覧の締切色付けと課題・小テスト一覧を追加します。
// @match        https://tact.ac.thers.ac.jp/*
// @match        https://ae3.nagoya/*
// @updateURL    https://raw.githubusercontent.com/tadanokitsune/comfortable-tact-mobile/main/dist/comfortable-tact.user.js
// @downloadURL  https://raw.githubusercontent.com/tadanokitsune/comfortable-tact-mobile/main/dist/comfortable-tact.user.js
// @run-at       document-end
// @noframes
// @grant        none
// ==/UserScript==

"""


def build() -> None:
    js_src = CORE_JS.read_text(encoding="utf-8")
    css_src = CORE_CSS.read_text(encoding="utf-8")

    # JSON 文字列リテラルとして安全にエスケープし、プレースホルダへ埋め込む
    escaped_css_literal = json.dumps(css_src, ensure_ascii=False)
    placeholder = '"/*__CTM_INLINE_CSS__*/"'
    if placeholder not in js_src:
        raise RuntimeError(f"プレースホルダ {placeholder} が {CORE_JS} に見つかりません。")

    bundled_js = js_src.replace(placeholder, escaped_css_literal, 1)

    # 1. iOS Safari / ブラウザ用 Userscript 出力
    DIST_USERSCRIPT.parent.mkdir(parents=True, exist_ok=True)
    DIST_USERSCRIPT.write_text(USERSCRIPT_HEADER + bundled_js, encoding="utf-8")

    # 2. Android WebView 組み込み用アセット出力
    ANDROID_ASSET.parent.mkdir(parents=True, exist_ok=True)
    ANDROID_ASSET.write_text(bundled_js, encoding="utf-8")

    print(f"[OK] Userscript 生成: {DIST_USERSCRIPT}")
    print(f"[OK] Android アセット生成: {ANDROID_ASSET}")


if __name__ == "__main__":
    build()
