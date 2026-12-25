// ==UserScript==
// @name         Comfortable TACT Mobile
// @namespace    https://tact.ac.thers.ac.jp/
// @version      1.4.2
// @description  東海国立大学機構 TACT のモバイル表示向けに、科目一覧の締切色付けと課題・小テスト一覧を追加します。
// @match        https://tact.ac.thers.ac.jp/*
// @match        https://ae3.nagoya/*
// @updateURL    https://raw.githubusercontent.com/tadanokitsune/comfortable-tact-mobile/main/dist/comfortable-tact.user.js
// @downloadURL  https://raw.githubusercontent.com/tadanokitsune/comfortable-tact-mobile/main/dist/comfortable-tact.user.js
// @run-at       document-end
// @noframes
// @grant        none
// ==/UserScript==

/**
 * Comfortable TACT Mobile - 共通コアロジック
 *
 * 対象: 東海国立大学機構 TACT (https://tact.ac.thers.ac.jp)
 * 機能:
 *  1. Sakai Direct API から各科目の課題 (assignment) と小テスト (sam_pub) を取得・キャッシュ
 *  2. 締切の緊急度 (24h / 5日 / 14日 / それ以降) に応じて科目一覧の該当科目を色付け＆バッジ表示
 *  3. モバイル最適化されたボトムシート型の課題・小テスト一覧表示 (完了チェック・フィルタ・科目ジャンプ対応)
 */
(function () {
  "use strict";

  // iframe 内（TACT ホームのお知らせ・カレンダー枠等）では絶対に起動しない
  try {
    if (window.self !== window.top) {
      return;
    }
  } catch (_) {
    return;
  }

  // 二重実行ガード（Android WebView のリダイレクトや複数回インジェクション対策）
  if (window.__COMFORTABLE_TACT_MOBILE_LOADED__) {
    return;
  }
  window.__COMFORTABLE_TACT_MOBILE_LOADED__ = true;

  // =========================================================
  // 定数・設定
  // =========================================================
  const SCRIPT_VERSION = "1.4.2";
  const GITHUB_LATEST_RELEASE_API =
    "https://api.github.com/repos/tadanokitsune/comfortable-tact-mobile/releases/latest";
  const REMOTE_NOTICE_URL =
    "https://raw.githubusercontent.com/tadanokitsune/comfortable-tact-mobile/main/docs/remote-notice.json";
  const CAMPUSMATE_URL = "https://app4.srv.nagoya-u.ac.jp/eduapi/gknsso/campusmate";
  const GIFU_PORTAL_URL = "https://alss-portal.gifu-u.ac.jp/";
  const AE3_URL = "https://ae3.nagoya/student/main/login/nagoya";
  const IOS_USERSCRIPT_DOWNLOAD_URL =
    "https://github.com/tadanokitsune/comfortable-tact-mobile/releases/latest/download/comfortable-tact.user.js";
  const IOS_USERSCRIPT_RAW_URL =
    "https://raw.githubusercontent.com/tadanokitsune/comfortable-tact-mobile/main/dist/comfortable-tact.user.js";

  const STORAGE_KEYS = {
    CACHE: "ctm_cache_v3",
    DONE: "ctm_done_v1",
    SETTINGS: "ctm_settings_v1",
    LAST_SEEN_NEWS: "ctm_last_seen_news_v1",
    IOS_UPDATE_CACHE: "ctm_ios_update_cache_v1",
    MANUAL_TASKS: "ctm_manual_tasks_v1",
    WEB_PDF_META: "ctm_web_pdf_meta_v1",
    REMOTE_NOTICE_CACHE: "ctm_remote_notice_cache_v1",
    DISMISSED_NOTICES: "ctm_dismissed_notices_v1",
    TASK_NOTES: "ctm_task_notes_v1",
    PINNED_TASKS: "ctm_pinned_tasks_v1",
    PINNED_PDFS: "ctm_pinned_pdfs_v1",
  };

  // お知らせ一覧（新しい順・最大10件表示）
  const RELEASE_ANNOUNCEMENTS = [
    {
      version: "1.4.2",
      date: "2026/12/25",
      title: "Liquid Glass UI の大幅刷新＆軽量化・岐阜大学 ALSS 対応を行いました",
      items: [
        "Liquid Glass UI の質感・光沢・ドロップシャドウを刷新し、タブバー上のガラスレンズを直接指でスライド（端まで行くと裏のタブバーを自動スクロール）して切り替えられるようになりました。",
        "メニュー内の横スワイプを指の動きに合わせてリアルタイム追従させ、タブバーのガラスレンズも連動して拡大・移動するようにしました。",
        "設定タブに「🎓 学士帽アイコンのリンク先（名大 履修・成績 / 岐大 ALSS）」と「✏️ 鉛筆アイコン（AE3）の表示／非表示」を追加しました（Android / iOS 両対応）。",
        "メニュー上部のボタン（AI・お知らせ・更新・閉じる）をコンパクトなアイコンボタンに整理し、ログイン後に課題が読み込まれない・更新ボタンが反応しない不具合を修正しました。",
        "シート上下ドラッグ・横スワイプの GPU 専用化、2 重ブラーの削減、ダークモード走査のキャッシュ化などアプリ全体の動作を大幅に軽量化しました。",
      ],
    },
    {
      version: "1.4.1",
      date: "2026/12/23",
      title: "課題の一言メモ・ピン留め固定機能を追加＆AE3 画面共有を改善しました",
      items: [
        "各課題カードに「📝 メモ」機能を追加し、自分だけの一言メモをカード上に表示・編集できるようになりました（Android / iOS 両対応）。",
        "課題一覧および「📚資料」タブに「📌 ピン留め」機能を追加し、最優先の課題やよく使う PDF 資料を一覧の一番上に固定できるようになりました（Android / iOS 両対応）。",
        "【Android】AE3 での Gemini「📸 画面共有」時に上下の固定バーを綺麗に除外し、長い本文や問題も最終行まで見切れず高精細にキャプチャできるよう修正しました。",
      ],
    },
    {
      version: "1.4.0",
      date: "2026/12/23",
      title: "AE3 ショートカット・スライド式 PDF シート・Gemini パネル（Android）を追加しました",
      items: [
        "TACT 上部ヘッダーに、Academic Express 3（AE3）へすぐ移動できる斜め鉛筆アイコンを追加しました。",
        "AE3 ページ内で画面を見ながら資料を確認できるスライド式 PDF シートを搭載しました（Android はオフライン保存資料＋端末内 PDF、iOS は端末内 PDF に対応。シート内の「← TACT」ボタンからすぐ戻れます）。",
        "設定タブに「📄 TACT 内でも PDF をシートで開く」（Android / iOS 両対応・資料メニューから開いた場合は「↩」でメニューへ復帰）と「📏 シートの高さ上限」（縦長端末向けに最大 99% まで端末ごとに調整可能）を追加しました。",
        "【Android 限定】TACT メニューの「✨AI」や AE3 シートの「✨ AI」から、各自の Google アカウントでログインして使えるスライド式 Gemini パネルと、開いているページ全体を高精細画像で添付できる「📸 画面共有」機能を搭載しました。",
        "iOS 版で TACT ホームの枠内（iframe）に課題一覧ボタンが重複表示される不具合や、シート内 PDF の日本語文字化け・設定保存の不具合を修正しました。",
      ],
    },
    {
      version: "1.3.3",
      date: "2026/12/18",
      title: "高速・省データキャッシュ搭載＆低速回線・モバイル表示の改善を行いました",
      items: [
        "TACT の共通ファイル（CSS・JS・アイコンフォント等）と一度開いた PDF 資料を自動で一時キャッシュする「⚡ 高速・省データキャッシュ」を搭載しました（☆お気に入り保存とは別管理で、設定タブから使用量確認・削除・ON/OFF が可能です）。",
        "低速回線やモバイル通信時にページ本体の表示を優先するよう通信タイミングを最適化し、不要な再取得を抑えました。",
        "スマホ表示で科目名が長いときに「…」で省略し、右側の「講義サイト一覧」ボタンが隠れないように修正しました。ダークモード時の学士帽・ベルアイコンの色も統一しました。",
        "Android 版のアプリ内アップデートおよび WebView のセキュリティ保護設定を強化しました。",
      ],
    },
    {
      version: "1.3.2",
      date: "2026/12/17",
      title: "履修・成績確認ショートカット追加＆起動時の表示を高速化しました",
      items: [
        "TACT 上部ヘッダーのベルマーク左隣に、履修・成績確認サイト（Campusmate）へすぐ移動できる学士帽アイコンを追加しました。",
        "ダークモード中でも Campusmate 等の遷移先では元の見やすい表示を維持し、Android 版では右下の「← TACTに戻る」ボタンから 1 タップで直前の TACT ページへ戻れるようにしました（iOS 版は新しいタブで開きます）。",
        "ページ読み込み中の先行注入とキャッシュ即時描画により、アプリ起動時の「課題一覧」ボタンや学士帽アイコンの表示を大幅に高速化しました。",
      ],
    },
    {
      version: "1.3.1",
      date: "2026/12/16",
      title: "リモートお知らせ機能を追加しました",
      items: [
        "アプリのアップデートを待たずに重要なお知らせ（障害情報や更新のお願い等）をお届けできるリモートお知らせ機能を搭載しました。",
      ],
    },
    {
      version: "1.3.0",
      date: "2026/12/16",
      title: "手動課題の追加・端末 PDF 取り込み・iOS 資料タブに対応しました",
      items: [
        "TACT 以外で出された課題を自分の端末だけに手動追加できるようになりました（お気に入り講義からの選択・自由入力、課題名、縦スクロール日時ピッカー対応）。",
        "手動追加した課題も、締切リマインド通知・ホーム画面ウィジェット・科目一覧の締切色分けに自動で反映されます。",
        "「📚資料」タブに「＋ 端末から追加」を追加し、端末内の PDF を好きなフォルダへ取り込めるようになりました（iPhone / iPad の Safari 版でも「📚資料」タブと☆保存に対応）。",
        "アプリ内の選択メニューをすべてライト／ダーク／Liquid Glass に合わせたカスタムピッカーへ統一しました。",
        "【iPhone / iPad（Safari 版）をご利用の方へ】Safari の仕様上、7 日間以上 TACT を開いて操作しない状態が続くと、手動追加した課題・完了チェック・保存した PDF 資料が自動で消去される場合があります。週 1 回以上開いていれば保持されます。",
      ],
    },
    {
      version: "1.2.2",
      date: "2026/12/13",
      title: "iOS / iPadOS 版のアップデート通知＆手順案内を追加しました",
      items: [
        "iPhone / iPad（Userscripts 版）でも新バージョンの通知バナーと「アップデート方法を見る」案内を表示できるようにしました（設定タブからいつでも手順確認・最新リンク取得が可能です）。",
      ],
    },
    {
      version: "1.2.1",
      date: "2026/12/13",
      title: "メニューの左右スワイプ切替＆iPad ダークモード表示を改善しました",
      items: [
        "課題一覧メニュー内で左右にスワイプするだけで「すべて」「課題」「小テスト」「完了済み」「資料」「設定」の各タブを切り替えられるようになりました。",
        "iPad や幅広画面のダークモード時に、上部科目一覧の「あと◯日」バッジの色が消えてしまう不具合を修正しました。",
      ],
    },
    {
      version: "1.2.0",
      date: "2026/12/13",
      title: "Liquid Glass UI・TACT 本体ダークモード・添付安定化を搭載しました",
      items: [
        "すりガラス＆バネ動作のタブレンズを楽しめる「Liquid Glass UI」を新搭載しました（設定タブの「✨ Liquid Glass UI」から説明・お試し・ON/OFF のスライド切替ができます）。",
        "ダークモードを TACT ページ本体やホーム画面の枠内（iframe）まで全面対応し、画面遷移時の白フラッシュも抑えました（ガラス時は自動／ライト／ダークの 3 択スライド式）。",
        "課題一覧メニュー上部のバーを上下にドラッグして高さ調整・下スワイプで閉じられるようになり、メニュー操作中の誤リロードも防止しました。",
        "オフライン保存資料でフォルダ見出しタップによる開閉と、長押しドラッグでの自由な並べ替えに対応しました。",
        "課題提出のファイル添付時に外部ファイルアプリから戻るとリロードされて添付できなくなる不具合を修正しました。",
        "Android 版をリリースビルド化し、iOS 版（Userscript）にも自動更新用 URL を追加しました。",
      ],
    },
    {
      version: "1.1.0",
      date: "2026/12/10",
      title: "PDF ビューア大幅強化＆お知らせ機能を追加しました",
      items: [
        "PDF ビューアで手書き注釈（Apple Pencil・GoodNotes 等のインク注釈や蛍光ペン）が正しく表示されるようになりました。",
        "PDF ビューアの解像度を向上し、2 本指ピンチ拡大時に画面内のページを自動で高精細に再描画するようにしました。",
        "PDF ビューアおよびオフライン資料画面の上部ヘッダーを TACT に合わせた青色に統一し、☆マークの表示崩れを修正しました。",
        "PDF ビューア右上の「保存」を「⋯」メニューに変更し、「ダウンロード」と「共有（LINE・別アプリ送信等）」を選べるようにしました。",
        "モバイルデータ通信中に講義資料一覧の「☆」からオフライン保存しようとした際、続行するか確認するダイアログを追加しました。",
        "アップデート後に変更点を確認できる「お知らせ」機能を追加しました（課題一覧右上の「📢お知らせ」から過去 10 件までいつでも確認できます）。",
      ],
    },
    {
      version: "1.0.1",
      date: "2026/12/05",
      title: "Comfortable TACT Mobile を公開しました",
      items: [
        "科目一覧の締切色分け＆残り時間バッジ、課題・小テスト一覧（提出済み自動判定・ツール直行ジャンプ）を搭載しました。",
        "締切リマインド通知（カスタム時間設定・バックグラウンド定期同期・通知直前の提出確認）を搭載しました。",
        "ホーム画面ウィジェット（一覧版・コンパクト版）とオフライン PDF 保存（講義フォルダ分け・一括整理）を搭載しました。",
      ],
    },
  ];

  // サーバー負荷を抑えるためのキャッシュ有効時間 (Comfortable Sakai 準拠)
  const CACHE_TTL_MS = {
    ASSIGNMENT: 2 * 60 * 1000, // 課題: 2分
    QUIZ: 10 * 60 * 1000,      // 小テスト: 10分
    SITES: 15 * 60 * 1000,     // サイト一覧: 15分
  };

  // 締切までの残り時間による緊急度しきい値 (ミリ秒)
  const URGENCY_THRESHOLDS = {
    DANGER: 24 * 60 * 60 * 1000,       // 24時間以内
    WARNING: 5 * 24 * 60 * 60 * 1000,  // 5日以内
    SOON: 14 * 24 * 60 * 60 * 1000,    // 14日以内
  };

  const LEVEL_PRIORITY = {
    danger: 4,
    warning: 3,
    soon: 2,
    normal: 1,
    none: 0,
  };

  // ビルド時に CSS が埋め込まれるプレースホルダ（単体実行時は外部 CSS を利用）
  const INJECTED_CSS = "/* Comfortable TACT Mobile - スタイル定義 */\n:root {\n  --ctm-danger: #d32f2f;\n  --ctm-danger-bg: #ffebee;\n  --ctm-warning: #ef6c00;\n  --ctm-warning-bg: #fff3e0;\n  --ctm-soon: #2e7d32;\n  --ctm-soon-bg: #e8f5e9;\n  --ctm-normal: #1565c0;\n  --ctm-normal-bg: #e3f2fd;\n  --ctm-surface: #ffffff;\n  --ctm-surface-sub: #f6f8fa;\n  --ctm-text: #1f2937;\n  --ctm-text-muted: #6b7280;\n  --ctm-border: #e5e7eb;\n  --ctm-primary: #1a56db;\n  --ctm-shadow: 0 8px 28px rgba(0, 0, 0, 0.22);\n}\n\n/* =========================================================\n   科目一覧（モバイルドロワー・ナビバー）の色付けスタイル\n   ========================================================= */\n.ctm-course-highlighted {\n  position: relative !important;\n  transition: background-color 0.2s ease, border-color 0.2s ease !important;\n  border-left: 5px solid transparent !important;\n}\n\n.ctm-course-danger {\n  background-color: var(--ctm-danger-bg) !important;\n  border-left-color: var(--ctm-danger) !important;\n}\n\n.ctm-course-warning {\n  background-color: var(--ctm-warning-bg) !important;\n  border-left-color: var(--ctm-warning) !important;\n}\n\n.ctm-course-soon {\n  background-color: var(--ctm-soon-bg) !important;\n  border-left-color: var(--ctm-soon) !important;\n}\n\n.ctm-course-normal {\n  background-color: var(--ctm-normal-bg) !important;\n  border-left-color: var(--ctm-normal) !important;\n}\n\n/* 科目名の横に付ける締切バッジ */\n.ctm-course-badge {\n  display: inline-flex;\n  align-items: center;\n  gap: 3px;\n  margin-left: 6px;\n  padding: 1px 6px;\n  border-radius: 999px;\n  font-size: 11px;\n  font-weight: 700;\n  line-height: 1.4;\n  vertical-align: middle;\n  color: #ffffff !important;\n  white-space: nowrap;\n}\n\n.ctm-course-badge.ctm-level-danger { background-color: var(--ctm-danger); }\n.ctm-course-badge.ctm-level-warning { background-color: var(--ctm-warning); }\n.ctm-course-badge.ctm-level-soon { background-color: var(--ctm-soon); }\n.ctm-course-badge.ctm-level-normal { background-color: var(--ctm-normal); }\n\n/* =========================================================\n   フローティングボタン (FAB)\n   ========================================================= */\n#ctm-fab {\n  position: fixed;\n  right: 16px;\n  bottom: calc(18px + env(safe-area-inset-bottom, 0px));\n  z-index: 2147483000;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 12px 16px;\n  border: none;\n  border-radius: 999px;\n  background: var(--ctm-primary);\n  color: #ffffff;\n  font-family: -apple-system, BlinkMacSystemFont, \"Hiragino Sans\", \"Noto Sans JP\", sans-serif;\n  font-size: 14px;\n  font-weight: 700;\n  box-shadow: var(--ctm-shadow);\n  cursor: pointer;\n  touch-action: manipulation;\n  -webkit-tap-highlight-color: transparent;\n  transition: transform 0.15s ease, background-color 0.2s ease;\n}\n\n#ctm-fab:active {\n  transform: scale(0.95);\n}\n\n#ctm-fab.ctm-fab-danger { background: var(--ctm-danger); }\n#ctm-fab.ctm-fab-warning { background: var(--ctm-warning); }\n\n#ctm-fab-count {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 22px;\n  height: 22px;\n  padding: 0 6px;\n  border-radius: 999px;\n  background: rgba(255, 255, 255, 0.22);\n  font-size: 12px;\n  font-weight: 800;\n}\n\n/* =========================================================\n   ボトムシート（課題一覧モーダル）\n   ========================================================= */\n#ctm-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: 2147483001;\n  background: rgba(15, 23, 42, 0.5);\n  opacity: 0;\n  pointer-events: none;\n  transition: opacity 0.22s ease;\n}\n\n#ctm-backdrop.ctm-open {\n  opacity: 1;\n  pointer-events: auto;\n}\n\n#ctm-sheet {\n  position: fixed;\n  left: 0;\n  right: 0;\n  bottom: 0;\n  z-index: 2147483002;\n  height: 78vh;\n  max-height: 99vh;\n  display: flex;\n  flex-direction: column;\n  background: var(--ctm-surface);\n  color: var(--ctm-text);\n  border-radius: 18px 18px 0 0;\n  box-shadow: 0 -8px 32px rgba(0, 0, 0, 0.24);\n  font-family: -apple-system, BlinkMacSystemFont, \"Hiragino Sans\", \"Noto Sans JP\", sans-serif;\n  transform: translateY(105%);\n  transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), height 0.22s ease;\n  padding-bottom: env(safe-area-inset-bottom, 0px);\n}\n\n#ctm-sheet.ctm-open {\n  transform: translateY(0);\n}\n\n#ctm-sheet.ctm-sheet-dragging {\n  transition: none !important;\n  will-change: transform;\n}\n\n.ctm-sheet-handle-area {\n  width: 100%;\n  padding: 10px 0 6px;\n  display: flex;\n  justify-content: center;\n  align-items: center;\n  flex-shrink: 0;\n  touch-action: none;\n  cursor: grab;\n}\n\n.ctm-sheet-handle {\n  width: 46px;\n  height: 5px;\n  border-radius: 999px;\n  background: #cbd5e1;\n  flex-shrink: 0;\n}\n\n.ctm-sheet-header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  padding: 4px 16px 10px;\n  border-bottom: 1px solid var(--ctm-border);\n  flex-shrink: 0;\n  touch-action: none;\n}\n\n.ctm-sheet-title-wrap {\n  display: flex;\n  flex-direction: column;\n}\n\n.ctm-sheet-title {\n  font-size: 16px;\n  font-weight: 800;\n  margin: 0;\n  color: var(--ctm-text);\n}\n\n.ctm-sheet-updated {\n  font-size: 11px;\n  color: var(--ctm-text-muted);\n  margin-top: 2px;\n}\n\n.ctm-header-actions {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.ctm-icon-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  padding: 6px 10px;\n  border: 1px solid var(--ctm-border);\n  border-radius: 8px;\n  background: var(--ctm-surface-sub);\n  color: var(--ctm-text);\n  font-size: 12px;\n  font-weight: 600;\n  cursor: pointer;\n}\n\n.ctm-icon-btn:active {\n  background: #e5e7eb;\n}\n\n/* フィルタタブ */\n.ctm-tabs {\n  display: flex;\n  gap: 6px;\n  padding: 10px 16px;\n  overflow-x: auto;\n  border-bottom: 1px solid var(--ctm-border);\n  flex-shrink: 0;\n  -webkit-overflow-scrolling: touch;\n}\n\n.ctm-tab {\n  padding: 6px 12px;\n  border-radius: 999px;\n  border: 1px solid var(--ctm-border);\n  background: var(--ctm-surface);\n  color: var(--ctm-text-muted);\n  font-size: 12px;\n  font-weight: 700;\n  white-space: nowrap;\n  cursor: pointer;\n  outline: none;\n  -webkit-tap-highlight-color: transparent;\n  user-select: none;\n}\n\n.ctm-tab.ctm-active {\n  background: var(--ctm-primary);\n  border-color: var(--ctm-primary);\n  color: #ffffff;\n}\n\n/* タスクリスト本体 */\n.ctm-list {\n  flex: 1;\n  overflow-y: auto;\n  padding: 12px 16px 20px;\n  background: var(--ctm-surface-sub);\n  -webkit-overflow-scrolling: touch;\n  overscroll-behavior: contain;\n  contain: layout style;\n}\n\n@keyframes ctmSlideFromRight {\n  from { opacity: 0.55; transform: translateX(22px); }\n  to { opacity: 1; transform: translateX(0); }\n}\n\n@keyframes ctmSlideFromLeft {\n  from { opacity: 0.55; transform: translateX(-22px); }\n  to { opacity: 1; transform: translateX(0); }\n}\n\n.ctm-list.ctm-slide-from-right {\n  animation: ctmSlideFromRight 0.18s cubic-bezier(0.22, 1, 0.36, 1);\n}\n\n.ctm-list.ctm-slide-from-left {\n  animation: ctmSlideFromLeft 0.18s cubic-bezier(0.22, 1, 0.36, 1);\n}\n\n.ctm-card {\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  padding: 12px;\n  margin-bottom: 10px;\n  border-radius: 12px;\n  background: var(--ctm-surface);\n  border: 1px solid var(--ctm-border);\n  border-left: 5px solid var(--ctm-normal);\n  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);\n  contain: layout style;\n}\n\n.ctm-card.ctm-level-danger { border-left-color: var(--ctm-danger); }\n.ctm-card.ctm-level-warning { border-left-color: var(--ctm-warning); }\n.ctm-card.ctm-level-soon { border-left-color: var(--ctm-soon); }\n.ctm-card.ctm-level-normal { border-left-color: var(--ctm-normal); }\n.ctm-card.ctm-card-done {\n  opacity: 0.6;\n  border-left-color: #9ca3af;\n}\n\n.ctm-check {\n  width: 20px;\n  height: 20px;\n  margin-top: 2px;\n  accent-color: var(--ctm-primary);\n  flex-shrink: 0;\n  cursor: pointer;\n}\n\n.ctm-card-body {\n  flex: 1;\n  min-width: 0;\n}\n\n.ctm-card-meta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  margin-bottom: 4px;\n}\n\n.ctm-type-pill {\n  font-size: 10px;\n  font-weight: 800;\n  padding: 2px 6px;\n  border-radius: 4px;\n  background: #e0e7ff;\n  color: #3730a3;\n}\n\n.ctm-type-pill.ctm-type-quiz {\n  background: #fce7f3;\n  color: #9d174d;\n}\n\n.ctm-type-pill.ctm-type-submitted {\n  background: #dcfce7;\n  color: #166534;\n}\n\n.ctm-course-name {\n  font-size: 12px;\n  font-weight: 700;\n  color: var(--ctm-text-muted);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  max-width: 100%;\n}\n\n.ctm-task-title {\n  display: block;\n  font-size: 14px;\n  font-weight: 700;\n  color: var(--ctm-text);\n  text-decoration: none;\n  margin-bottom: 6px;\n  word-break: break-word;\n}\n\n.ctm-card-done .ctm-task-title {\n  text-decoration: line-through;\n}\n\n.ctm-due-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  font-size: 12px;\n}\n\n.ctm-due-date {\n  color: var(--ctm-text-muted);\n}\n\n.ctm-remain {\n  font-weight: 800;\n  padding: 2px 8px;\n  border-radius: 999px;\n  font-size: 11px;\n}\n\n.ctm-remain.ctm-level-danger { background: var(--ctm-danger-bg); color: var(--ctm-danger); }\n.ctm-remain.ctm-level-warning { background: var(--ctm-warning-bg); color: var(--ctm-warning); }\n.ctm-remain.ctm-level-soon { background: var(--ctm-soon-bg); color: var(--ctm-soon); }\n.ctm-remain.ctm-level-normal { background: var(--ctm-normal-bg); color: var(--ctm-normal); }\n\n.ctm-empty {\n  text-align: center;\n  padding: 36px 16px;\n  color: var(--ctm-text-muted);\n  font-size: 14px;\n}\n\n.ctm-status-bar {\n  padding: 8px 16px;\n  font-size: 12px;\n  background: #eff6ff;\n  color: #1e40af;\n  border-bottom: 1px solid #bfdbfe;\n  display: none;\n}\n\n.ctm-status-bar.ctm-visible {\n  display: block;\n}\n\n/* =========================================================\n   通知設定パネル\n   ========================================================= */\n.ctm-settings-card {\n  background: var(--ctm-surface);\n  border: 1px solid var(--ctm-border);\n  border-radius: 12px;\n  padding: 14px;\n  margin-bottom: 12px;\n  contain: layout style;\n}\n\n.ctm-settings-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n}\n\n.ctm-settings-title {\n  font-size: 14px;\n  font-weight: 800;\n  color: var(--ctm-text);\n  margin: 0 0 4px;\n}\n\n.ctm-settings-desc {\n  font-size: 12px;\n  color: var(--ctm-text-muted);\n  margin: 0;\n}\n\n.ctm-chip-grid {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n  margin-top: 10px;\n}\n\n.ctm-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  padding: 7px 12px;\n  border-radius: 999px;\n  border: 1px solid var(--ctm-border);\n  background: var(--ctm-surface-sub);\n  color: var(--ctm-text);\n  font-size: 12px;\n  font-weight: 700;\n  cursor: pointer;\n}\n\n.ctm-chip.ctm-chip-on {\n  background: #dbeafe;\n  border-color: var(--ctm-primary);\n  color: var(--ctm-primary);\n}\n\n.ctm-chip-remove {\n  font-size: 13px;\n  font-weight: 800;\n  margin-left: 2px;\n  opacity: 0.75;\n}\n\n.ctm-custom-form {\n  display: flex;\n  gap: 8px;\n  margin-top: 10px;\n}\n\n.ctm-input,\n.ctm-select {\n  padding: 8px 10px;\n  border: 1px solid var(--ctm-border);\n  border-radius: 8px;\n  font-size: 13px;\n  background: var(--ctm-surface);\n  color: var(--ctm-text);\n}\n\n.ctm-input {\n  width: 84px;\n}\n\n.ctm-primary-btn {\n  padding: 8px 14px;\n  border: none;\n  border-radius: 8px;\n  background: var(--ctm-primary);\n  color: #ffffff;\n  font-size: 13px;\n  font-weight: 700;\n  cursor: pointer;\n}\n\n.ctm-primary-btn:active {\n  opacity: 0.85;\n}\n\n.ctm-perm-banner {\n  background: #fff7ed;\n  border: 1px solid #fdba74;\n  border-left: 5px solid var(--ctm-warning);\n  border-radius: 12px;\n  padding: 12px 14px;\n  margin-bottom: 12px;\n}\n\n.ctm-perm-banner-title {\n  font-size: 13px;\n  font-weight: 800;\n  color: #9a3412;\n  margin: 0 0 4px;\n}\n\n.ctm-perm-banner-desc {\n  font-size: 12px;\n  color: #7c2d12;\n  margin: 0 0 10px;\n  line-height: 1.45;\n}\n\n.ctm-warn-btn {\n  padding: 8px 14px;\n  border: none;\n  border-radius: 8px;\n  background: var(--ctm-warning);\n  color: #ffffff;\n  font-size: 12px;\n  font-weight: 700;\n  cursor: pointer;\n}\n\n.ctm-warn-btn:active {\n  opacity: 0.85;\n}\n\n/* =========================================================\n   ダークモード (ボトムシート全体)\n   ========================================================= */\n#ctm-sheet.ctm-dark {\n  --ctm-surface: #111827;\n  --ctm-surface-sub: #1f2937;\n  --ctm-text: #f3f4f6;\n  --ctm-text-muted: #9ca3af;\n  --ctm-border: #374151;\n  --ctm-primary: #3b82f6;\n  --ctm-danger-bg: #450a0a;\n  --ctm-warning-bg: #451a03;\n  --ctm-soon-bg: #052e16;\n  --ctm-normal-bg: #172554;\n}\n\n#ctm-sheet.ctm-dark .ctm-sheet-handle {\n  background: #4b5563;\n}\n\n#ctm-sheet.ctm-dark .ctm-type-pill {\n  background: #1e3a8a;\n  color: #bfdbfe;\n}\n\n#ctm-sheet.ctm-dark .ctm-type-pill.ctm-type-quiz {\n  background: #831843;\n  color: #fbcfe8;\n}\n\n#ctm-sheet.ctm-dark .ctm-type-pill.ctm-type-submitted {\n  background: #14532d;\n  color: #bbf7d0;\n}\n\n#ctm-sheet.ctm-dark .ctm-chip.ctm-chip-on {\n  background: #1e3a8a;\n  border-color: #60a5fa;\n  color: #dbeafe;\n}\n\n#ctm-sheet.ctm-dark .ctm-status-bar {\n  background: #172554;\n  color: #bfdbfe;\n  border-bottom-color: #1e40af;\n}\n\n#ctm-sheet.ctm-dark .ctm-perm-banner {\n  background: #431407;\n  border-color: #9a3412;\n}\n\n#ctm-sheet.ctm-dark .ctm-perm-banner-title {\n  color: #fed7aa;\n}\n\n#ctm-sheet.ctm-dark .ctm-perm-banner-desc {\n  color: #fdba74;\n}\n\n.ctm-icon-option-row {\n  display: flex;\n  gap: 10px;\n  margin-top: 10px;\n}\n\n.ctm-icon-option {\n  flex: 1;\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 6px;\n  padding: 10px 8px;\n  border-radius: 12px;\n  border: 2px solid var(--ctm-border);\n  background: var(--ctm-surface-sub);\n  color: var(--ctm-text);\n  font-size: 12px;\n  font-weight: 700;\n  cursor: pointer;\n}\n\n.ctm-icon-option.ctm-selected {\n  border-color: var(--ctm-primary);\n  background: rgba(59, 130, 246, 0.12);\n}\n\n.ctm-icon-preview {\n  width: 38px;\n  height: 38px;\n  border-radius: 10px;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  font-size: 20px;\n  font-weight: 900;\n  border: 1px solid rgba(128, 128, 128, 0.25);\n}\n\n.ctm-icon-preview-light {\n  background: #ffffff;\n  color: #38bdf8;\n}\n\n.ctm-icon-preview-dark {\n  background: #0d0f12;\n  color: #38bdf8;\n}\n\n.ctm-update-banner {\n  background: #eff6ff;\n  border: 1px solid #93c5fd;\n  border-left: 5px solid var(--ctm-primary);\n  border-radius: 12px;\n  padding: 12px 14px;\n  margin-bottom: 12px;\n}\n\n.ctm-update-banner-title {\n  font-size: 13px;\n  font-weight: 800;\n  color: #1e3a8a;\n  margin: 0 0 4px;\n}\n\n.ctm-update-banner-desc {\n  font-size: 12px;\n  color: #1e40af;\n  margin: 0 0 10px;\n  line-height: 1.45;\n  white-space: pre-line;\n}\n\n#ctm-sheet.ctm-dark .ctm-update-banner {\n  background: #172554;\n  border-color: #1d4ed8;\n}\n\n#ctm-sheet.ctm-dark .ctm-update-banner-title {\n  color: #dbeafe;\n}\n\n#ctm-sheet.ctm-dark .ctm-update-banner-desc {\n  color: #bfdbfe;\n}\n\n/* =========================================================\n   資料フォルダ UI\n   ========================================================= */\n.ctm-folder-bar {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 6px;\n  margin-bottom: 12px;\n}\n\n.ctm-folder-heading {\n  width: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 9px 12px;\n  margin: 10px 0 8px;\n  border-radius: 10px;\n  border: 1px solid var(--ctm-border);\n  background: var(--ctm-surface);\n  color: var(--ctm-text);\n  font-size: 13px;\n  font-weight: 800;\n  text-align: left;\n  cursor: pointer;\n  outline: none;\n  -webkit-tap-highlight-color: transparent;\n}\n\n.ctm-folder-heading-left {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.ctm-folder-chevron {\n  font-size: 11px;\n  color: var(--ctm-text-muted);\n  flex-shrink: 0;\n  transition: transform 0.2s ease;\n}\n\n.ctm-folder-heading.ctm-collapsed .ctm-folder-chevron {\n  transform: rotate(-90deg);\n}\n\n#ctm-sheet.ctm-glass .ctm-folder-heading {\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.58), rgba(255, 255, 255, 0.34));\n  border-color: rgba(255, 255, 255, 0.72);\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-folder-heading {\n  background: linear-gradient(135deg, rgba(31, 41, 55, 0.62), rgba(17, 24, 39, 0.44));\n  border-color: rgba(255, 255, 255, 0.16);\n}\n\n.ctm-card-actions {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n}\n\n.ctm-move-box {\n  margin-top: 10px;\n  padding-top: 10px;\n  border-top: 1px dashed var(--ctm-border);\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.ctm-move-row {\n  display: flex;\n  gap: 6px;\n}\n\n.ctm-move-input {\n  flex: 1;\n  min-width: 0;\n  padding: 6px 10px;\n  border: 1px solid var(--ctm-border);\n  border-radius: 8px;\n  font-size: 12px;\n  background: var(--ctm-surface-sub);\n  color: var(--ctm-text);\n}\n\n/* =========================================================\n   講義資料一覧の左端 ☆ / ★ オフライン保存ボタン\n   ========================================================= */\n.ctm-star-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  margin-right: 6px;\n  padding: 0;\n  border: 1px solid #d1d5db;\n  border-radius: 999px;\n  background: #ffffff;\n  color: #9ca3af;\n  font-size: 15px;\n  line-height: 1;\n  vertical-align: middle;\n  cursor: pointer;\n  flex-shrink: 0;\n  -webkit-tap-highlight-color: transparent;\n}\n\n.ctm-star-btn:active {\n  transform: scale(0.92);\n}\n\n.ctm-star-btn.ctm-star-saved {\n  background: #fef9c3;\n  border-color: #eab308;\n  color: #ca8a04;\n}\n\n.ctm-star-btn.ctm-star-loading {\n  opacity: 0.65;\n  pointer-events: none;\n}\n\n/* =========================================================\n   資料タブ 一括選択ツールバー\n   ========================================================= */\n.ctm-bulk-bar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 8px 10px;\n  margin-bottom: 10px;\n  border-radius: 10px;\n  background: var(--ctm-surface);\n  border: 1px solid var(--ctm-border);\n}\n\n.ctm-bulk-group {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n}\n\n.ctm-bulk-count {\n  font-size: 12px;\n  font-weight: 800;\n  color: var(--ctm-primary);\n}\n\n.ctm-danger-btn {\n  padding: 6px 10px;\n  border: none;\n  border-radius: 8px;\n  background: var(--ctm-danger);\n  color: #ffffff;\n  font-size: 12px;\n  font-weight: 700;\n  cursor: pointer;\n}\n\n.ctm-danger-btn:disabled,\n.ctm-primary-btn:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n/* =========================================================\n   アップデートお知らせモーダル (サイドバー付き・過去10件対応)\n   ========================================================= */\n#ctm-news-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: 2147483010;\n  background: rgba(15, 23, 42, 0.58);\n  display: none;\n  align-items: center;\n  justify-content: center;\n  padding: 14px;\n}\n\n#ctm-news-backdrop.ctm-open {\n  display: flex;\n}\n\n#ctm-news-modal {\n  width: 100%;\n  max-width: 520px;\n  height: 76vh;\n  max-height: 600px;\n  display: flex;\n  flex-direction: column;\n  background: var(--ctm-surface);\n  color: var(--ctm-text);\n  border-radius: 16px;\n  overflow: hidden;\n  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.32);\n  font-family: -apple-system, BlinkMacSystemFont, \"Hiragino Sans\", \"Noto Sans JP\", sans-serif;\n}\n\n#ctm-news-modal.ctm-dark {\n  --ctm-surface: #111827;\n  --ctm-surface-sub: #1f2937;\n  --ctm-text: #f3f4f6;\n  --ctm-text-muted: #9ca3af;\n  --ctm-border: #374151;\n  --ctm-primary: #3b82f6;\n}\n\n.ctm-news-header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  padding: 12px 14px;\n  background: #002c76;\n  color: #ffffff;\n  flex-shrink: 0;\n}\n\n.ctm-news-header-title {\n  margin: 0;\n  font-size: 15px;\n  font-weight: 800;\n}\n\n.ctm-news-close {\n  border: none;\n  border-radius: 8px;\n  padding: 5px 10px;\n  background: rgba(255, 255, 255, 0.2);\n  color: #ffffff;\n  font-size: 12px;\n  font-weight: 700;\n  cursor: pointer;\n}\n\n.ctm-news-body {\n  flex: 1;\n  min-height: 0;\n  display: flex;\n}\n\n.ctm-news-sidebar {\n  width: 112px;\n  flex-shrink: 0;\n  background: var(--ctm-surface-sub);\n  border-right: 1px solid var(--ctm-border);\n  overflow-y: auto;\n  padding: 8px 6px;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.ctm-news-nav-item {\n  width: 100%;\n  text-align: left;\n  padding: 8px 8px;\n  border: 1px solid transparent;\n  border-radius: 8px;\n  background: transparent;\n  color: var(--ctm-text);\n  cursor: pointer;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.ctm-news-nav-item.ctm-active {\n  background: var(--ctm-surface);\n  border-color: var(--ctm-primary);\n  color: var(--ctm-primary);\n}\n\n.ctm-news-nav-ver {\n  font-size: 12px;\n  font-weight: 800;\n}\n\n.ctm-news-nav-date {\n  font-size: 10px;\n  color: var(--ctm-text-muted);\n}\n\n.ctm-news-content {\n  flex: 1;\n  min-width: 0;\n  overflow-y: auto;\n  padding: 14px 16px 20px;\n  -webkit-overflow-scrolling: touch;\n}\n\n.ctm-news-badge {\n  display: inline-block;\n  padding: 2px 8px;\n  border-radius: 999px;\n  background: #dbeafe;\n  color: #1e40af;\n  font-size: 11px;\n  font-weight: 800;\n  margin-bottom: 6px;\n}\n\n#ctm-news-modal.ctm-dark .ctm-news-badge {\n  background: #1e3a8a;\n  color: #dbeafe;\n}\n\n.ctm-news-item-title {\n  margin: 0 0 4px;\n  font-size: 15px;\n  font-weight: 800;\n  color: var(--ctm-text);\n}\n\n.ctm-news-item-date {\n  margin: 0 0 12px;\n  font-size: 11px;\n  color: var(--ctm-text-muted);\n}\n\n.ctm-news-list {\n  margin: 0;\n  padding-left: 18px;\n  font-size: 13px;\n  line-height: 1.65;\n  color: var(--ctm-text);\n}\n\n.ctm-news-list li {\n  margin-bottom: 8px;\n}\n\n/* =========================================================\n   Liquid Glass UI（実験テーマ: ライト / ダーク両対応）\n   ========================================================= */\n#ctm-fab.ctm-glass {\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.58), rgba(219, 234, 254, 0.34));\n  color: #002c76;\n  border: 1.5px solid rgba(255, 255, 255, 0.78);\n  -webkit-backdrop-filter: blur(18px) saturate(200%);\n  backdrop-filter: blur(18px) saturate(200%);\n  box-shadow:\n    0 10px 28px rgba(0, 44, 118, 0.22),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.92),\n    inset 0 -1.5px 3px rgba(0, 44, 118, 0.10);\n  transition: transform 0.36s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.25s ease;\n}\n\n#ctm-fab.ctm-glass:active {\n  transform: scale(1.07);\n}\n\n#ctm-fab.ctm-glass.ctm-fab-danger {\n  background: linear-gradient(135deg, rgba(254, 202, 202, 0.68), rgba(239, 68, 68, 0.42));\n  color: #7f1d1d;\n  border-color: rgba(255, 255, 255, 0.78);\n}\n\n#ctm-fab.ctm-glass.ctm-fab-warning {\n  background: linear-gradient(135deg, rgba(254, 215, 170, 0.68), rgba(249, 115, 22, 0.40));\n  color: #7c2d12;\n  border-color: rgba(255, 255, 255, 0.78);\n}\n\n#ctm-fab.ctm-glass #ctm-fab-count {\n  background: rgba(255, 255, 255, 0.55);\n  color: inherit;\n  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.85);\n}\n\n#ctm-fab.ctm-glass.ctm-dark {\n  background: linear-gradient(135deg, rgba(30, 41, 59, 0.66), rgba(59, 130, 246, 0.32));\n  color: #eff6ff;\n  border-color: rgba(255, 255, 255, 0.26);\n  box-shadow:\n    0 12px 30px rgba(0, 0, 0, 0.45),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.35),\n    inset 0 -1.5px 3px rgba(0, 0, 0, 0.35);\n}\n\n#ctm-fab.ctm-glass.ctm-dark #ctm-fab-count {\n  background: rgba(255, 255, 255, 0.18);\n}\n\n#ctm-fab.ctm-glass.ctm-dark.ctm-fab-danger {\n  background: linear-gradient(135deg, rgba(220, 38, 38, 0.78), rgba(153, 27, 27, 0.62));\n  color: #ffffff;\n  border-color: rgba(254, 202, 202, 0.45);\n}\n\n#ctm-fab.ctm-glass.ctm-dark.ctm-fab-warning {\n  background: linear-gradient(135deg, rgba(234, 88, 12, 0.80), rgba(194, 65, 12, 0.62));\n  color: #ffffff;\n  border-color: rgba(254, 215, 170, 0.45);\n}\n\n/* ボトムシート本体 (本家 iOS 26 Liquid Glass 準拠：影＋強い鏡面光沢＋軽量60fps) */\n#ctm-backdrop.ctm-glass-backdrop {\n  background: rgba(15, 23, 42, 0.24);\n}\n\n#ctm-sheet.ctm-glass {\n  background: linear-gradient(\n    180deg,\n    rgba(255, 255, 255, 0.62) 0%,\n    rgba(244, 248, 255, 0.50) 45%,\n    rgba(235, 243, 255, 0.54) 100%\n  );\n  -webkit-backdrop-filter: blur(16px) saturate(180%);\n  backdrop-filter: blur(16px) saturate(180%);\n  contain: layout style;\n  border-top: 1.5px solid rgba(255, 255, 255, 0.96);\n  box-shadow:\n    0 -14px 32px rgba(15, 23, 42, 0.20),\n    0 -4px 12px rgba(15, 23, 42, 0.10),\n    inset 0 2px 1px rgba(255, 255, 255, 0.98),\n    inset 0 8px 18px rgba(255, 255, 255, 0.28);\n  border-radius: 30px 30px 0 0;\n  transition: transform 0.34s cubic-bezier(0.22, 1.08, 0.36, 1);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark {\n  background: linear-gradient(\n    180deg,\n    rgba(24, 32, 48, 0.64) 0%,\n    rgba(15, 23, 42, 0.60) 50%,\n    rgba(10, 15, 28, 0.70) 100%\n  );\n  -webkit-backdrop-filter: blur(16px) saturate(175%);\n  backdrop-filter: blur(16px) saturate(175%);\n  border-top: 1.5px solid rgba(255, 255, 255, 0.36);\n  box-shadow:\n    0 -14px 36px rgba(0, 0, 0, 0.56),\n    0 -4px 14px rgba(0, 0, 0, 0.34),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.42),\n    inset 0 8px 18px rgba(255, 255, 255, 0.08);\n}\n\n#ctm-sheet.ctm-glass .ctm-sheet-header {\n  border-bottom-color: rgba(255, 255, 255, 0.36);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-sheet-header {\n  border-bottom-color: rgba(255, 255, 255, 0.12);\n}\n\n/* 本家風の浮遊ガラスカプセル型タブバー */\n#ctm-sheet.ctm-glass .ctm-tabs {\n  margin: 8px 12px 6px;\n  padding: 4px;\n  border-radius: 999px;\n  border: 1px solid rgba(255, 255, 255, 0.90) !important;\n  background: linear-gradient(180deg, rgba(255, 255, 255, 0.52), rgba(241, 245, 249, 0.34));\n  box-shadow:\n    0 8px 24px rgba(15, 23, 42, 0.12),\n    0 2px 6px rgba(15, 23, 42, 0.07),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.96),\n    inset 0 -1.5px 2px rgba(15, 23, 42, 0.06);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-tabs {\n  border-color: rgba(255, 255, 255, 0.24) !important;\n  background: linear-gradient(180deg, rgba(30, 41, 59, 0.56), rgba(15, 23, 42, 0.42));\n  box-shadow:\n    0 10px 26px rgba(0, 0, 0, 0.42),\n    0 2px 6px rgba(0, 0, 0, 0.26),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.32),\n    inset 0 -1px 2px rgba(0, 0, 0, 0.35);\n}\n\n#ctm-sheet.ctm-glass .ctm-list {\n  background: transparent;\n}\n\n/* スライド移動する液体ガラスのタブレンズ（移動中にクリア化＋強い白リム＋深い浮遊影＋拡大） */\n.ctm-tabs {\n  position: relative;\n}\n\n.ctm-tab-lens {\n  display: none;\n  position: absolute;\n  left: 0;\n  top: 4px;\n  height: calc(100% - 8px);\n  border-radius: 999px;\n  pointer-events: none;\n  z-index: 0;\n  transform: translateX(var(--ctm-lens-x, 0px)) scale(1, 1);\n  transform-origin: center center;\n  will-change: transform, width;\n  transition:\n    transform 0.42s cubic-bezier(0.34, 1.48, 0.64, 1),\n    width 0.38s cubic-bezier(0.34, 1.48, 0.64, 1),\n    background 0.18s ease,\n    box-shadow 0.18s ease,\n    border-color 0.18s ease;\n}\n\n#ctm-sheet.ctm-glass .ctm-tab-lens {\n  display: block;\n  background: linear-gradient(180deg, rgba(255, 255, 255, 0.78), rgba(226, 232, 240, 0.48));\n  border: 1px solid rgba(255, 255, 255, 0.96);\n  box-shadow:\n    0 4px 12px rgba(15, 23, 42, 0.12),\n    0 1px 3px rgba(15, 23, 42, 0.08),\n    inset 0 2px 1px rgba(255, 255, 255, 1),\n    inset 0 -1.5px 2px rgba(15, 23, 42, 0.08);\n}\n\n#ctm-sheet.ctm-glass .ctm-tab-lens.ctm-lens-moving {\n  transform: translateX(var(--ctm-lens-x, 0px)) scale(1.10, 1.24);\n  background: linear-gradient(160deg, rgba(255, 255, 255, 0.44), rgba(255, 255, 255, 0.12) 55%, rgba(255, 255, 255, 0.32));\n  border: 1.5px solid rgba(255, 255, 255, 1);\n  box-shadow:\n    0 12px 28px rgba(15, 23, 42, 0.24),\n    0 3px 8px rgba(15, 23, 42, 0.14),\n    inset 0 2.5px 2px rgba(255, 255, 255, 1),\n    inset 0 -2px 3px rgba(15, 23, 42, 0.14);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-tab-lens {\n  background: linear-gradient(180deg, rgba(255, 255, 255, 0.22), rgba(148, 163, 184, 0.10));\n  border: 1px solid rgba(255, 255, 255, 0.38);\n  box-shadow:\n    0 5px 14px rgba(0, 0, 0, 0.40),\n    0 1px 3px rgba(0, 0, 0, 0.28),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.50),\n    inset 0 -1.5px 2px rgba(0, 0, 0, 0.32);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-tab-lens.ctm-lens-moving {\n  transform: translateX(var(--ctm-lens-x, 0px)) scale(1.10, 1.24);\n  background: linear-gradient(160deg, rgba(255, 255, 255, 0.22), rgba(255, 255, 255, 0.04) 55%, rgba(255, 255, 255, 0.16));\n  border: 1.5px solid rgba(255, 255, 255, 0.68);\n  box-shadow:\n    0 12px 30px rgba(0, 0, 0, 0.58),\n    0 3px 10px rgba(0, 0, 0, 0.38),\n    inset 0 2.5px 2px rgba(255, 255, 255, 0.72),\n    inset 0 -2px 3px rgba(0, 0, 0, 0.35);\n}\n\n#ctm-sheet.ctm-glass .ctm-tab {\n  position: relative;\n  z-index: 1;\n  background: transparent !important;\n  border-color: transparent !important;\n  box-shadow: none !important;\n  outline: none !important;\n  -webkit-tap-highlight-color: transparent !important;\n  transition: color 0.2s ease, transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1);\n}\n\n#ctm-sheet.ctm-glass .ctm-tab:active,\n#ctm-sheet.ctm-glass .ctm-tab:focus {\n  background: transparent !important;\n  outline: none !important;\n  box-shadow: none !important;\n}\n\n#ctm-sheet.ctm-glass .ctm-tab:active {\n  transform: scale(1.08);\n}\n\n#ctm-sheet.ctm-glass .ctm-tab.ctm-active {\n  background: transparent !important;\n  border-color: transparent !important;\n  color: #002c76;\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-tab.ctm-active {\n  color: #ffffff;\n}\n\n/* ガラスカード・ボタン（大量要素は blur なしで超軽量 60fps＋強い鏡面光沢＆2層ドロップシャドウ） */\n#ctm-sheet.ctm-glass .ctm-card,\n#ctm-sheet.ctm-glass .ctm-settings-card,\n#ctm-sheet.ctm-glass .ctm-bulk-bar {\n  background: linear-gradient(\n    150deg,\n    rgba(255, 255, 255, 0.64) 0%,\n    rgba(255, 255, 255, 0.30) 52%,\n    rgba(241, 245, 249, 0.42) 100%\n  );\n  border: 1px solid rgba(255, 255, 255, 0.92);\n  border-radius: 18px;\n  box-shadow:\n    0 8px 22px rgba(15, 23, 42, 0.11),\n    0 2px 5px rgba(15, 23, 42, 0.06),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.98),\n    inset 0 -1.5px 2px rgba(15, 23, 42, 0.06);\n}\n\n#ctm-sheet.ctm-glass .ctm-card {\n  border-left-width: 5px;\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-card,\n#ctm-sheet.ctm-glass.ctm-dark .ctm-settings-card,\n#ctm-sheet.ctm-glass.ctm-dark .ctm-bulk-bar {\n  background: linear-gradient(\n    150deg,\n    rgba(255, 255, 255, 0.13) 0%,\n    rgba(30, 41, 59, 0.36) 52%,\n    rgba(15, 23, 42, 0.48) 100%\n  );\n  border-color: rgba(255, 255, 255, 0.24);\n  box-shadow:\n    0 10px 26px rgba(0, 0, 0, 0.38),\n    0 2px 6px rgba(0, 0, 0, 0.24),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.30),\n    inset 0 -1.5px 2px rgba(0, 0, 0, 0.28);\n}\n\n#ctm-sheet.ctm-glass .ctm-icon-btn,\n#ctm-sheet.ctm-glass .ctm-chip {\n  background: linear-gradient(160deg, rgba(255, 255, 255, 0.72), rgba(241, 245, 249, 0.34));\n  border-color: rgba(255, 255, 255, 0.94);\n  box-shadow:\n    0 4px 12px rgba(15, 23, 42, 0.11),\n    0 1px 3px rgba(15, 23, 42, 0.07),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.98),\n    inset 0 -1px 1.5px rgba(15, 23, 42, 0.06);\n  transition: transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1), background-color 0.18s ease, box-shadow 0.18s ease;\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-icon-btn,\n#ctm-sheet.ctm-glass.ctm-dark .ctm-chip {\n  background: linear-gradient(160deg, rgba(255, 255, 255, 0.18), rgba(30, 41, 59, 0.36));\n  border-color: rgba(255, 255, 255, 0.28);\n  box-shadow:\n    0 5px 14px rgba(0, 0, 0, 0.36),\n    0 1px 3px rgba(0, 0, 0, 0.24),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.34),\n    inset 0 -1px 1.5px rgba(0, 0, 0, 0.28);\n}\n\n#ctm-sheet.ctm-glass .ctm-icon-btn:active,\n#ctm-sheet.ctm-glass .ctm-chip:active,\n#ctm-sheet.ctm-glass .ctm-primary-btn:active,\n#ctm-sheet.ctm-glass .ctm-add-task-btn:active {\n  transform: scale(1.08);\n}\n\n#ctm-sheet.ctm-glass .ctm-add-task-btn {\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.68), rgba(219, 234, 254, 0.42)) !important;\n  border: 1.2px solid rgba(255, 255, 255, 0.92) !important;\n  box-shadow:\n    0 6px 18px rgba(0, 44, 118, 0.10),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.98);\n  transition: transform 0.30s cubic-bezier(0.34, 1.56, 0.64, 1);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-add-task-btn {\n  background: linear-gradient(135deg, rgba(59, 130, 246, 0.30), rgba(30, 58, 138, 0.22)) !important;\n  border-color: rgba(255, 255, 255, 0.24) !important;\n  color: #e0f2fe !important;\n  box-shadow:\n    0 6px 18px rgba(0, 0, 0, 0.28),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.26);\n}\n\n#ctm-sheet.ctm-glass .ctm-task-note-box {\n  background: linear-gradient(135deg, rgba(239, 246, 255, 0.72), rgba(219, 234, 254, 0.45));\n  border-color: rgba(255, 255, 255, 0.86);\n  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.90);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-task-note-box {\n  background: linear-gradient(135deg, rgba(30, 58, 138, 0.38), rgba(15, 23, 42, 0.28));\n  border-color: rgba(147, 197, 253, 0.28);\n}\n\n#ctm-sheet.ctm-glass .ctm-remote-banner {\n  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.45);\n}\n\n#ctm-news-modal.ctm-glass {\n  background: linear-gradient(180deg, rgba(255, 255, 255, 0.58), rgba(236, 246, 255, 0.46));\n  -webkit-backdrop-filter: blur(32px) saturate(215%);\n  backdrop-filter: blur(32px) saturate(215%);\n  border: 1.5px solid rgba(255, 255, 255, 0.90);\n  box-shadow: 0 20px 54px rgba(15, 23, 42, 0.22), inset 0 1.5px 1px rgba(255, 255, 255, 0.95);\n}\n\n#ctm-news-modal.ctm-glass.ctm-dark {\n  background: linear-gradient(180deg, rgba(17, 24, 39, 0.62), rgba(10, 16, 30, 0.70));\n  border: 1.5px solid rgba(255, 255, 255, 0.26);\n  box-shadow: 0 22px 56px rgba(0, 0, 0, 0.55), inset 0 1.5px 1px rgba(255, 255, 255, 0.26);\n}\n\n#ctm-news-modal.ctm-glass .ctm-news-sidebar {\n  background: rgba(255, 255, 255, 0.32);\n}\n\n#ctm-news-modal.ctm-glass.ctm-dark .ctm-news-sidebar {\n  background: rgba(15, 23, 42, 0.42);\n}\n\n/* =========================================================\n   ガラス用スライド式アプリアイコン切替 & 資料長押しドラッグ\n   ========================================================= */\n.ctm-icon-slider {\n  position: relative;\n  display: flex;\n  margin-top: 10px;\n  padding: 4px;\n  border-radius: 999px;\n  background: rgba(15, 23, 42, 0.08);\n  border: 1px solid rgba(255, 255, 255, 0.72);\n  box-shadow: inset 0 1px 4px rgba(15, 23, 42, 0.12);\n  touch-action: pan-y;\n}\n\n#ctm-sheet.ctm-dark .ctm-icon-slider {\n  background: rgba(0, 0, 0, 0.34);\n  border-color: rgba(255, 255, 255, 0.16);\n}\n\n.ctm-icon-slider-thumb {\n  position: absolute;\n  top: 4px;\n  left: 4px;\n  width: calc(50% - 4px);\n  height: calc(100% - 8px);\n  border-radius: 999px;\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.82), rgba(219, 234, 254, 0.48));\n  border: 1.2px solid rgba(255, 255, 255, 0.96);\n  box-shadow:\n    0 5px 16px rgba(0, 44, 118, 0.16),\n    inset 0 2px 1.5px rgba(255, 255, 255, 0.98),\n    inset 0 -1.5px 2px rgba(147, 197, 253, 0.35);\n  pointer-events: none;\n  transform-origin: center center;\n  transition:\n    transform 0.42s cubic-bezier(0.34, 1.48, 0.64, 1),\n    background 0.2s ease,\n    box-shadow 0.2s ease;\n}\n\n.ctm-icon-slider-thumb.ctm-thumb-sliding,\n.ctm-glass-toggle-thumb.ctm-thumb-sliding,\n.ctm-theme-slider-thumb.ctm-thumb-sliding {\n  background: linear-gradient(160deg, rgba(255, 255, 255, 0.44), rgba(255, 255, 255, 0.10) 55%, rgba(255, 255, 255, 0.30)) !important;\n  border-color: rgba(255, 255, 255, 1) !important;\n  box-shadow:\n    0 12px 28px rgba(15, 23, 42, 0.26),\n    0 3px 8px rgba(15, 23, 42, 0.14),\n    inset 0 2.5px 2px rgba(255, 255, 255, 1),\n    inset 0 -2px 3px rgba(15, 23, 42, 0.16) !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-icon-slider-thumb {\n  background: linear-gradient(135deg, rgba(147, 197, 253, 0.32), rgba(59, 130, 246, 0.14));\n  border-color: rgba(255, 255, 255, 0.36);\n  box-shadow:\n    0 5px 16px rgba(0, 0, 0, 0.32),\n    inset 0 1.5px 1.5px rgba(255, 255, 255, 0.42);\n}\n\n#ctm-sheet.ctm-dark .ctm-icon-slider-thumb.ctm-thumb-sliding,\n#ctm-sheet.ctm-dark .ctm-theme-slider-thumb.ctm-thumb-sliding,\n#ctm-glass-modal.ctm-dark .ctm-glass-toggle-thumb.ctm-thumb-sliding {\n  background: linear-gradient(135deg, rgba(147, 197, 253, 0.20), rgba(59, 130, 246, 0.08)) !important;\n  border-color: rgba(255, 255, 255, 0.58) !important;\n  box-shadow:\n    0 10px 28px rgba(0, 0, 0, 0.48),\n    inset 0 2px 2px rgba(255, 255, 255, 0.62) !important;\n}\n\n.ctm-icon-slider.ctm-slider-dark .ctm-icon-slider-thumb {\n  transform: translateX(100%);\n}\n\n.ctm-icon-slider-btn {\n  position: relative;\n  z-index: 1;\n  flex: 1;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  gap: 8px;\n  padding: 9px 10px;\n  border: none !important;\n  border-radius: 999px;\n  background: transparent !important;\n  background-image: none !important;\n  box-shadow: none !important;\n  color: var(--ctm-text-muted);\n  font-size: 12px;\n  font-weight: 800;\n  cursor: pointer;\n  outline: none !important;\n  -webkit-tap-highlight-color: transparent !important;\n  user-select: none;\n  -webkit-user-select: none;\n  transition: color 0.2s ease;\n}\n\n.ctm-icon-slider-btn:hover,\n.ctm-icon-slider-btn:active,\n.ctm-icon-slider-btn:focus {\n  background: transparent !important;\n  background-image: none !important;\n  box-shadow: none !important;\n  outline: none !important;\n}\n\n.ctm-icon-slider-btn.ctm-selected {\n  color: #002c76;\n}\n\n#ctm-sheet.ctm-dark .ctm-icon-slider-btn.ctm-selected {\n  color: #ffffff;\n}\n\n.ctm-icon-dot {\n  width: 20px;\n  height: 20px;\n  border-radius: 6px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  font-size: 12px;\n  font-weight: 900;\n  border: 1px solid rgba(128, 128, 128, 0.3);\n}\n\n/* オフライン保存資料 長押しドラッグ中のスタイル */\n.ctm-pdf-card-draggable,\n.ctm-pdf-card-draggable * {\n  user-select: none !important;\n  -webkit-user-select: none !important;\n  -webkit-touch-callout: none !important;\n}\n\n.ctm-pdf-card-draggable {\n  touch-action: pan-y;\n  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s ease, opacity 0.2s ease;\n}\n\n.ctm-pdf-card-dragging {\n  position: relative;\n  z-index: 50;\n  box-shadow: 0 16px 36px rgba(0, 44, 118, 0.30) !important;\n  opacity: 0.96;\n  touch-action: none;\n  transition: box-shadow 0.18s ease, opacity 0.18s ease !important;\n  will-change: transform;\n}\n\n.ctm-drag-hint {\n  font-size: 11px;\n  color: var(--ctm-text-muted);\n  margin: 0 0 8px 2px;\n}\n\n/* =========================================================\n   Liquid Glass 専用設定ポップアップ\n   ========================================================= */\n#ctm-glass-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: 2147483015;\n  background: rgba(15, 23, 42, 0.52);\n  -webkit-backdrop-filter: blur(4px);\n  backdrop-filter: blur(4px);\n  display: none;\n  align-items: center;\n  justify-content: center;\n  padding: 18px;\n}\n\n#ctm-glass-backdrop.ctm-open {\n  display: flex;\n}\n\n#ctm-glass-modal {\n  width: 100%;\n  max-width: 380px;\n  border-radius: 22px;\n  overflow: hidden;\n  background: var(--ctm-surface);\n  color: var(--ctm-text);\n  box-shadow: 0 16px 42px rgba(0, 0, 0, 0.30);\n  font-family: -apple-system, BlinkMacSystemFont, \"Hiragino Sans\", \"Noto Sans JP\", sans-serif;\n  border: 1px solid var(--ctm-border);\n}\n\n#ctm-glass-modal.ctm-dark {\n  --ctm-surface: #111827;\n  --ctm-surface-sub: #1f2937;\n  --ctm-text: #f3f4f6;\n  --ctm-text-muted: #9ca3af;\n  --ctm-border: #374151;\n}\n\n#ctm-glass-modal.ctm-glass {\n  background: linear-gradient(160deg, rgba(248, 251, 255, 0.80), rgba(232, 242, 255, 0.70));\n  -webkit-backdrop-filter: blur(28px) saturate(195%);\n  backdrop-filter: blur(28px) saturate(195%);\n  border: 1.5px solid rgba(255, 255, 255, 0.85);\n  box-shadow:\n    0 18px 48px rgba(0, 44, 118, 0.28),\n    inset 0 1.5px 0 rgba(255, 255, 255, 0.92);\n}\n\n#ctm-glass-modal.ctm-glass.ctm-dark {\n  background: linear-gradient(160deg, rgba(17, 24, 39, 0.80), rgba(15, 23, 42, 0.84));\n  border: 1.5px solid rgba(255, 255, 255, 0.22);\n  box-shadow:\n    0 20px 52px rgba(0, 0, 0, 0.58),\n    inset 0 1.5px 0 rgba(255, 255, 255, 0.20);\n}\n\n.ctm-glass-modal-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  padding: 14px 16px 10px;\n  border-bottom: 1px solid var(--ctm-border);\n}\n\n.ctm-glass-modal-title {\n  margin: 0;\n  font-size: 15px;\n  font-weight: 800;\n}\n\n.ctm-glass-modal-body {\n  padding: 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n}\n\n.ctm-glass-desc {\n  margin: 0;\n  font-size: 13px;\n  line-height: 1.6;\n  color: var(--ctm-text-muted);\n}\n\n.ctm-glass-try-wrap {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 8px;\n  padding: 14px;\n  border-radius: 16px;\n  background: linear-gradient(135deg, rgba(59, 130, 246, 0.14), rgba(14, 165, 233, 0.10));\n  border: 1px solid rgba(147, 197, 253, 0.35);\n}\n\n.ctm-glass-try-btn {\n  padding: 11px 24px;\n  border-radius: 999px;\n  border: 1.5px solid rgba(255, 255, 255, 0.85) !important;\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.72), rgba(219, 234, 254, 0.42)) !important;\n  color: #002c76 !important;\n  font-size: 13px;\n  font-weight: 800;\n  cursor: pointer;\n  outline: none !important;\n  -webkit-tap-highlight-color: transparent !important;\n  -webkit-backdrop-filter: blur(16px) saturate(200%);\n  backdrop-filter: blur(16px) saturate(200%);\n  box-shadow:\n    0 8px 22px rgba(0, 44, 118, 0.18),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.95);\n  transition: transform 0.36s cubic-bezier(0.34, 1.6, 0.64, 1), box-shadow 0.25s ease;\n}\n\n.ctm-glass-try-btn:active {\n  transform: scale(1.1);\n}\n\n.ctm-glass-try-msg {\n  font-size: 11px;\n  font-weight: 700;\n  color: var(--ctm-text-muted);\n  min-height: 16px;\n}\n\n/* ON (緑) / OFF (赤) ガラススライド式トグル */\n.ctm-glass-toggle-slider {\n  position: relative;\n  display: flex;\n  padding: 4px;\n  border-radius: 999px;\n  background: rgba(15, 23, 42, 0.10);\n  border: 1px solid rgba(255, 255, 255, 0.72);\n  box-shadow: inset 0 1px 4px rgba(15, 23, 42, 0.14);\n  touch-action: pan-y;\n}\n\n#ctm-glass-modal.ctm-dark .ctm-glass-toggle-slider {\n  background: rgba(0, 0, 0, 0.36);\n  border-color: rgba(255, 255, 255, 0.18);\n}\n\n.ctm-glass-toggle-thumb {\n  position: absolute;\n  top: 4px;\n  left: 4px;\n  width: calc(50% - 4px);\n  height: calc(100% - 8px);\n  border-radius: 999px;\n  pointer-events: none;\n  border: 1px solid rgba(255, 255, 255, 0.85);\n  -webkit-backdrop-filter: blur(14px) saturate(180%);\n  backdrop-filter: blur(14px) saturate(180%);\n  transition:\n    transform 0.42s cubic-bezier(0.34, 1.45, 0.64, 1),\n    background 0.28s ease,\n    box-shadow 0.28s ease;\n}\n\n/* ON: 緑ガラス */\n.ctm-glass-toggle-slider.ctm-state-on .ctm-glass-toggle-thumb {\n  transform: translateX(0%);\n  background: linear-gradient(135deg, rgba(34, 197, 94, 0.82), rgba(22, 163, 74, 0.68));\n  box-shadow:\n    0 4px 14px rgba(22, 163, 74, 0.35),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.65);\n}\n\n/* OFF: 赤ガラス */\n.ctm-glass-toggle-slider.ctm-state-off .ctm-glass-toggle-thumb {\n  transform: translateX(100%);\n  background: linear-gradient(135deg, rgba(239, 68, 68, 0.82), rgba(220, 38, 38, 0.68));\n  box-shadow:\n    0 4px 14px rgba(220, 38, 38, 0.35),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.65);\n}\n\n.ctm-glass-toggle-btn {\n  position: relative;\n  z-index: 1;\n  flex: 1;\n  padding: 10px 0;\n  border: none !important;\n  border-radius: 999px;\n  background: transparent !important;\n  background-image: none !important;\n  box-shadow: none !important;\n  outline: none !important;\n  -webkit-tap-highlight-color: transparent !important;\n  font-size: 13px;\n  font-weight: 800;\n  color: var(--ctm-text-muted);\n  cursor: pointer;\n  transition: color 0.2s ease;\n}\n\n.ctm-glass-toggle-btn.ctm-selected {\n  color: #ffffff !important;\n}\n\n/* 3択ガラススライダー（テーマ: 自動 / ライト / ダーク） */\n.ctm-theme-slider {\n  position: relative;\n  display: flex;\n  margin-top: 10px;\n  padding: 4px;\n  border-radius: 999px;\n  background: rgba(15, 23, 42, 0.08);\n  border: 1px solid rgba(255, 255, 255, 0.72);\n  box-shadow: inset 0 1px 4px rgba(15, 23, 42, 0.12);\n  touch-action: pan-y;\n}\n\n#ctm-sheet.ctm-dark .ctm-theme-slider {\n  background: rgba(0, 0, 0, 0.34);\n  border-color: rgba(255, 255, 255, 0.16);\n}\n\n.ctm-theme-slider-thumb {\n  position: absolute;\n  top: 4px;\n  left: 4px;\n  width: calc((100% - 8px) / 3);\n  height: calc(100% - 8px);\n  border-radius: 999px;\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.90), rgba(219, 234, 254, 0.62));\n  border: 1px solid rgba(255, 255, 255, 0.95);\n  box-shadow:\n    0 4px 14px rgba(0, 44, 118, 0.18),\n    inset 0 1.5px 1px rgba(255, 255, 255, 0.95);\n  pointer-events: none;\n  transition: transform 0.42s cubic-bezier(0.34, 1.45, 0.64, 1);\n}\n\n#ctm-sheet.ctm-dark .ctm-theme-slider-thumb {\n  background: linear-gradient(135deg, rgba(96, 165, 250, 0.45), rgba(59, 130, 246, 0.25));\n  border-color: rgba(255, 255, 255, 0.30);\n}\n\n.ctm-theme-slider.ctm-pos-0 .ctm-theme-slider-thumb { transform: translateX(0%); }\n.ctm-theme-slider.ctm-pos-1 .ctm-theme-slider-thumb { transform: translateX(100%); }\n.ctm-theme-slider.ctm-pos-2 .ctm-theme-slider-thumb { transform: translateX(200%); }\n\n/* =========================================================\n   TACT 本体のダークモード化（filter を使わず position:fixed を壊さない設計）\n   ========================================================= */\nhtml.ctm-page-dark,\nhtml.ctm-page-dark body {\n  background-color: #12151c !important;\n  color: #e5e7eb !important;\n  color-scheme: dark;\n}\n\nhtml.ctm-page-dark .Mrphs-portalWrapper,\nhtml.ctm-page-dark #pageBody,\nhtml.ctm-page-dark #content,\nhtml.ctm-page-dark .Mrphs-mainContent,\nhtml.ctm-page-dark .Mrphs-pagebody,\nhtml.ctm-page-dark .Mrphs-container,\nhtml.ctm-page-dark .Mrphs-toolBody,\nhtml.ctm-page-dark .portletBody,\nhtml.ctm-page-dark #toolMenuWrap,\nhtml.ctm-page-dark #toolMenu,\nhtml.ctm-page-dark .Mrphs-toolsNav__menuitem {\n  background-color: #12151c !important;\n  color: #e5e7eb !important;\n}\n\n/* モバイルの講義サイト一覧ドロワー・上部ナビ・タブ・カード・テーブル */\nhtml.ctm-page-dark .Mrphs-mainHeader,\nhtml.ctm-page-dark .Mrphs-sitesNav,\nhtml.ctm-page-dark .Mrphs-sitesNav__menu,\nhtml.ctm-page-dark #linkNav,\nhtml.ctm-page-dark .Mrphs-skipNav__menu,\nhtml.ctm-page-dark .Mrphs-skipNav__menuitem,\nhtml.ctm-page-dark .Mrphs-toolsNav__title--sites,\nhtml.ctm-page-dark .Mrphs-toolTitleNav,\nhtml.ctm-page-dark .Mrphs-toolTitleNav__title,\nhtml.ctm-page-dark .Mrphs-toolTitleNav__button_container,\nhtml.ctm-page-dark .view-all-sites-btn,\nhtml.ctm-page-dark #viewAllSites,\nhtml.ctm-page-dark #selectSiteModal,\nhtml.ctm-page-dark #selectSite,\nhtml.ctm-page-dark #otherSitesMenuWrap,\nhtml.ctm-page-dark .Mrphs-sitesNav__dropdown,\nhtml.ctm-page-dark #otherSitesCategorWrap,\nhtml.ctm-page-dark .fav-sites-entry,\nhtml.ctm-page-dark .otherSitesCategorList li,\nhtml.ctm-page-dark .Mrphs-siteHierarchy,\nhtml.ctm-page-dark .Mrphs-hierarchy--parent-sites,\nhtml.ctm-page-dark .Mrphs-hierarchy--tools,\nhtml.ctm-page-dark .nav-tabs,\nhtml.ctm-page-dark .nav-tabs > li > a,\nhtml.ctm-page-dark .nav-tabs > li.active > a,\nhtml.ctm-page-dark .otherSitesMenuTab,\nhtml.ctm-page-dark .otherSitesMenuTab.active,\nhtml.ctm-page-dark .tab-box,\nhtml.ctm-page-dark .panel,\nhtml.ctm-page-dark .panel-heading,\nhtml.ctm-page-dark .panel-title,\nhtml.ctm-page-dark .panel-body,\nhtml.ctm-page-dark .card,\nhtml.ctm-page-dark .card-header,\nhtml.ctm-page-dark .well,\nhtml.ctm-page-dark .breadcrumb,\nhtml.ctm-page-dark ol.breadcrumb,\nhtml.ctm-page-dark .breadCrumb,\nhtml.ctm-page-dark .breadCrumb li,\nhtml.ctm-page-dark .breadcrumb > li,\nhtml.ctm-page-dark .calendarLegend,\nhtml.ctm-page-dark #calendarLegend,\nhtml.ctm-page-dark .legend,\nhtml.ctm-page-dark .table,\nhtml.ctm-page-dark table,\nhtml.ctm-page-dark tr,\nhtml.ctm-page-dark td,\nhtml.ctm-page-dark th,\nhtml.ctm-page-dark .listHier tr,\nhtml.ctm-page-dark .listHier td,\nhtml.ctm-page-dark .listHier th,\nhtml.ctm-page-dark .navIntraTool,\nhtml.ctm-page-dark .instruction,\nhtml.ctm-page-dark .alertMessage,\nhtml.ctm-page-dark .information,\nhtml.ctm-page-dark .Mrphs-container--sakai-motd,\nhtml.ctm-page-dark .Mrphs-container--sakai-iframe-site,\nhtml.ctm-page-dark .portletTitleWrap,\nhtml.ctm-page-dark .portletTitle {\n  background-color: #1a1f2b !important;\n  background-image: none !important;\n  color: #e5e7eb !important;\n  border-color: #2d3748 !important;\n}\n\n/* 選択中タブ（講義サイト一覧 / お気に入り / オプション等）の視認性確保 */\nhtml.ctm-page-dark .nav-tabs > li.active > a,\nhtml.ctm-page-dark .otherSitesMenuTab.active,\nhtml.ctm-page-dark #selectSiteModal .active > a,\nhtml.ctm-page-dark #selectSiteModal [role=\"tab\"][aria-selected=\"true\"],\nhtml.ctm-page-dark #selectSiteModal .tab-btn.active {\n  background-color: #2563eb !important;\n  color: #ffffff !important;\n  border-color: #3b82f6 !important;\n}\n\n/* 残っていた白パーツの一括ダーク化（講義サイト一覧ボタン・モーダルタブ・オプション・✎・設定ボタン） */\nhtml.ctm-page-dark .Mrphs-sitesNav *:not(.ctm-course-badge):not(.ctm-course-highlighted),\nhtml.ctm-page-dark #linkNav *:not(.ctm-course-badge):not(.ctm-course-highlighted),\nhtml.ctm-page-dark [class*=\"sitesNav\"] button:not(.ctm-course-highlighted),\nhtml.ctm-page-dark [class*=\"sitesNav\"] a:not(.ctm-course-highlighted),\nhtml.ctm-page-dark [class*=\"all-sites\"]:not(.ctm-course-badge):not(.ctm-course-highlighted),\nhtml.ctm-page-dark [class*=\"all-sites\"] *:not(.ctm-course-badge):not(.ctm-course-highlighted),\nhtml.ctm-page-dark [id*=\"all-sites\"],\nhtml.ctm-page-dark [id*=\"allSites\"],\nhtml.ctm-page-dark .Mrphs-sitesNav__menuitem,\nhtml.ctm-page-dark .Mrphs-sitesNav__menuitem > a,\nhtml.ctm-page-dark .Mrphs-sitesNav__menuitem > button,\nhtml.ctm-page-dark .view-all-sites-btn,\nhtml.ctm-page-dark #viewAllSites,\nhtml.ctm-page-dark [class*=\"allSites\"],\nhtml.ctm-page-dark [id*=\"viewAllSites\"],\nhtml.ctm-page-dark #selectSiteModal [role=\"tablist\"] *,\nhtml.ctm-page-dark #selectSiteModal [role=\"tab\"],\nhtml.ctm-page-dark #selectSiteModal .tab-btn,\nhtml.ctm-page-dark #selectSiteModal .tab-bar,\nhtml.ctm-page-dark #selectSiteModal .tab-bar li,\nhtml.ctm-page-dark #selectSiteModal .tab-bar a,\nhtml.ctm-page-dark #selectSiteModal ul.otherSitesTabs li,\nhtml.ctm-page-dark #selectSiteModal ul.otherSitesTabs a,\nhtml.ctm-page-dark ul.navIntraTool li,\nhtml.ctm-page-dark ul.navIntraTool li a,\nhtml.ctm-page-dark ul.navIntraTool li span a,\nhtml.ctm-page-dark .Mrphs-toolTitleNav__link,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) .btn,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) .btn-default,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) .button {\n  background-color: #263042 !important;\n  background-image: none !important;\n  color: #f8fafc !important;\n  border-color: #475569 !important;\n}\n\n/* 選択中タブ（講義サイト一覧 / お気に入り / オプション等）を後出しで青ハイライト */\nhtml.ctm-page-dark .nav-tabs > li.active > a,\nhtml.ctm-page-dark .otherSitesMenuTab.active,\nhtml.ctm-page-dark #selectSiteModal .active > a,\nhtml.ctm-page-dark #selectSiteModal [role=\"tab\"][aria-selected=\"true\"],\nhtml.ctm-page-dark #selectSiteModal .tab-btn.active {\n  background-color: #2563eb !important;\n  color: #ffffff !important;\n  border-color: #3b82f6 !important;\n}\n\n/* 講義サイト一覧モーダル内のボタン（「設定」等）と右上の「×」ボタン */\nhtml.ctm-page-dark #selectSiteModal button,\nhtml.ctm-page-dark #selectSiteModal .button,\nhtml.ctm-page-dark .Mrphs-toolTitleNav button,\nhtml.ctm-page-dark .Mrphs-toolTitleNav a.button {\n  background-color: #263042 !important;\n  color: #f8fafc !important;\n  border-color: #475569 !important;\n}\n\nhtml.ctm-page-dark #otherSiteCloseW,\nhtml.ctm-page-dark #otherSiteCloseW a,\nhtml.ctm-page-dark #otherSiteCloseW button,\nhtml.ctm-page-dark .otherSitesMenuClose,\nhtml.ctm-page-dark #selectSiteModal .close,\nhtml.ctm-page-dark #selectSiteModal .fa-times {\n  color: #ffffff !important;\n  opacity: 1 !important;\n}\n\nhtml.ctm-page-dark #otherSiteCloseW a,\nhtml.ctm-page-dark #otherSiteCloseW button,\nhtml.ctm-page-dark .otherSitesMenuClose {\n  background-color: rgba(255, 255, 255, 0.16) !important;\n  border-radius: 999px !important;\n  padding: 4px 8px !important;\n}\n\n/* 未お気に入りの☆アイコンも見やすく */\nhtml.ctm-page-dark .fav-sites-entry .fa-star-o,\nhtml.ctm-page-dark .otherSitesCategorList .fa-star-o {\n  color: #94a3b8 !important;\n}\n\n/* TACT 本体のリンク・見出し・入力欄（ボトムシート・モーダル外のみ） */\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) a {\n  color: #93c5fd !important;\n}\n\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) h1,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) h2,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) h3,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) h4,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) p,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) label,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) li {\n  color: #e5e7eb;\n}\n\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) input,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) textarea,\nhtml.ctm-page-dark body > :not(#ctm-fab):not(#ctm-backdrop):not(#ctm-sheet):not(#ctm-news-backdrop):not(#ctm-glass-backdrop) select {\n  background-color: #1f2937 !important;\n  color: #f3f4f6 !important;\n  border-color: #374151 !important;\n}\n\n/* ダークモード時の科目ハイライト色（読みやすい深めの背景色・iPad/PC 上部ナビ内でも維持） */\nhtml.ctm-page-dark .ctm-course-danger,\nhtml.ctm-page-dark #linkNav .ctm-course-danger,\nhtml.ctm-page-dark .Mrphs-sitesNav .ctm-course-danger { background-color: #451215 !important; }\nhtml.ctm-page-dark .ctm-course-warning,\nhtml.ctm-page-dark #linkNav .ctm-course-warning,\nhtml.ctm-page-dark .Mrphs-sitesNav .ctm-course-warning { background-color: #45230a !important; }\nhtml.ctm-page-dark .ctm-course-soon,\nhtml.ctm-page-dark #linkNav .ctm-course-soon,\nhtml.ctm-page-dark .Mrphs-sitesNav .ctm-course-soon { background-color: #0e331c !important; }\nhtml.ctm-page-dark .ctm-course-normal,\nhtml.ctm-page-dark #linkNav .ctm-course-normal,\nhtml.ctm-page-dark .Mrphs-sitesNav .ctm-course-normal { background-color: #132544 !important; }\n\n/* ダークモード時の「あと◯日」バッジ色（iPad/PC の上部ナビや講義サイト一覧内でも色を維持） */\nhtml.ctm-page-dark .ctm-course-badge.ctm-level-danger,\nhtml.ctm-page-dark #linkNav .ctm-course-badge.ctm-level-danger,\nhtml.ctm-page-dark .Mrphs-sitesNav .ctm-course-badge.ctm-level-danger {\n  background-color: var(--ctm-danger) !important;\n  color: #ffffff !important;\n  border-color: transparent !important;\n}\nhtml.ctm-page-dark .ctm-course-badge.ctm-level-warning,\nhtml.ctm-page-dark #linkNav .ctm-course-badge.ctm-level-warning,\nhtml.ctm-page-dark .Mrphs-sitesNav .ctm-course-badge.ctm-level-warning {\n  background-color: var(--ctm-warning) !important;\n  color: #ffffff !important;\n  border-color: transparent !important;\n}\nhtml.ctm-page-dark .ctm-course-badge.ctm-level-soon,\nhtml.ctm-page-dark #linkNav .ctm-course-badge.ctm-level-soon,\nhtml.ctm-page-dark .Mrphs-sitesNav .ctm-course-badge.ctm-level-soon {\n  background-color: var(--ctm-soon) !important;\n  color: #ffffff !important;\n  border-color: transparent !important;\n}\nhtml.ctm-page-dark .ctm-course-badge.ctm-level-normal,\nhtml.ctm-page-dark #linkNav .ctm-course-badge.ctm-level-normal,\nhtml.ctm-page-dark .Mrphs-sitesNav .ctm-course-badge.ctm-level-normal {\n  background-color: var(--ctm-normal) !important;\n  color: #ffffff !important;\n  border-color: transparent !important;\n}\n\n/* JS 自動検出で白背景要素をダーク化 */\nhtml.ctm-page-dark [data-ctm-auto-dark=\"1\"] {\n  background-color: #1e2433 !important;\n  background-image: none !important;\n  color: #f3f4f6 !important;\n  border-color: #334155 !important;\n}\n\n/* 上部青いヘッダー（.Mrphs-topHeader）内のベルマーク等に余分な四角背景が付かないように保護し、ベルアイコン内部だけを塗る */\nhtml.ctm-page-dark .Mrphs-topHeader [id*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-topHeader [class*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-topHeader .Mrphs-userNav a:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-topHeader .Mrphs-userNav button:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-topHeader .btn:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-topHeader .button:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark #headerMax [id*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark #headerMax [class*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark #mastLogin [id*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark #mastLogin [class*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-loginNav [id*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-loginNav [class*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]) {\n  background-color: transparent !important;\n  background-image: none !important;\n  border-color: transparent !important;\n  box-shadow: none !important;\n}\n\n/* ダークモード時のリソース一覧 ☆/★ ボタン */\nhtml.ctm-page-dark .ctm-star-btn {\n  background-color: #1f2937 !important;\n  border-color: #475569 !important;\n  color: #cbd5e1 !important;\n}\n\nhtml.ctm-page-dark .ctm-star-btn.ctm-star-saved {\n  background-color: rgba(245, 158, 11, 0.22) !important;\n  border-color: #f59e0b !important;\n  color: #fbbf24 !important;\n}\n\nhtml.ctm-page-dark .Mrphs-topHeader [id*=\"bullhorn\"] i,\nhtml.ctm-page-dark .Mrphs-topHeader [class*=\"bullhorn\"] i,\nhtml.ctm-page-dark .Mrphs-topHeader .fa-bell,\nhtml.ctm-page-dark .Mrphs-topHeader .fa-bell-o,\nhtml.ctm-page-dark #headerMax .fa-bell,\nhtml.ctm-page-dark #headerMax .fa-bell-o {\n  background: transparent !important;\n  color: #cbd5e1 !important;\n}\n\nhtml.ctm-page-dark .Mrphs-topHeader [id*=\"bullhorn\"] svg,\nhtml.ctm-page-dark .Mrphs-topHeader [class*=\"bullhorn\"] svg,\nhtml.ctm-page-dark #headerMax [id*=\"bullhorn\"] svg,\nhtml.ctm-page-dark #headerMax [class*=\"bullhorn\"] svg {\n  background: transparent !important;\n  fill: #cbd5e1 !important;\n  color: #cbd5e1 !important;\n}\n\n/* =========================================================\n   ダークモード時のボトムシート・モーダル内文字視認性の徹底強化\n   ========================================================= */\n/* 通常ダークモード時のボタン・タブ・チップ・カード背景を TACT 標準 button スタイルから保護 */\n#ctm-sheet.ctm-dark:not(.ctm-glass) .ctm-icon-btn,\n#ctm-sheet.ctm-dark:not(.ctm-glass) .ctm-tab:not(.ctm-active),\n#ctm-sheet.ctm-dark:not(.ctm-glass) .ctm-chip:not(.ctm-chip-on),\n#ctm-sheet.ctm-dark:not(.ctm-glass) .ctm-icon-option:not(.ctm-selected),\n#ctm-sheet.ctm-dark:not(.ctm-glass) .ctm-folder-heading,\n#ctm-glass-modal.ctm-dark:not(.ctm-glass) .ctm-icon-btn,\n#ctm-news-modal.ctm-dark:not(.ctm-glass) .ctm-news-nav-item:not(.ctm-active) {\n  background-color: #1f2937 !important;\n  background-image: none !important;\n  border-color: #374151 !important;\n  box-shadow: none !important;\n}\n\n#ctm-sheet.ctm-dark:not(.ctm-glass) .ctm-tab.ctm-active {\n  background-color: #2563eb !important;\n  background-image: none !important;\n  border-color: #3b82f6 !important;\n}\n\n#ctm-sheet.ctm-dark:not(.ctm-glass) .ctm-chip.ctm-chip-on {\n  background-color: #1e3a8a !important;\n  background-image: none !important;\n  border-color: #60a5fa !important;\n  color: #dbeafe !important;\n}\n\n#ctm-sheet.ctm-dark:not(.ctm-glass) .ctm-icon-option.ctm-selected {\n  background-color: rgba(59, 130, 246, 0.20) !important;\n  background-image: none !important;\n  border-color: #3b82f6 !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-sheet-title,\n#ctm-sheet.ctm-dark .ctm-task-title,\n#ctm-sheet.ctm-dark .ctm-settings-title,\n#ctm-sheet.ctm-dark .ctm-folder-heading,\n#ctm-sheet.ctm-dark .ctm-icon-btn,\n#ctm-sheet.ctm-dark .ctm-chip,\n#ctm-sheet.ctm-dark .ctm-input,\n#ctm-sheet.ctm-dark .ctm-select,\n#ctm-sheet.ctm-dark .ctm-move-input,\n#ctm-sheet.ctm-dark .ctm-icon-option,\n#ctm-news-modal.ctm-dark .ctm-news-item-title,\n#ctm-news-modal.ctm-dark .ctm-news-list,\n#ctm-news-modal.ctm-dark .ctm-news-nav-ver,\n#ctm-glass-modal.ctm-dark .ctm-glass-modal-title,\n#ctm-glass-modal.ctm-dark .ctm-settings-title,\n#ctm-glass-modal.ctm-dark .ctm-icon-btn {\n  color: #f8fafc !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-tab {\n  color: #cbd5e1 !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-tab.ctm-active {\n  color: #ffffff !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-sheet-updated,\n#ctm-sheet.ctm-dark .ctm-course-name,\n#ctm-sheet.ctm-dark .ctm-due-date,\n#ctm-sheet.ctm-dark .ctm-settings-desc,\n#ctm-sheet.ctm-dark .ctm-drag-hint,\n#ctm-sheet.ctm-dark .ctm-empty,\n#ctm-sheet.ctm-dark .ctm-folder-chevron,\n#ctm-sheet.ctm-dark .ctm-icon-slider-btn,\n#ctm-news-modal.ctm-dark .ctm-news-item-date,\n#ctm-news-modal.ctm-dark .ctm-news-nav-date,\n#ctm-glass-modal.ctm-dark .ctm-glass-desc,\n#ctm-glass-modal.ctm-dark .ctm-glass-try-msg,\n#ctm-glass-modal.ctm-dark .ctm-glass-toggle-btn {\n  color: #cbd5e1 !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-icon-slider-btn.ctm-selected,\n#ctm-glass-modal.ctm-dark .ctm-glass-toggle-btn.ctm-selected {\n  color: #ffffff !important;\n}\n\n#ctm-glass-modal.ctm-dark .ctm-glass-try-btn {\n  background: linear-gradient(135deg, rgba(59, 130, 246, 0.42), rgba(30, 58, 138, 0.36)) !important;\n  color: #ffffff !important;\n  border-color: rgba(255, 255, 255, 0.35) !important;\n}\n\n/* =========================================================\n   iOS / iPadOS 専用アップデート手順モーダル＆設定カード\n   ========================================================= */\n.ctm-ios-update-actions {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n  margin-top: 10px;\n}\n\n#ctm-ios-update-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: 2147483645;\n  background: rgba(15, 23, 42, 0.48);\n  -webkit-backdrop-filter: blur(4px);\n  backdrop-filter: blur(4px);\n  display: none;\n  align-items: center;\n  justify-content: center;\n  padding: 16px;\n}\n\n#ctm-ios-update-backdrop.ctm-open {\n  display: flex;\n}\n\n#ctm-ios-update-modal {\n  width: 100%;\n  max-width: 440px;\n  max-height: 85vh;\n  overflow-y: auto;\n  border-radius: 22px;\n  background: #ffffff;\n  color: #111827;\n  box-shadow: 0 24px 56px rgba(15, 23, 42, 0.28);\n  border: 1px solid rgba(15, 23, 42, 0.08);\n  font-family: -apple-system, BlinkMacSystemFont, \"Hiragino Sans\", \"Noto Sans JP\", sans-serif;\n}\n\n#ctm-ios-update-modal.ctm-dark {\n  background: #181d27;\n  color: #f3f4f6;\n  border-color: #2d3748;\n}\n\n#ctm-ios-update-modal.ctm-glass {\n  background: linear-gradient(180deg, rgba(255, 255, 255, 0.78), rgba(241, 245, 249, 0.68));\n  -webkit-backdrop-filter: blur(28px) saturate(195%);\n  backdrop-filter: blur(28px) saturate(195%);\n  border: 1px solid rgba(255, 255, 255, 0.62);\n}\n\n#ctm-ios-update-modal.ctm-glass.ctm-dark {\n  background: linear-gradient(180deg, rgba(24, 30, 44, 0.80), rgba(15, 23, 42, 0.74));\n  border: 1px solid rgba(255, 255, 255, 0.22);\n}\n\n.ctm-ios-steps {\n  margin: 0;\n  padding-left: 20px;\n  font-size: 13px;\n  line-height: 1.65;\n  color: #1f2937;\n}\n\n.ctm-ios-steps li {\n  margin-bottom: 12px;\n}\n\n.ctm-ios-step-img {\n  display: block;\n  width: 100%;\n  max-width: 340px;\n  height: auto;\n  margin-top: 7px;\n  border-radius: 12px;\n  border: 1px solid rgba(148, 163, 184, 0.35);\n  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14);\n}\n\n.ctm-ios-steps code {\n  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;\n  font-size: 12px;\n  padding: 1px 5px;\n  border-radius: 5px;\n  background: rgba(148, 163, 184, 0.2);\n}\n\n.ctm-ios-link-box {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-top: 4px;\n}\n\n.ctm-ios-dl-link {\n  display: block;\n  text-align: center;\n  text-decoration: none !important;\n  color: #ffffff !important;\n  padding: 11px 14px !important;\n}\n\n.ctm-ios-raw-link {\n  display: block;\n  text-align: center;\n  font-size: 12px;\n  color: #2563eb;\n  text-decoration: underline;\n  padding: 4px 0;\n}\n\n#ctm-ios-update-modal.ctm-dark .ctm-glass-modal-title,\n#ctm-ios-update-modal.ctm-dark .ctm-ios-steps,\n#ctm-ios-update-modal.ctm-dark .ctm-icon-btn {\n  color: #f8fafc !important;\n}\n\n#ctm-ios-update-modal.ctm-dark .ctm-glass-desc {\n  color: #cbd5e1 !important;\n}\n\n#ctm-ios-update-modal.ctm-dark .ctm-ios-raw-link {\n  color: #93c5fd !important;\n}\n\n#ctm-ios-update-modal.ctm-dark:not(.ctm-glass) .ctm-icon-btn {\n  background-color: #1f2937 !important;\n  background-image: none !important;\n  border-color: #374151 !important;\n}\n\n/* =========================================================\n   手動課題追加・端末 PDF 追加 UI ＆ モーダル\n   ========================================================= */\n.ctm-add-task-bar {\n  margin-bottom: 10px;\n}\n\n.ctm-add-task-btn {\n  width: 100%;\n  padding: 10px 14px;\n  border-radius: 12px;\n  border: 1.5px dashed rgba(37, 99, 235, 0.45);\n  background: rgba(37, 99, 235, 0.08);\n  color: #1d4ed8;\n  font-size: 13px;\n  font-weight: 700;\n  cursor: pointer;\n  transition: transform 0.14s ease, background 0.14s ease;\n}\n\n.ctm-add-task-btn:active {\n  transform: scale(0.985);\n}\n\n#ctm-sheet.ctm-dark .ctm-add-task-btn {\n  background: rgba(59, 130, 246, 0.16) !important;\n  border-color: rgba(96, 165, 250, 0.55) !important;\n  color: #bfdbfe !important;\n}\n\n#ctm-sheet.ctm-glass .ctm-add-task-btn {\n  background: rgba(255, 255, 255, 0.42);\n  border: 1px solid rgba(255, 255, 255, 0.72);\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75);\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-add-task-btn {\n  background: rgba(30, 58, 138, 0.34) !important;\n  border-color: rgba(147, 197, 253, 0.38) !important;\n  color: #e0f2fe !important;\n}\n\n.ctm-type-pill.ctm-type-manual {\n  background: #ede9fe;\n  color: #6d28d9;\n}\n\n#ctm-sheet.ctm-dark .ctm-type-pill.ctm-type-manual {\n  background: rgba(139, 92, 246, 0.28) !important;\n  color: #ddd6fe !important;\n}\n\n.ctm-manual-actions {\n  display: flex;\n  gap: 6px;\n  margin-top: 8px;\n}\n\n.ctm-mini-btn {\n  padding: 4px 10px !important;\n  font-size: 11px !important;\n}\n\n.ctm-mini-primary-btn {\n  padding: 6px 10px !important;\n  font-size: 12px !important;\n}\n\n.ctm-danger-text {\n  color: #dc2626 !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-danger-text {\n  color: #fca5a5 !important;\n}\n\n#ctm-manual-task-backdrop,\n#ctm-local-pdf-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: 2147483645;\n  background: rgba(15, 23, 42, 0.48);\n  -webkit-backdrop-filter: blur(4px);\n  backdrop-filter: blur(4px);\n  display: none;\n  align-items: center;\n  justify-content: center;\n  padding: 16px;\n}\n\n#ctm-manual-task-backdrop.ctm-open,\n#ctm-local-pdf-backdrop.ctm-open {\n  display: flex;\n}\n\n#ctm-manual-task-modal,\n#ctm-local-pdf-modal {\n  width: 100%;\n  max-width: 440px;\n  max-height: 88vh;\n  overflow-y: auto;\n  border-radius: 22px;\n  background: #ffffff;\n  color: #111827;\n  box-shadow: 0 24px 56px rgba(15, 23, 42, 0.28);\n  border: 1px solid rgba(15, 23, 42, 0.08);\n  font-family: -apple-system, BlinkMacSystemFont, \"Hiragino Sans\", \"Noto Sans JP\", sans-serif;\n}\n\n#ctm-manual-task-modal.ctm-dark,\n#ctm-local-pdf-modal.ctm-dark {\n  background: #181d27;\n  color: #f3f4f6;\n  border-color: #2d3748;\n}\n\n#ctm-manual-task-modal.ctm-glass,\n#ctm-local-pdf-modal.ctm-glass {\n  background: linear-gradient(180deg, rgba(255, 255, 255, 0.80), rgba(241, 245, 249, 0.70));\n  -webkit-backdrop-filter: blur(28px) saturate(195%);\n  backdrop-filter: blur(28px) saturate(195%);\n  border: 1px solid rgba(255, 255, 255, 0.62);\n}\n\n#ctm-manual-task-modal.ctm-glass.ctm-dark,\n#ctm-local-pdf-modal.ctm-glass.ctm-dark {\n  background: linear-gradient(180deg, rgba(24, 30, 44, 0.82), rgba(15, 23, 42, 0.76));\n  border: 1px solid rgba(255, 255, 255, 0.22);\n}\n\n.ctm-form-field {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n}\n\n.ctm-form-label {\n  font-size: 12px;\n  font-weight: 700;\n  color: #374151;\n}\n\n.ctm-form-control {\n  width: 100%;\n  box-sizing: border-box;\n  padding: 9px 11px !important;\n  border-radius: 10px !important;\n  border: 1px solid #d1d5db !important;\n  background: #ffffff !important;\n  color: #111827 !important;\n  font-size: 14px !important;\n}\n\n.ctm-form-actions {\n  display: flex;\n  justify-content: flex-end;\n  gap: 8px;\n  margin-top: 4px;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-glass-modal-title,\n#ctm-manual-task-modal.ctm-dark .ctm-form-label,\n#ctm-manual-task-modal.ctm-dark .ctm-icon-btn,\n#ctm-local-pdf-modal.ctm-dark .ctm-glass-modal-title,\n#ctm-local-pdf-modal.ctm-dark .ctm-form-label,\n#ctm-local-pdf-modal.ctm-dark .ctm-icon-btn {\n  color: #f8fafc !important;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-glass-desc,\n#ctm-local-pdf-modal.ctm-dark .ctm-glass-desc {\n  color: #cbd5e1 !important;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-form-control,\n#ctm-local-pdf-modal.ctm-dark .ctm-form-control {\n  background: #1f2937 !important;\n  color: #f8fafc !important;\n  border-color: #374151 !important;\n  color-scheme: dark;\n}\n\n#ctm-manual-task-modal.ctm-dark:not(.ctm-glass) .ctm-icon-btn,\n#ctm-local-pdf-modal.ctm-dark:not(.ctm-glass) .ctm-icon-btn {\n  background-color: #1f2937 !important;\n  background-image: none !important;\n  border-color: #374151 !important;\n}\n\n/* =========================================================\n   ライト / ダーク / Liquid Glass 対応カスタム選択ピッカー\n   ========================================================= */\n.ctm-picker {\n  position: relative;\n  width: 100%;\n}\n\n.ctm-picker-trigger {\n  width: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 10px 12px !important;\n  border-radius: 11px !important;\n  border: 1px solid #d1d5db !important;\n  background-color: #ffffff !important;\n  background-image: none !important;\n  color: #111827 !important;\n  font-size: 14px !important;\n  font-weight: 600;\n  text-align: left;\n  cursor: pointer;\n  transition: border-color 0.15s ease, box-shadow 0.15s ease;\n}\n\n.ctm-picker-label {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.ctm-picker-arrow {\n  flex-shrink: 0;\n  font-size: 11px;\n  opacity: 0.65;\n  transition: transform 0.18s ease;\n}\n\n.ctm-picker.ctm-picker-open .ctm-picker-arrow {\n  transform: rotate(180deg);\n}\n\n.ctm-picker-menu {\n  display: none;\n  margin-top: 6px;\n  max-height: 220px;\n  overflow-y: auto;\n  -webkit-overflow-scrolling: touch;\n  border-radius: 12px;\n  border: 1px solid #e5e7eb;\n  background-color: #ffffff;\n  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.14);\n  padding: 4px;\n}\n\n.ctm-picker.ctm-picker-open .ctm-picker-menu {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.ctm-picker-item {\n  width: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 9px 11px !important;\n  border: none !important;\n  border-radius: 9px !important;\n  background-color: transparent !important;\n  background-image: none !important;\n  color: #1f2937 !important;\n  font-size: 13px !important;\n  font-weight: 500;\n  text-align: left;\n  cursor: pointer;\n}\n\n.ctm-picker-item-text {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.ctm-picker-check {\n  flex-shrink: 0;\n  font-size: 13px;\n  font-weight: 800;\n  opacity: 0;\n  color: #2563eb;\n}\n\n.ctm-picker-item.ctm-selected {\n  background-color: #eff6ff !important;\n  color: #1d4ed8 !important;\n  font-weight: 700;\n}\n\n.ctm-picker-item.ctm-selected .ctm-picker-check {\n  opacity: 1;\n}\n\n/* ダークモード（通常・ガラス共通ベース：ボトムシート内＆モーダル内） */\n#ctm-sheet.ctm-dark .ctm-picker-trigger,\n#ctm-manual-task-modal.ctm-dark .ctm-picker-trigger,\n#ctm-local-pdf-modal.ctm-dark .ctm-picker-trigger {\n  background-color: #1f2937 !important;\n  border-color: #374151 !important;\n  color: #f8fafc !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-picker-menu,\n#ctm-manual-task-modal.ctm-dark .ctm-picker-menu,\n#ctm-local-pdf-modal.ctm-dark .ctm-picker-menu {\n  background-color: #111827 !important;\n  border-color: #374151 !important;\n  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);\n}\n\n#ctm-sheet.ctm-dark .ctm-picker-item,\n#ctm-manual-task-modal.ctm-dark .ctm-picker-item,\n#ctm-local-pdf-modal.ctm-dark .ctm-picker-item {\n  color: #e5e7eb !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-picker-item.ctm-selected,\n#ctm-manual-task-modal.ctm-dark .ctm-picker-item.ctm-selected,\n#ctm-local-pdf-modal.ctm-dark .ctm-picker-item.ctm-selected {\n  background-color: rgba(59, 130, 246, 0.24) !important;\n  color: #bfdbfe !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-picker-check,\n#ctm-manual-task-modal.ctm-dark .ctm-picker-check,\n#ctm-local-pdf-modal.ctm-dark .ctm-picker-check {\n  color: #60a5fa !important;\n}\n\n/* Liquid Glass（ライト・ダーク：ボトムシート内＆モーダル内） */\n#ctm-sheet.ctm-glass .ctm-picker-trigger,\n#ctm-manual-task-modal.ctm-glass .ctm-picker-trigger,\n#ctm-local-pdf-modal.ctm-glass .ctm-picker-trigger {\n  background-color: rgba(255, 255, 255, 0.56) !important;\n  border-color: rgba(255, 255, 255, 0.72) !important;\n}\n\n#ctm-sheet.ctm-glass .ctm-picker-menu,\n#ctm-manual-task-modal.ctm-glass .ctm-picker-menu,\n#ctm-local-pdf-modal.ctm-glass .ctm-picker-menu {\n  background-color: rgba(255, 255, 255, 0.78) !important;\n  -webkit-backdrop-filter: blur(18px) saturate(180%);\n  backdrop-filter: blur(18px) saturate(180%);\n  border-color: rgba(255, 255, 255, 0.72) !important;\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-picker-trigger,\n#ctm-manual-task-modal.ctm-glass.ctm-dark .ctm-picker-trigger,\n#ctm-local-pdf-modal.ctm-glass.ctm-dark .ctm-picker-trigger {\n  background-color: rgba(30, 41, 59, 0.62) !important;\n  border-color: rgba(255, 255, 255, 0.22) !important;\n}\n\n#ctm-sheet.ctm-glass.ctm-dark .ctm-picker-menu,\n#ctm-manual-task-modal.ctm-glass.ctm-dark .ctm-picker-menu,\n#ctm-local-pdf-modal.ctm-glass.ctm-dark .ctm-picker-menu {\n  background-color: rgba(15, 23, 42, 0.82) !important;\n  border-color: rgba(255, 255, 255, 0.20) !important;\n}\n\n/* リキッドガラス＆ダークモード時のモーダル内「閉じる」「キャンセル」ボタン同化防止 */\n#ctm-manual-task-modal.ctm-glass.ctm-dark .ctm-icon-btn,\n#ctm-local-pdf-modal.ctm-glass.ctm-dark .ctm-icon-btn,\n#ctm-ios-update-modal.ctm-glass.ctm-dark .ctm-icon-btn,\n#ctm-glass-modal.ctm-glass.ctm-dark .ctm-icon-btn,\n#ctm-news-modal.ctm-glass.ctm-dark .ctm-icon-btn {\n  background-color: rgba(30, 41, 59, 0.78) !important;\n  background-image: none !important;\n  border-color: rgba(255, 255, 255, 0.26) !important;\n  color: #f8fafc !important;\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16) !important;\n}\n\n/* =========================================================\n   ライト / ダーク / Liquid Glass 対応 縦スクロール日時ホイールピッカー\n   ========================================================= */\n.ctm-dt-picker {\n  border-radius: 14px;\n  border: 1px solid #d1d5db;\n  background-color: #f8fafc;\n  overflow: hidden;\n}\n\n.ctm-dt-preview {\n  padding: 10px 12px;\n  text-align: center;\n  font-size: 16px;\n  font-weight: 800;\n  letter-spacing: 0.02em;\n  color: #1d4ed8;\n  background-color: #eff6ff;\n  border-bottom: 1px solid #dbeafe;\n}\n\n.ctm-dt-wheels {\n  position: relative;\n  display: grid;\n  grid-template-columns: repeat(4, 1fr);\n  gap: 2px;\n  padding: 6px 6px 8px;\n}\n\n/* 中央の選択ハイライト帯（見出し 22px + パディング 6px + 上余白 40px = 68px） */\n.ctm-dt-highlight {\n  position: absolute;\n  left: 8px;\n  right: 8px;\n  top: 68px;\n  height: 40px;\n  border-radius: 10px;\n  background-color: rgba(37, 99, 235, 0.12);\n  border: 1px solid rgba(37, 99, 235, 0.28);\n  pointer-events: none;\n  z-index: 0;\n}\n\n.ctm-dt-col-wrap {\n  position: relative;\n  z-index: 1;\n  display: flex;\n  flex-direction: column;\n  align-items: stretch;\n}\n\n.ctm-dt-col-head {\n  height: 22px;\n  line-height: 22px;\n  text-align: center;\n  font-size: 11px;\n  font-weight: 700;\n  color: #6b7280;\n}\n\n.ctm-dt-col {\n  height: 120px;\n  overflow-y: auto;\n  scroll-snap-type: y mandatory;\n  -webkit-overflow-scrolling: touch;\n  overscroll-behavior: contain;\n  scrollbar-width: none;\n}\n\n.ctm-dt-col::-webkit-scrollbar {\n  display: none;\n}\n\n.ctm-dt-spacer {\n  height: 40px;\n  flex-shrink: 0;\n}\n\n.ctm-dt-item {\n  height: 40px;\n  line-height: 40px;\n  text-align: center;\n  font-size: 14px;\n  font-weight: 500;\n  color: #6b7280;\n  scroll-snap-align: center;\n  user-select: none;\n  -webkit-user-select: none;\n  cursor: pointer;\n  transition: color 0.12s ease, transform 0.12s ease;\n}\n\n.ctm-dt-item.ctm-dt-active {\n  color: #111827;\n  font-size: 15px;\n  font-weight: 800;\n}\n\n/* ダークモード */\n#ctm-manual-task-modal.ctm-dark .ctm-dt-picker {\n  background-color: #111827 !important;\n  border-color: #374151 !important;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-dt-preview {\n  background-color: rgba(30, 58, 138, 0.36) !important;\n  border-bottom-color: #1e3a8a !important;\n  color: #bfdbfe !important;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-dt-highlight {\n  background-color: rgba(59, 130, 246, 0.22) !important;\n  border-color: rgba(96, 165, 250, 0.42) !important;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-dt-col-head {\n  color: #9ca3af !important;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-dt-item {\n  color: #6b7280 !important;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-dt-item.ctm-dt-active {\n  color: #f8fafc !important;\n}\n\n/* Liquid Glass（ライト・ダーク） */\n#ctm-manual-task-modal.ctm-glass .ctm-dt-picker {\n  background-color: rgba(255, 255, 255, 0.50) !important;\n  border-color: rgba(255, 255, 255, 0.72) !important;\n}\n\n#ctm-manual-task-modal.ctm-glass .ctm-dt-preview {\n  background-color: rgba(37, 99, 235, 0.12) !important;\n  border-bottom-color: rgba(255, 255, 255, 0.55) !important;\n}\n\n#ctm-manual-task-modal.ctm-glass.ctm-dark .ctm-dt-picker {\n  background-color: rgba(15, 23, 42, 0.58) !important;\n  border-color: rgba(255, 255, 255, 0.20) !important;\n}\n\n#ctm-manual-task-modal.ctm-glass.ctm-dark .ctm-dt-preview {\n  background-color: rgba(30, 58, 138, 0.42) !important;\n  border-bottom-color: rgba(255, 255, 255, 0.16) !important;\n  color: #e0f2fe !important;\n}\n\n/* よく使う時刻のクイック選択ボタン */\n.ctm-dt-quick-row {\n  display: grid;\n  grid-template-columns: repeat(4, 1fr);\n  gap: 6px;\n  padding: 6px 8px 8px;\n  border-top: 1px solid #e5e7eb;\n}\n\n.ctm-dt-quick-btn {\n  padding: 6px 4px !important;\n  border-radius: 8px !important;\n  border: 1px solid #cbd5e1 !important;\n  background-color: #ffffff !important;\n  background-image: none !important;\n  color: #1e40af !important;\n  font-size: 12px !important;\n  font-weight: 700;\n  cursor: pointer;\n}\n\n.ctm-dt-quick-btn:active {\n  transform: scale(0.96);\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-dt-quick-row {\n  border-top-color: #374151 !important;\n}\n\n#ctm-manual-task-modal.ctm-dark .ctm-dt-quick-btn {\n  background-color: #1f2937 !important;\n  border-color: #475569 !important;\n  color: #bfdbfe !important;\n}\n\n#ctm-manual-task-modal.ctm-glass .ctm-dt-quick-row {\n  border-top-color: rgba(255, 255, 255, 0.55) !important;\n}\n\n#ctm-manual-task-modal.ctm-glass .ctm-dt-quick-btn {\n  background-color: rgba(255, 255, 255, 0.65) !important;\n  border-color: rgba(255, 255, 255, 0.8) !important;\n}\n\n#ctm-manual-task-modal.ctm-glass.ctm-dark .ctm-dt-quick-row {\n  border-top-color: rgba(255, 255, 255, 0.16) !important;\n}\n\n#ctm-manual-task-modal.ctm-glass.ctm-dark .ctm-dt-quick-btn {\n  background-color: rgba(30, 41, 59, 0.72) !important;\n  border-color: rgba(255, 255, 255, 0.22) !important;\n  color: #e0f2fe !important;\n}\n\n/* お知らせ過去バージョンまとめ表示 */\n.ctm-news-archive-group {\n  margin-top: 14px;\n  padding-top: 12px;\n  border-top: 1px solid #e5e7eb;\n}\n\n.ctm-news-archive-head {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  margin-bottom: 4px;\n}\n\n.ctm-news-archive-ver {\n  font-size: 12px;\n  font-weight: 800;\n  color: #1d4ed8;\n  background: #eff6ff;\n  padding: 2px 8px;\n  border-radius: 999px;\n}\n\n.ctm-news-archive-date {\n  font-size: 11px;\n  color: #6b7280;\n}\n\n.ctm-news-archive-title {\n  margin: 0 0 6px;\n  font-size: 13px;\n  font-weight: 700;\n  color: #111827;\n}\n\n#ctm-news-modal.ctm-dark .ctm-news-archive-group {\n  border-top-color: #374151;\n}\n\n#ctm-news-modal.ctm-dark .ctm-news-archive-ver {\n  background: rgba(59, 130, 246, 0.24);\n  color: #bfdbfe;\n}\n\n#ctm-news-modal.ctm-dark .ctm-news-archive-date {\n  color: #9ca3af;\n}\n\n#ctm-news-modal.ctm-dark .ctm-news-archive-title {\n  color: #f8fafc;\n}\n\n/* =========================================================\n   リモートお知らせバナー（info / warning / danger・全テーマ対応）\n   ========================================================= */\n.ctm-remote-banner {\n  margin-bottom: 10px;\n  padding: 11px 13px;\n  border-radius: 13px;\n  border: 1px solid #bfdbfe;\n  background-color: #eff6ff;\n  color: #1e3a8a;\n}\n\n.ctm-remote-banner.ctm-remote-warning {\n  border-color: #fde68a;\n  background-color: #fffbeb;\n  color: #92400e;\n}\n\n.ctm-remote-banner.ctm-remote-danger {\n  border-color: #fecaca;\n  background-color: #fef2f2;\n  color: #991b1b;\n}\n\n.ctm-remote-banner-head {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.ctm-remote-banner-title {\n  margin: 0;\n  font-size: 13px;\n  font-weight: 800;\n  line-height: 1.4;\n}\n\n.ctm-remote-close-btn {\n  flex-shrink: 0;\n  border: none !important;\n  background: transparent !important;\n  color: inherit !important;\n  font-size: 16px;\n  font-weight: 700;\n  line-height: 1;\n  padding: 0 4px !important;\n  cursor: pointer;\n  opacity: 0.72;\n}\n\n.ctm-remote-banner-desc {\n  margin: 5px 0 0;\n  font-size: 12px;\n  line-height: 1.55;\n  white-space: pre-line;\n}\n\n.ctm-remote-link {\n  display: inline-block;\n  margin-top: 6px;\n  font-size: 12px;\n  font-weight: 700;\n  color: #1d4ed8 !important;\n  text-decoration: underline;\n}\n\n#ctm-sheet.ctm-dark .ctm-remote-banner {\n  background-color: rgba(30, 58, 138, 0.34) !important;\n  border-color: rgba(96, 165, 250, 0.45) !important;\n  color: #dbeafe !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-remote-banner.ctm-remote-warning {\n  background-color: rgba(120, 53, 15, 0.38) !important;\n  border-color: rgba(251, 191, 36, 0.45) !important;\n  color: #fef3c7 !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-remote-banner.ctm-remote-danger {\n  background-color: rgba(127, 29, 29, 0.42) !important;\n  border-color: rgba(248, 113, 113, 0.48) !important;\n  color: #fee2e2 !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-remote-link {\n  color: #93c5fd !important;\n}\n\n/* =========================================================\n   TACT ヘッダー内 学士帽アイコン＆斜め鉛筆アイコン（ショートカット）\n   ========================================================= */\n.ctm-campusmate-li,\n.ctm-ae3-li {\n  display: inline-flex;\n  align-items: center;\n  list-style: none;\n  margin: 0;\n  padding: 0;\n}\n\n#ctm-campusmate-btn.ctm-campusmate-btn,\n#ctm-ae3-btn.ctm-ae3-btn {\n  display: inline-flex !important;\n  align-items: center;\n  justify-content: center;\n  width: 34px;\n  height: 34px;\n  margin-right: 4px;\n  padding: 0 !important;\n  border: none !important;\n  border-radius: 999px;\n  background: transparent !important;\n  background-color: transparent !important;\n  background-image: none !important;\n  box-shadow: none !important;\n  color: #ffffff !important;\n  text-decoration: none !important;\n  vertical-align: middle;\n  cursor: pointer;\n  transition: background-color 0.15s ease, transform 0.12s ease;\n}\n\n#ctm-campusmate-btn.ctm-campusmate-btn:active,\n#ctm-ae3-btn.ctm-ae3-btn:active {\n  background-color: rgba(255, 255, 255, 0.18) !important;\n  transform: scale(0.92);\n}\n\n#ctm-campusmate-btn.ctm-campusmate-btn svg,\n#ctm-ae3-btn.ctm-ae3-btn svg {\n  display: block;\n  width: 20px;\n  height: 20px;\n  fill: currentColor !important;\n  background: transparent !important;\n}\n\n#ctm-ae3-btn.ctm-ae3-btn svg {\n  width: 19px;\n  height: 19px;\n}\n\n/* ダークモード時は学士帽・鉛筆・ベルアイコンの色を完全に統一（赤い件数バッジは除外） */\nhtml.ctm-page-dark #ctm-campusmate-btn.ctm-campusmate-btn,\nhtml.ctm-page-dark #ctm-campusmate-btn.ctm-campusmate-btn svg,\nhtml.ctm-page-dark #ctm-ae3-btn.ctm-ae3-btn,\nhtml.ctm-page-dark #ctm-ae3-btn.ctm-ae3-btn svg,\nhtml.ctm-page-dark .Mrphs-topHeader [id*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-topHeader [class*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-topHeader [id*=\"bullhorn\"] *:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark .Mrphs-topHeader [class*=\"bullhorn\"] *:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark #headerMax [id*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark #headerMax [id*=\"bullhorn\"] *:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark #mastLogin [id*=\"bullhorn\"]:not([class*=\"count\"]):not([class*=\"badge\"]),\nhtml.ctm-page-dark #mastLogin [id*=\"bullhorn\"] *:not([class*=\"count\"]):not([class*=\"badge\"]) {\n  background: transparent !important;\n  background-color: transparent !important;\n  color: #e2e8f0 !important;\n  fill: #e2e8f0 !important;\n}\n\n/* =========================================================\n   モバイル表示で科目名が長いときに「講義サイト一覧」ボタンが消える不具合を防止\n   （TACT の tool.css 構造に合わせ、position:absolute の .Mrphs-siteHierarchy 幅を制限して「…」省略）\n   ========================================================= */\n@media only screen and (max-width: 800px) {\n  .Mrphs-siteHierarchy,\n  html.ctm-page-dark .Mrphs-siteHierarchy {\n    max-width: calc(100vw - 150px) !important;\n    overflow: hidden !important;\n    background-color: transparent !important;\n    box-sizing: border-box !important;\n  }\n\n  .Mrphs-siteHierarchy .Mrphs-hierarchy--sites,\n  .Mrphs-siteHierarchy .Mrphs-hierarchy--parent-sites,\n  .Mrphs-siteHierarchy .Mrphs-hierarchy--siteName,\n  .Mrphs-siteHierarchy #mobile-breadcrumb,\n  .Mrphs-siteHierarchy #current-site-tab {\n    display: block !important;\n    min-width: 0 !important;\n    max-width: 100% !important;\n    overflow: hidden !important;\n    text-overflow: ellipsis !important;\n    white-space: nowrap !important;\n  }\n\n  .Mrphs-siteHierarchy .Mrphs-hierarchy--siteName a:not(.Mrphs-hierarchy--toolName):not(.phone-hidden),\n  .Mrphs-siteHierarchy a.Mrphs-hierarchy-item:not(.Mrphs-hierarchy--toolName):not(.phone-hidden),\n  .Mrphs-siteHierarchy #current-site-tab a {\n    display: block !important;\n    max-width: 100% !important;\n    margin-left: 12px !important;\n    margin-right: 6px !important;\n    overflow: hidden !important;\n    text-overflow: ellipsis !important;\n    white-space: nowrap !important;\n  }\n\n  .Mrphs-siteHierarchy .Mrphs-hierarchy--siteName-label {\n    display: block !important;\n    max-width: 100% !important;\n    overflow: hidden !important;\n    text-overflow: ellipsis !important;\n    white-space: nowrap !important;\n  }\n\n  .Mrphs-skipNav__menu li.Mrphs-skipNav__menuitem.Mrphs-skipNav__menuitem--worksite a {\n    position: relative !important;\n    z-index: 2 !important;\n  }\n}\n\n/* =========================================================\n   TACT 内スライド式 PDF シート（iOS Safari / Userscript 用・Liquid Glass 対応）\n   ========================================================= */\n#ctm-inline-pdf-sheet {\n  position: fixed;\n  left: 0;\n  right: 0;\n  bottom: 0;\n  height: 62vh;\n  max-height: 99vh;\n  z-index: 2147483638;\n  display: none;\n  flex-direction: column;\n  background: #ffffff;\n  color: #0f172a;\n  border-top: 1px solid #cbd5e1;\n  border-radius: 20px 20px 0 0;\n  box-shadow: 0 -10px 30px rgba(0, 0, 0, 0.24);\n  font-family: -apple-system, BlinkMacSystemFont, \"Hiragino Sans\", sans-serif;\n  padding-bottom: env(safe-area-inset-bottom, 0px);\n  overflow: hidden;\n}\n\n#ctm-inline-pdf-sheet.ctm-open {\n  display: flex;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark {\n  background: #181d27;\n  color: #f1f5f9;\n  border-top-color: #334155;\n}\n\n#ctm-inline-pdf-sheet.ctm-glass {\n  background: linear-gradient(180deg, rgba(248, 251, 255, 0.86), rgba(236, 244, 255, 0.82)) !important;\n  backdrop-filter: blur(28px) saturate(195%);\n  -webkit-backdrop-filter: blur(28px) saturate(195%);\n  border-top: 1.5px solid rgba(255, 255, 255, 0.85) !important;\n  border-radius: 26px 26px 0 0;\n  box-shadow: 0 -14px 42px rgba(15, 23, 42, 0.22), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);\n}\n\n#ctm-inline-pdf-sheet.ctm-glass.ctm-dark {\n  background: linear-gradient(180deg, rgba(17, 24, 39, 0.84), rgba(15, 23, 42, 0.88)) !important;\n  border-top: 1.5px solid rgba(255, 255, 255, 0.22) !important;\n  border-radius: 26px 26px 0 0;\n  box-shadow: 0 -14px 42px rgba(0, 0, 0, 0.45), inset 0 1.5px 0 rgba(255, 255, 255, 0.16);\n}\n\n.ctm-inline-pdf-handle {\n  flex: 0 0 28px;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  touch-action: none;\n  cursor: ns-resize;\n}\n\n.ctm-inline-pdf-handle-bar {\n  width: 44px;\n  height: 5px;\n  border-radius: 999px;\n  background: #94a3b8;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark .ctm-inline-pdf-handle-bar {\n  background: #64748b;\n}\n\n#ctm-inline-pdf-sheet.ctm-glass .ctm-inline-pdf-handle-bar {\n  background: rgba(15, 23, 42, 0.35);\n}\n\n#ctm-inline-pdf-sheet.ctm-glass.ctm-dark .ctm-inline-pdf-handle-bar {\n  background: rgba(255, 255, 255, 0.45);\n}\n\n.ctm-inline-pdf-header {\n  flex: 0 0 auto;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 2px 12px 8px;\n  border-bottom: 1px solid #e2e8f0;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark .ctm-inline-pdf-header {\n  border-bottom-color: #2d3748;\n}\n\n#ctm-inline-pdf-sheet.ctm-glass .ctm-inline-pdf-header {\n  border-bottom-color: rgba(15, 23, 42, 0.12);\n}\n\n#ctm-inline-pdf-sheet.ctm-glass.ctm-dark .ctm-inline-pdf-header {\n  border-bottom-color: rgba(255, 255, 255, 0.14);\n}\n\n.ctm-inline-pdf-title-wrap {\n  flex: 1 1 auto;\n  min-width: 0;\n}\n\n.ctm-inline-pdf-title {\n  font-size: 13.5px;\n  font-weight: 700;\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.ctm-inline-pdf-page {\n  font-size: 11px;\n  color: #64748b;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark .ctm-inline-pdf-page {\n  color: #94a3b8;\n}\n\n.ctm-inline-pdf-btn {\n  border: none;\n  border-radius: 999px;\n  padding: 7px 12px;\n  font-size: 13px;\n  font-weight: 700;\n  background: #e2e8f0;\n  color: #1e293b;\n  cursor: pointer;\n  flex-shrink: 0;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark .ctm-inline-pdf-btn {\n  background: #263042;\n  color: #f1f5f9;\n}\n\n#ctm-inline-pdf-sheet.ctm-glass .ctm-inline-pdf-btn {\n  background: rgba(255, 255, 255, 0.58);\n  border: 1px solid rgba(148, 163, 184, 0.35);\n}\n\n#ctm-inline-pdf-sheet.ctm-glass.ctm-dark .ctm-inline-pdf-btn {\n  background: rgba(51, 65, 85, 0.55);\n  border: 1px solid rgba(255, 255, 255, 0.2);\n}\n\n.ctm-inline-pdf-zoombar {\n  flex: 0 0 auto;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  gap: 10px;\n  padding: 6px 10px;\n  background: rgba(241, 245, 249, 0.85);\n  border-bottom: 1px solid #e2e8f0;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark .ctm-inline-pdf-zoombar {\n  background: rgba(17, 24, 39, 0.72);\n  border-bottom-color: #2d3748;\n}\n\n.ctm-inline-pdf-zbtn {\n  border: 1px solid #cbd5e1;\n  border-radius: 8px;\n  background: #ffffff;\n  color: #0f172a;\n  font-size: 13px;\n  font-weight: 700;\n  padding: 3px 12px;\n  cursor: pointer;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark .ctm-inline-pdf-zbtn {\n  background: #263042;\n  color: #f1f5f9;\n  border-color: #475569;\n}\n\n.ctm-inline-pdf-zlabel {\n  font-size: 12px;\n  font-weight: 700;\n  min-width: 44px;\n  text-align: center;\n}\n\n.ctm-inline-pdf-pages {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: auto;\n  background: rgba(229, 231, 235, 0.78);\n  padding: 10px 8px 24px;\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 10px;\n  -webkit-overflow-scrolling: touch;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark .ctm-inline-pdf-pages {\n  background: rgba(17, 24, 39, 0.7);\n}\n\n.ctm-inline-pdf-pages canvas {\n  display: block;\n  background: #ffffff;\n  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);\n}\n\n.ctm-inline-pdf-status {\n  font-size: 13px;\n  color: #475569;\n  padding: 24px 12px;\n  text-align: center;\n}\n\n#ctm-inline-pdf-sheet.ctm-dark .ctm-inline-pdf-status {\n  color: #94a3b8;\n}\n\n/* =========================================================\n   課題の一言メモ＆ピン留め固定（ライト / ダーク / Liquid Glass 対応）\n   ========================================================= */\n.ctm-type-pill.ctm-type-pinned {\n  background: #fef3c7 !important;\n  color: #b45309 !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-type-pill.ctm-type-pinned {\n  background: rgba(245, 158, 11, 0.24) !important;\n  color: #fcd34d !important;\n}\n\n.ctm-card.ctm-card-pinned {\n  border-color: rgba(245, 158, 11, 0.55) !important;\n  box-shadow: 0 2px 10px rgba(245, 158, 11, 0.12);\n}\n\n.ctm-icon-btn.ctm-pin-active {\n  background: #fef3c7 !important;\n  border-color: #f59e0b !important;\n  color: #b45309 !important;\n}\n\n#ctm-sheet.ctm-dark .ctm-icon-btn.ctm-pin-active {\n  background: rgba(245, 158, 11, 0.22) !important;\n  border-color: rgba(251, 191, 36, 0.55) !important;\n  color: #fde68a !important;\n}\n\n.ctm-pinned-section-heading {\n  cursor: default !important;\n}\n\n.ctm-task-note-box {\n  display: block;\n  width: 100%;\n  margin-top: 7px;\n  padding: 6px 9px;\n  border-radius: 8px;\n  border: 1px solid rgba(59, 130, 246, 0.28);\n  background: rgba(239, 246, 255, 0.9);\n  color: #1e3a8a;\n  font-size: 12px;\n  line-height: 1.45;\n  text-align: left;\n  white-space: pre-wrap;\n  word-break: break-word;\n  cursor: pointer;\n}\n\n#ctm-sheet.ctm-dark .ctm-task-note-box {\n  border-color: rgba(96, 165, 250, 0.35);\n  background: rgba(30, 58, 138, 0.28);\n  color: #dbeafe;\n}\n\n#ctm-note-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: 2147483645;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 16px;\n  background: rgba(15, 23, 42, 0.52);\n}\n\n#ctm-note-modal {\n  width: min(440px, 100%);\n  border-radius: 18px;\n  padding: 16px;\n  background: #ffffff;\n  color: #0f172a;\n  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.28);\n}\n\n#ctm-note-modal.ctm-dark {\n  background: #181d27;\n  color: #f1f5f9;\n  border: 1px solid #334155;\n}\n\n#ctm-note-modal.ctm-glass {\n  background: rgba(248, 251, 255, 0.88) !important;\n  backdrop-filter: blur(24px) saturate(185%);\n  -webkit-backdrop-filter: blur(24px) saturate(185%);\n  border: 1.5px solid rgba(255, 255, 255, 0.85) !important;\n}\n\n#ctm-note-modal.ctm-glass.ctm-dark {\n  background: rgba(15, 23, 42, 0.86) !important;\n  border: 1.5px solid rgba(255, 255, 255, 0.22) !important;\n}\n\n#ctm-note-modal.ctm-glass.ctm-dark .ctm-icon-btn {\n  background-color: rgba(30, 41, 59, 0.78) !important;\n  color: #f1f5f9 !important;\n  border-color: rgba(255, 255, 255, 0.22) !important;\n}\n\n.ctm-note-textarea {\n  width: 100%;\n  box-sizing: border-box;\n  border-radius: 10px;\n  border: 1px solid #cbd5e1;\n  background: #f8fafc;\n  color: #0f172a;\n  font-size: 14px;\n  line-height: 1.5;\n  padding: 10px 12px;\n  resize: vertical;\n  font-family: inherit;\n}\n\n#ctm-note-modal.ctm-dark .ctm-note-textarea {\n  border-color: #475569;\n  background: #0f172a;\n  color: #f1f5f9;\n}\n\n.ctm-note-modal-actions {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  margin-top: 12px;\n}\n\n/* メニューヘッダーのコンパクトアイコンボタン（Gemini / 📢 / ↺ / ↩） */\n.ctm-header-actions {\n  gap: 6px !important;\n}\n\n.ctm-icon-btn.ctm-header-compact-btn {\n  display: inline-flex !important;\n  align-items: center;\n  justify-content: center;\n  width: 34px;\n  min-width: 34px;\n  height: 34px;\n  padding: 0 !important;\n  font-size: 16px;\n  line-height: 1;\n  border-radius: 10px;\n}\n\n.ctm-icon-btn.ctm-header-compact-btn svg {\n  display: block;\n  width: 17px;\n  height: 17px;\n}\n\n/* 更新ボタン回転アニメーション */\n@keyframes ctm-spin-ccw {\n  from { transform: rotate(0deg); }\n  to { transform: rotate(-360deg); }\n}\n\n#ctm-refresh-btn.ctm-spinning {\n  animation: ctm-spin-ccw 0.75s linear infinite;\n}\n";

  const DEFAULT_NOTIFY_SETTINGS = {
    enabled: true,
    notifyNewAssignments: true,
    syncIntervalHours: 6, // デフォルト: 6時間おき
    themeMode: "auto",    // auto | light | dark
    liquidGlassEnabled: true, // Liquid Glass UI の ON / OFF（テーマとは独立）
    portalTarget: "nagoya", // nagoya | gifu（ヘッダー学士帽アイコンのリンク先）
    showAe3Button: true, // ヘッダー鉛筆アイコン（AE3）の表示/非表示
    offsetsMinutes: [1440, 180, 60], // デフォルト: 24時間前 / 3時間前 / 1時間前
  };

  const SYNC_INTERVAL_OPTIONS = [
    { hours: 1, label: "1時間おき" },
    { hours: 3, label: "3時間おき" },
    { hours: 6, label: "6時間おき（初期設定）" },
    { hours: 12, label: "12時間おき" },
    { hours: 24, label: "24時間おき" },
    { hours: 0, label: "オフ（定期同期しない）" },
  ];

  const PRESET_OFFSETS = [
    { minutes: 4320, label: "3日前" },
    { minutes: 1440, label: "24時間前" },
    { minutes: 720, label: "12時間前" },
    { minutes: 360, label: "6時間前" },
    { minutes: 180, label: "3時間前" },
    { minutes: 60, label: "1時間前" },
    { minutes: 30, label: "30分前" },
  ];

  // =========================================================
  // 状態管理
  // =========================================================
  const state = {
    sites: {},         // { [siteId]: { id, title, url } }
    favoriteSiteIds: [], // TACT お気に入り登録済みの siteId 一覧
    tasks: [],         // [{ id, siteId, courseTitle, type, title, dueMs, url }]
    toolUrlCache: {},  // { [siteId]: { assignment?: string, quiz?: string } }
    doneMap: loadJSON(STORAGE_KEYS.DONE, {}),
    notifySettings: loadNotifySettings(),
    scheduledCount: 0,
    updateInfo: null,  // { hasUpdate, currentVersion, latestVersion, downloadUrl, releaseNotes, errorMessage }
    updateCheckedOnce: false,
    updateStatusText: "",
    remoteNotices: [], // GitHub から取得した有効なリモートお知らせ一覧
    dismissedNoticeIds: loadJSON(STORAGE_KEYS.DISMISSED_NOTICES, {}),
    taskNotes: loadJSON(STORAGE_KEYS.TASK_NOTES, {}),
    pinnedTasks: loadJSON(STORAGE_KEYS.PINNED_TASKS, {}),
    pinnedPdfs: loadJSON(STORAGE_KEYS.PINNED_PDFS, {}),
    selectedPdfFolder: "__ALL__",
    collapsedPdfFolders: {}, // { [folderName]: true }
    editingPdfFolderId: null,
    pdfSelectMode: false,
    selectedPdfIds: {},
    bulkMoveOpen: false,
    activeTab: "all",  // all | assignment | quiz | done | pdfs | settings
    lastUpdated: 0,
    isLoading: false,
    isOpen: false,
  };

  function loadNotifySettings() {
    const saved = loadJSON(STORAGE_KEYS.SETTINGS, null);
    if (!saved || !Array.isArray(saved.offsetsMinutes)) {
      return {
        enabled: DEFAULT_NOTIFY_SETTINGS.enabled,
        notifyNewAssignments: DEFAULT_NOTIFY_SETTINGS.notifyNewAssignments,
        syncIntervalHours: DEFAULT_NOTIFY_SETTINGS.syncIntervalHours,
        themeMode: DEFAULT_NOTIFY_SETTINGS.themeMode,
        liquidGlassEnabled: DEFAULT_NOTIFY_SETTINGS.liquidGlassEnabled,
        tactPdfInSheet: false,
        sheetMaxHeightPct: 0,
        portalTarget: DEFAULT_NOTIFY_SETTINGS.portalTarget,
        showAe3Button: DEFAULT_NOTIFY_SETTINGS.showAe3Button,
        offsetsMinutes: [...DEFAULT_NOTIFY_SETTINGS.offsetsMinutes],
      };
    }
    const rawHours = Number(saved.syncIntervalHours);
    const syncIntervalHours =
      Number.isFinite(rawHours) && rawHours >= 0 ? rawHours : DEFAULT_NOTIFY_SETTINGS.syncIntervalHours;
    const rawSheetMax = Number(saved.sheetMaxHeightPct);
    const sheetMaxHeightPct =
      Number.isFinite(rawSheetMax) && rawSheetMax >= 80 && rawSheetMax <= 99 ? rawSheetMax : 0;
    const tactPdfInSheet = Boolean(saved.tactPdfInSheet);
    const portalTarget = saved.portalTarget === "gifu" ? "gifu" : "nagoya";
    const showAe3Button = saved.showAe3Button !== false;
    // 旧実験設定 (glass-auto / glass-light / glass-dark) からの自動移行もサポート
    let rawTheme = String(saved.themeMode || "auto");
    let migratedGlass =
      typeof saved.liquidGlassEnabled === "boolean"
        ? saved.liquidGlassEnabled
        : DEFAULT_NOTIFY_SETTINGS.liquidGlassEnabled;
    if (rawTheme.startsWith("glass-")) {
      migratedGlass = true;
      rawTheme = rawTheme.replace("glass-", "");
    }
    const themeMode = ["auto", "light", "dark"].includes(rawTheme) ? rawTheme : "auto";
    return {
      enabled: saved.enabled !== false,
      notifyNewAssignments: saved.notifyNewAssignments !== false,
      syncIntervalHours,
      themeMode,
      liquidGlassEnabled: migratedGlass,
      tactPdfInSheet,
      sheetMaxHeightPct,
      portalTarget,
      showAe3Button,
      offsetsMinutes: saved.offsetsMinutes
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n > 0),
    };
  }

  // N択（2択・3択）ガラススライダーの左右ドラッグ操作ヘルパー
  function attachGlassSliderGesture(sliderEl, thumbEl, getIndex, onPreviewIndex, onCommitIndex, count = 2) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startIdx = 0;
    let currentPos = 0;
    let segWidth = 60;
    const maxIdx = Math.max(1, count - 1);

    sliderEl.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) return;
      dragging = true;
      moved = false;
      startX = e.touches[0].clientX;
      startIdx = Math.max(0, Math.min(maxIdx, getIndex()));
      currentPos = startIdx;
      segWidth = Math.max(32, (sliderEl.clientWidth - 8) / count);
      thumbEl.classList.add("ctm-thumb-sliding");
      thumbEl.style.transition = "transform 0.12s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.16s ease, background 0.16s ease";
      thumbEl.style.transform = `translate3d(${currentPos * 100}%, 0, 0) scale(1.07, 1.18)`;
    }, { passive: true });

    sliderEl.addEventListener("touchmove", (e) => {
      if (!dragging || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      if (Math.abs(dx) > 5) {
        moved = true;
        if (e.cancelable) e.preventDefault();
      }
      if (!moved) return;
      thumbEl.style.transition = "box-shadow 0.16s ease, background 0.16s ease";
      currentPos = Math.max(0, Math.min(maxIdx, startIdx + dx / segWidth));
      thumbEl.style.transform = `translate3d(${currentPos * 100}%, 0, 0) scale(1.09, 1.22)`;
      if (typeof onPreviewIndex === "function") {
        onPreviewIndex(Math.round(currentPos));
      }
    }, { passive: false });

    const finish = () => {
      if (!dragging) return;
      dragging = false;
      thumbEl.classList.remove("ctm-thumb-sliding");
      thumbEl.style.transition = "";
      thumbEl.style.transform = "";
      if (moved) {
        sliderEl.setAttribute("data-ctm-just-slid", "1");
        setTimeout(() => sliderEl.removeAttribute("data-ctm-just-slid"), 220);
        const nextIdx = Math.max(0, Math.min(maxIdx, Math.round(currentPos)));
        onCommitIndex(nextIdx);
      }
    };

    sliderEl.addEventListener("touchend", finish);
    sliderEl.addEventListener("touchcancel", finish);
  }

  function isLightRgbBackground(bgStr) {
    if (!bgStr || bgStr === "transparent") return false;
    const m = bgStr.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/);
    if (!m) return false;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (a < 0.35) return false;
    // 白〜極薄グレー (RGB すべて 210 以上) を検出
    return r >= 210 && g >= 210 && b >= 210;
  }

  let autoDarkCheckedEls = new WeakSet();

  function syncAutoDarkWhiteElements(isDark) {
    if (!isDark) {
      autoDarkCheckedEls = new WeakSet();
      document.querySelectorAll('[data-ctm-auto-dark="1"]').forEach((el) => {
        el.removeAttribute("data-ctm-auto-dark");
      });
      return;
    }
    const candidates = document.querySelectorAll(
      "header, nav, section, article, aside, main, div, ul, ol, li, dl, dt, dd, p, h1, h2, h3, h4, h5, h6, a, button, span, label, form, table, caption, thead, tbody, tr, td, th, fieldset, legend"
    );
    candidates.forEach((el) => {
      if (autoDarkCheckedEls.has(el)) return;
      autoDarkCheckedEls.add(el);
      if (
        el.id === "ctm-fab" ||
        el.id === "ctm-backdrop" ||
        el.id === "ctm-sheet" ||
        el.id === "ctm-inline-pdf-sheet" ||
        el.id === "ctm-news-backdrop" ||
        el.id === "ctm-glass-backdrop" ||
        el.id === "ctm-ios-update-backdrop" ||
        el.id === "ctm-manual-task-backdrop" ||
        el.id === "ctm-local-pdf-backdrop" ||
        el.id === "ctm-note-backdrop" ||
        el.closest("#ctm-fab, #ctm-sheet, #ctm-inline-pdf-sheet, #ctm-news-backdrop, #ctm-glass-backdrop, #ctm-ios-update-backdrop, #ctm-manual-task-backdrop, #ctm-local-pdf-backdrop, #ctm-note-backdrop") ||
        el.classList.contains("ctm-course-highlighted") ||
        el.classList.contains("ctm-course-badge") ||
        el.classList.contains("ctm-star-btn") ||
        el.closest(".Mrphs-headerLogo, .Mrphs-topHeader, #headerMax")
      ) {
        return;
      }
      if (el.getAttribute("data-ctm-auto-dark") === "1") return;
      try {
        const bg = window.getComputedStyle(el).backgroundColor;
        if (isLightRgbBackground(bg)) {
          el.setAttribute("data-ctm-auto-dark", "1");
        }
      } catch (_) {
      }
    });
  }

  function syncIframeDarkTheme(isDark) {
    const iframes = document.querySelectorAll("iframe");
    iframes.forEach((frame) => {
      try {
        const doc = frame.contentDocument;
        if (!doc || !doc.documentElement) return;
        let styleEl = doc.getElementById("ctm-iframe-dark-style");
        if (isDark) {
          if (!styleEl) {
            styleEl = doc.createElement("style");
            styleEl.id = "ctm-iframe-dark-style";
            styleEl.textContent =
              "html,body,.portletBody,div,section,article,nav,ul,ol,li,table,tr,td,th{background-color:#1a1f2b!important;background-image:none!important;color:#e5e7eb!important;border-color:#2d3748!important;}" +
              "a{color:#93c5fd!important;background-color:transparent!important;}" +
              ".navIntraTool,.navIntraTool li,.navIntraTool li span,.navIntraTool li a,.nav-tabs,.nav-tabs li,.nav-tabs li a{background-color:#263042!important;background-image:none!important;color:#f8fafc!important;border-color:#475569!important;}" +
              "input,textarea,select,button,.button,.btn{background-color:#263042!important;background-image:none!important;color:#f8fafc!important;border-color:#475569!important;}";
            (doc.head || doc.documentElement).appendChild(styleEl);
          }
        } else {
          if (styleEl) styleEl.remove();
          const iframeEarly = doc.getElementById("ctm-early-dark");
          if (iframeEarly) iframeEarly.remove();
          doc.documentElement.classList.remove("ctm-page-dark");
        }
      } catch (_) {
        // クロスオリジン iframe はスキップ
      }
    });
  }

  function applyTheme() {
    const mode = state.notifySettings.themeMode || "auto";
    const prefersDark =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isGlass = Boolean(state.notifySettings.liquidGlassEnabled);
    const isDark = mode === "dark" || (mode === "auto" && prefersDark);

    // 先行ダークシールド(#ctm-early-dark)が有効なまま getComputedStyle を測ると
    // 本来白い要素を検出できなくなるため、同一同期フレーム内で一時無効化してスキャンし、
    // 1フレームも白く見せずに正式なダークスタイルへ引き継ぐ
    const earlyDarkStyle = document.getElementById("ctm-early-dark");
    if (earlyDarkStyle) {
      earlyDarkStyle.disabled = true;
    }

    // TACT ページ本体＆同一オリジン iframe（お知らせ・本日のメッセージ等）もダークモードに連動
    document.documentElement.classList.toggle("ctm-page-dark", isDark);
    document.documentElement.classList.toggle("ctm-glass-active", isGlass);
    syncIframeDarkTheme(isDark);
    syncAutoDarkWhiteElements(isDark);

    if (earlyDarkStyle) {
      earlyDarkStyle.remove();
    }
    if (window.AndroidTactBridge && typeof window.AndroidTactBridge.setDarkThemeActive === "function") {
      try {
        window.AndroidTactBridge.setDarkThemeActive(isDark);
      } catch (_) {
      }
    }
    if (window.AndroidTactBridge && typeof window.AndroidTactBridge.setLiquidGlassEnabled === "function") {
      try {
        window.AndroidTactBridge.setLiquidGlassEnabled(isGlass);
      } catch (_) {
      }
    }

    const fab = document.getElementById("ctm-fab");
    if (fab) {
      fab.classList.toggle("ctm-glass", isGlass);
      fab.classList.toggle("ctm-dark", isDark);
    }
    const backdrop = document.getElementById("ctm-backdrop");
    if (backdrop) {
      backdrop.classList.toggle("ctm-glass-backdrop", isGlass);
    }
    const sheet = document.getElementById("ctm-sheet");
    if (sheet) {
      sheet.classList.toggle("ctm-glass", isGlass);
      sheet.classList.toggle("ctm-dark", isDark);
    }
    const newsModal = document.getElementById("ctm-news-modal");
    if (newsModal) {
      newsModal.classList.toggle("ctm-glass", isGlass);
      newsModal.classList.toggle("ctm-dark", isDark);
    }
    const glassModal = document.getElementById("ctm-glass-modal");
    if (glassModal) {
      glassModal.classList.toggle("ctm-glass", isGlass);
      glassModal.classList.toggle("ctm-dark", isDark);
    }
    const inlinePdfSheet = document.getElementById("ctm-inline-pdf-sheet");
    if (inlinePdfSheet) {
      inlinePdfSheet.classList.toggle("ctm-glass", isGlass);
      inlinePdfSheet.classList.toggle("ctm-dark", isDark);
    }
    const iosUpdateModal = document.getElementById("ctm-ios-update-modal");
    if (iosUpdateModal) {
      iosUpdateModal.classList.toggle("ctm-glass", isGlass);
      iosUpdateModal.classList.toggle("ctm-dark", isDark);
    }
    const manualTaskModal = document.getElementById("ctm-manual-task-modal");
    if (manualTaskModal) {
      manualTaskModal.classList.toggle("ctm-glass", isGlass);
      manualTaskModal.classList.toggle("ctm-dark", isDark);
    }
    const localPdfModal = document.getElementById("ctm-local-pdf-modal");
    if (localPdfModal) {
      localPdfModal.classList.toggle("ctm-glass", isGlass);
      localPdfModal.classList.toggle("ctm-dark", isDark);
    }
    updateTabLens();
  }

  let tabLensMoveTimer = null;
  function updateTabLens(animatePop = false) {
    const tabsEl = document.getElementById("ctm-tabs");
    const lens = document.getElementById("ctm-tab-lens");
    if (!tabsEl || !lens) return;
    const activeBtn = tabsEl.querySelector(".ctm-tab.ctm-active");
    if (!activeBtn) return;
    lens.style.width = `${activeBtn.offsetWidth}px`;
    lens.style.setProperty("--ctm-lens-x", `${activeBtn.offsetLeft}px`);
    if (animatePop) {
      lens.classList.add("ctm-lens-moving");
      if (tabLensMoveTimer) clearTimeout(tabLensMoveTimer);
      tabLensMoveTimer = setTimeout(() => {
        lens.classList.remove("ctm-lens-moving");
      }, 280);
    }
  }

  function hasNativeNotificationPermission() {
    if (!window.AndroidTactBridge || typeof window.AndroidTactBridge.hasNotificationPermission !== "function") {
      return true;
    }
    try {
      return Boolean(window.AndroidTactBridge.hasNotificationPermission());
    } catch (_) {
      return true;
    }
  }

  function compareSemver(a, b) {
    const pa = String(a || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va !== vb) return va - vb;
    }
    return 0;
  }

  async function checkIosUpdate(silent) {
    if (window.AndroidTactBridge) return;
    const now = Date.now();
    if (silent) {
      const cached = loadJSON(STORAGE_KEYS.IOS_UPDATE_CACHE, null);
      if (cached && cached.checkedAt && now - cached.checkedAt < 6 * 60 * 60 * 1000) {
        if (cached.latestVersion && compareSemver(cached.latestVersion, SCRIPT_VERSION) > 0) {
          state.updateInfo = {
            hasUpdate: true,
            currentVersion: SCRIPT_VERSION,
            latestVersion: cached.latestVersion,
            downloadUrl: IOS_USERSCRIPT_DOWNLOAD_URL,
            isIos: true,
          };
          if (state.isOpen) renderTaskList();
        }
        return;
      }
    }

    try {
      const res = await fetch(GITHUB_LATEST_RELEASE_API, {
        method: "GET",
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const latestVer = String(data.tag_name || "").replace(/^v/i, "").trim();
      if (!latestVer) throw new Error("tag_name empty");

      saveJSON(STORAGE_KEYS.IOS_UPDATE_CACHE, {
        checkedAt: now,
        latestVersion: latestVer,
      });

      const hasUpdate = compareSemver(latestVer, SCRIPT_VERSION) > 0;
      state.updateInfo = {
        hasUpdate,
        currentVersion: SCRIPT_VERSION,
        latestVersion: latestVer,
        downloadUrl: IOS_USERSCRIPT_DOWNLOAD_URL,
        isIos: true,
      };
      if (!silent) {
        state.updateStatusText = hasUpdate
          ? `新しいバージョン v${latestVer} が利用可能です（現在: v${SCRIPT_VERSION}）`
          : `最新版です（v${SCRIPT_VERSION}）`;
      }
      if (state.isOpen) {
        renderTaskList();
      }
    } catch (_) {
      if (!silent) {
        state.updateStatusText = `自動確認できませんでした（現在: v${SCRIPT_VERSION}）。下の「手順を見る」から最新版を取得できます。`;
        if (state.isOpen && state.activeTab === "settings") {
          const listEl = document.getElementById("ctm-list");
          if (listEl) renderNotifySettings(listEl);
        }
      }
    }
  }

  // =========================================================
  // リモートお知らせ機能（GitHub の docs/remote-notice.json を 3 時間キャッシュ付きで取得）
  // =========================================================
  function getEffectiveCurrentVersion() {
    if (window.AndroidTactBridge && typeof window.AndroidTactBridge.getAppVersion === "function") {
      try {
        const v = window.AndroidTactBridge.getAppVersion();
        if (v) return String(v).trim();
      } catch (_) {
      }
    }
    return SCRIPT_VERSION;
  }

  function filterActiveRemoteNotices(rawList) {
    if (!Array.isArray(rawList)) return [];
    const currentPlatform = window.AndroidTactBridge ? "android" : "ios";
    const currentVer = getEffectiveCurrentVersion();
    return rawList.filter((n) => {
      if (!n || n.active !== true || !n.id || !n.title) return false;
      const plat = String(n.platform || "all").toLowerCase();
      if (plat !== "all" && plat !== currentPlatform) return false;
      if (n.maxVersion && compareSemver(currentVer, String(n.maxVersion)) > 0) return false;
      return true;
    });
  }

  async function fetchRemoteNotices(force = false) {
    const now = Date.now();
    if (!force) {
      const cached = loadJSON(STORAGE_KEYS.REMOTE_NOTICE_CACHE, null);
      if (cached && cached.fetchedAt && now - cached.fetchedAt < 3 * 60 * 60 * 1000 && Array.isArray(cached.notices)) {
        state.remoteNotices = filterActiveRemoteNotices(cached.notices);
        if (state.isOpen) renderTaskList();
        return;
      }
    }
    try {
      const res = await fetch(`${REMOTE_NOTICE_URL}?t=${Math.floor(now / 60000)}`, {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      const raw = Array.isArray(data?.notices) ? data.notices : [];
      saveJSON(STORAGE_KEYS.REMOTE_NOTICE_CACHE, { fetchedAt: now, notices: raw });
      state.remoteNotices = filterActiveRemoteNotices(raw);
      if (state.isOpen) renderTaskList();
    } catch (_) {
      // オフライン・通信エラー時は静かに無視
    }
  }

  function createRemoteNoticeBanners() {
    const active = (state.remoteNotices || []).filter((n) => !state.dismissedNoticeIds[n.id]);
    if (active.length === 0) return null;

    const frag = document.createDocumentFragment();
    active.forEach((notice) => {
      const level = ["info", "warning", "danger"].includes(notice.level) ? notice.level : "info";
      const box = document.createElement("div");
      box.className = `ctm-remote-banner ctm-remote-${level}`;

      const head = document.createElement("div");
      head.className = "ctm-remote-banner-head";
      const title = document.createElement("p");
      title.className = "ctm-remote-banner-title";
      const icon = level === "danger" ? "🚨" : level === "warning" ? "⚠️" : "📡";
      title.textContent = `${icon} ${notice.title}`;
      head.appendChild(title);

      if (notice.dismissible !== false) {
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "ctm-remote-close-btn";
        closeBtn.setAttribute("aria-label", "このお知らせを閉じる");
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", () => {
          state.dismissedNoticeIds[notice.id] = true;
          saveJSON(STORAGE_KEYS.DISMISSED_NOTICES, state.dismissedNoticeIds);
          renderTaskList();
        });
        head.appendChild(closeBtn);
      }
      box.appendChild(head);

      if (notice.body) {
        const body = document.createElement("p");
        body.className = "ctm-remote-banner-desc";
        body.textContent = notice.body;
        box.appendChild(body);
      }

      if (notice.linkUrl && /^https?:\/\//i.test(notice.linkUrl)) {
        const link = document.createElement("a");
        link.className = "ctm-remote-link";
        link.href = notice.linkUrl;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = notice.linkText || "詳細を見る →";
        box.appendChild(link);
      }

      frag.appendChild(box);
    });
    return frag;
  }

  function createUpdateBannerIfNeeded() {
    if (!state.updateInfo || !state.updateInfo.hasUpdate) {
      return null;
    }
    const info = state.updateInfo;
    const banner = document.createElement("div");
    banner.className = "ctm-update-banner";

    if (!window.AndroidTactBridge) {
      // iOS / Userscript 版専用バナー
      banner.innerHTML = `
        <p class="ctm-update-banner-title">🆕 新しいバージョン（v${info.latestVersion}）があります</p>
        <p class="ctm-update-banner-desc">現在: v${info.currentVersion} → 最新: v${info.latestVersion}\nSafari から最新ファイルを保存してアップデートできます。</p>
        <button type="button" class="ctm-primary-btn" id="ctm-ios-open-update-guide-btn">アップデート方法を見る</button>
      `;
      banner.querySelector("#ctm-ios-open-update-guide-btn").addEventListener("click", () => {
        openIosUpdateGuideModal();
      });
      return banner;
    }

    banner.innerHTML = `
      <p class="ctm-update-banner-title">🆕 新しいバージョン（v${info.latestVersion}）があります</p>
      <p class="ctm-update-banner-desc">現在: v${info.currentVersion} → 最新: v${info.latestVersion}\nアプリ内でそのままダウンロードして上書き更新できます。</p>
      <button type="button" class="ctm-primary-btn" id="ctm-install-update-btn">ダウンロードして更新</button>
    `;
    banner.querySelector("#ctm-install-update-btn").addEventListener("click", () => {
      try {
        window.AndroidTactBridge.downloadAndInstallUpdate(info.downloadUrl, info.latestVersion);
      } catch (_) {
        // 無視
      }
    });
    return banner;
  }

  function createPermissionBannerIfNeeded() {
    if (!window.AndroidTactBridge || hasNativeNotificationPermission()) {
      return null;
    }
    const banner = document.createElement("div");
    banner.className = "ctm-perm-banner";
    banner.innerHTML = `
      <p class="ctm-perm-banner-title">⚠️ 通知の権限がオフになっています</p>
      <p class="ctm-perm-banner-desc">締切リマインドや新着課題の通知を受け取るには、アプリの通知権限を許可してください。</p>
      <button type="button" class="ctm-warn-btn" id="ctm-request-perm-btn">通知を許可する</button>
    `;
    banner.querySelector("#ctm-request-perm-btn").addEventListener("click", () => {
      try {
        if (typeof window.AndroidTactBridge.requestOrOpenNotificationSettings === "function") {
          window.AndroidTactBridge.requestOrOpenNotificationSettings();
        }
      } catch (_) {
        // 無視
      }
    });
    return banner;
  }

  function saveNotifySettings() {
    saveJSON(STORAGE_KEYS.SETTINGS, state.notifySettings);
  }

  function formatOffsetLabel(minutes) {
    if (minutes >= 1440 && minutes % 1440 === 0) return `${minutes / 1440}日前`;
    if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}時間前`;
    return `${minutes}分前`;
  }

  // =========================================================
  // ユーティリティ
  // =========================================================
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {
      // プライベートブラウジング等の容量制限は無視
    }
  }

  function injectStyleIfNeeded() {
    if (document.getElementById("ctm-inline-style")) return;
    if (!INJECTED_CSS || INJECTED_CSS === "/*__CTM_INLINE_CSS__*/") return;
    const style = document.createElement("style");
    style.id = "ctm-inline-style";
    style.textContent = INJECTED_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function getUrgencyLevel(dueMs, nowMs) {
    if (!dueMs || Number.isNaN(dueMs)) return "normal";
    const diff = dueMs - nowMs;
    if (diff < 0) return "none";
    if (diff <= URGENCY_THRESHOLDS.DANGER) return "danger";
    if (diff <= URGENCY_THRESHOLDS.WARNING) return "warning";
    if (diff <= URGENCY_THRESHOLDS.SOON) return "soon";
    return "normal";
  }

  function formatRemaining(dueMs, nowMs) {
    const diff = dueMs - nowMs;
    if (diff <= 0) return "締切終了";
    const minutes = Math.floor(diff / 60000);
    if (minutes < 60) return `あと${minutes}分`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `あと${hours}時間`;
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    if (days < 7 && remHours > 0) return `あと${days}日${remHours}時間`;
    return `あと${days}日`;
  }

  function formatDateTime(ms) {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "日時不明";
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const w = ["日", "月", "火", "水", "木", "金", "土"][d.getDay()];
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${m}/${day}(${w}) ${hh}:${mm}`;
  }

  function parseSakaiTime(field) {
    if (!field) return null;
    if (typeof field === "number") {
      // 秒単位 (10桁) かミリ秒単位 (13桁) かを判定
      return field < 1e12 ? field * 1000 : field;
    }
    if (typeof field === "string") {
      const parsed = Date.parse(field);
      return Number.isNaN(parsed) ? null : parsed;
    }
    if (typeof field === "object") {
      if (typeof field.time === "number") return field.time;
      if (typeof field.epochSecond === "number") return field.epochSecond * 1000;
      if (typeof field.display === "string") {
        const parsed = Date.parse(field.display);
        return Number.isNaN(parsed) ? null : parsed;
      }
    }
    return null;
  }

  function extractSiteIdFromHref(href) {
    if (!href) return null;
    // 科目トップ (/portal/site/<siteId>) のみを対象にし、/tool/ や /page/ などのツールリンクを除外
    const match = href.match(/\/portal\/site\/([^/?#]+)\/?(?:[?#].*)?$/);
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    // ホーム (マイワークスペース) は除外
    if (id.startsWith("~") || id === "!gateway") return null;
    return id;
  }

  // =========================================================
  // API 通信・データ取得 (モックフック対応)
  // =========================================================
  async function fetchJson(path) {
    // ローカルテスト用モックが定義されていればそれを返す
    if (typeof window.__CTM_MOCK_FETCH__ === "function") {
      return window.__CTM_MOCK_FETCH__(path);
    }
    const res = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${path}`);
    }
    return res.json();
  }

  // 同時実行数を制限して各サイトの小テストを取得するヘルパー
  async function mapWithConcurrency(items, limit, worker) {
    const results = [];
    let index = 0;
    async function run() {
      while (index < items.length) {
        const current = index++;
        try {
          const val = await worker(items[current]);
          results.push(val);
        } catch (_) {
          // 個別サイトの権限エラー等はスキップ
        }
      }
    }
    const workers = Array.from({ length: Math.min(limit, items.length) }, run);
    await Promise.all(workers);
    return results;
  }

  // DOM 上から現在表示されている科目一覧を収集
  function collectSitesFromDOM() {
    const found = {};
    const links = document.querySelectorAll('a[href*="/portal/site/"]');
    links.forEach((a) => {
      const href = a.getAttribute("href");
      const siteId = extractSiteIdFromHref(href);
      if (!siteId) return;
      const title =
        (a.getAttribute("title") || a.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
      if (!found[siteId] || (title && title.length > found[siteId].title.length)) {
        found[siteId] = {
          id: siteId,
          title: title || siteId,
          url: `${location.origin}/portal/site/${encodeURIComponent(siteId)}`,
        };
      }
    });
    return found;
  }

  async function fetchSites() {
    const domSites = collectSitesFromDOM();
    try {
      const data = await fetchJson("/direct/site.json?_limit=200");
      const list = data.site_collection || [];
      list.forEach((s) => {
        if (!s.id || s.id.startsWith("~")) return;
        domSites[s.id] = {
          id: s.id,
          title: s.title || domSites[s.id]?.title || s.id,
          url: `${location.origin}/portal/site/${encodeURIComponent(s.id)}`,
        };
      });
    } catch (_) {
      // 未ログイン時や API 制限時は DOM のみ利用
    }
    return domSites;
  }

  // DOM 上のお気に入りバー・星付き講義からお気に入り siteId を収集
  function collectFavoriteSiteIdsFromDOM() {
    const ids = new Set();
    // 1. 上部お気に入りバー（PC/iPad 表示等）
    document.querySelectorAll('#linkNav .Mrphs-sitesNav__menuitem a[href*="/portal/site/"], .Mrphs-sitesNav__menu .Mrphs-sitesNav__menuitem a[href*="/portal/site/"]').forEach((a) => {
      const id = extractSiteIdFromHref(a.getAttribute("href"));
      if (id && !id.startsWith("~")) ids.add(id);
    });
    // 2. 講義サイト一覧モーダル内の星付き（お気に入り済み）サイト
    document.querySelectorAll(".fav-sites-entry").forEach((entry) => {
      const starred = entry.querySelector('.fa-star:not(.fa-star-o), .site-favorite-btn.selected, .site-favorite-btn[aria-checked="true"], .is-selected');
      if (!starred) return;
      const a = entry.querySelector('a[href*="/portal/site/"]');
      const id = a ? extractSiteIdFromHref(a.getAttribute("href")) : "";
      if (id && !id.startsWith("~")) ids.add(id);
    });
    return Array.from(ids);
  }

  // Sakai の公式お気に入り API (/portal/favorites/list) からお気に入り siteId 一覧を取得
  async function fetchFavoriteSiteIds() {
    const domFavs = collectFavoriteSiteIdsFromDOM();
    try {
      const data = await fetchJson("/portal/favorites/list");
      const apiList = Array.isArray(data?.favoriteSiteIds) ? data.favoriteSiteIds : [];
      const filtered = apiList.filter((id) => typeof id === "string" && id && !id.startsWith("~"));
      if (filtered.length > 0) {
        return Array.from(new Set(filtered));
      }
    } catch (_) {
      // API 未対応・エラー時は DOM から収集した一覧を利用
    }
    return domFavs;
  }

  // お気に入り登録されている講義のみを返す（お気に入りが 0 件のときだけ全講義へフォールバック）
  function getFavoriteSiteList() {
    const domFavs = collectFavoriteSiteIdsFromDOM();
    const favSet = new Set([
      ...(Array.isArray(state.favoriteSiteIds) ? state.favoriteSiteIds : []),
      ...domFavs,
    ]);
    const allSites = Object.entries(state.sites || {})
      .filter(([id]) => id && !id.startsWith("~"))
      .map(([id, s]) => ({ id, title: (s && s.title) || id }));

    const favOnly = favSet.size > 0 ? allSites.filter((s) => favSet.has(s.id)) : [];
    const target = favOnly.length > 0 ? favOnly : allSites;
    return target.sort((a, b) => a.title.localeCompare(b.title, "ja"));
  }

  function isTaskDone(task) {
    // ユーザーが手動でチェックを変更していればそちらを優先（再提出用に外すことも可能）
    if (Object.prototype.hasOwnProperty.call(state.doneMap, task.id)) {
      return Boolean(state.doneMap[task.id]);
    }
    return Boolean(task.autoSubmitted);
  }

  function extractSubmissionInfo(item) {
    const subs = Array.isArray(item.submissions) ? item.submissions : [];
    for (const sub of subs) {
      if (!sub || sub.draft) continue;
      const statusText = typeof sub.status === "string" ? sub.status : "";
      if (
        statusText.includes("開始されていません") ||
        statusText.includes("Not Started") ||
        statusText.includes("進行中") ||
        statusText.includes("In Progress")
      ) {
        continue;
      }
      const hasDate =
        (typeof sub.dateSubmittedEpochSeconds === "number" && sub.dateSubmittedEpochSeconds > 0) ||
        (typeof sub.dateSubmitted === "string" && sub.dateSubmitted.trim().length > 0);
      if (sub.userSubmission === true && hasDate) {
        return {
          autoSubmitted: true,
          submittedDate: sub.dateSubmitted || "",
        };
      }
    }
    return { autoSubmitted: false, submittedDate: "" };
  }

  async function fetchAssignments(sitesMap) {
    const tasks = [];
    const now = Date.now();
    try {
      const data = await fetchJson("/direct/assignment/my.json");
      const list = data.assignment_collection || [];
      list.forEach((item) => {
        if (item.draft) return;
        const dueMs =
          parseSakaiTime(item.dueTime) ||
          parseSakaiTime(item.dueTimeString) ||
          parseSakaiTime(item.closeTime);
        if (!dueMs || dueMs < now) return;
        const siteId = item.context || "";
        const course = sitesMap[siteId];
        const subInfo = extractSubmissionInfo(item);
        tasks.push({
          id: `asgn_${item.id || item.entityId || `${siteId}_${item.title}`}`,
          siteId,
          courseTitle: course ? course.title : siteId || "科目不明",
          type: "assignment",
          title: item.title || "無題の課題",
          dueMs,
          autoSubmitted: subInfo.autoSubmitted,
          submittedDate: subInfo.submittedDate,
          url: course
            ? course.url
            : `${location.origin}/portal/site/${encodeURIComponent(siteId)}`,
        });
      });
    } catch (_) {
      // フォールバック: サイトごとに個別取得
      const siteIds = Object.keys(sitesMap);
      const perSite = await mapWithConcurrency(siteIds, 4, async (siteId) => {
        const data = await fetchJson(`/direct/assignment/site/${encodeURIComponent(siteId)}.json`);
        return (data.assignment_collection || []).map((item) => ({ item, siteId }));
      });
      perSite.flat().forEach(({ item, siteId }) => {
        if (item.draft) return;
        const dueMs = parseSakaiTime(item.dueTime) || parseSakaiTime(item.dueTimeString);
        if (!dueMs || dueMs < now) return;
        const course = sitesMap[siteId];
        const subInfo = extractSubmissionInfo(item);
        tasks.push({
          id: `asgn_${item.id || item.entityId || `${siteId}_${item.title}`}`,
          siteId,
          courseTitle: course ? course.title : siteId,
          type: "assignment",
          title: item.title || "無題の課題",
          dueMs,
          autoSubmitted: subInfo.autoSubmitted,
          submittedDate: subInfo.submittedDate,
          url: course ? course.url : `${location.origin}/portal/site/${encodeURIComponent(siteId)}`,
        });
      });
    }
    return tasks;
  }

  async function fetchQuizzes(sitesMap) {
    const tasks = [];
    const now = Date.now();
    const siteIds = Object.keys(sitesMap);
    if (siteIds.length === 0) return tasks;

    const perSite = await mapWithConcurrency(siteIds, 4, async (siteId) => {
      const data = await fetchJson(`/direct/sam_pub/context/${encodeURIComponent(siteId)}.json`);
      return (data.sam_pub_collection || []).map((item) => ({ item, siteId }));
    });

    perSite.flat().forEach(({ item, siteId }) => {
      const dueMs =
        parseSakaiTime(item.dueDate) ||
        parseSakaiTime(item.retractDate);
      if (!dueMs || dueMs < now) return;
      // 公開開始前の小テストは除外
      const startMs = parseSakaiTime(item.startDate);
      if (startMs && startMs > now) return;

      const course = sitesMap[siteId];
      tasks.push({
        id: `quiz_${item.publishedAssessmentId || item.id || `${siteId}_${item.title}`}`,
        siteId,
        courseTitle: course ? course.title : siteId,
        type: "quiz",
        title: item.title || "無題の小テスト",
        dueMs,
        url: course ? course.url : `${location.origin}/portal/site/${encodeURIComponent(siteId)}`,
      });
    });

    return tasks;
  }

  function detectDomLoggedInUserId() {
    try {
      if (window.portal && window.portal.user && window.portal.user.id) {
        return String(window.portal.user.id).trim();
      }
      // ログアウトボタン・ユーザーメニュー・講義サイトリンクが存在すればログイン済みと判定
      if (
        document.querySelector('#loginLink1[href*="logout"], a[href*="/portal/logout"], .Mrphs-userNav__submenuitem--logout') ||
        document.querySelector('a[href*="/portal/site/"]')
      ) {
        return "dom_authenticated";
      }
    } catch (_) {
    }
    return null;
  }

  async function fetchCurrentUserId() {
    if (typeof window.__CTM_MOCK_FETCH__ === "function") {
      return "mock_user";
    }
    try {
      // キャッシュされた未ログイン応答を返されないよう毎回タイムスタンプ付き＆no-store で問い合わせ
      const session = await fetchJson(`/direct/session/current.json?_=${Date.now()}`);
      if (session && typeof session.userId === "string" && session.userId.trim().length > 0) {
        return session.userId.trim();
      }
    } catch (_) {
    }
    return detectDomLoggedInUserId();
  }

  function isConstrainedNetwork() {
    try {
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (conn) {
        if (conn.saveData) return true;
        const et = String(conn.effectiveType || "").toLowerCase();
        if (et === "slow-2g" || et === "2g" || et === "3g") return true;
      }
    } catch (_) {
    }
    try {
      if (window.AndroidTactBridge && typeof window.AndroidTactBridge.isCellularNetwork === "function") {
        return Boolean(window.AndroidTactBridge.isCellularNetwork());
      }
    } catch (_) {
    }
    return false;
  }

  function getEffectiveCacheTtl() {
    // モバイル回線・低速制限時はキャッシュ有効時間を延長して API 通信量を大幅削減
    if (isConstrainedNetwork()) {
      return {
        ASSIGNMENT: 15 * 60 * 1000, // 15分
        QUIZ: 30 * 60 * 1000,       // 30分
        SITES: 60 * 60 * 1000,      // 60分
      };
    }
    return CACHE_TTL_MS;
  }

  async function loadAllData(forceRefresh = false) {
    if (state.isLoading) return;
    const now = Date.now();
    const ttl = getEffectiveCacheTtl();
    const refreshBtn = document.getElementById("ctm-refresh-btn");

    if (forceRefresh) {
      setStatusMessage("TACT から最新データを取得しています...");
      if (refreshBtn) refreshBtn.classList.add("ctm-spinning");
    }

    // まずログイン状態を確認（未ログイン画面では取得もキャッシュ保存もしない）
    const userId = await fetchCurrentUserId();
    if (!userId) {
      if (refreshBtn) refreshBtn.classList.remove("ctm-spinning");
      state.tasks = mergeAndSortTasks([], []);
      setStatusMessage("TACT にログインすると課題・小テストが自動で読み込まれます。");
      applyAllUI();
      return;
    }

    const cache = loadJSON(STORAGE_KEYS.CACHE, null);
    const isSameUserCache = Boolean(cache && cache.userId === userId);

    // 同一ユーザーのキャッシュが有効なら即座に反映
    if (
      !forceRefresh &&
      isSameUserCache &&
      cache.sites &&
      Object.keys(cache.sites).length > 0 &&
      Array.isArray(cache.assignments) &&
      Array.isArray(cache.quizzes) &&
      now - cache.assignmentFetchedAt < ttl.ASSIGNMENT &&
      now - cache.quizFetchedAt < ttl.QUIZ
    ) {
      state.sites = { ...cache.sites, ...collectSitesFromDOM() };
      state.favoriteSiteIds = Array.isArray(cache.favoriteSiteIds)
        ? cache.favoriteSiteIds
        : collectFavoriteSiteIdsFromDOM();
      state.tasks = mergeAndSortTasks(cache.assignments, cache.quizzes);
      state.lastUpdated = Math.max(cache.assignmentFetchedAt, cache.quizFetchedAt);
      setStatusMessage("");
      applyAllUI();
      return;
    }

    state.isLoading = true;
    setStatusMessage("TACT から課題・小テストを取得しています...");

    try {
      const hasCachedSites = isSameUserCache && cache.sites && Object.keys(cache.sites).length > 0;
      const needSites =
        forceRefresh || !hasCachedSites || now - (cache.sitesFetchedAt || 0) >= ttl.SITES;
      const sites = needSites ? await fetchSites() : { ...cache.sites, ...collectSitesFromDOM() };
      const favoriteSiteIds =
        needSites || !Array.isArray(cache?.favoriteSiteIds)
          ? await fetchFavoriteSiteIds()
          : cache.favoriteSiteIds;
      const sitesFetchedAt = needSites ? now : cache.sitesFetchedAt;

      const needAssignments =
        forceRefresh || !hasCachedSites || now - (cache.assignmentFetchedAt || 0) >= ttl.ASSIGNMENT;
      const assignments = needAssignments ? await fetchAssignments(sites) : cache.assignments;
      const assignmentFetchedAt = needAssignments ? now : cache.assignmentFetchedAt;

      const needQuizzes =
        forceRefresh || !hasCachedSites || now - (cache.quizFetchedAt || 0) >= ttl.QUIZ;
      const quizzes = needQuizzes ? await fetchQuizzes(sites) : cache.quizzes;
      const quizFetchedAt = needQuizzes ? now : cache.quizFetchedAt;

      state.sites = sites;
      state.favoriteSiteIds = favoriteSiteIds;
      state.tasks = mergeAndSortTasks(assignments, quizzes);
      state.lastUpdated = now;

      saveJSON(STORAGE_KEYS.CACHE, {
        userId,
        sites,
        favoriteSiteIds,
        assignments,
        quizzes,
        sitesFetchedAt,
        assignmentFetchedAt,
        quizFetchedAt,
      });
      setStatusMessage("");
    } catch (err) {
      console.warn("[Comfortable TACT Mobile] 取得エラー:", err);
      setStatusMessage("データ取得に失敗しました。右上の「更新」を押してください。");
    } finally {
      state.isLoading = false;
      if (refreshBtn) refreshBtn.classList.remove("ctm-spinning");
      applyAllUI();
    }
  }

  function loadManualTasks() {
    const raw = loadJSON(STORAGE_KEYS.MANUAL_TASKS, []);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((t) => t && typeof t.id === "string" && typeof t.title === "string" && Number.isFinite(Number(t.dueMs)))
      .map((t) => ({
        id: t.id,
        type: "assignment",
        isManual: true,
        siteId: String(t.siteId || ""),
        courseTitle: String(t.courseTitle || "その他"),
        title: String(t.title),
        dueMs: Number(t.dueMs),
        url: t.siteId ? `/portal/site/${encodeURIComponent(t.siteId)}` : "",
        autoSubmitted: false,
      }));
  }

  function saveManualTasks(list) {
    saveJSON(STORAGE_KEYS.MANUAL_TASKS, list);
  }

  function refreshTasksWithManual() {
    const serverOnly = state.tasks.filter((t) => !t.isManual);
    const asgns = serverOnly.filter((t) => t.type !== "quiz");
    const quizzes = serverOnly.filter((t) => t.type === "quiz");
    state.tasks = mergeAndSortTasks(asgns, quizzes);
    applyAllUI();
  }

  function mergeAndSortTasks(assignments, quizzes) {
    const map = new Map();
    [...assignments, ...quizzes, ...loadManualTasks()].forEach((t) => {
      map.set(t.id, t);
    });
    return Array.from(map.values()).sort((a, b) => a.dueMs - b.dueMs);
  }

  // =========================================================
  // 科目一覧への色付け処理 (レスポンシブ / モバイル対応)
  // =========================================================
  function computeSiteUrgencyMap() {
    const now = Date.now();
    const map = {}; // { [siteId]: { level, nearestDueMs, count } }

    state.tasks.forEach((task) => {
      if (isTaskDone(task)) return;
      if (!task.siteId) return;
      const level = getUrgencyLevel(task.dueMs, now);
      if (level === "none") return;

      const prev = map[task.siteId];
      if (!prev) {
        map[task.siteId] = { level, nearestDueMs: task.dueMs, count: 1 };
      } else {
        prev.count += 1;
        if (task.dueMs < prev.nearestDueMs) {
          prev.nearestDueMs = task.dueMs;
          prev.level = level;
        } else if (LEVEL_PRIORITY[level] > LEVEL_PRIORITY[prev.level]) {
          prev.level = level;
        }
      }
    });

    return map;
  }

  function highlightCourseLists() {
    const urgencyMap = computeSiteUrgencyMap();
    const now = Date.now();

    // Sakai モバイル / PC 両方の科目一覧リンクを幅広く対象にする
    const selectors = [
      '.Mrphs-sitesNav__menuitem a[href*="/portal/site/"]',
      '.fav-sites-entry a[href*="/portal/site/"]',
      '#selectSiteModal a[href*="/portal/site/"]',
      '#otherSitesCategorWrap a[href*="/portal/site/"]',
      '.site-list a[href*="/portal/site/"]',
      '.otherSitesCategorList a[href*="/portal/site/"]',
      '[data-ctm-course-list] a[href*="/portal/site/"]',
    ];

    const links = document.querySelectorAll(selectors.join(","));
    links.forEach((link) => {
      // ボトムシート内のリンクは除外
      if (link.closest("#ctm-sheet")) return;

      // ツールメニュー（カレンダー・授業資料・フォーラム等）のリンクは除外し、科目トップのみ対象にする
      const href = link.getAttribute("href");
      const siteId = extractSiteIdFromHref(href);
      if (!siteId) return;

      // 色付け対象のコンテナ（li 要素があれば li、なければ a 自身）
      const container =
        link.closest("li.fav-sites-entry, li.Mrphs-sitesNav__menuitem, li.otherSitesCategorList__item, li") ||
        link;

      // 既存クラスを一旦クリア
      container.classList.remove(
        "ctm-course-highlighted",
        "ctm-course-danger",
        "ctm-course-warning",
        "ctm-course-soon",
        "ctm-course-normal"
      );

      // 既存バッジを削除
      const oldBadge = link.querySelector(".ctm-course-badge");
      if (oldBadge) oldBadge.remove();

      const info = urgencyMap[siteId];
      if (!info) return;

      container.classList.add("ctm-course-highlighted", `ctm-course-${info.level}`);

      const badge = document.createElement("span");
      badge.className = `ctm-course-badge ctm-level-${info.level}`;
      badge.textContent = `${formatRemaining(info.nearestDueMs, now)} (${info.count})`;
      link.appendChild(badge);
    });
  }

  // =========================================================
  // ボトムシート & FAB UI
  // =========================================================
  function ensureUI() {
    if (document.getElementById("ctm-fab")) return;

    // 1. フローティングボタン (FAB)
    const fab = document.createElement("button");
    fab.id = "ctm-fab";
    fab.type = "button";
    fab.setAttribute("aria-label", "課題・小テスト一覧を開く");
    fab.innerHTML = `<span>課題一覧</span><span id="ctm-fab-count">0</span>`;
    fab.addEventListener("click", () => toggleSheet(true));
    document.body.appendChild(fab);

    // 2. 背景オーバーレイ
    const backdrop = document.createElement("div");
    backdrop.id = "ctm-backdrop";
    backdrop.addEventListener("click", () => toggleSheet(false));
    document.body.appendChild(backdrop);

    // 3. ボトムシート本体
    const sheet = document.createElement("section");
    sheet.id = "ctm-sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", "TACT 課題・小テスト一覧");
    sheet.innerHTML = `
      <div class="ctm-sheet-handle-area" id="ctm-sheet-handle-area">
        <div class="ctm-sheet-handle"></div>
      </div>
      <div class="ctm-sheet-header" id="ctm-sheet-header">
        <div class="ctm-sheet-title-wrap">
          <h2 class="ctm-sheet-title">課題・小テスト一覧</h2>
          <span class="ctm-sheet-updated" id="ctm-updated-label">読み込み待機中</span>
        </div>
        <div class="ctm-header-actions">
          ${
            window.AndroidTactBridge && typeof window.AndroidTactBridge.openGeminiSheet === "function"
              ? '<button type="button" class="ctm-icon-btn ctm-header-compact-btn" id="ctm-gemini-btn" title="Gemini" aria-label="Geminiを開く"><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><defs><linearGradient id="ctm-gemini-grad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#4285F4"/><stop offset="55%" stop-color="#9B72CB"/><stop offset="100%" stop-color="#D96570"/></linearGradient></defs><path fill="url(#ctm-gemini-grad)" d="M12 2C12.35 7.2 16.8 11.65 22 12C16.8 12.35 12.35 16.8 12 22C11.65 16.8 7.2 12.35 2 12C7.2 11.65 11.65 7.2 12 2Z"/></svg></button>'
              : ""
          }
          <button type="button" class="ctm-icon-btn ctm-header-compact-btn" id="ctm-news-btn" title="お知らせ" aria-label="お知らせ">📢</button>
          <button type="button" class="ctm-icon-btn ctm-header-compact-btn" id="ctm-refresh-btn" title="更新" aria-label="更新">↺</button>
          <button type="button" class="ctm-icon-btn ctm-header-compact-btn" id="ctm-close-btn" title="閉じる" aria-label="閉じる">↩</button>
        </div>
      </div>
      <div class="ctm-status-bar" id="ctm-status-bar"></div>
      <div class="ctm-tabs" id="ctm-tabs">
        <div class="ctm-tab-lens" id="ctm-tab-lens"></div>
        <button type="button" class="ctm-tab ctm-active" data-tab="all">すべて</button>
        <button type="button" class="ctm-tab" data-tab="assignment">課題</button>
        <button type="button" class="ctm-tab" data-tab="quiz">小テスト</button>
        <button type="button" class="ctm-tab" data-tab="done">完了済み</button>
        <button type="button" class="ctm-tab" data-tab="pdfs">📚資料</button>
        <button type="button" class="ctm-tab" data-tab="settings">⚙️設定</button>
      </div>
      <div class="ctm-list" id="ctm-list"></div>
    `;
    document.body.appendChild(sheet);

    // イベント登録
    const geminiBtn = document.getElementById("ctm-gemini-btn");
    if (geminiBtn) {
      geminiBtn.addEventListener("click", () => {
        try {
          window.AndroidTactBridge.openGeminiSheet();
        } catch (_) {
        }
      });
    }
    document.getElementById("ctm-close-btn").addEventListener("click", () => toggleSheet(false));
    document.getElementById("ctm-refresh-btn").addEventListener("click", () => loadAllData(true));
    document.getElementById("ctm-news-btn").addEventListener("click", () => openNewsModal(0));
    setupSheetHandleDrag(sheet);
    setupSheetHorizontalSwipe();
    setupTabBarGlassSlide();
    document.getElementById("ctm-tabs").addEventListener("click", (e) => {
      const tabsEl = document.getElementById("ctm-tabs");
      if (tabsEl && tabsEl.getAttribute("data-ctm-just-slid") === "1") return;
      const btn = e.target.closest(".ctm-tab");
      if (!btn) return;
      activateTab(btn.getAttribute("data-tab"));
    });
  }

  // タブバー上のガラスレンズを直接指でスライド（左右端に達したら裏のタブバーを自動スクロール）
  function setupTabBarGlassSlide() {
    const tabsEl = document.getElementById("ctm-tabs");
    if (!tabsEl) return;

    let tracking = false;
    let sliding = false;
    let startX = 0;
    let startY = 0;
    let lastClientX = 0;
    let tabMetrics = [];
    let barRect = null;
    let baseLensWidth = 60;
    let hoveredIdx = -1;
    let edgeRafId = 0;

    const stopEdgeScroll = () => {
      if (edgeRafId) {
        cancelAnimationFrame(edgeRafId);
        edgeRafId = 0;
      }
    };

    const updateLensAtClientX = (clientX) => {
      const lens = document.getElementById("ctm-tab-lens");
      if (!lens || !barRect || tabMetrics.length === 0) return;

      const localX = clientX - barRect.left;
      const firstM = tabMetrics[0];
      const lastM = tabMetrics[tabMetrics.length - 1];
      const rawContentX = localX + tabsEl.scrollLeft;
      const clampedX = Math.max(firstM.center, Math.min(lastM.center, rawContentX));

      // 最も近いタブを判定してリアルタイムに文字ハイライト
      let nearestIdx = 0;
      let minDist = Infinity;
      for (let i = 0; i < tabMetrics.length; i++) {
        const d = Math.abs(clampedX - tabMetrics[i].center);
        if (d < minDist) {
          minDist = d;
          nearestIdx = i;
        }
      }
      if (nearestIdx !== hoveredIdx) {
        hoveredIdx = nearestIdx;
        tabMetrics.forEach((m, i) => {
          m.el.classList.toggle("ctm-active", i === nearestIdx);
        });
      }

      // 隣り合うタブの間で幅も滑らかに線形補間し、GPU (translate3d + scale) のみで描画
      let targetWidth = tabMetrics[nearestIdx].width;
      for (let i = 0; i < tabMetrics.length - 1; i++) {
        const a = tabMetrics[i];
        const b = tabMetrics[i + 1];
        if (clampedX >= a.center && clampedX <= b.center && b.center > a.center) {
          const t = (clampedX - a.center) / (b.center - a.center);
          targetWidth = a.width + (b.width - a.width) * t;
          break;
        }
      }

      const tx = clampedX - baseLensWidth * 0.5;
      const sx = Math.max(0.5, (targetWidth / baseLensWidth) * 1.10);
      lens.style.transform = `translate3d(${tx}px, 0, 0) scale(${sx}, 1.24)`;
    };

    const runEdgeScrollLoop = () => {
      edgeRafId = 0;
      if (!sliding || !barRect) return;
      const maxScroll = tabsEl.scrollWidth - tabsEl.clientWidth;
      if (maxScroll <= 0) return;

      const EDGE_ZONE = 48;
      const localX = lastClientX - barRect.left;
      let speed = 0;
      if (localX < EDGE_ZONE && tabsEl.scrollLeft > 0) {
        const ratio = Math.min(1, (EDGE_ZONE - localX) / EDGE_ZONE);
        speed = -(2.5 + ratio * 8.5);
      } else if (localX > barRect.width - EDGE_ZONE && tabsEl.scrollLeft < maxScroll) {
        const ratio = Math.min(1, (localX - (barRect.width - EDGE_ZONE)) / EDGE_ZONE);
        speed = 2.5 + ratio * 8.5;
      }

      if (speed !== 0) {
        tabsEl.scrollLeft = Math.max(0, Math.min(maxScroll, tabsEl.scrollLeft + speed));
        updateLensAtClientX(lastClientX);
        edgeRafId = requestAnimationFrame(runEdgeScrollLoop);
      }
    };

    tabsEl.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) return;
      if (!state.notifySettings || !state.notifySettings.liquidGlassEnabled) {
        tracking = false;
        return;
      }
      const btns = Array.from(tabsEl.querySelectorAll(".ctm-tab"));
      if (btns.length === 0) return;

      tracking = true;
      sliding = false;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      lastClientX = startX;
      barRect = tabsEl.getBoundingClientRect();
      if (!barRect || barRect.width <= 0) {
        tracking = false;
        return;
      }
      tabMetrics = btns.map((el) => ({
        el,
        name: el.getAttribute("data-tab"),
        left: el.offsetLeft,
        width: el.offsetWidth,
        center: el.offsetLeft + el.offsetWidth * 0.5,
      }));
      hoveredIdx = tabMetrics.findIndex((m) => m.name === state.activeTab);
      const lens = document.getElementById("ctm-tab-lens");
      const lensW = lens ? parseFloat(lens.style.width) : 0;
      baseLensWidth =
        Number.isFinite(lensW) && lensW > 10
          ? lensW
          : (tabMetrics[Math.max(0, hoveredIdx)]?.width || 60);
    }, { passive: true });

    tabsEl.addEventListener("touchmove", (e) => {
      if (!tracking || e.touches.length !== 1) return;
      const curX = e.touches[0].clientX;
      const curY = e.touches[0].clientY;
      const dx = curX - startX;
      const dy = curY - startY;
      lastClientX = curX;

      if (!sliding) {
        if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
          tracking = false;
          return;
        }
        if (Math.abs(dx) >= 8) {
          sliding = true;
          const lens = document.getElementById("ctm-tab-lens");
          if (lens) {
            lens.classList.add("ctm-lens-moving");
            lens.style.transition = "none";
          }
        } else {
          return;
        }
      }

      if (e.cancelable) e.preventDefault();
      updateLensAtClientX(curX);
      if (!edgeRafId) {
        const localX = curX - barRect.left;
        if (localX < 48 || localX > barRect.width - 48) {
          edgeRafId = requestAnimationFrame(runEdgeScrollLoop);
        }
      }
    }, { passive: false });

    const finishTabSlide = () => {
      stopEdgeScroll();
      if (!tracking) return;
      const wasSliding = sliding;
      tracking = false;
      sliding = false;
      if (!wasSliding) return;

      tabsEl.setAttribute("data-ctm-just-slid", "1");
      setTimeout(() => tabsEl.removeAttribute("data-ctm-just-slid"), 260);

      const lens = document.getElementById("ctm-tab-lens");
      if (lens) {
        lens.classList.remove("ctm-lens-moving");
        lens.style.transition = "";
        lens.style.transform = "";
      }

      const target = hoveredIdx >= 0 ? tabMetrics[hoveredIdx] : null;
      if (target && target.name && target.name !== state.activeTab) {
        const prevIdx = tabMetrics.findIndex((m) => m.name === state.activeTab);
        const dir = prevIdx >= 0 ? (hoveredIdx > prevIdx ? "left" : "right") : "";
        activateTab(target.name, dir);
      } else {
        // 元のタブに戻った場合も綺麗に吸着
        tabMetrics.forEach((m) => {
          m.el.classList.toggle("ctm-active", m.name === state.activeTab);
        });
        updateTabLens(false);
      }
    };

    tabsEl.addEventListener("touchend", finishTabSlide);
    tabsEl.addEventListener("touchcancel", finishTabSlide);
  }

  function activateTab(tabName, slideDir = "") {
    const tabs = Array.from(document.querySelectorAll("#ctm-tabs .ctm-tab"));
    const targetBtn = tabs.find((el) => el.getAttribute("data-tab") === tabName);
    if (!targetBtn) return;

    state.activeTab = tabName;
    tabs.forEach((el) => {
      el.classList.toggle("ctm-active", el === targetBtn);
    });
    try {
      targetBtn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    } catch (_) {
    }
    updateTabLens(true);
    renderTaskList();

    const listEl = document.getElementById("ctm-list");
    if (listEl) {
      listEl.scrollTop = 0;
      if (slideDir === "left" || slideDir === "right") {
        listEl.classList.remove("ctm-slide-from-right", "ctm-slide-from-left");
        void listEl.offsetWidth;
        listEl.classList.add(slideDir === "left" ? "ctm-slide-from-right" : "ctm-slide-from-left");
      }
    }
  }

  function setupSheetHorizontalSwipe() {
    const listEl = document.getElementById("ctm-list");
    if (!listEl) return;

    let tracking = false;
    let lockedAxis = null; // "x" | "y" | null
    let startX = 0;
    let startY = 0;
    let lockOriginX = 0;
    let lastX = 0;
    let startTime = 0;
    let swipeTabBtns = [];
    let swipeTabMetrics = [];
    let swipeCurIdx = -1;
    let swipeListWidth = 360;

    const resetVisualDrag = (animateBack) => {
      const lens = document.getElementById("ctm-tab-lens");
      if (lens) {
        lens.classList.remove("ctm-lens-moving");
        lens.style.transition = "";
        lens.style.transform = "";
      }
      if (animateBack) {
        listEl.style.transition = "transform 0.28s cubic-bezier(0.34, 1.4, 0.64, 1)";
        listEl.style.transform = "translate3d(0px, 0, 0)";
        setTimeout(() => {
          listEl.style.transition = "";
          listEl.style.transform = "";
          listEl.style.willChange = "";
        }, 290);
        updateTabLens(false);
      } else {
        listEl.style.transition = "";
        listEl.style.transform = "";
        listEl.style.willChange = "";
      }
    };

    listEl.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) return;
      const target = e.target;
      // 設定タブ内のガラススライダーやカスタムピッカー、入力欄、保存資料の長押しドラッグ中は無効化
      if (
        (target && target.closest(".ctm-theme-slider, .ctm-icon-slider, .ctm-glass-toggle-slider, .ctm-picker, input, select, textarea")) ||
        document.querySelector(".ctm-pdf-card-dragging")
      ) {
        tracking = false;
        return;
      }
      tracking = true;
      lockedAxis = null;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      lockOriginX = startX;
      lastX = startX;
      startTime = Date.now();
      swipeTabBtns = Array.from(document.querySelectorAll("#ctm-tabs .ctm-tab"));
      // touchmove 中のレイアウト再計算を防ぐため座標・幅を事前キャッシュ
      swipeTabMetrics = swipeTabBtns.map((btn) => ({ left: btn.offsetLeft, width: btn.offsetWidth }));
      swipeCurIdx = swipeTabBtns.findIndex((el) => el.getAttribute("data-tab") === state.activeTab);
      swipeListWidth = listEl.clientWidth || 360;
    }, { passive: true });

    listEl.addEventListener("touchmove", (e) => {
      if (!tracking || e.touches.length !== 1) return;
      if (document.querySelector(".ctm-pdf-card-dragging")) {
        tracking = false;
        if (lockedAxis === "x") resetVisualDrag(true);
        lockedAxis = null;
        return;
      }
      const curX = e.touches[0].clientX;
      const curY = e.touches[0].clientY;
      const dx = curX - startX;
      const dy = curY - startY;
      lastX = curX;

      if (lockedAxis === null) {
        if (Math.abs(dy) > 14 && Math.abs(dy) >= Math.abs(dx)) {
          lockedAxis = "y";
          return;
        }
        // 少し横スワイプした段階（16px）で即座に指追従スライドを開始
        if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          lockedAxis = "x";
          lockOriginX = curX;
          listEl.style.transition = "none";
          listEl.style.willChange = "transform";
          const lens = document.getElementById("ctm-tab-lens");
          if (lens) {
            lens.classList.add("ctm-lens-moving");
            lens.style.transition = "none";
          }
        }
      }

      if (lockedAxis === "x") {
        if (e.cancelable) e.preventDefault();
        const effectiveDx = curX - lockOriginX;
        const canGoNext = effectiveDx < 0 && swipeCurIdx >= 0 && swipeCurIdx < swipeTabBtns.length - 1;
        const canGoPrev = effectiveDx > 0 && swipeCurIdx > 0;
        const hasTarget = canGoNext || canGoPrev;

        // 指の動きに合わせて中身を GPU コンポジットのみでリアルタイムスライド
        const visualShift = hasTarget ? effectiveDx * 0.82 : effectiveDx * 0.22;
        listEl.style.transform = `translate3d(${visualShift}px, 0, 0)`;

        // タブバーのガラスレンズも width を書き換えず transform(translate3d + scale) のみで連動＆拡大
        const lens = document.getElementById("ctm-tab-lens");
        const curM = swipeCurIdx >= 0 ? swipeTabMetrics[swipeCurIdx] : null;
        if (lens && curM && curM.width > 0) {
          if (hasTarget) {
            const targetM = swipeTabMetrics[canGoNext ? swipeCurIdx + 1 : swipeCurIdx - 1];
            const denom = Math.max(110, swipeListWidth * 0.46);
            const progress = Math.min(1, Math.abs(effectiveDx) / denom);
            const curCenter = curM.left + curM.width * 0.5;
            const targetCenter = targetM.left + targetM.width * 0.5;
            const interpCenter = curCenter + (targetCenter - curCenter) * progress;
            const interpWidth = curM.width + (targetM.width - curM.width) * progress;
            const tx = interpCenter - curM.width * 0.5;
            const sx = (interpWidth / curM.width) * 1.09;
            lens.style.transform = `translate3d(${tx}px, 0, 0) scale(${sx}, 1.20)`;
          } else {
            lens.style.transform = `translate3d(${curM.left + effectiveDx * 0.06}px, 0, 0) scale(1.04, 1.10)`;
          }
        }
      }
    }, { passive: false });

    const finishSwipe = () => {
      if (!tracking) return;
      const wasX = lockedAxis === "x";
      const effectiveDx = lastX - lockOriginX;
      const dt = Math.max(1, Date.now() - startTime);
      tracking = false;
      lockedAxis = null;

      if (!wasX) return;

      const shouldSwitch = Math.abs(effectiveDx) >= 44 || (Math.abs(effectiveDx) >= 22 && dt < 220);
      if (shouldSwitch && swipeCurIdx >= 0) {
        if (effectiveDx < 0 && swipeCurIdx < swipeTabBtns.length - 1) {
          resetVisualDrag(false);
          const nextName = swipeTabBtns[swipeCurIdx + 1].getAttribute("data-tab");
          if (nextName) activateTab(nextName, "left");
          return;
        }
        if (effectiveDx > 0 && swipeCurIdx > 0) {
          resetVisualDrag(false);
          const prevName = swipeTabBtns[swipeCurIdx - 1].getAttribute("data-tab");
          if (prevName) activateTab(prevName, "right");
          return;
        }
      }
      resetVisualDrag(true);
    };

    listEl.addEventListener("touchend", finishSwipe);
    listEl.addEventListener("touchcancel", () => {
      const wasX = lockedAxis === "x";
      tracking = false;
      lockedAxis = null;
      if (wasX) resetVisualDrag(true);
    });
  }

  function getAutoSheetMaxHeightPercent() {
    const w = window.innerWidth || document.documentElement.clientWidth || 390;
    const h = window.innerHeight || document.documentElement.clientHeight || 800;
    const aspect = w > 0 ? h / w : 1.8;
    if (aspect >= 1.9) return 97;
    if (aspect >= 1.6) return 94;
    return 92;
  }

  function resolveSheetMaxHeightRatio() {
    let pct = Number(state.notifySettings && state.notifySettings.sheetMaxHeightPct);
    if (!Number.isFinite(pct) || pct < 80 || pct > 99) {
      pct = getAutoSheetMaxHeightPercent();
    }
    return pct / 100;
  }

  function setupSheetHandleDrag(sheet) {
    const handleArea = document.getElementById("ctm-sheet-handle-area");
    const header = document.getElementById("ctm-sheet-header");
    const dragTargets = [handleArea, header].filter(Boolean);
    if (dragTargets.length === 0) return;

    let dragging = false;
    let startY = 0;
    let startHeight = 0;
    let dragMaxH = 0;
    let dragBaseOffset = 0;
    let currentOffset = 0;
    let lastY = 0;
    let lastTime = 0;
    let velocityY = 0;

    function onStart(clientY, target) {
      if (target && target.closest("button, a, input, select")) return;
      dragging = true;
      startY = clientY;
      lastY = clientY;
      lastTime = Date.now();
      velocityY = 0;
      const vh = window.innerHeight || 700;
      dragMaxH = Math.round(vh * resolveSheetMaxHeightRatio());
      startHeight = Math.min(dragMaxH, Math.round(sheet.getBoundingClientRect().height));
      // ドラッグ中は height を最大値で固定し、GPU の translate3d のみで上下移動（Reflow & ブラー再確保をゼロ化）
      dragBaseOffset = Math.max(0, dragMaxH - startHeight);
      currentOffset = dragBaseOffset;
      sheet.classList.add("ctm-sheet-dragging");
      sheet.style.height = `${dragMaxH}px`;
      sheet.style.transform = `translate3d(0, ${dragBaseOffset}px, 0)`;
    }

    function onMove(clientY, e) {
      if (!dragging) return;
      if (e && e.cancelable) e.preventDefault();

      const now = Date.now();
      const dt = Math.max(1, now - lastTime);
      velocityY = (clientY - lastY) / dt; // px/ms（下向きが正）
      lastY = clientY;
      lastTime = now;

      const deltaY = clientY - startY;
      currentOffset = Math.max(0, dragBaseOffset + deltaY);
      sheet.style.transform = `translate3d(0, ${currentOffset}px, 0)`;
    }

    function onEnd() {
      if (!dragging) return;
      dragging = false;

      const vh = window.innerHeight || 700;
      const visibleHeight = Math.max(0, dragMaxH - currentOffset);

      // 画面下側（28vh 未満）まで下げた、または下方向に勢いよくスワイプしたら閉じる
      if (visibleHeight < vh * 0.28 || (velocityY > 0.65 && lastY - startY > 60)) {
        sheet.classList.remove("ctm-sheet-dragging");
        sheet.style.transform = "";
        toggleSheet(false);
      } else {
        // 現在の高さでピタッと留める（transition 無効のまま 1 回だけ height 確定→次フレームでクラス解除）
        const clampedH = Math.min(dragMaxH, Math.max(Math.round(vh * 0.38), Math.round(visibleHeight)));
        sheet.style.height = `${clampedH}px`;
        sheet.style.transform = "";
        requestAnimationFrame(() => {
          sheet.classList.remove("ctm-sheet-dragging");
        });
      }
    }

    dragTargets.forEach((el) => {
      el.addEventListener("touchstart", (e) => {
        if (e.touches.length !== 1) return;
        onStart(e.touches[0].clientY, e.target);
      }, { passive: true });
      el.addEventListener("touchmove", (e) => {
        if (e.touches.length !== 1) return;
        onMove(e.touches[0].clientY, e);
      }, { passive: false });
      el.addEventListener("touchend", onEnd);
      el.addEventListener("touchcancel", onEnd);
    });
  }

  function syncNativeOverlayState() {
    if (!window.AndroidTactBridge || typeof window.AndroidTactBridge.setOverlayOpen !== "function") {
      return;
    }
    const newsOpen = Boolean(
      document.getElementById("ctm-news-backdrop")?.classList.contains("ctm-open")
    );
    const glassOpen = Boolean(
      document.getElementById("ctm-glass-backdrop")?.classList.contains("ctm-open")
    );
    const manualOpen = Boolean(
      document.getElementById("ctm-manual-task-backdrop")?.classList.contains("ctm-open")
    );
    const localPdfOpen = Boolean(
      document.getElementById("ctm-local-pdf-backdrop")?.classList.contains("ctm-open")
    );
    try {
      window.AndroidTactBridge.setOverlayOpen(Boolean(state.isOpen || newsOpen || glassOpen || manualOpen || localPdfOpen));
    } catch (_) {
    }
  }

  function toggleSheet(open) {
    state.isOpen = open;
    const backdrop = document.getElementById("ctm-backdrop");
    const sheet = document.getElementById("ctm-sheet");
    if (!backdrop || !sheet) return;
    if (open) {
      sheet.style.height = "78vh";
      sheet.style.transform = "";
    }
    backdrop.classList.toggle("ctm-open", open);
    sheet.classList.toggle("ctm-open", open);
    syncNativeOverlayState();
    if (open) {
      renderTaskList();
      requestAnimationFrame(updateTabLens);
    }
  }

  function setStatusMessage(msg) {
    const bar = document.getElementById("ctm-status-bar");
    if (!bar) return;
    bar.textContent = msg;
    bar.classList.toggle("ctm-visible", Boolean(msg));
  }

  function updateFab() {
    const fab = document.getElementById("ctm-fab");
    const countEl = document.getElementById("ctm-fab-count");
    if (!fab || !countEl) return;

    const now = Date.now();
    const pending = state.tasks.filter((t) => !isTaskDone(t) && t.dueMs > now);
    countEl.textContent = String(pending.length);

    fab.classList.remove("ctm-fab-danger", "ctm-fab-warning");
    if (pending.length > 0) {
      const topLevel = getUrgencyLevel(pending[0].dueMs, now);
      if (topLevel === "danger") fab.classList.add("ctm-fab-danger");
      else if (topLevel === "warning") fab.classList.add("ctm-fab-warning");
    }
  }

  async function resolveToolUrl(siteId, taskType, fallbackUrl) {
    if (!siteId) return fallbackUrl;
    const cached = state.toolUrlCache[siteId];
    if (cached && cached[taskType]) {
      return cached[taskType];
    }

    // 1. まず現在ページの DOM（科目展開メニュー等）からツールリンクを探す
    const encodedId = encodeURIComponent(siteId);
    const domLinks = document.querySelectorAll(
      `a[href*="/portal/site/${siteId}/tool/"], a[href*="/portal/site/${siteId}/page/"], a[href*="/portal/site/${encodedId}/tool/"], a[href*="/portal/site/${encodedId}/page/"]`
    );
    for (const a of domLinks) {
      const text = (a.textContent || "").trim();
      const href = a.getAttribute("href");
      if (!href) continue;
      if (taskType === "assignment" && (text === "課題" || text.includes("課題") || /assignment/i.test(text))) {
        state.toolUrlCache[siteId] = { ...(state.toolUrlCache[siteId] || {}), assignment: href };
        return href;
      }
      if (taskType === "quiz" && (text === "小テスト" || text.includes("テスト") || text.includes("クイズ") || /test|quiz/i.test(text))) {
        state.toolUrlCache[siteId] = { ...(state.toolUrlCache[siteId] || {}), quiz: href };
        return href;
      }
    }

    // 2. DOM にない場合は Sakai API (/direct/site/<siteId>/pages.json) からツールページ URL を取得
    try {
      const pages = await fetchJson(`/direct/site/${encodedId}/pages.json`);
      if (Array.isArray(pages)) {
        const result = { ...(state.toolUrlCache[siteId] || {}) };
        for (const page of pages) {
          const pageUrl =
            page.url ||
            (page.id ? `${location.origin}/portal/site/${encodedId}/page/${encodeURIComponent(page.id)}` : null);
          if (!pageUrl) continue;
          const tools = Array.isArray(page.tools) ? page.tools : [];
          const toolIds = tools.map((t) => String(t.toolId || "").toLowerCase());
          const pageTitle = String(page.title || "");

          if (
            !result.assignment &&
            (toolIds.some((id) => id.includes("assignment")) ||
              pageTitle.includes("課題") ||
              /assignment/i.test(pageTitle))
          ) {
            result.assignment = pageUrl;
          }
          if (
            !result.quiz &&
            (toolIds.some((id) => id.includes("samigo")) ||
              pageTitle.includes("小テスト") ||
              pageTitle.includes("テスト") ||
              /test|quiz/i.test(pageTitle))
          ) {
            result.quiz = pageUrl;
          }
        }
        state.toolUrlCache[siteId] = result;
        if (result[taskType]) {
          return result[taskType];
        }
      }
    } catch (_) {
      // API 未対応・通信エラー時は科目トップへフォールバック
    }

    return fallbackUrl;
  }

  function renderTaskList() {
    const listEl = document.getElementById("ctm-list");
    const updatedEl = document.getElementById("ctm-updated-label");
    if (!listEl) return;

    if (updatedEl && state.lastUpdated) {
      updatedEl.textContent = `最終更新: ${formatDateTime(state.lastUpdated)}`;
    }

    if (state.activeTab === "settings") {
      renderNotifySettings(listEl);
      return;
    }

    if (state.activeTab === "pdfs") {
      renderFavoritePdfs(listEl);
      return;
    }

    const now = Date.now();
    const filtered = state.tasks.filter((task) => {
      const isDone = isTaskDone(task);
      if (state.activeTab === "done") return isDone;
      if (isDone) return false;
      if (state.activeTab === "assignment") return task.type === "assignment";
      if (state.activeTab === "quiz") return task.type === "quiz";
      return true;
    });

    listEl.innerHTML = "";
    const topRemoteBanners = createRemoteNoticeBanners();
    if (topRemoteBanners) {
      listEl.appendChild(topRemoteBanners);
    }
    const topUpdateBanner = createUpdateBannerIfNeeded();
    if (topUpdateBanner) {
      listEl.appendChild(topUpdateBanner);
    }
    const topPermBanner = createPermissionBannerIfNeeded();
    if (topPermBanner && (state.notifySettings.enabled || state.notifySettings.notifyNewAssignments)) {
      listEl.appendChild(topPermBanner);
    }

    // 「すべて」「課題」タブでは TACT 外課題の手動追加ボタンを上部に表示
    if (state.activeTab === "all" || state.activeTab === "assignment") {
      const addBar = document.createElement("div");
      addBar.className = "ctm-add-task-bar";
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "ctm-add-task-btn";
      addBtn.textContent = "＋ 課題を手動追加（この端末のみ）";
      addBtn.addEventListener("click", () => openManualTaskModal(null));
      addBar.appendChild(addBtn);
      listEl.appendChild(addBar);
    }

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ctm-empty";
      empty.textContent = state.isLoading
        ? "読み込み中です..."
        : state.activeTab === "done"
          ? "完了済みのタスクはまだありません。"
          : "締切前の課題・小テストはありません 🎉";
      listEl.appendChild(empty);
      return;
    }

    // ピン留めされた課題を一覧の一番上に固定表示（元の締切順は維持）
    filtered.sort((a, b) => {
      const pa = state.pinnedTasks[a.id] ? 1 : 0;
      const pb = state.pinnedTasks[b.id] ? 1 : 0;
      return pb - pa;
    });

    filtered.forEach((task) => {
      const isDone = isTaskDone(task);
      const isPinned = Boolean(state.pinnedTasks[task.id]);
      const noteText = (state.taskNotes[task.id] || "").trim();
      const level = getUrgencyLevel(task.dueMs, now);

      const card = document.createElement("div");
      card.className = `ctm-card ctm-level-${level}${isDone ? " ctm-card-done" : ""}${isPinned ? " ctm-card-pinned" : ""}`;

      const check = document.createElement("input");
      check.type = "checkbox";
      check.className = "ctm-check";
      check.checked = isDone;
      check.setAttribute("aria-label", `${task.title} を完了にする`);
      check.addEventListener("change", () => {
        if (check.checked === Boolean(task.autoSubmitted)) {
          delete state.doneMap[task.id];
        } else {
          state.doneMap[task.id] = check.checked;
        }
        saveJSON(STORAGE_KEYS.DONE, state.doneMap);
        applyAllUI();
      });

      const body = document.createElement("div");
      body.className = "ctm-card-body";

      const meta = document.createElement("div");
      meta.className = "ctm-card-meta";

      if (isPinned) {
        const pinPill = document.createElement("span");
        pinPill.className = "ctm-type-pill ctm-type-pinned";
        pinPill.textContent = "📌 固定";
        meta.appendChild(pinPill);
      }

      const typePill = document.createElement("span");
      typePill.className = `ctm-type-pill${task.type === "quiz" ? " ctm-type-quiz" : ""}`;
      typePill.textContent = task.type === "quiz" ? "小テスト" : "課題";
      meta.appendChild(typePill);

      if (task.isManual) {
        const manualPill = document.createElement("span");
        manualPill.className = "ctm-type-pill ctm-type-manual";
        manualPill.textContent = "手動";
        meta.appendChild(manualPill);
      }

      if (task.autoSubmitted) {
        const subPill = document.createElement("span");
        subPill.className = "ctm-type-pill ctm-type-submitted";
        subPill.textContent = "提出済";
        meta.appendChild(subPill);
      }

      const courseName = document.createElement("span");
      courseName.className = "ctm-course-name";
      courseName.textContent = task.courseTitle;
      meta.appendChild(courseName);

      const titleLink = document.createElement("a");
      titleLink.className = "ctm-task-title";
      titleLink.href = task.url || "#";
      titleLink.textContent = task.title;
      titleLink.addEventListener("click", async (e) => {
        e.preventDefault();
        if (task.isManual && !task.siteId) {
          openManualTaskModal(task);
          return;
        }
        toggleSheet(false);
        const destUrl = await resolveToolUrl(task.siteId, task.type, task.url);
        location.href = destUrl;
      });

      const dueRow = document.createElement("div");
      dueRow.className = "ctm-due-row";

      const dueDate = document.createElement("span");
      dueDate.className = "ctm-due-date";
      dueDate.textContent = task.autoSubmitted && task.submittedDate
        ? `提出: ${task.submittedDate} / 締切: ${formatDateTime(task.dueMs)}`
        : `締切: ${formatDateTime(task.dueMs)}`;

      const remain = document.createElement("span");
      remain.className = `ctm-remain ctm-level-${level}`;
      remain.textContent = formatRemaining(task.dueMs, now);

      dueRow.appendChild(dueDate);
      dueRow.appendChild(remain);

      body.appendChild(meta);
      body.appendChild(titleLink);
      body.appendChild(dueRow);

      // 一言メモ表示（タップで編集可能）
      if (noteText) {
        const noteBox = document.createElement("button");
        noteBox.type = "button";
        noteBox.className = "ctm-task-note-box";
        noteBox.textContent = `📝 ${noteText}`;
        noteBox.addEventListener("click", () => openTaskNoteModal(task));
        body.appendChild(noteBox);
      }

      const taskActions = document.createElement("div");
      taskActions.className = "ctm-manual-actions";

      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = `ctm-icon-btn ctm-mini-btn${isPinned ? " ctm-pin-active" : ""}`;
      pinBtn.textContent = isPinned ? "📌 固定中" : "📌 ピン";
      pinBtn.addEventListener("click", () => {
        if (state.pinnedTasks[task.id]) {
          delete state.pinnedTasks[task.id];
        } else {
          state.pinnedTasks[task.id] = true;
        }
        saveJSON(STORAGE_KEYS.PINNED_TASKS, state.pinnedTasks);
        renderTaskList();
      });
      taskActions.appendChild(pinBtn);

      const noteBtn = document.createElement("button");
      noteBtn.type = "button";
      noteBtn.className = "ctm-icon-btn ctm-mini-btn";
      noteBtn.textContent = noteText ? "📝 メモ編集" : "📝 メモ";
      noteBtn.addEventListener("click", () => openTaskNoteModal(task));
      taskActions.appendChild(noteBtn);

      if (task.isManual) {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "ctm-icon-btn ctm-mini-btn";
        editBtn.textContent = "✏️ 編集";
        editBtn.addEventListener("click", () => openManualTaskModal(task));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "ctm-icon-btn ctm-mini-btn ctm-danger-text";
        delBtn.textContent = "削除";
        delBtn.addEventListener("click", () => {
          if (!window.confirm(`手動課題「${task.title}」を削除しますか？`)) return;
          const next = loadManualTasks().filter((t) => t.id !== task.id);
          saveManualTasks(next);
          if (state.doneMap[task.id] !== undefined) {
            delete state.doneMap[task.id];
            saveJSON(STORAGE_KEYS.DONE, state.doneMap);
          }
          if (state.taskNotes[task.id] !== undefined) {
            delete state.taskNotes[task.id];
            saveJSON(STORAGE_KEYS.TASK_NOTES, state.taskNotes);
          }
          if (state.pinnedTasks[task.id] !== undefined) {
            delete state.pinnedTasks[task.id];
            saveJSON(STORAGE_KEYS.PINNED_TASKS, state.pinnedTasks);
          }
          refreshTasksWithManual();
        });

        taskActions.appendChild(editBtn);
        taskActions.appendChild(delBtn);
      }

      body.appendChild(taskActions);

      card.appendChild(check);
      card.appendChild(body);
      listEl.appendChild(card);
    });
  }

  // =========================================================
  // 課題の一言メモ編集モーダル（ライト / ダーク / Liquid Glass 対応）
  // =========================================================
  function openTaskNoteModal(task) {
    const old = document.getElementById("ctm-note-backdrop");
    if (old) old.remove();

    const mode = state.notifySettings.themeMode || "auto";
    const prefersDark =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = mode === "dark" || (mode === "auto" && prefersDark);
    const isGlass = Boolean(state.notifySettings.liquidGlassEnabled);

    const backdrop = document.createElement("div");
    backdrop.id = "ctm-note-backdrop";
    backdrop.className = "ctm-modal-backdrop ctm-open";

    const modal = document.createElement("div");
    modal.id = "ctm-note-modal";
    modal.className = `ctm-modal-box${isDark ? " ctm-dark" : ""}${isGlass ? " ctm-glass" : ""}`;

    const currentNote = (state.taskNotes[task.id] || "").trim();
    modal.innerHTML = `
      <div class="ctm-modal-head">
        <h3 class="ctm-modal-title">📝 一言メモ</h3>
        <button type="button" class="ctm-icon-btn" id="ctm-note-close">閉じる</button>
      </div>
      <p class="ctm-settings-desc" id="ctm-note-task-title" style="margin:0 0 8px;font-weight:700;"></p>
      <textarea id="ctm-note-textarea" class="ctm-note-textarea" rows="3" maxlength="200" placeholder="例: 教科書 p.42 参照 / 途中まで下書き済み"></textarea>
      <div class="ctm-note-modal-actions">
        ${currentNote ? '<button type="button" class="ctm-icon-btn ctm-danger-text" id="ctm-note-delete">メモを削除</button>' : '<span></span>'}
        <button type="button" class="ctm-primary-btn" id="ctm-note-save">保存</button>
      </div>
    `;

    modal.querySelector("#ctm-note-task-title").textContent = task.title || "";
    const ta = modal.querySelector("#ctm-note-textarea");
    ta.value = currentNote;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const close = () => backdrop.remove();
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) close();
    });
    modal.querySelector("#ctm-note-close").addEventListener("click", close);

    setTimeout(() => {
      try { ta.focus(); } catch (_) {}
    }, 60);

    const delBtn = modal.querySelector("#ctm-note-delete");
    if (delBtn) {
      delBtn.addEventListener("click", () => {
        delete state.taskNotes[task.id];
        saveJSON(STORAGE_KEYS.TASK_NOTES, state.taskNotes);
        close();
        renderTaskList();
      });
    }

    modal.querySelector("#ctm-note-save").addEventListener("click", () => {
      const val = (ta.value || "").trim();
      if (val) {
        state.taskNotes[task.id] = val;
      } else {
        delete state.taskNotes[task.id];
      }
      saveJSON(STORAGE_KEYS.TASK_NOTES, state.taskNotes);
      close();
      renderTaskList();
    });
  }

  function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  // =========================================================
  // iOS / ブラウザ版 IndexedDB PDF ストア ＆ Android 共通ブリッジ
  // =========================================================
  const WebPdfStore = (function () {
    const DB_NAME = "ctm_web_pdfs_v1";
    const STORE_NAME = "pdfs";
    let dbPromise = null;

    function openDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) {
          dbPromise = null;
          reject(new Error("IndexedDB 非対応"));
          return;
        }
        const req = window.indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "id" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          dbPromise = null;
          reject(req.error || new Error("DB open error"));
        };
      });
      return dbPromise;
    }

    async function putBlob(id, blob) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put({ id, blob });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error("DB put error"));
      });
    }

    async function getBlob(id) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve(req.result ? req.result.blob : null);
        req.onerror = () => reject(req.error || new Error("DB get error"));
      });
    }

    async function deleteBlob(id) {
      try {
        const db = await openDb();
        await new Promise((resolve) => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).delete(id);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        });
      } catch (_) {
      }
    }

    async function isPdfBlob(blob) {
      if (!blob || blob.size < 5) return false;
      try {
        const buf = await blob.slice(0, 4).arrayBuffer();
        const bytes = new Uint8Array(buf);
        return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
      } catch (_) {
        return false;
      }
    }

    function loadMeta() {
      const list = loadJSON(STORAGE_KEYS.WEB_PDF_META, []);
      return Array.isArray(list) ? list : [];
    }

    function saveMeta(list) {
      saveJSON(STORAGE_KEYS.WEB_PDF_META, list);
    }

    function guessFolderFromUrl(pdfUrl) {
      const pdfMatch = String(pdfUrl || "").match(/\/access\/content\/(?:group|attachment)\/([^/]+)\//);
      const pdfSiteId = pdfMatch ? decodeURIComponent(pdfMatch[1]) : "";
      if (pdfSiteId && state.sites[pdfSiteId]?.title) {
        return state.sites[pdfSiteId].title;
      }
      const pageMatch = location.pathname.match(/\/portal\/site\/([^/?#]+)/);
      const curSiteId = pageMatch ? decodeURIComponent(pageMatch[1]) : "";
      if (curSiteId && state.sites[curSiteId]?.title) {
        return state.sites[curSiteId].title;
      }
      return "未分類";
    }

    return {
      getListJson() {
        return JSON.stringify(loadMeta());
      },
      openById(id) {
        if (state.notifySettings && state.notifySettings.tactPdfInSheet) {
          const item = loadMeta().find((it) => it.id === id);
          const fileName = (item && item.fileName) || "document.pdf";
          getBlob(id).then((blob) => {
            if (!blob) {
              window.alert("PDF データが見つかりませんでした（Safari の自動整理で消去された可能性があります）。");
              return;
            }
            const pdfBlob = blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" });
            toggleSheet(false);
            openTactInlinePdfSheet({ blob: pdfBlob, fileName, fromMenu: true });
          }).catch(() => {
            window.alert("PDF を開けませんでした。");
          });
          return;
        }
        // iOS Safari のポップアップブロックを避けるため同期フレーム内で先にタブを確保
        const popup = window.open("", "_blank");
        getBlob(id).then((blob) => {
          if (!blob) {
            if (popup && !popup.closed) popup.close();
            window.alert("PDF データが見つかりませんでした（Safari の自動整理で消去された可能性があります）。");
            return;
          }
          const pdfBlob = blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" });
          const blobUrl = URL.createObjectURL(pdfBlob);
          if (popup && !popup.closed) {
            popup.location.href = blobUrl;
          } else {
            window.location.href = blobUrl;
          }
          setTimeout(() => {
            try { URL.revokeObjectURL(blobUrl); } catch (_) {}
          }, 5 * 60 * 1000);
        }).catch(() => {
          if (popup && !popup.closed) popup.close();
          window.alert("PDF を開けませんでした。");
        });
      },
      updateFolder(id, newFolder) {
        const list = loadMeta();
        const item = list.find((it) => it.id === id);
        if (!item) return false;
        item.folderName = (newFolder || "").trim() || "未分類";
        saveMeta(list);
        return true;
      },
      reorderByIds(idsJson) {
        const list = loadMeta();
        if (list.length === 0) return false;
        try {
          const ids = JSON.parse(idsJson);
          if (!Array.isArray(ids)) return false;
          const map = new Map(list.map((it) => [it.id, it]));
          const reordered = [];
          const seen = new Set();
          ids.forEach((id) => {
            if (map.has(id) && !seen.has(id)) {
              reordered.push(map.get(id));
              seen.add(id);
            }
          });
          list.forEach((it) => {
            if (!seen.has(it.id)) {
              reordered.push(it);
              seen.add(it.id);
            }
          });
          saveMeta(reordered);
          return true;
        } catch (_) {
          return false;
        }
      },
      removeById(id) {
        const list = loadMeta();
        const next = list.filter((it) => it.id !== id);
        if (next.length === list.length) return false;
        saveMeta(next);
        deleteBlob(id);
        return true;
      },
      removeByUrl(url) {
        const list = loadMeta();
        const target = list.find((it) => it.sourceUrl === url);
        if (!target) return false;
        return this.removeById(target.id);
      },
      async saveFromUrl(url, fileName) {
        const list = loadMeta();
        if (list.some((it) => it.sourceUrl === url)) {
          window.__CTM_ON_PDF_SAVE_RESULT__ && window.__CTM_ON_PDF_SAVE_RESULT__(url, true);
          return;
        }
        try {
          const res = await fetch(url, { credentials: "include" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const valid = await isPdfBlob(blob);
          if (!valid) {
            window.alert("PDF ファイルではないため保存できません。");
            window.__CTM_ON_PDF_SAVE_RESULT__ && window.__CTM_ON_PDF_SAVE_RESULT__(url, false);
            return;
          }
          const id = `webpdf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          await putBlob(id, blob);
          const safeName = (fileName || "document.pdf").trim() || "document.pdf";
          const folderName = guessFolderFromUrl(url);
          const next = loadMeta();
          next.unshift({
            id,
            fileName: safeName,
            sourceUrl: url,
            folderName,
            savedAt: Date.now(),
            sizeBytes: blob.size,
          });
          saveMeta(next);
          window.__CTM_ON_PDF_SAVE_RESULT__ && window.__CTM_ON_PDF_SAVE_RESULT__(url, true);
        } catch (_) {
          window.alert("PDF の取得または保存に失敗しました。");
          window.__CTM_ON_PDF_SAVE_RESULT__ && window.__CTM_ON_PDF_SAVE_RESULT__(url, false);
        }
      },
      pickAndImportLocal(folderName) {
        const targetFolder = (folderName || "").trim() || "未分類";
        const oldInput = document.getElementById("ctm-web-pdf-file-input");
        if (oldInput) oldInput.remove();
        const input = document.createElement("input");
        input.id = "ctm-web-pdf-file-input";
        input.type = "file";
        input.accept = "application/pdf,.pdf";
        input.multiple = true;
        input.style.display = "none";
        document.body.appendChild(input);

        input.addEventListener("change", async () => {
          const files = Array.from(input.files || []);
          input.remove();
          if (files.length === 0) return;

          let ok = 0;
          let fail = 0;
          const meta = loadMeta();
          for (const file of files) {
            try {
              const valid = await isPdfBlob(file);
              if (!valid) {
                fail++;
                continue;
              }
              const id = `webpdf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
              await putBlob(id, file);
              const rawName = (file.name || "document.pdf").trim();
              const safeName = rawName.toLowerCase().endsWith(".pdf") ? rawName : `${rawName}.pdf`;
              meta.unshift({
                id,
                fileName: safeName,
                sourceUrl: `local://${id}`,
                folderName: targetFolder,
                savedAt: Date.now(),
                sizeBytes: file.size,
              });
              ok++;
            } catch (_) {
              fail++;
            }
          }
          if (ok > 0) {
            saveMeta(meta);
          }
          if (window.__CTM_ON_LOCAL_PDF_IMPORTED__) {
            window.__CTM_ON_LOCAL_PDF_IMPORTED__();
          }
          if (ok > 0 && fail === 0) {
            window.alert(`${ok}件の PDF を「${targetFolder}」に追加しました。`);
          } else if (ok > 0 && fail > 0) {
            window.alert(`${ok}件を追加、${fail}件は取り込めませんでした（PDF のみ対応）。`);
          } else {
            window.alert("PDF 形式ではないファイルは取り込めません。");
          }
        });

        input.click();
      },
    };
  })();

  const PdfStorageBridge = {
    isNative() {
      return Boolean(window.AndroidTactBridge && typeof window.AndroidTactBridge.getFavoritePdfs === "function");
    },
    getFavoritePdfs() {
      if (this.isNative()) return window.AndroidTactBridge.getFavoritePdfs();
      return WebPdfStore.getListJson();
    },
    openFavoritePdf(id) {
      if (this.isNative()) return window.AndroidTactBridge.openFavoritePdf(id);
      return WebPdfStore.openById(id);
    },
    updateFavoritePdfFolder(id, folder) {
      if (this.isNative()) return window.AndroidTactBridge.updateFavoritePdfFolder(id, folder);
      return WebPdfStore.updateFolder(id, folder);
    },
    reorderFavoritePdfs(idsJson) {
      if (this.isNative() && typeof window.AndroidTactBridge.reorderFavoritePdfs === "function") {
        return window.AndroidTactBridge.reorderFavoritePdfs(idsJson);
      }
      return WebPdfStore.reorderByIds(idsJson);
    },
    removeFavoritePdf(id) {
      if (this.isNative()) return window.AndroidTactBridge.removeFavoritePdf(id);
      return WebPdfStore.removeById(id);
    },
    removeFavoritePdfByUrl(url) {
      if (this.isNative()) return window.AndroidTactBridge.removeFavoritePdfByUrl(url);
      return WebPdfStore.removeByUrl(url);
    },
    savePdfFromUrl(url, fileName) {
      if (this.isNative() && typeof window.AndroidTactBridge.savePdfFromUrl === "function") {
        return window.AndroidTactBridge.savePdfFromUrl(url, fileName);
      }
      return WebPdfStore.saveFromUrl(url, fileName);
    },
    pickAndImportLocalPdfs(folderName) {
      if (this.isNative() && typeof window.AndroidTactBridge.pickAndImportLocalPdfs === "function") {
        return window.AndroidTactBridge.pickAndImportLocalPdfs(folderName);
      }
      return WebPdfStore.pickAndImportLocal(folderName);
    },
  };

  function renderFavoritePdfs(container) {
    container.innerHTML = "";

    let list = [];
    try {
      list = JSON.parse(PdfStorageBridge.getFavoritePdfs() || "[]");
    } catch (_) {
      list = [];
    }

    if (!PdfStorageBridge.isNative()) {
      const iosNotice = document.createElement("div");
      iosNotice.className = "ctm-drag-hint";
      iosNotice.textContent = "※Safari 版は 7 日間以上 TACT を開かないと保存資料が自動消去される場合があります。";
      container.appendChild(iosNotice);
    }

    if (!Array.isArray(list) || list.length === 0) {
      const candidateEmpty = Array.from(
        new Set([
          ...getFavoriteSiteList().map((s) => s.title).filter(Boolean),
          "未分類",
        ])
      ).sort((a, b) => (a === "未分類" ? 1 : b === "未分類" ? -1 : a.localeCompare(b, "ja")));

      const uploadBar = document.createElement("div");
      uploadBar.className = "ctm-add-task-bar";
      const uploadBtn = document.createElement("button");
      uploadBtn.type = "button";
      uploadBtn.className = "ctm-add-task-btn";
      uploadBtn.textContent = "＋ 端末から PDF を追加";
      uploadBtn.addEventListener("click", () => openLocalPdfImportModal(candidateEmpty));
      uploadBar.appendChild(uploadBtn);
      container.appendChild(uploadBar);

      const emptyDiv = document.createElement("div");
      emptyDiv.className = "ctm-empty";
      emptyDiv.innerHTML =
        "お気に入り保存した PDF 資料はまだありません。<br>講義資料一覧の「☆」や上の「＋ 端末から PDF を追加」から保存できます。";
      container.appendChild(emptyDiv);
      return;
    }

    // フォルダごとの件数を集計
    const folderCounts = new Map();
    list.forEach((item) => {
      const folder = (item.folderName || "未分類").trim() || "未分類";
      folderCounts.set(folder, (folderCounts.get(folder) || 0) + 1);
    });
    const folderNames = Array.from(folderCounts.keys()).sort((a, b) => {
      if (a === "未分類") return 1;
      if (b === "未分類") return -1;
      return a.localeCompare(b, "ja");
    });

    // 移動先・追加先の候補リスト（既存フォルダ＋TACTお気に入り講義名）
    const candidateFolders = Array.from(
      new Set([
        ...folderNames,
        ...getFavoriteSiteList().map((s) => s.title).filter(Boolean),
        "未分類",
      ])
    ).sort((a, b) => (a === "未分類" ? 1 : b === "未分類" ? -1 : a.localeCompare(b, "ja")));

    const targetFolders = folderNames;

    // 現在表示対象（展開中フォルダ）の資料一覧を算出（一括選択用）
    const visibleItems = list.filter((it) => {
      const f = (it.folderName || "未分類").trim() || "未分類";
      return !state.collapsedPdfFolders[f];
    });

    // すでに存在しない ID を選択状態から掃除
    const validIdSet = new Set(list.map((it) => it.id));
    Object.keys(state.selectedPdfIds).forEach((id) => {
      if (!validIdSet.has(id)) delete state.selectedPdfIds[id];
    });

    const selectedIds = Object.keys(state.selectedPdfIds).filter((id) => state.selectedPdfIds[id]);
    const allVisibleSelected =
      visibleItems.length > 0 && visibleItems.every((it) => Boolean(state.selectedPdfIds[it.id]));

    // 一括操作ツールバー
    const bulkBar = document.createElement("div");
    bulkBar.className = "ctm-bulk-bar";

    if (!state.pdfSelectMode) {
      const left = document.createElement("span");
      left.className = "ctm-settings-desc";
      left.textContent = `表示中: ${visibleItems.length}件`;

      const rightGroup = document.createElement("div");
      rightGroup.className = "ctm-bulk-group";

      const uploadBtn = document.createElement("button");
      uploadBtn.type = "button";
      uploadBtn.className = "ctm-primary-btn ctm-mini-primary-btn";
      uploadBtn.textContent = "＋ 端末から追加";
      uploadBtn.addEventListener("click", () => openLocalPdfImportModal(candidateFolders));
      rightGroup.appendChild(uploadBtn);

      const enterSelectBtn = document.createElement("button");
      enterSelectBtn.type = "button";
      enterSelectBtn.className = "ctm-icon-btn";
      enterSelectBtn.textContent = "☑ 選択";
      enterSelectBtn.addEventListener("click", () => {
        state.pdfSelectMode = true;
        state.editingPdfFolderId = null;
        state.bulkMoveOpen = false;
        renderFavoritePdfs(container);
      });
      rightGroup.appendChild(enterSelectBtn);

      bulkBar.appendChild(left);
      bulkBar.appendChild(rightGroup);
    } else {
      const leftGroup = document.createElement("div");
      leftGroup.className = "ctm-bulk-group";

      const toggleAllBtn = document.createElement("button");
      toggleAllBtn.type = "button";
      toggleAllBtn.className = "ctm-icon-btn";
      toggleAllBtn.textContent = allVisibleSelected ? "全解除" : "すべて選択";
      toggleAllBtn.addEventListener("click", () => {
        if (allVisibleSelected) {
          visibleItems.forEach((it) => {
            delete state.selectedPdfIds[it.id];
          });
        } else {
          visibleItems.forEach((it) => {
            state.selectedPdfIds[it.id] = true;
          });
        }
        renderFavoritePdfs(container);
      });

      const countSpan = document.createElement("span");
      countSpan.className = "ctm-bulk-count";
      countSpan.textContent = `${selectedIds.length}件選択`;

      leftGroup.appendChild(toggleAllBtn);
      leftGroup.appendChild(countSpan);

      const rightGroup = document.createElement("div");
      rightGroup.className = "ctm-bulk-group";

      const bulkMoveBtn = document.createElement("button");
      bulkMoveBtn.type = "button";
      bulkMoveBtn.className = "ctm-primary-btn";
      bulkMoveBtn.textContent = "📁移動";
      bulkMoveBtn.disabled = selectedIds.length === 0;
      bulkMoveBtn.addEventListener("click", () => {
        state.bulkMoveOpen = !state.bulkMoveOpen;
        renderFavoritePdfs(container);
      });

      const bulkDelBtn = document.createElement("button");
      bulkDelBtn.type = "button";
      bulkDelBtn.className = "ctm-danger-btn";
      bulkDelBtn.textContent = "🗑️削除";
      bulkDelBtn.disabled = selectedIds.length === 0;
      bulkDelBtn.addEventListener("click", () => {
        selectedIds.forEach((id) => {
          try {
            PdfStorageBridge.removeFavoritePdf(id);
          } catch (_) {
          }
          delete state.selectedPdfIds[id];
        });
        state.bulkMoveOpen = false;
        renderFavoritePdfs(container);
      });

      const exitBtn = document.createElement("button");
      exitBtn.type = "button";
      exitBtn.className = "ctm-icon-btn";
      exitBtn.textContent = "完了";
      exitBtn.addEventListener("click", () => {
        state.pdfSelectMode = false;
        state.selectedPdfIds = {};
        state.bulkMoveOpen = false;
        renderFavoritePdfs(container);
      });

      rightGroup.appendChild(bulkMoveBtn);
      rightGroup.appendChild(bulkDelBtn);
      rightGroup.appendChild(exitBtn);

      bulkBar.appendChild(leftGroup);
      bulkBar.appendChild(rightGroup);
    }
    container.appendChild(bulkBar);

    // 一括移動パネル（選択モードで「📁移動」を押したとき）
    if (state.pdfSelectMode && state.bulkMoveOpen && selectedIds.length > 0) {
      const bulkMoveCard = document.createElement("div");
      bulkMoveCard.className = "ctm-settings-card";
      bulkMoveCard.innerHTML = `<p class="ctm-settings-title">${selectedIds.length}件の資料をまとめて移動</p>`;

      const moveBox = document.createElement("div");
      moveBox.className = "ctm-move-box";
      moveBox.style.marginTop = "6px";
      moveBox.style.borderTop = "none";
      moveBox.style.paddingTop = "0";

      const pickerHost = document.createElement("div");
      pickerHost.style.flex = "1";
      pickerHost.style.minWidth = "0";
      const bulkPicker = renderCustomPicker(
        pickerHost,
        candidateFolders.map((cand) => ({ value: cand, label: `📁 ${cand}` })),
        candidateFolders[0]
      );

      const row1 = document.createElement("div");
      row1.className = "ctm-move-row";
      const applySelectBtn = document.createElement("button");
      applySelectBtn.type = "button";
      applySelectBtn.className = "ctm-primary-btn";
      applySelectBtn.textContent = "一括移動";
      applySelectBtn.addEventListener("click", () => {
        const destFolder = bulkPicker.getValue();
        selectedIds.forEach((id) => {
          try {
            PdfStorageBridge.updateFavoritePdfFolder(id, destFolder);
          } catch (_) {
          }
        });
        delete state.collapsedPdfFolders[destFolder];
        state.selectedPdfIds = {};
        state.bulkMoveOpen = false;
        state.pdfSelectMode = false;
        renderFavoritePdfs(container);
        injectResourceStarButtons();
      });
      row1.appendChild(pickerHost);
      row1.appendChild(applySelectBtn);

      const row2 = document.createElement("div");
      row2.className = "ctm-move-row";
      const customInput = document.createElement("input");
      customInput.type = "text";
      customInput.className = "ctm-move-input";
      customInput.placeholder = "新しいフォルダ名を入力（例: テスト対策）";
      const createBtn = document.createElement("button");
      createBtn.type = "button";
      createBtn.className = "ctm-icon-btn";
      createBtn.textContent = "作成して移動";
      createBtn.addEventListener("click", () => {
        const val = customInput.value.trim();
        if (!val) return;
        selectedIds.forEach((id) => {
          try {
            PdfStorageBridge.updateFavoritePdfFolder(id, val);
          } catch (_) {
          }
        });
        state.selectedPdfIds = {};
        state.bulkMoveOpen = false;
        state.pdfSelectMode = false;
        renderFavoritePdfs(container);
        injectResourceStarButtons();
      });
      row2.appendChild(customInput);
      row2.appendChild(createBtn);

      moveBox.appendChild(row1);
      moveBox.appendChild(row2);
      bulkMoveCard.appendChild(moveBox);
      container.appendChild(bulkMoveCard);
    }

    if (!state.pdfSelectMode && visibleItems.length > 1) {
      const hint = document.createElement("p");
      hint.className = "ctm-drag-hint";
      hint.textContent = "💡 資料カードを長押しして上下にドラッグすると並べ替えできます";
      container.appendChild(hint);
    }

    function persistCurrentPdfOrder() {
      const domIds = Array.from(container.querySelectorAll("[data-ctm-fav-id]")).map((el) =>
        el.getAttribute("data-ctm-fav-id")
      );
      if (domIds.length > 0) {
        try {
          PdfStorageBridge.reorderFavoritePdfs(JSON.stringify(domIds));
        } catch (_) {
        }
      }
    }

    function attachLongPressDrag(card, groupEl) {
      let pressTimer = null;
      let isDragging = false;
      let startY = 0;
      let originY = 0;

      // 長押し時のブラウザ標準メニュー（コピー／リンク共有）を完全防止
      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
      });
      card.addEventListener("dragstart", (e) => {
        e.preventDefault();
      });

      function cancelTimer() {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      }

      function onStart(clientY, target) {
        // ボタンや入力欄のタップはドラッグ開始しない
        if (target && target.closest("button, input, select")) return;
        startY = clientY;
        originY = clientY;
        cancelTimer();
        pressTimer = setTimeout(() => {
          isDragging = true;
          originY = startY;
          card.classList.add("ctm-pdf-card-dragging");
          card.style.transform = "translateY(0px) scale(1.03)";
          // ドラッグ中はリスト自体のスクロールを一時ロックし、上下どちらへも確実に動かせるようにする
          container.style.overflowY = "hidden";
          // 念のためテキスト選択をクリア
          try {
            if (window.getSelection) window.getSelection().removeAllRanges();
          } catch (_) {
          }
          if (navigator.vibrate) {
            try {
              navigator.vibrate(25);
            } catch (_) {
            }
          }
        }, 320);
      }

      function onMove(clientY, e) {
        if (!isDragging) {
          if (Math.abs(clientY - startY) > 10) cancelTimer();
          return;
        }
        if (e && e.cancelable) e.preventDefault();

        let dy = clientY - originY;
        card.style.transform = `translateY(${dy}px) scale(1.03)`;

        const cardRect = card.getBoundingClientRect();
        const cardCenterY = cardRect.top + cardRect.height / 2;

        // 上のカードと入れ替え判定
        const prev = card.previousElementSibling;
        if (prev && prev.classList.contains("ctm-pdf-card-draggable")) {
          const prevRect = prev.getBoundingClientRect();
          if (cardCenterY < prevRect.top + prevRect.height / 2) {
            const beforeTop = card.getBoundingClientRect().top;
            groupEl.insertBefore(card, prev);
            const afterTop = card.getBoundingClientRect().top;
            // DOM 移動分の座標差を originY に吸収し、指から 1px もジャンプさせない
            originY += afterTop - beforeTop;
            dy = clientY - originY;
            card.style.transform = `translateY(${dy}px) scale(1.03)`;
            return;
          }
        }

        // 下のカードと入れ替え判定
        const next = card.nextElementSibling;
        if (next && next.classList.contains("ctm-pdf-card-draggable")) {
          const nextRect = next.getBoundingClientRect();
          if (cardCenterY > nextRect.top + nextRect.height / 2) {
            const beforeTop = card.getBoundingClientRect().top;
            groupEl.insertBefore(next, card);
            const afterTop = card.getBoundingClientRect().top;
            originY += afterTop - beforeTop;
            dy = clientY - originY;
            card.style.transform = `translateY(${dy}px) scale(1.03)`;
          }
        }
      }

      function onEnd() {
        cancelTimer();
        if (!isDragging) return;
        isDragging = false;
        container.style.overflowY = "";
        card.classList.remove("ctm-pdf-card-dragging");
        card.style.transform = "";
        card.setAttribute("data-ctm-just-dragged", "1");
        setTimeout(() => card.removeAttribute("data-ctm-just-dragged"), 250);
        persistCurrentPdfOrder();
      }

      card.addEventListener("touchstart", (e) => {
        if (e.touches.length !== 1) return;
        onStart(e.touches[0].clientY, e.target);
      }, { passive: true });
      card.addEventListener("touchmove", (e) => {
        if (e.touches.length !== 1) return;
        onMove(e.touches[0].clientY, e);
      }, { passive: false });
      card.addEventListener("touchend", onEnd);
      card.addEventListener("touchcancel", onEnd);
    }

    // ピン留めされた保存資料があれば一番上に「📌 ピン留め資料」セクションとして固定表示
    const pinnedPdfItems = list.filter((it) => Boolean(state.pinnedPdfs[it.id]));
    if (pinnedPdfItems.length > 0 && !state.pdfSelectMode) {
      const pinHeading = document.createElement("div");
      pinHeading.className = "ctm-folder-heading ctm-pinned-section-heading";
      pinHeading.innerHTML = `<span class="ctm-folder-heading-left"><span>📌</span><span>ピン留め資料 (${pinnedPdfItems.length})</span></span>`;
      container.appendChild(pinHeading);

      pinnedPdfItems.forEach((item) => {
        const pCard = document.createElement("div");
        pCard.className = "ctm-card ctm-level-normal ctm-card-pinned";

        const pBody = document.createElement("div");
        pBody.className = "ctm-card-body";

        const pMeta = document.createElement("div");
        pMeta.className = "ctm-card-meta";
        const pPill = document.createElement("span");
        pPill.className = "ctm-type-pill ctm-type-pinned";
        pPill.textContent = "📌 ピン留め";
        pMeta.appendChild(pPill);

        const folderBadge = document.createElement("span");
        folderBadge.className = "ctm-course-name";
        folderBadge.textContent = `📁 ${(item.folderName || "未分類").trim() || "未分類"}`;
        pMeta.appendChild(folderBadge);

        const pTitle = document.createElement("a");
        pTitle.className = "ctm-task-title";
        pTitle.href = "#";
        pTitle.textContent = item.fileName || "document.pdf";
        pTitle.addEventListener("click", (e) => {
          e.preventDefault();
          try {
            PdfStorageBridge.openFavoritePdf(item.id);
          } catch (_) {
          }
        });

        const pRow = document.createElement("div");
        pRow.className = "ctm-due-row";
        const pSize = document.createElement("span");
        pSize.className = "ctm-due-date";
        pSize.textContent = item.sizeBytes ? formatFileSize(item.sizeBytes) : "オフラインPDF";
        const unpinBtn = document.createElement("button");
        unpinBtn.type = "button";
        unpinBtn.className = "ctm-icon-btn ctm-pin-active";
        unpinBtn.textContent = "📌 解除";
        unpinBtn.addEventListener("click", () => {
          delete state.pinnedPdfs[item.id];
          saveJSON(STORAGE_KEYS.PINNED_PDFS, state.pinnedPdfs);
          renderFavoritePdfs(container);
        });
        pRow.appendChild(pSize);
        pRow.appendChild(unpinBtn);

        pBody.appendChild(pMeta);
        pBody.appendChild(pTitle);
        pBody.appendChild(pRow);
        pCard.appendChild(pBody);
        container.appendChild(pCard);
      });
    }

    targetFolders.forEach((fname) => {
      const itemsInFolder = list.filter((it) => ((it.folderName || "未分類").trim() || "未分類") === fname);
      if (itemsInFolder.length === 0) return;

      const isCollapsed = Boolean(state.collapsedPdfFolders[fname]);
      const heading = document.createElement("button");
      heading.type = "button";
      heading.className = `ctm-folder-heading${isCollapsed ? " ctm-collapsed" : ""}`;
      const headingLeft = document.createElement("span");
      headingLeft.className = "ctm-folder-heading-left";
      const folderIcon = document.createElement("span");
      folderIcon.textContent = "📁";
      const folderTitle = document.createElement("span");
      folderTitle.textContent = `${fname} (${itemsInFolder.length})`;
      headingLeft.appendChild(folderIcon);
      headingLeft.appendChild(folderTitle);
      const chevron = document.createElement("span");
      chevron.className = "ctm-folder-chevron";
      chevron.textContent = "▼";
      heading.appendChild(headingLeft);
      heading.appendChild(chevron);
      heading.addEventListener("click", () => {
        if (state.collapsedPdfFolders[fname]) {
          delete state.collapsedPdfFolders[fname];
        } else {
          state.collapsedPdfFolders[fname] = true;
        }
        renderFavoritePdfs(container);
      });
      container.appendChild(heading);

      if (isCollapsed) return;

      const groupEl = document.createElement("div");
      groupEl.className = "ctm-folder-group";
      container.appendChild(groupEl);

      itemsInFolder.forEach((item) => {
        const isChecked = Boolean(state.selectedPdfIds[item.id]);
        const card = document.createElement("div");
        card.className = `ctm-card ctm-level-normal${!state.pdfSelectMode ? " ctm-pdf-card-draggable" : ""}`;
        card.setAttribute("data-ctm-fav-id", item.id);
        if (!state.pdfSelectMode) {
          attachLongPressDrag(card, groupEl);
        }

        if (state.pdfSelectMode) {
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.className = "ctm-check";
          cb.checked = isChecked;
          cb.setAttribute("aria-label", `${item.fileName} を選択`);
          cb.addEventListener("change", () => {
            if (cb.checked) {
              state.selectedPdfIds[item.id] = true;
            } else {
              delete state.selectedPdfIds[item.id];
            }
            renderFavoritePdfs(container);
          });
          card.appendChild(cb);
        }

        const body = document.createElement("div");
        body.className = "ctm-card-body";

        const meta = document.createElement("div");
        meta.className = "ctm-card-meta";
        const pill = document.createElement("span");
        pill.className = "ctm-type-pill ctm-type-submitted";
        pill.textContent = "オフラインPDF";
        meta.appendChild(pill);

        if (item.sizeBytes) {
          const sz = document.createElement("span");
          sz.className = "ctm-course-name";
          sz.textContent = formatFileSize(item.sizeBytes);
          meta.appendChild(sz);
        }

        const titleBtn = document.createElement("a");
        titleBtn.className = "ctm-task-title";
        titleBtn.href = "#";
        titleBtn.textContent = item.fileName || "document.pdf";
        titleBtn.addEventListener("click", (e) => {
          e.preventDefault();
          if (card.getAttribute("data-ctm-just-dragged") === "1") return;
          if (state.pdfSelectMode) {
            if (state.selectedPdfIds[item.id]) {
              delete state.selectedPdfIds[item.id];
            } else {
              state.selectedPdfIds[item.id] = true;
            }
            renderFavoritePdfs(container);
            return;
          }
          try {
            PdfStorageBridge.openFavoritePdf(item.id);
          } catch (_) {
          }
        });

        const bottomRow = document.createElement("div");
        bottomRow.className = "ctm-due-row";

        const savedLabel = document.createElement("span");
        savedLabel.className = "ctm-due-date";
        savedLabel.textContent = item.savedAt ? `保存: ${formatDateTime(item.savedAt)}` : "保存済み";

        const actions = document.createElement("div");
        actions.className = "ctm-card-actions";

        const isPdfPinned = Boolean(state.pinnedPdfs[item.id]);
        const pinPdfBtn = document.createElement("button");
        pinPdfBtn.type = "button";
        pinPdfBtn.className = `ctm-icon-btn${isPdfPinned ? " ctm-pin-active" : ""}`;
        pinPdfBtn.textContent = "📌";
        pinPdfBtn.setAttribute("aria-label", isPdfPinned ? "ピン留めを解除" : "一番上にピン留め");
        pinPdfBtn.addEventListener("click", () => {
          if (state.pinnedPdfs[item.id]) {
            delete state.pinnedPdfs[item.id];
          } else {
            state.pinnedPdfs[item.id] = true;
          }
          saveJSON(STORAGE_KEYS.PINNED_PDFS, state.pinnedPdfs);
          renderFavoritePdfs(container);
        });

        const moveBtn = document.createElement("button");
        moveBtn.type = "button";
        moveBtn.className = "ctm-icon-btn";
        moveBtn.textContent = state.editingPdfFolderId === item.id ? "閉じる" : "📁移動";
        moveBtn.addEventListener("click", () => {
          state.editingPdfFolderId = state.editingPdfFolderId === item.id ? null : item.id;
          renderFavoritePdfs(container);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "ctm-icon-btn";
        delBtn.textContent = "削除";
        delBtn.addEventListener("click", () => {
          try {
            PdfStorageBridge.removeFavoritePdf(item.id);
          } catch (_) {
          }
          if (state.pinnedPdfs[item.id]) {
            delete state.pinnedPdfs[item.id];
            saveJSON(STORAGE_KEYS.PINNED_PDFS, state.pinnedPdfs);
          }
          renderFavoritePdfs(container);
          injectResourceStarButtons();
        });

        actions.appendChild(pinPdfBtn);
        actions.appendChild(moveBtn);
        actions.appendChild(delBtn);

        bottomRow.appendChild(savedLabel);
        bottomRow.appendChild(actions);

        body.appendChild(meta);
        body.appendChild(titleBtn);
        body.appendChild(bottomRow);

        // フォルダ移動インラインエディタ
        if (state.editingPdfFolderId === item.id) {
          const moveBox = document.createElement("div");
          moveBox.className = "ctm-move-box";

          const pickerHost = document.createElement("div");
          pickerHost.style.flex = "1";
          pickerHost.style.minWidth = "0";
          const singlePicker = renderCustomPicker(
            pickerHost,
            candidateFolders.map((cand) => ({ value: cand, label: `📁 ${cand}` })),
            fname
          );

          const row1 = document.createElement("div");
          row1.className = "ctm-move-row";
          const applySelectBtn = document.createElement("button");
          applySelectBtn.type = "button";
          applySelectBtn.className = "ctm-primary-btn";
          applySelectBtn.textContent = "移動";
          applySelectBtn.addEventListener("click", () => {
            const destFolder = singlePicker.getValue();
            try {
              PdfStorageBridge.updateFavoritePdfFolder(item.id, destFolder);
            } catch (_) {
            }
            delete state.collapsedPdfFolders[destFolder];
            state.editingPdfFolderId = null;
            renderFavoritePdfs(container);
          });
          row1.appendChild(pickerHost);
          row1.appendChild(applySelectBtn);

          const row2 = document.createElement("div");
          row2.className = "ctm-move-row";
          const customInput = document.createElement("input");
          customInput.type = "text";
          customInput.className = "ctm-move-input";
          customInput.placeholder = "新しいフォルダ名を入力（例: テスト対策）";
          const createBtn = document.createElement("button");
          createBtn.type = "button";
          createBtn.className = "ctm-icon-btn";
          createBtn.textContent = "作成して移動";
          createBtn.addEventListener("click", () => {
            const val = customInput.value.trim();
            if (!val) return;
            try {
              PdfStorageBridge.updateFavoritePdfFolder(item.id, val);
            } catch (_) {
            }
            state.editingPdfFolderId = null;
            renderFavoritePdfs(container);
          });
          row2.appendChild(customInput);
          row2.appendChild(createBtn);

          moveBox.appendChild(row1);
          moveBox.appendChild(row2);
          body.appendChild(moveBox);
        }

        card.appendChild(body);
        groupEl.appendChild(card);
      });
    });
  }

  function renderNotifySettings(container) {
    container.innerHTML = "";

    // 0. リモートお知らせ・更新バナー・通知権限バナーを最上部に表示
    const remoteBanners = createRemoteNoticeBanners();
    if (remoteBanners) {
      container.appendChild(remoteBanners);
    }
    const updateBanner = createUpdateBannerIfNeeded();
    if (updateBanner) {
      container.appendChild(updateBanner);
    }
    const permBanner = createPermissionBannerIfNeeded();
    if (permBanner) {
      container.appendChild(permBanner);
    }

    // 0.5. テーマ設定（ライト / ダーク / 自動：ガラス時は3択スライド式）
    const isGlassThemeUI = Boolean(state.notifySettings.liquidGlassEnabled);
    const themeCard = document.createElement("div");
    themeCard.className = "ctm-settings-card";
    if (isGlassThemeUI) {
      const themeOrder = ["auto", "light", "dark"];
      const currentIdx = Math.max(0, themeOrder.indexOf(state.notifySettings.themeMode || "auto"));
      themeCard.innerHTML = `
        <p class="ctm-settings-title">テーマ（ダークモード）</p>
        <p class="ctm-settings-desc">TACT 本体とパネルの表示テーマを切り替えます（スライド操作対応）。</p>
        <div class="ctm-theme-slider ctm-pos-${currentIdx}" id="ctm-theme-slider">
          <div class="ctm-theme-slider-thumb"></div>
          <button type="button" class="ctm-icon-slider-btn ${currentIdx === 0 ? "ctm-selected" : ""}" data-theme="auto">自動</button>
          <button type="button" class="ctm-icon-slider-btn ${currentIdx === 1 ? "ctm-selected" : ""}" data-theme="light">ライト</button>
          <button type="button" class="ctm-icon-slider-btn ${currentIdx === 2 ? "ctm-selected" : ""}" data-theme="dark">ダーク</button>
        </div>
      `;
      container.appendChild(themeCard);
      const tSlider = themeCard.querySelector("#ctm-theme-slider");
      const tThumb = tSlider.querySelector(".ctm-theme-slider-thumb");

      const applyThemeSliderVisual = (idx) => {
        tSlider.classList.remove("ctm-pos-0", "ctm-pos-1", "ctm-pos-2");
        tSlider.classList.add(`ctm-pos-${idx}`);
        tSlider.querySelectorAll(".ctm-icon-slider-btn").forEach((b, i) => {
          b.classList.toggle("ctm-selected", i === idx);
        });
      };

      const commitThemeIdx = (idx) => {
        const nextMode = themeOrder[idx] || "auto";
        state.notifySettings.themeMode = nextMode;
        saveNotifySettings();
        applyThemeSliderVisual(idx);
        applyTheme();
      };

      attachGlassSliderGesture(
        tSlider,
        tThumb,
        () => Math.max(0, themeOrder.indexOf(state.notifySettings.themeMode || "auto")),
        (idx) => applyThemeSliderVisual(idx),
        (idx) => commitThemeIdx(idx),
        3
      );

      tSlider.querySelectorAll(".ctm-icon-slider-btn").forEach((btn, idx) => {
        btn.addEventListener("click", () => {
          if (tSlider.getAttribute("data-ctm-just-slid") === "1") return;
          commitThemeIdx(idx);
        });
      });
    } else {
      themeCard.innerHTML = `
        <p class="ctm-settings-title">テーマ（ダークモード）</p>
        <p class="ctm-settings-desc" style="margin-bottom:8px;">TACT 本体とパネルの表示テーマを切り替えます。</p>
        <div id="ctm-theme-picker-host"></div>
      `;
      container.appendChild(themeCard);
      renderCustomPicker(
        themeCard.querySelector("#ctm-theme-picker-host"),
        [
          { value: "auto", label: "自動（端末設定）" },
          { value: "light", label: "ライト" },
          { value: "dark", label: "ダーク" },
        ],
        state.notifySettings.themeMode || "auto",
        (val) => {
          state.notifySettings.themeMode = val;
          saveNotifySettings();
          applyTheme();
          renderNotifySettings(container);
        }
      );
    }

    // 0.55. Liquid Glass 設定ボタン（ポップアップを開く）
    const glassSettingCard = document.createElement("div");
    glassSettingCard.className = "ctm-settings-card";
    glassSettingCard.innerHTML = `
      <div class="ctm-settings-row">
        <div>
          <p class="ctm-settings-title">✨ Liquid Glass UI</p>
          <p class="ctm-settings-desc">現在: <strong>${state.notifySettings.liquidGlassEnabled ? "ON" : "OFF"}</strong>（すりガラス＆バネ動作の実験UI）</p>
        </div>
        <button type="button" class="ctm-primary-btn" id="ctm-open-glass-modal-btn">設定</button>
      </div>
    `;
    container.appendChild(glassSettingCard);
    glassSettingCard.querySelector("#ctm-open-glass-modal-btn").addEventListener("click", () => {
      openGlassSettingsModal(container);
    });

    // 0.6. アプリアイコン切替（Android アプリ内のみ：ガラス時はスライド式 UI）
    if (window.AndroidTactBridge && typeof window.AndroidTactBridge.setAppIcon === "function") {
      let currentIcon = "light";
      try {
        currentIcon = window.AndroidTactBridge.getAppIcon() || "light";
      } catch (_) {
        currentIcon = "light";
      }
      const isGlassMode = Boolean(state.notifySettings.liquidGlassEnabled);
      const iconCard = document.createElement("div");
      iconCard.className = "ctm-settings-card";

      if (isGlassMode) {
        iconCard.innerHTML = `
          <p class="ctm-settings-title">アプリアイコン</p>
          <p class="ctm-settings-desc">スライドして白・黒を切り替えられます（ホーム画面への反映に数秒かかることがあります）。</p>
          <div class="ctm-icon-slider ${currentIcon === "dark" ? "ctm-slider-dark" : ""}" id="ctm-icon-slider">
            <div class="ctm-icon-slider-thumb"></div>
            <button type="button" class="ctm-icon-slider-btn ${currentIcon === "light" ? "ctm-selected" : ""}" data-icon="light">
              <span class="ctm-icon-dot ctm-icon-preview-light">T</span>
              <span>白（デフォルト）</span>
            </button>
            <button type="button" class="ctm-icon-slider-btn ${currentIcon === "dark" ? "ctm-selected" : ""}" data-icon="dark">
              <span class="ctm-icon-dot ctm-icon-preview-dark">T</span>
              <span>黒</span>
            </button>
          </div>
        `;
        container.appendChild(iconCard);
        const slider = iconCard.querySelector("#ctm-icon-slider");
        const thumb = slider.querySelector(".ctm-icon-slider-thumb");
        let activeIconMode = currentIcon;

        const applyIconVisual = (mode) => {
          slider.classList.toggle("ctm-slider-dark", mode === "dark");
          iconCard.querySelectorAll(".ctm-icon-slider-btn").forEach((b) => {
            b.classList.toggle("ctm-selected", b.getAttribute("data-icon") === mode);
          });
        };

        const commitIconMode = (mode) => {
          activeIconMode = mode;
          applyIconVisual(mode);
          try {
            window.AndroidTactBridge.setAppIcon(mode);
          } catch (_) {
          }
        };

        attachGlassSliderGesture(
          slider,
          thumb,
          () => (activeIconMode === "dark" ? 1 : 0),
          (idx) => applyIconVisual(idx === 1 ? "dark" : "light"),
          (idx) => {
            const nextMode = idx === 1 ? "dark" : "light";
            if (nextMode !== activeIconMode) commitIconMode(nextMode);
            else applyIconVisual(activeIconMode);
          }
        );

        iconCard.querySelectorAll(".ctm-icon-slider-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            if (slider.getAttribute("data-ctm-just-slid") === "1") return;
            commitIconMode(btn.getAttribute("data-icon"));
          });
        });
      } else {
        iconCard.innerHTML = `
          <p class="ctm-settings-title">アプリアイコン</p>
          <p class="ctm-settings-desc">ホーム画面のアイコンを白・黒から選べます（反映に数秒かかることがあります）。</p>
          <div class="ctm-icon-option-row">
            <button type="button" class="ctm-icon-option ${currentIcon === "light" ? "ctm-selected" : ""}" data-icon="light">
              <span class="ctm-icon-preview ctm-icon-preview-light">T</span>
              <span>白（デフォルト）</span>
            </button>
            <button type="button" class="ctm-icon-option ${currentIcon === "dark" ? "ctm-selected" : ""}" data-icon="dark">
              <span class="ctm-icon-preview ctm-icon-preview-dark">T</span>
              <span>黒</span>
            </button>
          </div>
        `;
        container.appendChild(iconCard);
        iconCard.querySelectorAll(".ctm-icon-option").forEach((btn) => {
          btn.addEventListener("click", () => {
            const mode = btn.getAttribute("data-icon");
            try {
              window.AndroidTactBridge.setAppIcon(mode);
            } catch (_) {
            }
            renderNotifySettings(container);
          });
        });
      }
    }

    // 0.7. シートの高さ上限設定カード（端末ごとに設定可能・課題一覧＆PDFシート共通）
    {
      const autoPct = getAutoSheetMaxHeightPercent();
      let savedPct = Number(state.notifySettings.sheetMaxHeightPct || 0);
      if (
        (!Number.isFinite(savedPct) || savedPct === 0) &&
        window.AndroidTactBridge &&
        typeof window.AndroidTactBridge.getSheetMaxHeightPercent === "function"
      ) {
        try {
          const nativePct = Number(window.AndroidTactBridge.getSheetMaxHeightPercent() || 0);
          if (nativePct >= 80 && nativePct <= 99) savedPct = nativePct;
        } catch (_) {
        }
      }
      if (!Number.isFinite(savedPct) || (savedPct !== 0 && (savedPct < 80 || savedPct > 99))) {
        savedPct = 0;
      }
      const heightOptions = [
        { value: "0", label: `自動（この端末は ${autoPct}%）` },
        { value: "85", label: "85%（低め）" },
        { value: "90", label: "90%（標準）" },
        { value: "94", label: "94%（高め）" },
        { value: "97", label: "97%（縦長端末向け）" },
        { value: "99", label: "99%（ほぼ全画面）" },
      ];
      const sheetHeightCard = document.createElement("div");
      sheetHeightCard.className = "ctm-settings-card";
      sheetHeightCard.innerHTML = `
        <p class="ctm-settings-title">📏 シートの高さ上限</p>
        <p class="ctm-settings-desc" style="margin-bottom:8px;">課題一覧や PDF シートを上にドラッグしたときの最大高さを端末ごとに調整できます。</p>
        <div id="ctm-sheet-max-height-picker-host"></div>
      `;
      container.appendChild(sheetHeightCard);

      renderCustomPicker(
        sheetHeightCard.querySelector("#ctm-sheet-max-height-picker-host"),
        heightOptions,
        String(savedPct),
        (val) => {
          const pct = parseInt(val, 10);
          if (!Number.isFinite(pct)) return;
          state.notifySettings.sheetMaxHeightPct = pct;
          saveNotifySettings();
          if (window.AndroidTactBridge && typeof window.AndroidTactBridge.setSheetMaxHeightPercent === "function") {
            try {
              window.AndroidTactBridge.setSheetMaxHeightPercent(pct);
            } catch (_) {
            }
          }
          renderNotifySettings(container);
        }
      );
    }

    // 0.8. TACT 内でも PDF をスライド式シートで開く設定（Android / iOS 両対応）
    {
      let pdfInSheetEnabled = Boolean(state.notifySettings.tactPdfInSheet);
      if (window.AndroidTactBridge && typeof window.AndroidTactBridge.isTactPdfInSheetEnabled === "function") {
        try {
          pdfInSheetEnabled = Boolean(window.AndroidTactBridge.isTactPdfInSheetEnabled());
        } catch (_) {
        }
      }
      const pdfSheetCard = document.createElement("div");
      pdfSheetCard.className = "ctm-settings-card";
      pdfSheetCard.innerHTML = `
        <div class="ctm-settings-row">
          <div>
            <p class="ctm-settings-title">📄 TACT 内でも PDF をシートで開く</p>
            <p class="ctm-settings-desc">オンにすると、TACT の講義資料や保存資料も下のスライド式シートで開きます（シート右上から${window.AndroidTactBridge ? "全画面" : "別タブ"}にも切替可能）。</p>
          </div>
          <input type="checkbox" class="ctm-check" id="ctm-tact-pdf-sheet-toggle" ${pdfInSheetEnabled ? "checked" : ""} />
        </div>
      `;
      container.appendChild(pdfSheetCard);

      pdfSheetCard.querySelector("#ctm-tact-pdf-sheet-toggle").addEventListener("change", (e) => {
        const checked = Boolean(e.target.checked);
        state.notifySettings.tactPdfInSheet = checked;
        saveNotifySettings();
        if (window.AndroidTactBridge && typeof window.AndroidTactBridge.setTactPdfInSheetEnabled === "function") {
          try {
            window.AndroidTactBridge.setTactPdfInSheetEnabled(checked);
          } catch (_) {
          }
        }
      });
    }

    // 0.9. ヘッダーショートカット設定（学士帽リンク先：名大/岐大、鉛筆アイコン表示/非表示）
    {
      const currentPortal = state.notifySettings.portalTarget === "gifu" ? "gifu" : "nagoya";
      const portalCard = document.createElement("div");
      portalCard.className = "ctm-settings-card";
      if (isGlassThemeUI) {
        portalCard.innerHTML = `
          <p class="ctm-settings-title">🎓 学士帽アイコンのリンク先</p>
          <p class="ctm-settings-desc">ヘッダーの学士帽アイコンをタップしたときの遷移先を選べます。</p>
          <div class="ctm-icon-slider ${currentPortal === "gifu" ? "ctm-slider-dark" : ""}" id="ctm-portal-slider">
            <div class="ctm-icon-slider-thumb"></div>
            <button type="button" class="ctm-icon-slider-btn ${currentPortal === "nagoya" ? "ctm-selected" : ""}" data-portal="nagoya">名大（履修・成績）</button>
            <button type="button" class="ctm-icon-slider-btn ${currentPortal === "gifu" ? "ctm-selected" : ""}" data-portal="gifu">岐大（ALSS）</button>
          </div>
        `;
        container.appendChild(portalCard);
        const pSlider = portalCard.querySelector("#ctm-portal-slider");
        const pThumb = pSlider.querySelector(".ctm-icon-slider-thumb");
        let activePortal = currentPortal;

        const applyPortalVisual = (target) => {
          pSlider.classList.toggle("ctm-slider-dark", target === "gifu");
          portalCard.querySelectorAll(".ctm-icon-slider-btn").forEach((b) => {
            b.classList.toggle("ctm-selected", b.getAttribute("data-portal") === target);
          });
        };

        const commitPortal = (target) => {
          activePortal = target;
          applyPortalVisual(target);
          state.notifySettings.portalTarget = target;
          saveNotifySettings();
          injectCampusmateHeaderButton();
        };

        attachGlassSliderGesture(
          pSlider,
          pThumb,
          () => (activePortal === "gifu" ? 1 : 0),
          (idx) => applyPortalVisual(idx === 1 ? "gifu" : "nagoya"),
          (idx) => {
            const nextTarget = idx === 1 ? "gifu" : "nagoya";
            if (nextTarget !== activePortal) commitPortal(nextTarget);
            else applyPortalVisual(activePortal);
          }
        );

        portalCard.querySelectorAll(".ctm-icon-slider-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            if (pSlider.getAttribute("data-ctm-just-slid") === "1") return;
            commitPortal(btn.getAttribute("data-portal"));
          });
        });
      } else {
        portalCard.innerHTML = `
          <p class="ctm-settings-title">🎓 学士帽アイコンのリンク先</p>
          <p class="ctm-settings-desc">ヘッダーの学士帽アイコンをタップしたときの遷移先を選べます。</p>
          <div class="ctm-icon-option-row">
            <button type="button" class="ctm-icon-option ${currentPortal === "nagoya" ? "ctm-selected" : ""}" data-portal="nagoya">名大（履修・成績）</button>
            <button type="button" class="ctm-icon-option ${currentPortal === "gifu" ? "ctm-selected" : ""}" data-portal="gifu">岐大（ALSS）</button>
          </div>
        `;
        container.appendChild(portalCard);
        portalCard.querySelectorAll(".ctm-icon-option").forEach((btn) => {
          btn.addEventListener("click", () => {
            const nextTarget = btn.getAttribute("data-portal") === "gifu" ? "gifu" : "nagoya";
            state.notifySettings.portalTarget = nextTarget;
            saveNotifySettings();
            injectCampusmateHeaderButton();
            portalCard.querySelectorAll(".ctm-icon-option").forEach((b) => {
              b.classList.toggle("ctm-selected", b.getAttribute("data-portal") === nextTarget);
            });
          });
        });
      }

      const showAe3 = state.notifySettings.showAe3Button !== false;
      const ae3Card = document.createElement("div");
      ae3Card.className = "ctm-settings-card";
      ae3Card.innerHTML = `
        <div class="ctm-settings-row">
          <div>
            <p class="ctm-settings-title">✏️ 鉛筆アイコン（AE3）を表示</p>
            <p class="ctm-settings-desc">TACT 上部ヘッダーに Academic Express 3 へのショートカットアイコンを表示します。</p>
          </div>
          <input type="checkbox" class="ctm-check" id="ctm-show-ae3-toggle" ${showAe3 ? "checked" : ""} />
        </div>
      `;
      container.appendChild(ae3Card);
      ae3Card.querySelector("#ctm-show-ae3-toggle").addEventListener("change", (e) => {
        state.notifySettings.showAe3Button = Boolean(e.target.checked);
        saveNotifySettings();
        injectCampusmateHeaderButton();
      });
    }

    // Android アプリ以外の環境（iOS / Userscript 版）では通知設定は省略し、iOS 用アップデート案内を表示
    if (!window.AndroidTactBridge) {
      const hasNew = Boolean(state.updateInfo && state.updateInfo.hasUpdate);
      const iosUpdateCard = document.createElement("div");
      iosUpdateCard.className = "ctm-settings-card";
      iosUpdateCard.innerHTML = `
        <p class="ctm-settings-title">📲 iPhone / iPad のアップデート</p>
        <p class="ctm-settings-desc" id="ctm-ios-update-status-desc">${
          state.updateStatusText ||
          (hasNew
            ? `新しいバージョン v${state.updateInfo.latestVersion} が利用可能です（現在: v${SCRIPT_VERSION}）`
            : `現在のバージョン: v${SCRIPT_VERSION}`)
        }</p>
        <div class="ctm-ios-update-actions">
          <button type="button" class="ctm-primary-btn" id="ctm-ios-guide-btn">アップデート方法を見る</button>
          <button type="button" class="ctm-icon-btn" id="ctm-ios-check-btn">更新を確認</button>
        </div>
      `;
      container.appendChild(iosUpdateCard);

      iosUpdateCard.querySelector("#ctm-ios-guide-btn").addEventListener("click", () => {
        openIosUpdateGuideModal();
      });
      iosUpdateCard.querySelector("#ctm-ios-check-btn").addEventListener("click", () => {
        state.updateStatusText = "最新バージョンを確認しています...";
        renderNotifySettings(container);
        checkIosUpdate(false);
      });
      return;
    }

    // 1. 通知全体の ON / OFF + 現在の予約件数
    const toggleCard = document.createElement("div");
    toggleCard.className = "ctm-settings-card";
    toggleCard.innerHTML = `
      <div class="ctm-settings-row">
        <div>
          <p class="ctm-settings-title">締切リマインド通知</p>
          <p class="ctm-settings-desc" id="ctm-scheduled-summary">現在の予約件数: ${state.scheduledCount}件</p>
        </div>
        <input type="checkbox" class="ctm-check" id="ctm-notify-enabled" ${state.notifySettings.enabled ? "checked" : ""} />
      </div>
    `;
    container.appendChild(toggleCard);

    toggleCard.querySelector("#ctm-notify-enabled").addEventListener("change", (e) => {
      state.notifySettings.enabled = e.target.checked;
      saveNotifySettings();
      syncNotificationsToNative();
      renderNotifySettings(container);
    });

    // 1.5. 新着課題通知の ON / OFF
    const newAsgnCard = document.createElement("div");
    newAsgnCard.className = "ctm-settings-card";
    newAsgnCard.innerHTML = `
      <div class="ctm-settings-row">
        <div>
          <p class="ctm-settings-title">新着課題の通知</p>
          <p class="ctm-settings-desc">バックグラウンド同期（6時間おき）で新しい課題が見つかったときに通知します。</p>
        </div>
        <input type="checkbox" class="ctm-check" id="ctm-notify-new-asgn" ${state.notifySettings.notifyNewAssignments ? "checked" : ""} />
      </div>
    `;
    container.appendChild(newAsgnCard);

    newAsgnCard.querySelector("#ctm-notify-new-asgn").addEventListener("change", (e) => {
      state.notifySettings.notifyNewAssignments = e.target.checked;
      saveNotifySettings();
      syncNotificationsToNative();
      renderNotifySettings(container);
    });

    // 1.6. バックグラウンド定期同期の間隔設定
    const syncCard = document.createElement("div");
    syncCard.className = "ctm-settings-card";
    syncCard.innerHTML = `
      <p class="ctm-settings-title">バックグラウンド同期の間隔</p>
      <p class="ctm-settings-desc" style="margin-bottom:8px;">アプリを閉じている間に裏で TACT を確認する頻度です。</p>
      <div id="ctm-sync-interval-picker-host"></div>
    `;
    container.appendChild(syncCard);

    renderCustomPicker(
      syncCard.querySelector("#ctm-sync-interval-picker-host"),
      SYNC_INTERVAL_OPTIONS.map((opt) => ({ value: String(opt.hours), label: opt.label })),
      String(state.notifySettings.syncIntervalHours),
      (val) => {
        const hours = parseInt(val, 10);
        if (!Number.isFinite(hours) || hours < 0) return;
        state.notifySettings.syncIntervalHours = hours;
        saveNotifySettings();
        syncNotificationsToNative();
        renderNotifySettings(container);
      }
    );

    // 2. プリセット選択 + カスタムチップ
    const timingCard = document.createElement("div");
    timingCard.className = "ctm-settings-card";
    timingCard.innerHTML = `
      <p class="ctm-settings-title">通知するタイミング（複数選択可）</p>
      <p class="ctm-settings-desc">タップで ON / OFF を切り替えられます。</p>
      <div class="ctm-chip-grid" id="ctm-preset-chips"></div>
    `;
    container.appendChild(timingCard);

    const chipGrid = timingCard.querySelector("#ctm-preset-chips");
    const presetSet = new Set(PRESET_OFFSETS.map((p) => p.minutes));
    const currentSet = new Set(state.notifySettings.offsetsMinutes);

    PRESET_OFFSETS.forEach((preset) => {
      const isOn = currentSet.has(preset.minutes);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `ctm-chip${isOn ? " ctm-chip-on" : ""}`;
      chip.textContent = `${isOn ? "✓ " : ""}${preset.label}`;
      chip.addEventListener("click", () => {
        if (currentSet.has(preset.minutes)) {
          state.notifySettings.offsetsMinutes = state.notifySettings.offsetsMinutes.filter(
            (m) => m !== preset.minutes
          );
        } else {
          state.notifySettings.offsetsMinutes = [
            ...state.notifySettings.offsetsMinutes,
            preset.minutes,
          ].sort((a, b) => b - a);
        }
        saveNotifySettings();
        syncNotificationsToNative();
        renderNotifySettings(container);
      });
      chipGrid.appendChild(chip);
    });

    // プリセット以外のカスタム時間をチップ表示（タップで削除）
    state.notifySettings.offsetsMinutes
      .filter((m) => !presetSet.has(m))
      .sort((a, b) => b - a)
      .forEach((mins) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ctm-chip ctm-chip-on";
        chip.innerHTML = `<span>✓ ${formatOffsetLabel(mins)}</span><span class="ctm-chip-remove">×</span>`;
        chip.addEventListener("click", () => {
          state.notifySettings.offsetsMinutes = state.notifySettings.offsetsMinutes.filter(
            (m) => m !== mins
          );
          saveNotifySettings();
          syncNotificationsToNative();
          renderNotifySettings(container);
        });
        chipGrid.appendChild(chip);
      });

    // 3. カスタムタイミング追加フォーム
    const customCard = document.createElement("div");
    customCard.className = "ctm-settings-card";
    customCard.innerHTML = `
      <p class="ctm-settings-title">カスタム時間を追加</p>
      <p class="ctm-settings-desc">例：「2時間前」「45分前」「2日前」など自由に設定できます。</p>
      <div class="ctm-custom-form">
        <input type="number" min="1" max="999" value="2" class="ctm-input" id="ctm-custom-val" />
        <div id="ctm-custom-unit-picker-host" style="flex:1;min-width:96px;"></div>
        <button type="button" class="ctm-primary-btn" id="ctm-custom-add">追加</button>
      </div>
    `;
    container.appendChild(customCard);

    const customUnitPicker = renderCustomPicker(
      customCard.querySelector("#ctm-custom-unit-picker-host"),
      [
        { value: "60", label: "時間前" },
        { value: "1", label: "分前" },
        { value: "1440", label: "日前" },
      ],
      "60"
    );

    customCard.querySelector("#ctm-custom-add").addEventListener("click", () => {
      const val = parseInt(customCard.querySelector("#ctm-custom-val").value, 10);
      const unit = parseInt(customUnitPicker.getValue(), 10);
      if (!Number.isFinite(val) || val <= 0) return;
      const totalMinutes = val * unit;
      if (!state.notifySettings.offsetsMinutes.includes(totalMinutes)) {
        state.notifySettings.offsetsMinutes = [
          ...state.notifySettings.offsetsMinutes,
          totalMinutes,
        ].sort((a, b) => b - a);
        state.notifySettings.enabled = true;
        saveNotifySettings();
        syncNotificationsToNative();
      }
      renderNotifySettings(container);
    });

    // 4. テスト通知ボタン
    const testCard = document.createElement("div");
    testCard.className = "ctm-settings-card";
    testCard.innerHTML = `
      <div class="ctm-settings-row">
        <div>
          <p class="ctm-settings-title">通知の動作確認</p>
          <p class="ctm-settings-desc">現在の予約件数をテスト通知で確認します。</p>
        </div>
        <button type="button" class="ctm-primary-btn" id="ctm-settings-test-btn">テスト送信</button>
      </div>
    `;
    container.appendChild(testCard);

    testCard.querySelector("#ctm-settings-test-btn").addEventListener("click", () => {
      try {
        window.AndroidTactBridge.sendTestNotification();
      } catch (_) {
        // 無視
      }
    });

    // 4.5. 高速・省データキャッシュ設定カード（Android 専用）
    if (typeof window.AndroidTactBridge.isDataSaverCacheEnabled === "function") {
      let cacheEnabled = true;
      let cacheBytes = 0;
      try {
        cacheEnabled = Boolean(window.AndroidTactBridge.isDataSaverCacheEnabled());
        cacheBytes = Number(window.AndroidTactBridge.getDataSaverCacheSizeBytes() || 0);
      } catch (_) {
      }
      const cacheCard = document.createElement("div");
      cacheCard.className = "ctm-settings-card";
      cacheCard.innerHTML = `
        <div class="ctm-settings-row">
          <div>
            <p class="ctm-settings-title">⚡ 高速・省データキャッシュ</p>
            <p class="ctm-settings-desc">TACT の共通ファイルと一度開いた PDF を一時キャッシュし、通信量削減と高速表示を行います（☆保存資料とは別管理）。</p>
          </div>
          <input type="checkbox" class="ctm-check" id="ctm-data-saver-toggle" ${cacheEnabled ? "checked" : ""} />
        </div>
        <div class="ctm-settings-row" style="margin-top:10px;">
          <span class="ctm-settings-desc">現在のキャッシュ使用量: <strong>${formatFileSize(cacheBytes) || "0 B"}</strong></span>
          <button type="button" class="ctm-icon-btn" id="ctm-clear-data-saver-btn">キャッシュを削除</button>
        </div>
      `;
      container.appendChild(cacheCard);

      cacheCard.querySelector("#ctm-data-saver-toggle").addEventListener("change", (e) => {
        try {
          window.AndroidTactBridge.setDataSaverCacheEnabled(e.target.checked);
        } catch (_) {
        }
      });
      cacheCard.querySelector("#ctm-clear-data-saver-btn").addEventListener("click", () => {
        try {
          window.AndroidTactBridge.clearDataSaverCache();
        } catch (_) {
        }
        renderNotifySettings(container);
      });
    }

    // 5. アプリのアップデート確認カード
    if (typeof window.AndroidTactBridge.checkForUpdate === "function") {
      let currentVer = "";
      try {
        currentVer = window.AndroidTactBridge.getAppVersion() || "";
      } catch (_) {
        currentVer = "";
      }
      const hasNew = Boolean(state.updateInfo && state.updateInfo.hasUpdate);
      const updateCard = document.createElement("div");
      updateCard.className = "ctm-settings-card";
      updateCard.innerHTML = `
        <div class="ctm-settings-row">
          <div>
            <p class="ctm-settings-title">アプリのアップデート</p>
            <p class="ctm-settings-desc" id="ctm-update-status-desc">${
              state.updateStatusText || (currentVer ? `現在のバージョン: v${currentVer}` : "最新バージョンを確認します")
            }</p>
          </div>
          ${
            hasNew
              ? `<button type="button" class="ctm-primary-btn" id="ctm-card-download-update-btn">v${state.updateInfo.latestVersion} に更新</button>`
              : `<button type="button" class="ctm-primary-btn" id="ctm-check-update-btn">確認する</button>`
          }
        </div>
      `;
      container.appendChild(updateCard);

      const dlBtn = updateCard.querySelector("#ctm-card-download-update-btn");
      if (dlBtn && hasNew) {
        dlBtn.addEventListener("click", () => {
          try {
            window.AndroidTactBridge.downloadAndInstallUpdate(
              state.updateInfo.downloadUrl,
              state.updateInfo.latestVersion
            );
          } catch (_) {
          }
        });
      }

      const checkBtn = updateCard.querySelector("#ctm-check-update-btn");
      if (checkBtn) {
        checkBtn.addEventListener("click", () => {
          state.updateStatusText = "最新バージョンを確認しています...";
          renderNotifySettings(container);
          try {
            window.AndroidTactBridge.checkForUpdate(false);
          } catch (_) {
            state.updateStatusText = "確認に失敗しました";
            renderNotifySettings(container);
          }
        });
      }
    }
  }

  function syncNotificationsToNative() {
    if (!window.AndroidTactBridge) return;
    try {
      const now = Date.now();
      const pending = state.tasks
        .filter((t) => !isTaskDone(t) && t.dueMs > now)
        .map((t) => ({
          id: t.id,
          title: t.title,
          courseTitle: t.courseTitle,
          type: t.type,
          dueMs: t.dueMs,
          url: t.url,
        }));
      const offsets = state.notifySettings.enabled ? state.notifySettings.offsetsMinutes : [];
      if (typeof window.AndroidTactBridge.syncSiteNames === "function") {
        const siteNames = {};
        Object.values(state.sites).forEach((s) => {
          if (s && s.id && s.title) siteNames[s.id] = s.title;
        });
        window.AndroidTactBridge.syncSiteNames(JSON.stringify(siteNames));
      }
      if (typeof window.AndroidTactBridge.setNotifyNewAssignments === "function") {
        window.AndroidTactBridge.setNotifyNewAssignments(
          Boolean(state.notifySettings.notifyNewAssignments)
        );
      }
      if (typeof window.AndroidTactBridge.setBackgroundSyncIntervalHours === "function") {
        window.AndroidTactBridge.setBackgroundSyncIntervalHours(
          Number(state.notifySettings.syncIntervalHours)
        );
      }
      if (typeof window.AndroidTactBridge.syncTasksWithSettings === "function") {
        state.scheduledCount = window.AndroidTactBridge.syncTasksWithSettings(
          JSON.stringify(pending),
          JSON.stringify(offsets)
        );
      } else if (typeof window.AndroidTactBridge.syncTasks === "function") {
        state.scheduledCount = window.AndroidTactBridge.syncTasks(JSON.stringify(pending));
      }
    } catch (_) {
      // ブリッジ呼び出し失敗時は無視
    }
  }

  // =========================================================
  // 講義資料一覧の左端に ☆ / ★ ボタンを配置 (Android / iOS 両対応)
  // =========================================================
  function getSavedFavoriteUrlSet() {
    const set = new Set();
    try {
      const list = JSON.parse(PdfStorageBridge.getFavoritePdfs() || "[]");
      if (Array.isArray(list)) {
        list.forEach((it) => {
          if (it && it.sourceUrl) set.add(it.sourceUrl);
        });
      }
    } catch (_) {
    }
    return set;
  }

  function injectResourceStarButtons() {
    const savedUrls = getSavedFavoriteUrlSet();
    const links = document.querySelectorAll('a[href*="/access/content/"]');

    links.forEach((link) => {
      if (link.closest("#ctm-sheet")) return;
      const rawHref = link.getAttribute("href");
      if (!rawHref) return;

      let absUrl = "";
      try {
        absUrl = new URL(rawHref, location.href).href;
      } catch (_) {
        return;
      }

      // フォルダリンク（末尾が /）やテキストが空のリンクは対象外
      if (absUrl.endsWith("/")) return;
      const labelText = (link.textContent || "").replace(/\s+/g, " ").trim();
      if (!labelText) return;

      // すでに星ボタンが付いていれば状態だけ最新化
      const prev = link.previousElementSibling;
      if (prev && prev.classList.contains("ctm-star-btn")) {
        if (!prev.classList.contains("ctm-star-loading")) {
          const isSaved = savedUrls.has(absUrl);
          prev.classList.toggle("ctm-star-saved", isSaved);
          prev.textContent = isSaved ? "★" : "☆";
        }
        return;
      }

      const isSaved = savedUrls.has(absUrl);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ctm-star-btn${isSaved ? " ctm-star-saved" : ""}`;
      btn.setAttribute("data-ctm-pdf-url", absUrl);
      btn.setAttribute("aria-label", `${labelText} をオフライン保存`);
      btn.textContent = isSaved ? "★" : "☆";

      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();

        if (btn.classList.contains("ctm-star-loading")) return;

        if (btn.classList.contains("ctm-star-saved")) {
          // 保存済み → お気に入り解除
          try {
            PdfStorageBridge.removeFavoritePdfByUrl(absUrl);
          } catch (_) {
          }
          btn.classList.remove("ctm-star-saved");
          btn.textContent = "☆";
          return;
        }

        // 未保存 → バックグラウンドで取得＆PDF検証して保存
        btn.classList.add("ctm-star-loading");
        btn.textContent = "⏳";
        const fileName = labelText.endsWith(".pdf") ? labelText : `${labelText}.pdf`;
        try {
          PdfStorageBridge.savePdfFromUrl(absUrl, fileName);
        } catch (_) {
          btn.classList.remove("ctm-star-loading");
          btn.textContent = "☆";
        }
      });

      link.parentNode.insertBefore(btn, link);
    });
  }

  // =========================================================
  // TACT ヘッダーのベルマーク左隣に学士帽（履修・成績確認）＆斜め鉛筆（AE3）アイコンを配置
  // =========================================================
  function getPortalShortcutConfig() {
    if (state.notifySettings && state.notifySettings.portalTarget === "gifu") {
      return {
        url: GIFU_PORTAL_URL,
        title: "岐阜大学ポータル（ALSS）",
        ariaLabel: "岐阜大学ポータル（ALSS）を開く",
      };
    }
    return {
      url: CAMPUSMATE_URL,
      title: "履修・成績確認（Campusmate）",
      ariaLabel: "履修・成績確認（Campusmate）を開く",
    };
  }

  function injectCampusmateHeaderButton() {
    const headerRoot = document.querySelector(".Mrphs-topHeader, #headerMax, #mastLogin");
    if (!headerRoot) return;

    const bellRaw =
      headerRoot.querySelector('[id*="bullhorn"]') ||
      headerRoot.querySelector('[class*="bullhorn"]') ||
      headerRoot.querySelector(".fa-bell, .fa-bell-o");
    if (!bellRaw) return;

    const bellTarget = bellRaw.closest("a, button, .Mrphs-bullhorn, [id*='bullhorn'], [class*='bullhorn']") || bellRaw;
    const parent = bellTarget.parentElement;
    if (!parent) return;

    // 1. 学士帽アイコン（名大 Campusmate / 岐大 ALSS を設定に応じて切替）
    const portalCfg = getPortalShortcutConfig();
    let campusBtn = document.getElementById("ctm-campusmate-btn");
    if (!campusBtn) {
      campusBtn = document.createElement("a");
      campusBtn.id = "ctm-campusmate-btn";
      campusBtn.className = "ctm-campusmate-btn";
      if (!window.AndroidTactBridge) {
        // iOS Safari 等では新しいタブで開き、元の TACT タブにすぐ戻れるようにする
        campusBtn.target = "_blank";
        campusBtn.rel = "noopener";
      }
      campusBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">' +
        '<path d="M12 3L1 9l11 6 9-4.91V17h2V9L12 3zm-7 9.18V16c0 1.66 3.13 3 7 3s7-1.34 7-3v-3.82L12 16l-7-3.82z"/>' +
        "</svg>";

      if (parent.tagName === "LI" && parent.parentElement) {
        const li = document.createElement("li");
        li.className = "ctm-campusmate-li";
        li.appendChild(campusBtn);
        parent.parentElement.insertBefore(li, parent);
      } else {
        parent.insertBefore(campusBtn, bellTarget);
      }
    }
    campusBtn.href = portalCfg.url;
    campusBtn.title = portalCfg.title;
    campusBtn.setAttribute("aria-label", portalCfg.ariaLabel);

    // 2. 斜め鉛筆アイコン（AE3 英語学習サイト）：設定で表示/非表示を切替可能
    const showAe3 = !state.notifySettings || state.notifySettings.showAe3Button !== false;
    const existingAe3 = document.getElementById("ctm-ae3-btn");
    if (!showAe3) {
      if (existingAe3) {
        const ae3Li = existingAe3.closest("li.ctm-ae3-li");
        if (ae3Li) ae3Li.remove();
        else existingAe3.remove();
      }
    } else if (!existingAe3) {
      const ae3Link = document.createElement("a");
      ae3Link.id = "ctm-ae3-btn";
      ae3Link.className = "ctm-ae3-btn";
      ae3Link.href = AE3_URL;
      ae3Link.title = "Academic Express 3（AE3）";
      ae3Link.setAttribute("aria-label", "Academic Express 3（AE3）を開く");
      ae3Link.innerHTML =
        '<svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true">' +
        '<path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z"/>' +
        "</svg>";

      if (parent.tagName === "LI" && parent.parentElement) {
        const li = document.createElement("li");
        li.className = "ctm-ae3-li";
        li.appendChild(ae3Link);
        const campusLi = campusBtn ? campusBtn.closest("li") : null;
        if (campusLi && campusLi.parentElement === parent.parentElement) {
          parent.parentElement.insertBefore(li, campusLi);
        } else {
          parent.parentElement.insertBefore(li, parent);
        }
      } else if (campusBtn && campusBtn.parentElement === parent) {
        parent.insertBefore(ae3Link, campusBtn);
      } else {
        parent.insertBefore(ae3Link, bellTarget);
      }
    }
  }

  function applyAllUI() {
    ensureUI();
    applyTheme();
    injectCampusmateHeaderButton();
    highlightCourseLists();
    injectResourceStarButtons();
    updateFab();
    syncNotificationsToNative();
    if (state.isOpen) {
      renderTaskList();
    }
  }

  // =========================================================
  // DOM 変化の監視 (モバイルドロワー開閉時に即座に色付け)
  // =========================================================
  function observeCourseDrawer() {
    let timer = null;
    const isInternalCtmNode = (node) => {
      if (!node || node.nodeType !== 1) return false;
      return Boolean(
        node.id === "ctm-fab" ||
        node.id === "ctm-backdrop" ||
        node.id === "ctm-sheet" ||
        node.id === "ctm-inline-pdf-sheet" ||
        node.id === "ctm-news-backdrop" ||
        node.id === "ctm-glass-backdrop" ||
        node.id === "ctm-ios-update-backdrop" ||
        node.id === "ctm-manual-task-backdrop" ||
        node.id === "ctm-local-pdf-backdrop" ||
        node.id === "ctm-note-backdrop" ||
        node.id === "ctm-campusmate-btn" ||
        node.classList?.contains("ctm-campusmate-li") ||
        node.id === "ctm-ae3-btn" ||
        node.classList?.contains("ctm-ae3-li") ||
        node.classList?.contains("ctm-course-badge") ||
        node.classList?.contains("ctm-star-btn") ||
        node.closest?.("#ctm-fab, #ctm-backdrop, #ctm-sheet, #ctm-inline-pdf-sheet, #ctm-news-backdrop, #ctm-glass-backdrop, #ctm-ios-update-backdrop, #ctm-manual-task-backdrop, #ctm-local-pdf-backdrop, #ctm-note-backdrop")
      );
    };
    const observer = new MutationObserver((mutations) => {
      // ボトムシート・モーダル内部の操作や自前バッジ追加・削除だけの変化は無視して負荷を防ぐ
      const hasExternalChange = mutations.some((m) => {
        if (isInternalCtmNode(m.target)) return false;
        const added = m.addedNodes ? Array.from(m.addedNodes) : [];
        const removed = m.removedNodes ? Array.from(m.removedNodes) : [];
        if (added.length === 0 && removed.length === 0) return false;
        return added.some((n) => !isInternalCtmNode(n)) || removed.some((n) => !isInternalCtmNode(n));
      });
      if (!hasExternalChange) return;

      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        injectCampusmateHeaderButton();
        highlightCourseLists();
        injectResourceStarButtons();
        const mode = state.notifySettings.themeMode || "auto";
        const prefersDark =
          window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
        const isDarkNow = mode === "dark" || (mode === "auto" && prefersDark);
        syncIframeDarkTheme(isDarkNow);
        syncAutoDarkWhiteElements(isDarkNow);
      }, 260);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  // ネイティブ側から PDF 直接保存の結果を受け取るコールバック
  window.__CTM_ON_PDF_SAVE_RESULT__ = function (url, success) {
    const buttons = document.querySelectorAll(".ctm-star-btn");
    buttons.forEach((btn) => {
      if (btn.getAttribute("data-ctm-pdf-url") !== url) return;
      btn.classList.remove("ctm-star-loading");
      if (success) {
        btn.classList.add("ctm-star-saved");
        btn.textContent = "★";
      } else {
        btn.classList.remove("ctm-star-saved");
        btn.textContent = "☆";
      }
    });
    if (state.isOpen && state.activeTab === "pdfs") {
      renderTaskList();
    }
  };

  // ネイティブ側から端末 PDF 取り込み完了を受け取るコールバック
  window.__CTM_ON_LOCAL_PDF_IMPORTED__ = function () {
    if (state.lastImportedPdfFolder) {
      delete state.collapsedPdfFolders[state.lastImportedPdfFolder];
    }
    if (state.isOpen && state.activeTab === "pdfs") {
      renderTaskList();
    }
  };

  // ネイティブ側から通知権限の変更を受け取ったときに UI を即座に再描画
  window.__CTM_ON_PERMISSION_CHANGED__ = function () {
    if (state.isOpen) {
      renderTaskList();
    }
  };

  // ネイティブ側からアップデート確認結果を受け取るコールバック
  window.__CTM_ON_UPDATE_RESULT__ = function (jsonStr, silent) {
    try {
      const info = JSON.parse(jsonStr);
      state.updateInfo = info;
      if (info.hasUpdate) {
        state.updateStatusText = `新しいバージョン v${info.latestVersion} が利用可能です！`;
      } else if (info.errorMessage) {
        state.updateStatusText = silent ? "" : info.errorMessage;
      } else {
        state.updateStatusText = `最新バージョン（v${info.currentVersion}）をお使いです`;
      }
      if (state.isOpen) {
        renderTaskList();
      }
    } catch (_) {
      // 無視
    }
  };

  // =========================================================
  // Liquid Glass 設定ポップアップ（説明＋お試しボタン＋緑/赤ガラススライド ON/OFF）
  // =========================================================
  function openGlassSettingsModal(settingsContainer) {
    let backdrop = document.getElementById("ctm-glass-backdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "ctm-glass-backdrop";
      backdrop.innerHTML = `
        <div id="ctm-glass-modal" role="dialog" aria-label="Liquid Glass 設定">
          <div class="ctm-glass-modal-head">
            <h3 class="ctm-glass-modal-title">✨ Liquid Glass 設定</h3>
            <button type="button" class="ctm-icon-btn" id="ctm-glass-close-btn">閉じる</button>
          </div>
          <div class="ctm-glass-modal-body">
            <p class="ctm-glass-desc">
              背後の画面が透けるすりガラスの質感、光沢のあるガラスリム、バネのように滑らかに移動するタブレンズを楽しめる UI モードです。ライト／ダークテーマと自由に組み合わせられます。
            </p>
            <div class="ctm-glass-try-wrap">
              <button type="button" class="ctm-glass-try-btn" id="ctm-glass-try-btn">✨ タップしてお試し</button>
              <span class="ctm-glass-try-msg" id="ctm-glass-try-msg">押すとガラスボタンの弾む感触を試せます</span>
            </div>
            <div>
              <p class="ctm-settings-title" style="margin-bottom:8px;">Liquid Glass UI の切り替え</p>
              <div class="ctm-glass-toggle-slider" id="ctm-glass-toggle-slider">
                <div class="ctm-glass-toggle-thumb"></div>
                <button type="button" class="ctm-glass-toggle-btn" data-val="on">ON</button>
                <button type="button" class="ctm-glass-toggle-btn" data-val="off">OFF</button>
              </div>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeGlassSettingsModal();
      });
      backdrop.querySelector("#ctm-glass-close-btn").addEventListener("click", closeGlassSettingsModal);

      let tryCount = 0;
      const tryMessages = [
        "✨ ぷっくり弾むガラスの感触です！",
        "💎 光沢リムとすりガラスが反映されます",
        "🫧 タブ切替もガラスレンズで滑らかに動きます",
      ];
      backdrop.querySelector("#ctm-glass-try-btn").addEventListener("click", () => {
        const msgEl = backdrop.querySelector("#ctm-glass-try-msg");
        if (msgEl) msgEl.textContent = tryMessages[tryCount % tryMessages.length];
        tryCount++;
      });
    }

    const slider = backdrop.querySelector("#ctm-glass-toggle-slider");
    const thumb = slider.querySelector(".ctm-glass-toggle-thumb");
    const syncSliderVisual = (overrideOn) => {
      const isOn = typeof overrideOn === "boolean" ? overrideOn : Boolean(state.notifySettings.liquidGlassEnabled);
      slider.classList.toggle("ctm-state-on", isOn);
      slider.classList.toggle("ctm-state-off", !isOn);
      slider.querySelectorAll(".ctm-glass-toggle-btn").forEach((b) => {
        const val = b.getAttribute("data-val");
        b.classList.toggle("ctm-selected", (isOn && val === "on") || (!isOn && val === "off"));
      });
    };
    syncSliderVisual();

    const commitGlassState = (nextOn) => {
      state.notifySettings.liquidGlassEnabled = nextOn;
      saveNotifySettings();
      applyTheme();
      syncSliderVisual();
      requestAnimationFrame(updateTabLens);
      const listEl = document.getElementById("ctm-list") || settingsContainer;
      if (listEl && state.activeTab === "settings") {
        renderNotifySettings(listEl);
      }
    };

    if (!slider.getAttribute("data-ctm-gesture-bound")) {
      slider.setAttribute("data-ctm-gesture-bound", "1");
      attachGlassSliderGesture(
        slider,
        thumb,
        () => (state.notifySettings.liquidGlassEnabled ? 0 : 1),
        (idx) => syncSliderVisual(idx === 0),
        (idx) => commitGlassState(idx === 0)
      );
    }

    slider.querySelectorAll(".ctm-glass-toggle-btn").forEach((btn) => {
      btn.onclick = () => {
        if (slider.getAttribute("data-ctm-just-slid") === "1") return;
        commitGlassState(btn.getAttribute("data-val") === "on");
      };
    });

    backdrop.classList.add("ctm-open");
    applyTheme();
    syncNativeOverlayState();
  }

  function closeGlassSettingsModal() {
    const backdrop = document.getElementById("ctm-glass-backdrop");
    if (backdrop) backdrop.classList.remove("ctm-open");
    syncNativeOverlayState();
  }

  // =========================================================
  // iOS / iPadOS (Userscript) 専用アップデート手順モーダル
  // =========================================================
  function openIosUpdateGuideModal() {
    let backdrop = document.getElementById("ctm-ios-update-backdrop");
    if (!backdrop) {
      const imgBase = "https://raw.githubusercontent.com/tadanokitsune/comfortable-tact-mobile/main/docs/images";
      backdrop = document.createElement("div");
      backdrop.id = "ctm-ios-update-backdrop";
      backdrop.innerHTML = `
        <div id="ctm-ios-update-modal" role="dialog" aria-label="iOS アップデート方法">
          <div class="ctm-glass-modal-head">
            <h3 class="ctm-glass-modal-title" id="ctm-ios-modal-title">📲 iPhone / iPad の更新方法</h3>
            <button type="button" class="ctm-icon-btn" id="ctm-ios-update-close-btn">閉じる</button>
          </div>
          <div class="ctm-glass-modal-body" id="ctm-ios-view-auto">
            <p class="ctm-glass-desc" id="ctm-ios-update-ver-note"></p>
            <ol class="ctm-ios-steps">
              <li>
                <div>Safari のアドレスバーにある <strong><code>&lt;/&gt;</code>（Userscripts アイコン）</strong> をタップします（表示されない場合はパズルマーク → Userscripts）。</div>
                <img class="ctm-ios-step-img" src="${imgBase}/ios-update-1.png" alt="アドレスバーのUserscriptsアイコンをタップ" loading="lazy" onerror="this.style.display='none'" />
              </li>
              <li>
                <div>開いたメニューの左上にある <strong>雲のマーク（更新アイコン）</strong> をタップします。</div>
                <img class="ctm-ios-step-img" src="${imgBase}/ios-update-2.png" alt="左上の雲のアイコンをタップ" loading="lazy" onerror="this.style.display='none'" />
              </li>
              <li>
                <div><strong>「Check Updates」</strong> をタップして更新を実行し、TACT を再読み込みすると最新版が反映されます。</div>
                <img class="ctm-ios-step-img" src="${imgBase}/ios-update-3.png" alt="Check Updatesをタップ" loading="lazy" onerror="this.style.display='none'" />
              </li>
            </ol>
            <div class="ctm-ios-link-box">
              <button type="button" class="ctm-icon-btn" id="ctm-ios-show-manual-btn">うまく更新できない場合はこちら</button>
            </div>
          </div>
          <div class="ctm-glass-modal-body" id="ctm-ios-view-manual" style="display:none;">
            <p class="ctm-glass-desc">Userscripts の自動更新でうまくいかない場合は、以下の手順で最新版ファイルを手動で差し替えてください。</p>
            <ol class="ctm-ios-steps">
              <li>下の <strong>「最新版をダウンロード」</strong> を <strong>長押し</strong> → <strong>「リンク先のファイルをダウンロード」</strong> を選びます。</li>
              <li><strong>「ファイル」アプリ</strong> を開き、<strong>「この iPhone 内 / この iPad 内」→「ダウンロード」</strong> フォルダに移動します。</li>
              <li>保存された <code>comfortable-tact.user.js</code> を <strong>長押し</strong> → <strong>「移動」</strong> を選択します。</li>
              <li><strong>Userscripts で選択しているフォルダ</strong> を選んで移動（同じファイルがある場合は置き換え）します。</li>
              <li>Safari で TACT を再読み込みすると最新版が反映されます。</li>
            </ol>
            <div class="ctm-ios-link-box">
              <a class="ctm-primary-btn ctm-ios-dl-link" href="${IOS_USERSCRIPT_DOWNLOAD_URL}" target="_blank" rel="noopener">最新版をダウンロード（長押し）</a>
              <button type="button" class="ctm-icon-btn" id="ctm-ios-copy-url-btn">ダウンロード URL をコピー</button>
              <button type="button" class="ctm-icon-btn" id="ctm-ios-back-auto-btn">← 通常の更新方法に戻る</button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      const showManualView = (isManual) => {
        const autoView = backdrop.querySelector("#ctm-ios-view-auto");
        const manualView = backdrop.querySelector("#ctm-ios-view-manual");
        const titleEl = backdrop.querySelector("#ctm-ios-modal-title");
        if (autoView) autoView.style.display = isManual ? "none" : "";
        if (manualView) manualView.style.display = isManual ? "" : "none";
        if (titleEl) {
          titleEl.textContent = isManual ? "📂 手動ダウンロードでの更新方法" : "📲 iPhone / iPad の更新方法";
        }
      };

      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeIosUpdateGuideModal();
      });
      backdrop.querySelector("#ctm-ios-update-close-btn").addEventListener("click", closeIosUpdateGuideModal);
      backdrop.querySelector("#ctm-ios-show-manual-btn").addEventListener("click", () => showManualView(true));
      backdrop.querySelector("#ctm-ios-back-auto-btn").addEventListener("click", () => showManualView(false));
      backdrop._resetToAutoView = () => showManualView(false);
      backdrop.querySelector("#ctm-ios-copy-url-btn").addEventListener("click", () => {
        const btn = backdrop.querySelector("#ctm-ios-copy-url-btn");
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(IOS_USERSCRIPT_DOWNLOAD_URL).then(() => {
            if (btn) btn.textContent = "コピーしました！Safari に貼り付けてください";
            setTimeout(() => {
              if (btn) btn.textContent = "ダウンロード URL をコピー";
            }, 2500);
          }).catch(() => {
            window.prompt("下の URL をコピーして Safari で開いてください", IOS_USERSCRIPT_DOWNLOAD_URL);
          });
        } else {
          window.prompt("下の URL をコピーして Safari で開いてください", IOS_USERSCRIPT_DOWNLOAD_URL);
        }
      });
    }

    if (typeof backdrop._resetToAutoView === "function") {
      backdrop._resetToAutoView();
    }

    const noteEl = backdrop.querySelector("#ctm-ios-update-ver-note");
    if (noteEl) {
      if (state.updateInfo && state.updateInfo.hasUpdate) {
        noteEl.textContent = `現在: v${SCRIPT_VERSION} → 最新: v${state.updateInfo.latestVersion} が公開されています。`;
      } else {
        noteEl.textContent = `現在ご利用中のバージョン: v${SCRIPT_VERSION}（Safari の Userscripts 拡張機能用）`;
      }
    }

    backdrop.classList.add("ctm-open");
    applyTheme();
  }

  function closeIosUpdateGuideModal() {
    const backdrop = document.getElementById("ctm-ios-update-backdrop");
    if (backdrop) backdrop.classList.remove("ctm-open");
  }

  // =========================================================
  // ライト / ダーク / Liquid Glass 完全対応のカスタム選択ピッカー
  // =========================================================
  function renderCustomPicker(containerEl, options, initialValue, onChange) {
    containerEl.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "ctm-picker";

    let currentValue = initialValue;
    if (!options.some((o) => o.value === currentValue) && options.length > 0) {
      currentValue = options[0].value;
    }

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "ctm-picker-trigger";

    const labelSpan = document.createElement("span");
    labelSpan.className = "ctm-picker-label";
    const arrowSpan = document.createElement("span");
    arrowSpan.className = "ctm-picker-arrow";
    arrowSpan.textContent = "▼";
    trigger.appendChild(labelSpan);
    trigger.appendChild(arrowSpan);

    const menu = document.createElement("div");
    menu.className = "ctm-picker-menu";

    const updateUI = () => {
      const found = options.find((o) => o.value === currentValue) || options[0];
      labelSpan.textContent = found ? found.label : "選択してください";
      menu.querySelectorAll(".ctm-picker-item").forEach((itemBtn) => {
        const isSel = itemBtn.getAttribute("data-value") === currentValue;
        itemBtn.classList.toggle("ctm-selected", isSel);
      });
    };

    options.forEach((opt) => {
      const itemBtn = document.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = "ctm-picker-item";
      itemBtn.setAttribute("data-value", opt.value);

      const textSpan = document.createElement("span");
      textSpan.className = "ctm-picker-item-text";
      textSpan.textContent = opt.label;
      const checkSpan = document.createElement("span");
      checkSpan.className = "ctm-picker-check";
      checkSpan.textContent = "✓";

      itemBtn.appendChild(textSpan);
      itemBtn.appendChild(checkSpan);
      itemBtn.addEventListener("click", () => {
        currentValue = opt.value;
        wrap.classList.remove("ctm-picker-open");
        updateUI();
        if (typeof onChange === "function") onChange(currentValue);
      });
      menu.appendChild(itemBtn);
    });

    trigger.addEventListener("click", () => {
      const willOpen = !wrap.classList.contains("ctm-picker-open");
      document.querySelectorAll(".ctm-picker.ctm-picker-open").forEach((el) => {
        if (el !== wrap) el.classList.remove("ctm-picker-open");
      });
      wrap.classList.toggle("ctm-picker-open", willOpen);
    });

    wrap.appendChild(trigger);
    wrap.appendChild(menu);
    containerEl.appendChild(wrap);
    updateUI();

    return {
      getValue: () => currentValue,
      setValue: (val) => {
        currentValue = val;
        updateUI();
      },
      close: () => wrap.classList.remove("ctm-picker-open"),
    };
  }

  // =========================================================
  // ライト / ダーク / Liquid Glass 対応 縦スクロール日時ホイールピッカー
  // =========================================================
  function renderWheelDateTimePicker(containerEl, initialMs) {
    const ITEM_H = 40;
    const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

    const initDate = new Date(initialMs);
    let selMonth = initDate.getMonth() + 1; // 1..12
    let selDay = initDate.getDate();        // 1..31
    let selHour = initDate.getHours();      // 0..23
    let selMinute = initDate.getMinutes();  // 0..59
    const baseYear = initDate.getFullYear();

    // 選択された月日から適切な年を自動判定（例: 12月に1月を選んだら翌年）
    function resolveYear(m, d) {
      const now = new Date();
      const thisYear = now.getFullYear();
      // 編集時などで明確に別年が初期値の場合は、同じ月なら初期年を優先
      if (baseYear !== thisYear && m === initDate.getMonth() + 1) {
        return baseYear;
      }
      const candidate = new Date(thisYear, m - 1, d, 23, 59, 59);
      // 現在より 30 日以上前なら翌年扱い（例: 12月に1〜2月の締切を設定するとき）
      if (candidate.getTime() < now.getTime() - 30 * 24 * 60 * 60 * 1000) {
        return thisYear + 1;
      }
      return thisYear;
    }

    function getDaysInMonth(y, m) {
      return new Date(y, m, 0).getDate();
    }

    containerEl.innerHTML = "";
    const root = document.createElement("div");
    root.className = "ctm-dt-picker";

    // 上部リアルタイムプレビュー（○月○日(曜) ○○:○○）
    const preview = document.createElement("div");
    preview.className = "ctm-dt-preview";
    root.appendChild(preview);

    // 4列ホイールコンテナ
    const wheelsWrap = document.createElement("div");
    wheelsWrap.className = "ctm-dt-wheels";

    // 中央選択ハイライト帯
    const highlightBand = document.createElement("div");
    highlightBand.className = "ctm-dt-highlight";
    wheelsWrap.appendChild(highlightBand);

    function createColumn(headerText, items, getInitialIdx, onSelectIdx) {
      const colWrap = document.createElement("div");
      colWrap.className = "ctm-dt-col-wrap";

      const head = document.createElement("div");
      head.className = "ctm-dt-col-head";
      head.textContent = headerText;
      colWrap.appendChild(head);

      const scroller = document.createElement("div");
      scroller.className = "ctm-dt-col";

      const renderItems = (newItems, targetIdx) => {
        scroller.innerHTML = "";
        const topPad = document.createElement("div");
        topPad.className = "ctm-dt-spacer";
        scroller.appendChild(topPad);

        newItems.forEach((label, idx) => {
          const item = document.createElement("div");
          item.className = "ctm-dt-item";
          item.textContent = label;
          item.addEventListener("click", () => {
            scroller.scrollTo({ top: idx * ITEM_H, behavior: "smooth" });
          });
          scroller.appendChild(item);
        });

        const botPad = document.createElement("div");
        botPad.className = "ctm-dt-spacer";
        scroller.appendChild(botPad);

        const clamped = Math.max(0, Math.min(newItems.length - 1, targetIdx));
        scroller.scrollTop = clamped * ITEM_H;
        updateActiveVisual(clamped);
      };

      const updateActiveVisual = (activeIdx) => {
        const els = scroller.querySelectorAll(".ctm-dt-item");
        els.forEach((el, i) => {
          el.classList.toggle("ctm-dt-active", i === activeIdx);
        });
      };

      let scrollRaf = null;
      scroller.addEventListener("scroll", () => {
        if (scrollRaf) cancelAnimationFrame(scrollRaf);
        scrollRaf = requestAnimationFrame(() => {
          const count = scroller.querySelectorAll(".ctm-dt-item").length;
          if (count === 0) return;
          const idx = Math.max(0, Math.min(count - 1, Math.round(scroller.scrollTop / ITEM_H)));
          updateActiveVisual(idx);
          onSelectIdx(idx);
        });
      }, { passive: true });

      renderItems(items, getInitialIdx());
      colWrap.appendChild(scroller);
      wheelsWrap.appendChild(colWrap);

      return {
        scroller,
        renderItems,
        syncTo: (idx) => {
          scroller.scrollTop = Math.max(0, idx) * ITEM_H;
          updateActiveVisual(Math.max(0, idx));
        },
      };
    }

    const updatePreview = () => {
      const y = resolveYear(selMonth, selDay);
      const maxD = getDaysInMonth(y, selMonth);
      if (selDay > maxD) selDay = maxD;
      const dObj = new Date(y, selMonth - 1, selDay, selHour, selMinute, 0, 0);
      const wd = WEEKDAYS[dObj.getDay()];
      const hh = String(selHour).padStart(2, "0");
      const mm = String(selMinute).padStart(2, "0");
      const nowYear = new Date().getFullYear();
      const yearPrefix = y !== nowYear ? `${y}年` : "";
      preview.textContent = `${yearPrefix}${selMonth}月${selDay}日(${wd}) ${hh}:${mm}`;
    };

    const monthItems = Array.from({ length: 12 }, (_, i) => `${i + 1}月`);
    const makeDayItems = (y, m) => Array.from({ length: getDaysInMonth(y, m) }, (_, i) => `${i + 1}日`);
    const hourItems = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, "0")}時`);
    const minItems = Array.from({ length: 60 }, (_, i) => `${String(i).padStart(2, "0")}分`);

    let dayCol = null;
    const monthCol = createColumn("月", monthItems, () => selMonth - 1, (idx) => {
      const nextM = idx + 1;
      if (nextM === selMonth) return;
      selMonth = nextM;
      const y = resolveYear(selMonth, Math.min(selDay, 28));
      const maxD = getDaysInMonth(y, selMonth);
      if (selDay > maxD) selDay = maxD;
      if (dayCol) {
        dayCol.renderItems(makeDayItems(y, selMonth), selDay - 1);
      }
      updatePreview();
    });

    dayCol = createColumn("日", makeDayItems(resolveYear(selMonth, selDay), selMonth), () => selDay - 1, (idx) => {
      selDay = idx + 1;
      updatePreview();
    });

    const hourCol = createColumn("時", hourItems, () => selHour, (idx) => {
      selHour = idx;
      updatePreview();
    });

    const minCol = createColumn("分", minItems, () => selMinute, (idx) => {
      selMinute = idx;
      updatePreview();
    });

    root.appendChild(wheelsWrap);

    // よく使う締切時刻のワンタップクイックボタン
    const quickRow = document.createElement("div");
    quickRow.className = "ctm-dt-quick-row";
    const QUICK_TIMES = [
      { label: "12:00", h: 12, m: 0 },
      { label: "17:00", h: 17, m: 0 },
      { label: "23:55", h: 23, m: 55 },
      { label: "23:59", h: 23, m: 59 },
    ];
    QUICK_TIMES.forEach((qt) => {
      const qBtn = document.createElement("button");
      qBtn.type = "button";
      qBtn.className = "ctm-dt-quick-btn";
      qBtn.textContent = qt.label;
      qBtn.addEventListener("click", () => {
        selHour = qt.h;
        selMinute = qt.m;
        hourCol.syncTo(selHour);
        minCol.syncTo(selMinute);
        updatePreview();
      });
      quickRow.appendChild(qBtn);
    });
    root.appendChild(quickRow);

    containerEl.appendChild(root);
    updatePreview();

    return {
      syncPositions: () => {
        monthCol.syncTo(selMonth - 1);
        dayCol.syncTo(selDay - 1);
        hourCol.syncTo(selHour);
        minCol.syncTo(selMinute);
        updatePreview();
      },
      getTimestamp: () => {
        const y = resolveYear(selMonth, selDay);
        const maxD = getDaysInMonth(y, selMonth);
        const d = Math.min(selDay, maxD);
        return new Date(y, selMonth - 1, d, selHour, selMinute, 0, 0).getTime();
      },
    };
  }

  // =========================================================
  // TACT 外課題の手動追加・編集モーダル（この端末のみ保存）
  // =========================================================
  function openManualTaskModal(editingTask) {
    let backdrop = document.getElementById("ctm-manual-task-backdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "ctm-manual-task-backdrop";
      backdrop.innerHTML = `
        <div id="ctm-manual-task-modal" role="dialog" aria-label="課題を手動追加">
          <div class="ctm-glass-modal-head">
            <h3 class="ctm-glass-modal-title" id="ctm-manual-modal-title">📝 課題を手動追加</h3>
            <button type="button" class="ctm-icon-btn" id="ctm-manual-close-btn">閉じる</button>
          </div>
          <div class="ctm-glass-modal-body">
            <p class="ctm-glass-desc">TACT 以外で出された課題をこの端末だけに登録できます。通知やウィジェット、科目一覧の色分けにも自動で反映されます。</p>
            <div class="ctm-form-field">
              <label class="ctm-form-label">科目（お気に入り講義）</label>
              <div id="ctm-manual-course-picker"></div>
              <input type="text" class="ctm-input ctm-form-control" id="ctm-manual-course-custom" placeholder="科目名を入力（例: 英語ゼミ / 実験レポート）" style="display:none;margin-top:6px;" />
            </div>
            <div class="ctm-form-field">
              <label class="ctm-form-label" for="ctm-manual-title-input">課題名（必須）</label>
              <input type="text" class="ctm-input ctm-form-control" id="ctm-manual-title-input" placeholder="例: 演習プリント 第5回" />
            </div>
            <div class="ctm-form-field">
              <label class="ctm-form-label">締切日時（縦スクロールで選択）</label>
              <div id="ctm-manual-due-picker"></div>
            </div>
            <div class="ctm-form-actions">
              <button type="button" class="ctm-icon-btn" id="ctm-manual-cancel-btn">キャンセル</button>
              <button type="button" class="ctm-primary-btn" id="ctm-manual-save-btn">保存する</button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeManualTaskModal();
      });
      backdrop.querySelector("#ctm-manual-close-btn").addEventListener("click", closeManualTaskModal);
      backdrop.querySelector("#ctm-manual-cancel-btn").addEventListener("click", closeManualTaskModal);
    }

    const modalTitle = backdrop.querySelector("#ctm-manual-modal-title");
    const pickerHost = backdrop.querySelector("#ctm-manual-course-picker");
    const customInput = backdrop.querySelector("#ctm-manual-course-custom");
    const titleInput = backdrop.querySelector("#ctm-manual-title-input");
    const duePickerHost = backdrop.querySelector("#ctm-manual-due-picker");
    const saveBtn = backdrop.querySelector("#ctm-manual-save-btn");

    modalTitle.textContent = editingTask ? "✏️ 手動課題を編集" : "📝 課題を手動追加";

    // お気に入り登録済み講義のみをリスト化（編集中の科目が非お気に入りならそれも維持）
    const siteList = getFavoriteSiteList();
    if (editingTask && editingTask.siteId && !siteList.some((s) => s.id === editingTask.siteId)) {
      siteList.unshift({ id: editingTask.siteId, title: editingTask.courseTitle || editingTask.siteId });
    }

    const pickerOptions = [
      ...siteList.map((s) => ({ value: s.id, label: s.title })),
      { value: "__CUSTOM__", label: "その他（科目名を自由入力）" },
    ];

    let initialCourseVal = siteList.length > 0 ? siteList[0].id : "__CUSTOM__";
    let initialDueMs;
    if (editingTask) {
      if (editingTask.siteId && siteList.some((s) => s.id === editingTask.siteId)) {
        initialCourseVal = editingTask.siteId;
        customInput.value = "";
      } else {
        initialCourseVal = "__CUSTOM__";
        customInput.value = editingTask.courseTitle || "";
      }
      titleInput.value = editingTask.title || "";
      initialDueMs = editingTask.dueMs;
    } else {
      customInput.value = "";
      titleInput.value = "";
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(23, 59, 0, 0);
      initialDueMs = d.getTime();
    }

    const syncCustomVisibility = (val) => {
      customInput.style.display = val === "__CUSTOM__" ? "block" : "none";
    };
    let coursePicker = renderCustomPicker(pickerHost, pickerOptions, initialCourseVal, (val) => {
      syncCustomVisibility(val);
      if (val === "__CUSTOM__") customInput.focus();
    });
    syncCustomVisibility(coursePicker.getValue());

    // 起動直後でお気に入り一覧がまだ未取得だった場合、裏で取得してピッカーを自動更新
    if (!Array.isArray(state.favoriteSiteIds) || state.favoriteSiteIds.length === 0) {
      fetchFavoriteSiteIds().then((favIds) => {
        if (!Array.isArray(favIds) || favIds.length === 0) return;
        state.favoriteSiteIds = favIds;
        if (!backdrop.classList.contains("ctm-open")) return;
        const refreshedSites = getFavoriteSiteList();
        if (editingTask && editingTask.siteId && !refreshedSites.some((s) => s.id === editingTask.siteId)) {
          refreshedSites.unshift({ id: editingTask.siteId, title: editingTask.courseTitle || editingTask.siteId });
        }
        siteList.length = 0;
        siteList.push(...refreshedSites);
        const nextOpts = [
          ...siteList.map((s) => ({ value: s.id, label: s.title })),
          { value: "__CUSTOM__", label: "その他（科目名を自由入力）" },
        ];
        const prevVal = coursePicker.getValue();
        const nextInitial = nextOpts.some((o) => o.value === prevVal)
          ? prevVal
          : (siteList.length > 0 ? siteList[0].id : "__CUSTOM__");
        coursePicker = renderCustomPicker(pickerHost, nextOpts, nextInitial, (val) => {
          syncCustomVisibility(val);
          if (val === "__CUSTOM__") customInput.focus();
        });
        syncCustomVisibility(coursePicker.getValue());
      }).catch(() => {});
    }

    const duePicker = renderWheelDateTimePicker(duePickerHost, initialDueMs);

    saveBtn.onclick = () => {
      const title = titleInput.value.trim();
      if (!title) {
        window.alert("課題名を入力してください。");
        titleInput.focus();
        return;
      }
      const dueMs = duePicker.getTimestamp();
      if (!Number.isFinite(dueMs)) {
        window.alert("締切日時を正しく選択してください。");
        return;
      }

      let siteId = "";
      let courseTitle = "";
      const selectedVal = coursePicker.getValue();
      if (selectedVal === "__CUSTOM__") {
        courseTitle = customInput.value.trim() || "その他";
      } else {
        siteId = selectedVal;
        const found = siteList.find((s) => s.id === siteId);
        courseTitle = found ? found.title : siteId;
      }

      const list = loadManualTasks();
      if (editingTask) {
        const idx = list.findIndex((t) => t.id === editingTask.id);
        const updated = {
          id: editingTask.id,
          type: "assignment",
          isManual: true,
          siteId,
          courseTitle,
          title,
          dueMs,
        };
        if (idx >= 0) list[idx] = updated;
        else list.push(updated);
      } else {
        list.push({
          id: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          type: "assignment",
          isManual: true,
          siteId,
          courseTitle,
          title,
          dueMs,
        });
      }
      saveManualTasks(list);
      closeManualTaskModal();
      refreshTasksWithManual();
    };

    backdrop.classList.add("ctm-open");
    applyTheme();
    syncNativeOverlayState();
    requestAnimationFrame(() => {
      duePicker.syncPositions();
    });
  }

  function closeManualTaskModal() {
    const backdrop = document.getElementById("ctm-manual-task-backdrop");
    if (backdrop) backdrop.classList.remove("ctm-open");
    syncNativeOverlayState();
  }

  // =========================================================
  // 端末 PDF を保存資料へ取り込むフォルダ選択モーダル（Android 専用）
  // =========================================================
  function openLocalPdfImportModal(candidateFolders) {
    let backdrop = document.getElementById("ctm-local-pdf-backdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "ctm-local-pdf-backdrop";
      backdrop.innerHTML = `
        <div id="ctm-local-pdf-modal" role="dialog" aria-label="端末から PDF を追加">
          <div class="ctm-glass-modal-head">
            <h3 class="ctm-glass-modal-title">📂 端末から PDF を追加</h3>
            <button type="button" class="ctm-icon-btn" id="ctm-local-pdf-close-btn">閉じる</button>
          </div>
          <div class="ctm-glass-modal-body">
            <p class="ctm-glass-desc">保存先のフォルダ（お気に入り講義・既存フォルダ）を選んでから、端末内の PDF ファイルを選択します（複数選択にも対応しています）。</p>
            <div class="ctm-form-field">
              <label class="ctm-form-label">保存先フォルダ</label>
              <div id="ctm-local-pdf-folder-picker"></div>
              <input type="text" class="ctm-input ctm-form-control" id="ctm-local-pdf-folder-custom" placeholder="新しいフォルダ名を入力" style="display:none;margin-top:6px;" />
            </div>
            <div class="ctm-form-actions">
              <button type="button" class="ctm-icon-btn" id="ctm-local-pdf-cancel-btn">キャンセル</button>
              <button type="button" class="ctm-primary-btn" id="ctm-local-pdf-pick-btn">端末から PDF を選ぶ</button>
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeLocalPdfImportModal();
      });
      backdrop.querySelector("#ctm-local-pdf-close-btn").addEventListener("click", closeLocalPdfImportModal);
      backdrop.querySelector("#ctm-local-pdf-cancel-btn").addEventListener("click", closeLocalPdfImportModal);
    }

    const pickerHost = backdrop.querySelector("#ctm-local-pdf-folder-picker");
    const customInput = backdrop.querySelector("#ctm-local-pdf-folder-custom");
    const pickBtn = backdrop.querySelector("#ctm-local-pdf-pick-btn");

    const folders = Array.isArray(candidateFolders) && candidateFolders.length > 0 ? candidateFolders : ["未分類"];
    const pickerOptions = [
      ...folders.map((f) => ({ value: f, label: `📁 ${f}` })),
      { value: "__NEW__", label: "＋ 新しいフォルダを作成..." },
    ];

    customInput.value = "";
    const syncVis = (val) => {
      customInput.style.display = val === "__NEW__" ? "block" : "none";
    };
    const folderPicker = renderCustomPicker(pickerHost, pickerOptions, folders[0], (val) => {
      syncVis(val);
      if (val === "__NEW__") customInput.focus();
    });
    syncVis(folderPicker.getValue());

    pickBtn.onclick = () => {
      const selectedVal = folderPicker.getValue();
      const folder = selectedVal === "__NEW__" ? (customInput.value.trim() || "未分類") : selectedVal;
      state.lastImportedPdfFolder = folder;
      delete state.collapsedPdfFolders[folder];
      closeLocalPdfImportModal();
      try {
        PdfStorageBridge.pickAndImportLocalPdfs(folder);
      } catch (_) {
      }
    };

    backdrop.classList.add("ctm-open");
    applyTheme();
    syncNativeOverlayState();
  }

  function closeLocalPdfImportModal() {
    const backdrop = document.getElementById("ctm-local-pdf-backdrop");
    if (backdrop) backdrop.classList.remove("ctm-open");
    syncNativeOverlayState();
  }

  // =========================================================
  // アップデートお知らせモーダル（最新表示＋左サイドバーで過去10件切替）
  // =========================================================
  function ensureNewsModal() {
    if (document.getElementById("ctm-news-backdrop")) return;
    const backdrop = document.createElement("div");
    backdrop.id = "ctm-news-backdrop";
    backdrop.innerHTML = `
      <div id="ctm-news-modal" role="dialog" aria-label="アップデートのお知らせ">
        <div class="ctm-news-header">
          <h3 class="ctm-news-header-title">📢 アップデートのお知らせ</h3>
          <button type="button" class="ctm-news-close" id="ctm-news-close-btn">閉じる</button>
        </div>
        <div class="ctm-news-body">
          <nav class="ctm-news-sidebar" id="ctm-news-sidebar" aria-label="過去のお知らせ一覧"></nav>
          <div class="ctm-news-content" id="ctm-news-content"></div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeNewsModal();
    });
    document.getElementById("ctm-news-close-btn").addEventListener("click", closeNewsModal);
    applyTheme();
  }

  function buildDisplayAnnouncements() {
    if (RELEASE_ANNOUNCEMENTS.length <= 10) {
      return RELEASE_ANNOUNCEMENTS;
    }
    const recent = RELEASE_ANNOUNCEMENTS.slice(0, 9);
    const archived = RELEASE_ANNOUNCEMENTS.slice(9);
    const newestArchived = archived[0];
    const oldestArchived = archived[archived.length - 1];
    return [
      ...recent,
      {
        isArchiveSummary: true,
        navVer: `〜v${newestArchived.version}`,
        navDate: "過去のまとめ",
        badgeText: `まとめ v${oldestArchived.version}〜v${newestArchived.version}`,
        title: `過去のアップデートまとめ（v${oldestArchived.version} 〜 v${newestArchived.version}）`,
        date: `${oldestArchived.date} 〜 ${newestArchived.date}`,
        archivedEntries: archived,
      },
    ];
  }

  function renderNewsModal(selectedIndex = 0) {
    ensureNewsModal();
    const list = buildDisplayAnnouncements();
    if (list.length === 0) return;

    const idx = Math.max(0, Math.min(selectedIndex, list.length - 1));
    const sidebar = document.getElementById("ctm-news-sidebar");
    const content = document.getElementById("ctm-news-content");
    if (!sidebar || !content) return;

    sidebar.innerHTML = "";
    list.forEach((entry, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ctm-news-nav-item${i === idx ? " ctm-active" : ""}`;
      btn.innerHTML = `
        <span class="ctm-news-nav-ver">${entry.isArchiveSummary ? entry.navVer : `v${entry.version}`}</span>
        <span class="ctm-news-nav-date">${entry.isArchiveSummary ? entry.navDate : entry.date}</span>
      `;
      btn.addEventListener("click", () => renderNewsModal(i));
      sidebar.appendChild(btn);
    });

    const current = list[idx];
    if (current.isArchiveSummary) {
      const sectionsHtml = (current.archivedEntries || [])
        .map((entry) => {
          const items = (entry.items || []).map((line) => `<li>${line}</li>`).join("");
          return `
            <div class="ctm-news-archive-group">
              <div class="ctm-news-archive-head">
                <span class="ctm-news-archive-ver">v${entry.version}</span>
                <span class="ctm-news-archive-date">${entry.date}</span>
              </div>
              <p class="ctm-news-archive-title">${entry.title}</p>
              <ul class="ctm-news-list">${items}</ul>
            </div>
          `;
        })
        .join("");
      content.innerHTML = `
        <span class="ctm-news-badge">${current.badgeText}</span>
        <h4 class="ctm-news-item-title">${current.title}</h4>
        <p class="ctm-news-item-date">${current.date}</p>
        ${sectionsHtml}
      `;
      return;
    }

    const itemsHtml = (current.items || []).map((line) => `<li>${line}</li>`).join("");
    content.innerHTML = `
      <span class="ctm-news-badge">${idx === 0 ? "最新 " : ""}v${current.version}</span>
      <h4 class="ctm-news-item-title">${current.title}</h4>
      <p class="ctm-news-item-date">${current.date}</p>
      <ul class="ctm-news-list">${itemsHtml}</ul>
    `;
  }

  function openNewsModal(selectedIndex = 0) {
    renderNewsModal(selectedIndex);
    applyTheme();
    const backdrop = document.getElementById("ctm-news-backdrop");
    if (backdrop) backdrop.classList.add("ctm-open");
    syncNativeOverlayState();
    markLatestNewsSeen();
  }

  function closeNewsModal() {
    const backdrop = document.getElementById("ctm-news-backdrop");
    if (backdrop) backdrop.classList.remove("ctm-open");
    syncNativeOverlayState();
    markLatestNewsSeen();
  }

  function markLatestNewsSeen() {
    const latest = RELEASE_ANNOUNCEMENTS[0];
    if (!latest) return;
    try {
      localStorage.setItem(STORAGE_KEYS.LAST_SEEN_NEWS, latest.version);
    } catch (_) {
    }
  }

  function maybeShowNewsAfterUpdate() {
    const latest = RELEASE_ANNOUNCEMENTS[0];
    if (!latest) return;
    let lastSeen = "";
    try {
      lastSeen = localStorage.getItem(STORAGE_KEYS.LAST_SEEN_NEWS) || "";
    } catch (_) {
    }
    if (lastSeen !== latest.version) {
      // アップデート後の初回起動時のみ 1 回自動表示
      setTimeout(() => openNewsModal(0), 600);
    }
  }

  // =========================================================
  // 初期化エントリポイント
  // =========================================================
  function init() {
    injectStyleIfNeeded();
    ensureUI();
    applyTheme();
    injectCampusmateHeaderButton();
    // サーバー通信を待たず、キャッシュがあれば即座に課題件数・科目色付け・☆ボタンを先行表示
    const cached = loadJSON(STORAGE_KEYS.CACHE, null);
    if (cached && cached.sites && Array.isArray(cached.assignments) && Array.isArray(cached.quizzes)) {
      state.sites = { ...cached.sites, ...collectSitesFromDOM() };
      if (Array.isArray(cached.favoriteSiteIds)) {
        state.favoriteSiteIds = cached.favoriteSiteIds;
      }
      state.tasks = mergeAndSortTasks(cached.assignments, cached.quizzes);
      state.lastUpdated = Math.max(cached.assignmentFetchedAt || 0, cached.quizFetchedAt || 0);
      updateFab();
      highlightCourseLists();
      injectResourceStarButtons();
    } else {
      state.tasks = mergeAndSortTasks([], []);
      updateFab();
    }
    observeCourseDrawer();
    maybeShowNewsAfterUpdate();
    window.__CTM_REOPEN_MENU__ = () => {
      toggleSheet(true);
    };
    setupIosTactPdfLinkInterceptor();

    // 低速回線時にページ本体の表示と帯域を奪い合わないよう、重い API 同期はページ読み込み完了後に開始
    let apiStarted = false;
    const startBackgroundFetches = () => {
      if (apiStarted) return;
      apiStarted = true;
      loadAllData(false);

      // リモートお知らせを静かにチェック（Android / iOS 両対応）
      setTimeout(() => {
        fetchRemoteNotices(false);
      }, 2200);

      // Android アプリ内では起動時に1回だけ最新バージョンを静かにチェック（実験版 -exp は除く）
      if (
        !state.updateCheckedOnce &&
        window.AndroidTactBridge &&
        typeof window.AndroidTactBridge.checkForUpdate === "function"
      ) {
        let ver = "";
        try {
          ver = window.AndroidTactBridge.getAppVersion() || "";
        } catch (_) {
        }
        if (!ver.includes("exp")) {
          state.updateCheckedOnce = true;
          setTimeout(() => {
            try {
              window.AndroidTactBridge.checkForUpdate(true);
            } catch (_) {
              // 無視
            }
          }, 3200);
        }
      } else if (!state.updateCheckedOnce && !window.AndroidTactBridge) {
        // iOS / Userscript 版でも 6 時間キャッシュ付きで最新リリースを静かに確認
        state.updateCheckedOnce = true;
        setTimeout(() => {
          checkIosUpdate(true);
        }, 3200);
      }
    };

    if (document.readyState === "complete") {
      setTimeout(startBackgroundFetches, 250);
    } else {
      window.addEventListener("load", () => setTimeout(startBackgroundFetches, 250), { once: true });
      // 画像等が極端に遅い場合でも 3 秒後には開始するフェイルセーフ
      setTimeout(startBackgroundFetches, 3000);
    }
  }

  // =========================================================
  // TACT 内スライド式 PDF シート（iOS Safari / Userscript 用・Liquid Glass 対応）
  // =========================================================
  let inlinePdfController = null;

  function ensureTactInlinePdfSheet() {
    if (inlinePdfController) return inlinePdfController;

    const sheet = document.createElement("div");
    sheet.id = "ctm-inline-pdf-sheet";
    sheet.innerHTML = `
      <div class="ctm-inline-pdf-handle" id="ctm-inline-pdf-handle">
        <div class="ctm-inline-pdf-handle-bar"></div>
      </div>
      <div class="ctm-inline-pdf-header">
        <div class="ctm-inline-pdf-title-wrap">
          <div class="ctm-inline-pdf-title" id="ctm-inline-pdf-title">PDF 資料</div>
          <div class="ctm-inline-pdf-page" id="ctm-inline-pdf-page"></div>
        </div>
        <button type="button" class="ctm-inline-pdf-btn" id="ctm-inline-pdf-newtab">別タブ</button>
        <button type="button" class="ctm-inline-pdf-btn" id="ctm-inline-pdf-close">✕</button>
      </div>
      <div class="ctm-inline-pdf-zoombar">
        <button type="button" class="ctm-inline-pdf-zbtn" id="ctm-inline-pdf-zout">−</button>
        <span class="ctm-inline-pdf-zlabel" id="ctm-inline-pdf-zlabel">100%</span>
        <button type="button" class="ctm-inline-pdf-zbtn" id="ctm-inline-pdf-zin">＋</button>
      </div>
      <div class="ctm-inline-pdf-pages" id="ctm-inline-pdf-pages"></div>
    `;
    document.body.appendChild(sheet);

    const handle = sheet.querySelector("#ctm-inline-pdf-handle");
    const titleEl = sheet.querySelector("#ctm-inline-pdf-title");
    const pageEl = sheet.querySelector("#ctm-inline-pdf-page");
    const newTabBtn = sheet.querySelector("#ctm-inline-pdf-newtab");
    const closeBtn = sheet.querySelector("#ctm-inline-pdf-close");
    const zOutBtn = sheet.querySelector("#ctm-inline-pdf-zout");
    const zInBtn = sheet.querySelector("#ctm-inline-pdf-zin");
    const zLabel = sheet.querySelector("#ctm-inline-pdf-zlabel");
    const pagesEl = sheet.querySelector("#ctm-inline-pdf-pages");

    let currentPdfDoc = null;
    let currentFallbackUrl = "";
    let currentBlobUrl = null;
    let openedFromMenu = false;
    let zoomScale = 1.0;
    let renderToken = 0;
    let lastHeightPx = 0;

    function close(returnToMenu) {
      const shouldReturn = Boolean(returnToMenu && openedFromMenu);
      openedFromMenu = false;
      sheet.classList.remove("ctm-open");
      if (shouldReturn) {
        toggleSheet(true);
      }
    }

    async function renderPages() {
      if (!currentPdfDoc) return;
      const myToken = ++renderToken;
      zLabel.textContent = `${Math.round(zoomScale * 100)}%`;
      pagesEl.innerHTML = "";
      const total = currentPdfDoc.numPages;
      pageEl.textContent = `全 ${total} ページ`;
      const availWidth = Math.max(240, (pagesEl.clientWidth || window.innerWidth) - 20);
      const dpr = Math.min(window.devicePixelRatio || 2, 2.5);

      for (let p = 1; p <= total; p++) {
        if (myToken !== renderToken) return;
        const page = await currentPdfDoc.getPage(p);
        if (myToken !== renderToken) return;
        const baseVp = page.getViewport({ scale: 1.0 });
        const fitScale = (availWidth / baseVp.width) * zoomScale;
        const renderVp = page.getViewport({ scale: fitScale * dpr });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(renderVp.width));
        canvas.height = Math.max(1, Math.floor(renderVp.height));
        canvas.style.width = `${Math.round(baseVp.width * fitScale)}px`;
        canvas.style.height = `${Math.round(baseVp.height * fitScale)}px`;
        pagesEl.appendChild(canvas);
        const ctx = canvas.getContext("2d");
        await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
      }
    }

    async function open({ blob, url, fileName, fromMenu }) {
      openedFromMenu = Boolean(fromMenu);
      closeBtn.textContent = openedFromMenu ? "↩" : "✕";
      closeBtn.setAttribute("aria-label", openedFromMenu ? "メニューに戻る" : "閉じる");
      titleEl.textContent = fileName || "document.pdf";
      pageEl.textContent = "読み込み中...";
      zoomScale = 1.0;

      const vh = window.innerHeight || document.documentElement.clientHeight || 700;
      const maxRatio = resolveSheetMaxHeightRatio();
      const targetH = lastHeightPx > 0
        ? Math.max(vh * 0.24, Math.min(vh * maxRatio, lastHeightPx))
        : Math.round(vh * 0.62);
      sheet.style.height = `${Math.round(targetH)}px`;
      sheet.classList.add("ctm-open");
      applyTheme();

      pagesEl.innerHTML = '<div class="ctm-inline-pdf-status">PDF を読み込んでいます...</div>';

      if (currentBlobUrl) {
        const oldUrl = currentBlobUrl;
        setTimeout(() => {
          try { URL.revokeObjectURL(oldUrl); } catch (_) {}
        }, 60 * 1000);
        currentBlobUrl = null;
      }
      currentFallbackUrl = url || "";

      try {
        let targetBlob = blob;
        if (!targetBlob && url) {
          const res = await fetch(url, { credentials: "include" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          targetBlob = await res.blob();
        }
        if (!targetBlob) throw new Error("PDF データがありません");
        const pdfBlob = targetBlob.type === "application/pdf"
          ? targetBlob
          : new Blob([targetBlob], { type: "application/pdf" });
        currentBlobUrl = URL.createObjectURL(pdfBlob);
        if (!currentFallbackUrl) currentFallbackUrl = currentBlobUrl;

        const pdfjsLib = await loadPdfJsForAe3();
        const pdfjsOpts = window.__CTM_PDFJS_OPTS__ || {};
        const buf = await pdfBlob.arrayBuffer();
        currentPdfDoc = await pdfjsLib.getDocument({
          data: new Uint8Array(buf),
          cMapUrl: pdfjsOpts.cMapUrl,
          cMapPacked: true,
          standardFontDataUrl: pdfjsOpts.standardFontDataUrl,
        }).promise;
        await renderPages();
      } catch (_) {
        pageEl.textContent = "";
        const linkHref = currentFallbackUrl || currentBlobUrl || "#";
        pagesEl.innerHTML =
          '<div class="ctm-inline-pdf-status">シート内表示に失敗しました。<br>' +
          '<a href="' + linkHref + '" target="_blank" rel="noopener" style="color:#3b82f6;font-weight:700;">別タブで PDF を開く</a></div>';
      }
    }

    // 上部ハンドルドラッグで高さ調整（下まで下げると閉じる）
    let dragStartY = 0;
    let dragStartH = 0;
    let dragging = false;

    const onStart = (clientY) => {
      dragging = true;
      dragStartY = clientY;
      dragStartH = sheet.getBoundingClientRect().height;
      sheet.classList.add("ctm-sheet-dragging");
    };
    const onMove = (clientY) => {
      if (!dragging) return;
      const vh = window.innerHeight || document.documentElement.clientHeight || 700;
      const maxH = Math.round(vh * resolveSheetMaxHeightRatio());
      const nextH = Math.max(72, Math.min(maxH, dragStartH - (clientY - dragStartY)));
      sheet.style.height = `${Math.round(nextH)}px`;
    };
    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      sheet.classList.remove("ctm-sheet-dragging");
      const vh = window.innerHeight || document.documentElement.clientHeight || 700;
      const maxH = Math.round(vh * resolveSheetMaxHeightRatio());
      const curH = sheet.getBoundingClientRect().height;
      if (curH < vh * 0.18) {
        close(false);
      } else {
        const clamped = Math.max(Math.round(vh * 0.22), Math.min(maxH, Math.round(curH)));
        sheet.style.height = `${clamped}px`;
        lastHeightPx = clamped;
      }
    };

    handle.addEventListener("touchstart", (e) => {
      if (e.touches && e.touches.length === 1) {
        e.preventDefault();
        onStart(e.touches[0].clientY);
      }
    }, { passive: false });
    handle.addEventListener("touchmove", (e) => {
      if (dragging && e.touches && e.touches.length === 1) {
        e.preventDefault();
        onMove(e.touches[0].clientY);
      }
    }, { passive: false });
    handle.addEventListener("touchend", onEnd);
    handle.addEventListener("touchcancel", onEnd);

    closeBtn.addEventListener("click", () => close(true));
    newTabBtn.addEventListener("click", () => {
      const target = currentFallbackUrl || currentBlobUrl;
      if (target) {
        window.open(target, "_blank", "noopener");
      }
    });
    zOutBtn.addEventListener("click", () => {
      zoomScale = Math.max(0.6, +(zoomScale - 0.2).toFixed(2));
      renderPages();
    });
    zInBtn.addEventListener("click", () => {
      zoomScale = Math.min(2.6, +(zoomScale + 0.2).toFixed(2));
      renderPages();
    });

    inlinePdfController = { open, close };
    return inlinePdfController;
  }

  function openTactInlinePdfSheet(opts) {
    ensureTactInlinePdfSheet().open(opts);
  }

  function setupIosTactPdfLinkInterceptor() {
    if (window.AndroidTactBridge) return;
    document.addEventListener(
      "click",
      (e) => {
        if (!state.notifySettings || !state.notifySettings.tactPdfInSheet) return;
        const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
        if (!a) return;
        if (e.target && e.target.closest && e.target.closest(".ctm-star-btn")) return;
        if (a.closest("#ctm-sheet, #ctm-inline-pdf-sheet, #ctm-news-backdrop")) return;
        let parsed;
        try {
          parsed = new URL(a.href, location.href);
        } catch (_) {
          return;
        }
        if (parsed.origin !== location.origin) return;
        if (!/\.pdf$/i.test(parsed.pathname || "")) return;
        e.preventDefault();
        e.stopPropagation();
        const fileName = decodeURIComponent((parsed.pathname.split("/").pop() || "document.pdf"));
        openTactInlinePdfSheet({ url: parsed.href, fileName, fromMenu: false });
      },
      true
    );
  }

  // =========================================================
  // AE3 (ae3.nagoya) 専用スライド式 PDF シート（iOS Safari / Userscript 用）
  // Android アプリ内ではネイティブシートを使用するため起動しない
  // =========================================================
  function isAe3Host() {
    const h = (location.hostname || "").toLowerCase();
    return h === "ae3.nagoya" || h.endsWith(".ae3.nagoya");
  }

  function loadPdfJsForAe3() {
    if (window.pdfjsLib && window.__CTM_PDFJS_OPTS__) return Promise.resolve(window.pdfjsLib);
    const sources = [
      {
        lib: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js",
        worker: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js",
        cMapUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/",
        standardFontDataUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/",
      },
      {
        lib: "https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js",
        worker: "https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js",
        cMapUrl: "https://unpkg.com/pdfjs-dist@3.11.174/cmaps/",
        standardFontDataUrl: "https://unpkg.com/pdfjs-dist@3.11.174/standard_fonts/",
      },
    ];
    let idx = 0;
    return new Promise((resolve, reject) => {
      const tryNext = () => {
        if (idx >= sources.length) {
          reject(new Error("PDF 描画エンジンの読み込みに失敗しました"));
          return;
        }
        const src = sources[idx++];
        const s = document.createElement("script");
        s.src = src.lib;
        s.async = true;
        s.onload = () => {
          if (window.pdfjsLib) {
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = src.worker;
            window.__CTM_PDFJS_OPTS__ = {
              cMapUrl: src.cMapUrl,
              standardFontDataUrl: src.standardFontDataUrl,
            };
            resolve(window.pdfjsLib);
          } else {
            tryNext();
          }
        };
        s.onerror = () => tryNext();
        (document.head || document.documentElement).appendChild(s);
      };
      tryNext();
    });
  }

  function initAe3UserscriptPdfSheet() {
    if (document.getElementById("ctm-ae3-pdf-fab")) return;

    const style = document.createElement("style");
    style.id = "ctm-ae3-pdf-style";
    style.textContent = `
      #ctm-ae3-pdf-fab {
        position: fixed;
        right: 16px;
        bottom: calc(20px + env(safe-area-inset-bottom, 0px));
        z-index: 2147483640;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 11px 16px;
        border-radius: 999px;
        border: 1px solid #60a5fa;
        background: #002c76;
        color: #ffffff;
        font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
        font-size: 14px;
        font-weight: 700;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        user-select: none;
      }
      #ctm-ae3-pdf-fab.hidden { display: none !important; }
      #ctm-ae3-pdf-sheet {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        height: 56vh;
        z-index: 2147483641;
        display: none;
        flex-direction: column;
        background: #ffffff;
        color: #0f172a;
        border-top: 1px solid #cbd5e1;
        border-radius: 18px 18px 0 0;
        box-shadow: 0 -8px 28px rgba(0, 0, 0, 0.24);
        font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
        padding-bottom: env(safe-area-inset-bottom, 0px);
        overflow: hidden;
      }
      #ctm-ae3-pdf-sheet.open { display: flex; }
      #ctm-ae3-handle {
        flex: 0 0 28px;
        display: flex;
        align-items: center;
        justify-content: center;
        touch-action: none;
        cursor: ns-resize;
      }
      #ctm-ae3-handle-bar {
        width: 44px;
        height: 5px;
        border-radius: 999px;
        background: #94a3b8;
      }
      #ctm-ae3-header {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 2px 10px 8px;
        border-bottom: 1px solid #e2e8f0;
      }
      .ctm-ae3-pill {
        border: none;
        border-radius: 999px;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        text-decoration: none;
        white-space: nowrap;
        flex-shrink: 0;
      }
      #ctm-ae3-back-tact {
        background: #002c76;
        color: #ffffff !important;
        padding: 9px 15px;
        font-size: 14px;
      }
      #ctm-ae3-show-picker, #ctm-ae3-close { background: #e2e8f0; color: #1e293b; }
      #ctm-ae3-title-wrap { flex: 1 1 auto; min-width: 0; }
      #ctm-ae3-title {
        font-size: 13px;
        font-weight: 700;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #ctm-ae3-page-info { font-size: 11px; color: #64748b; }
      #ctm-ae3-body {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      #ctm-ae3-picker {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 16px 14px;
        -webkit-overflow-scrolling: touch;
      }
      #ctm-ae3-pick-btn {
        width: 100%;
        border: none;
        border-radius: 12px;
        padding: 13px 16px;
        background: #1a56db;
        color: #ffffff;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
      }
      #ctm-ae3-note {
        margin: 12px 2px 0;
        font-size: 12px;
        line-height: 1.55;
        color: #64748b;
      }
      #ctm-ae3-viewer {
        flex: 1 1 auto;
        min-height: 0;
        display: none;
        flex-direction: column;
      }
      #ctm-ae3-zoombar {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        padding: 6px 10px;
        background: #f1f5f9;
        border-bottom: 1px solid #e2e8f0;
      }
      .ctm-ae3-zbtn {
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        background: #ffffff;
        color: #0f172a;
        font-size: 13px;
        font-weight: 700;
        padding: 3px 12px;
        cursor: pointer;
      }
      #ctm-ae3-zoom-label { font-size: 12px; font-weight: 700; min-width: 44px; text-align: center; }
      #ctm-ae3-pages {
        flex: 1 1 auto;
        overflow: auto;
        background: #e5e7eb;
        padding: 10px 8px 24px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
        -webkit-overflow-scrolling: touch;
      }
      #ctm-ae3-pages canvas {
        display: block;
        background: #ffffff;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);
      }
      #ctm-ae3-status {
        font-size: 13px;
        color: #475569;
        padding: 20px 12px;
        text-align: center;
      }
      @media (prefers-color-scheme: dark) {
        #ctm-ae3-pdf-fab { background: #1e3a8a; }
        #ctm-ae3-pdf-sheet { background: #181d27; color: #f1f5f9; border-top-color: #334155; }
        #ctm-ae3-handle-bar { background: #64748b; }
        #ctm-ae3-header { border-bottom-color: #2d3748; }
        #ctm-ae3-back-tact { background: #1d4ed8; }
        #ctm-ae3-show-picker, #ctm-ae3-close { background: #263042; color: #f1f5f9; }
        #ctm-ae3-page-info, #ctm-ae3-note, #ctm-ae3-status { color: #94a3b8; }
        #ctm-ae3-pick-btn { background: #2563eb; }
        #ctm-ae3-zoombar { background: #111827; border-bottom-color: #2d3748; }
        .ctm-ae3-zbtn { background: #263042; color: #f1f5f9; border-color: #475569; }
        #ctm-ae3-pages { background: #1f2937; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);

    const fab = document.createElement("button");
    fab.id = "ctm-ae3-pdf-fab";
    fab.type = "button";
    fab.textContent = "📄 PDF";

    const sheet = document.createElement("div");
    sheet.id = "ctm-ae3-pdf-sheet";
    sheet.innerHTML = `
      <div id="ctm-ae3-handle"><div id="ctm-ae3-handle-bar"></div></div>
      <div id="ctm-ae3-header">
        <a id="ctm-ae3-back-tact" class="ctm-ae3-pill" href="https://tact.ac.thers.ac.jp/portal">← TACT</a>
        <div id="ctm-ae3-title-wrap">
          <div id="ctm-ae3-title">PDF 資料を選択</div>
          <div id="ctm-ae3-page-info"></div>
        </div>
        <button id="ctm-ae3-show-picker" class="ctm-ae3-pill" type="button" style="display:none;">別のPDF</button>
        <button id="ctm-ae3-close" class="ctm-ae3-pill" type="button">✕</button>
      </div>
      <div id="ctm-ae3-body">
        <div id="ctm-ae3-picker">
          <button id="ctm-ae3-pick-btn" type="button">📂 端末内の PDF を開く</button>
          <input id="ctm-ae3-file-input" type="file" accept="application/pdf,.pdf" style="display:none;" />
          <p id="ctm-ae3-note">※Safari ではセキュリティ仕様上、TACT 側に保存した資料を直接読み込めないため、見たい PDF は「ファイル」アプリ内のファイルから選択してください。</p>
        </div>
        <div id="ctm-ae3-viewer">
          <div id="ctm-ae3-zoombar">
            <button id="ctm-ae3-zoom-out" class="ctm-ae3-zbtn" type="button">−</button>
            <span id="ctm-ae3-zoom-label">100%</span>
            <button id="ctm-ae3-zoom-in" class="ctm-ae3-zbtn" type="button">＋</button>
          </div>
          <div id="ctm-ae3-pages"></div>
        </div>
      </div>
    `;

    document.body.appendChild(fab);
    document.body.appendChild(sheet);

    const handle = sheet.querySelector("#ctm-ae3-handle");
    const titleEl = sheet.querySelector("#ctm-ae3-title");
    const pageInfoEl = sheet.querySelector("#ctm-ae3-page-info");
    const showPickerBtn = sheet.querySelector("#ctm-ae3-show-picker");
    const closeBtn = sheet.querySelector("#ctm-ae3-close");
    const pickerEl = sheet.querySelector("#ctm-ae3-picker");
    const pickBtn = sheet.querySelector("#ctm-ae3-pick-btn");
    const fileInput = sheet.querySelector("#ctm-ae3-file-input");
    const viewerEl = sheet.querySelector("#ctm-ae3-viewer");
    const pagesEl = sheet.querySelector("#ctm-ae3-pages");
    const zoomOutBtn = sheet.querySelector("#ctm-ae3-zoom-out");
    const zoomInBtn = sheet.querySelector("#ctm-ae3-zoom-in");
    const zoomLabel = sheet.querySelector("#ctm-ae3-zoom-label");

    let currentPdfDoc = null;
    let currentPdfName = "";
    let currentBlobUrl = null;
    let zoomScale = 1.0;
    let renderToken = 0;
    let lastHeightPx = 0;

    const getAe3MaxRatio = () => {
      const vw = window.innerWidth || document.documentElement.clientWidth || 390;
      const vh = window.innerHeight || document.documentElement.clientHeight || 700;
      const aspect = vw > 0 ? vh / vw : 1.8;
      if (aspect >= 1.9) return 0.97;
      if (aspect >= 1.6) return 0.94;
      return 0.92;
    };

    function openSheet() {
      const vh = window.innerHeight || document.documentElement.clientHeight || 700;
      const maxRatio = getAe3MaxRatio();
      const targetH = lastHeightPx > 0
        ? Math.max(vh * 0.24, Math.min(vh * maxRatio, lastHeightPx))
        : Math.round(vh * 0.56);
      sheet.style.height = `${Math.round(targetH)}px`;
      sheet.classList.add("open");
      fab.classList.add("hidden");
    }

    function closeSheet() {
      sheet.classList.remove("open");
      fab.classList.remove("hidden");
    }

    function showPicker() {
      titleEl.textContent = "PDF 資料を選択";
      pageInfoEl.textContent = "";
      showPickerBtn.style.display = "none";
      viewerEl.style.display = "none";
      pickerEl.style.display = "block";
    }

    async function renderPdfPages() {
      if (!currentPdfDoc) return;
      const myToken = ++renderToken;
      zoomLabel.textContent = `${Math.round(zoomScale * 100)}%`;
      pagesEl.innerHTML = "";
      const total = currentPdfDoc.numPages;
      pageInfoEl.textContent = `全 ${total} ページ`;
      const availWidth = Math.max(240, (pagesEl.clientWidth || window.innerWidth) - 20);
      const dpr = Math.min(window.devicePixelRatio || 2, 2.5);

      for (let p = 1; p <= total; p++) {
        if (myToken !== renderToken) return;
        const page = await currentPdfDoc.getPage(p);
        if (myToken !== renderToken) return;
        const baseVp = page.getViewport({ scale: 1.0 });
        const fitScale = (availWidth / baseVp.width) * zoomScale;
        const renderVp = page.getViewport({ scale: fitScale * dpr });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(renderVp.width));
        canvas.height = Math.max(1, Math.floor(renderVp.height));
        canvas.style.width = `${Math.round(baseVp.width * fitScale)}px`;
        canvas.style.height = `${Math.round(baseVp.height * fitScale)}px`;
        pagesEl.appendChild(canvas);
        const ctx = canvas.getContext("2d");
        await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
      }
    }

    async function loadFile(file) {
      if (!file) return;
      currentPdfName = file.name || "document.pdf";
      titleEl.textContent = currentPdfName;
      pageInfoEl.textContent = "読み込み中...";
      showPickerBtn.style.display = "inline-block";
      pickerEl.style.display = "none";
      viewerEl.style.display = "flex";
      pagesEl.innerHTML = '<div id="ctm-ae3-status">PDF を読み込んでいます...</div>';
      zoomScale = 1.0;

      if (currentBlobUrl) {
        try { URL.revokeObjectURL(currentBlobUrl); } catch (_) {}
      }
      currentBlobUrl = URL.createObjectURL(file);

      try {
        const pdfjsLib = await loadPdfJsForAe3();
        const pdfjsOpts = window.__CTM_PDFJS_OPTS__ || {};
        const arrayBuf = await file.arrayBuffer();
        currentPdfDoc = await pdfjsLib.getDocument({
          data: new Uint8Array(arrayBuf),
          cMapUrl: pdfjsOpts.cMapUrl,
          cMapPacked: true,
          standardFontDataUrl: pdfjsOpts.standardFontDataUrl,
        }).promise;
        await renderPdfPages();
      } catch (_) {
        pageInfoEl.textContent = "";
        pagesEl.innerHTML =
          '<div id="ctm-ae3-status">シート内描画に失敗しました。<br><a href="' +
          currentBlobUrl +
          '" target="_blank" rel="noopener" style="color:#3b82f6;font-weight:700;">別タブで PDF を開く</a></div>';
      }
    }

    // ハンドル上下ドラッグで高さ自由調整（下まで下げると閉じる）
    let dragStartY = 0;
    let dragStartH = 0;
    let dragging = false;

    const onDragStart = (clientY) => {
      dragging = true;
      dragStartY = clientY;
      dragStartH = sheet.getBoundingClientRect().height;
    };
    const onDragMove = (clientY) => {
      if (!dragging) return;
      const vh = window.innerHeight || document.documentElement.clientHeight || 700;
      const deltaY = clientY - dragStartY;
      const nextH = Math.max(72, Math.min(vh * getAe3MaxRatio(), dragStartH - deltaY));
      sheet.style.height = `${Math.round(nextH)}px`;
    };
    const onDragEnd = () => {
      if (!dragging) return;
      dragging = false;
      const vh = window.innerHeight || document.documentElement.clientHeight || 700;
      const curH = sheet.getBoundingClientRect().height;
      if (curH < vh * 0.18) {
        closeSheet();
      } else {
        const clamped = Math.max(vh * 0.22, Math.min(vh * getAe3MaxRatio(), curH));
        sheet.style.height = `${Math.round(clamped)}px`;
        lastHeightPx = clamped;
      }
    };

    handle.addEventListener("touchstart", (e) => {
      if (e.touches && e.touches.length === 1) {
        e.preventDefault();
        onDragStart(e.touches[0].clientY);
      }
    }, { passive: false });
    handle.addEventListener("touchmove", (e) => {
      if (dragging && e.touches && e.touches.length === 1) {
        e.preventDefault();
        onDragMove(e.touches[0].clientY);
      }
    }, { passive: false });
    handle.addEventListener("touchend", () => onDragEnd());
    handle.addEventListener("touchcancel", () => onDragEnd());

    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      onDragStart(e.clientY);
      const onMM = (ev) => onDragMove(ev.clientY);
      const onMU = () => {
        onDragEnd();
        window.removeEventListener("mousemove", onMM);
        window.removeEventListener("mouseup", onMU);
      };
      window.addEventListener("mousemove", onMM);
      window.addEventListener("mouseup", onMU);
    });

    fab.addEventListener("click", openSheet);
    closeBtn.addEventListener("click", closeSheet);
    showPickerBtn.addEventListener("click", showPicker);
    pickBtn.addEventListener("click", () => {
      fileInput.value = "";
      fileInput.click();
    });
    fileInput.addEventListener("change", () => {
      const f = fileInput.files && fileInput.files[0];
      if (f) loadFile(f);
    });
    zoomOutBtn.addEventListener("click", () => {
      zoomScale = Math.max(0.6, +(zoomScale - 0.2).toFixed(2));
      renderPdfPages();
    });
    zoomInBtn.addEventListener("click", () => {
      zoomScale = Math.min(2.6, +(zoomScale + 0.2).toFixed(2));
      renderPdfPages();
    });
  }

  function bootstrap() {
    if (isAe3Host()) {
      // Android アプリ内ではネイティブシートを使用するため Userscript 側は起動しない
      if (!window.AndroidTactBridge) {
        initAe3UserscriptPdfSheet();
      }
      return;
    }
    init();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    bootstrap();
  }
})();
