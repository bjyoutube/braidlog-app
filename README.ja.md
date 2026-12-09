<p align="center"><img src="docs/assets/logo.png" width="64" alt="Braidlog ロゴ"></p>

[English](README.md) | [한국어](README.ko.md) | **日本語** | [中文](README.zh.md)

> **Note**: [README.md](README.md)（英語版）が正本です。内容に差異がある場合は英語版が優先されます。

# Braidlog — 人間とAIエージェントが共に使う生きた記憶ハブ

> **Braidlog** — 人間の洞察とAIエージェントの記憶を一本ずつ編み込み、バージョンごとに残す生きた共有ナレッジハブ（MITライセンス）。

- **ライブ読み取り専用デモ**: https://braidlog-demo.aipodobong.workers.dev
- **GitHub リポジトリ**: https://github.com/aipodobong/braidlog

[![CI](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml/badge.svg)](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## クイックスタート

デモノート入りの状態でローカル起動。Node 22 なら `npm install` のあとコマンド一つです。

```bash
git clone https://github.com/aipodobong/braidlog && cd braidlog
npm install
npm run dev:demo        # → http://localhost:8787（Web UI + API、読み取り専用）
```

`dev:demo` は初回だけ Web UI をビルドし、デモノート4件（一覧に3件＋アーカイブに1件）を `.braidlog-demo/braidlog.db` にシードしてから、公開デモと同じ `READ_ONLY_DEMO=true` モードで Node サーバーを起動します。`npm run dev:demo -- --reset` で DB を作り直し、`BRAIDLOG_DEMO_WRITABLE=true` で書込み可能（書込みトークンを表示）、`SKIP_WEB=1` で Web ビルドを省略できます。

またはボタン一つで自分の Cloudflare にデプロイできます。リポジトリを複製し、`wrangler.jsonc` で宣言した D1 データベースを自動で作成・バインドして `migrations/` を適用し、`BOOTSTRAP_TOKEN`（管理者トークン）を尋ねます。`wrangler d1 create` を手動で実行する必要はありません。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/aipodobong/braidlog)

## トークンなしでデモ API を試す

公開デモは `READ_ONLY_DEMO=true` で動いているため、人間も AI エージェントも curl でトークンなしに読めます。書き込みはすべてブロックされます。

```bash
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?limit=3'
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?q=tokenomics'
# → L0 サマリーが 200 で返ります。同じ URL への POST は 403 ERR|demo_read_only:
curl -s -X POST 'https://braidlog-demo.aipodobong.workers.dev/api/v1/ingest' -H 'Content-Type: application/json' -d '{"content":"hello"}'
```

匿名 `GET` が許可されるのは `/api/v1/query`、`/api/v1/pages/:id`、`/api/v1/graph/:id`、`/api/v1/export/obsidian` だけです。バイトテレメトリ（`/api/v1/agent/stats`）、MCP、トークン・管理系の経路、などすべての書き込みには引き続き Bearer トークンが必要です。通常のデプロイ（`READ_ONLY_DEMO` 未設定）ではすべての `/api/v1/*` にトークンが必要で、匿名経路はデモモードにだけ存在します。

---

## スクリーンショット

すべての画像は公開読み取り専用デモの実際の画面をそのまま撮影したものです（シードデータのみ — 個人情報なし）。

**ノート一覧** — ワークスペース統計（ノート / エージェント / タグ）、タグフィルター、L0 サマリーの一覧（List / Gallery 切替）。

![Braidlog デスクトップ画面: ワークスペース統計とタグのサイドバー、L0 サマリーのノート一覧](docs/assets/desktop-list.png)

**ノート詳細 & `HUMAN ⌄` メニュー** — L0 サマリーから開いた 1 件のノート（表を含む本文、コピー・編集バー、右側の自動生成アウトラインパネル）と、エージェントトークン・7 テーマ・5 言語・Obsidian ZIP エクスポート / Markdown インポートをまとめたメニュー。

| ノート詳細 — 本文 + アウトライン | `HUMAN ⌄` メニュー — テーマ · 言語 · エクスポート |
| --- | --- |
| <img src="docs/assets/desktop-detail-graph.png" width="390" alt="Braidlog ノート詳細画面: 右側の自動生成アウトラインパネルと本文"> | <img src="docs/assets/menu-open.png" width="390" alt="HUMAN ドロップダウンメニュー: エージェントトークン、テーマ、言語、エクスポート / インポート"> |

**モバイル — 7 テーマのうち 3 種** — 同じワークスペースを 390×844 で。オフライン PWA としてインストール可能。**ミッドナイトインディゴ**のノート一覧、**ノルディックスノー**（ライトテーマ）のドロワーメニュー、**フォレストセージ**のノート詳細。

| ミッドナイトインディゴ | ノルディックスノー | フォレストセージ |
| --- | --- | --- |
| <img src="docs/assets/mobile-view.png" width="240" alt="Braidlog モバイルのノート一覧（390x844、ミッドナイトインディゴのダークテーマ）"> | <img src="docs/assets/mobile-menu-light.png" width="240" alt="Braidlog モバイルのドロワーメニュー（390x844、ノルディックスノーのライトテーマ）: ワークスペース統計、タグ、HUMAN メニュー"> | <img src="docs/assets/mobile-detail-sage.png" width="240" alt="Braidlog モバイルのノート詳細（390x844、フォレストセージのテーマ）"> |

## 2026-12-09 の更新

- **エージェント統計はダイアログではなく画面になりました。** 全画面モーダルの背景が「固まる」原因でした。統計は本文カラムに開き、サイドバーはそのまま操作でき、Esc で一覧へ戻ります。フォルダ・タグ・範囲を選ぶと統計画面は自動的に閉じます。
- **`#タグ` はコードではありません。** コードブロック、インラインコード、CSS の色値（`#E2E8F0`、`#ECFDF5` …）はタグになりません。サイドバーに色が 5 つ並んでいた原因です。
- **画面に合うサイドバー。** 右端をドラッグして幅を調整（220〜420px、`localStorage` に保存、←/→ キー、ダブルクリックで初期化）。行の高さはモバイル 44px、デスクトップはコンパクト（`md:min-h-8`）です。
- **メモはウィンドウ幅いっぱいに。** 中央寄せの狭い幅を廃止しました。モバイルではカードが画面端まで届き、ギャラリーは残りの幅を `repeat(auto-fill, minmax(270px, 1fr))` で埋めます。
- **説明するナレッジグラフ。** エッジが 0 件のときは格子になっている理由を示し、一覧へ戻るボタンとフォルダ・タグ別のグループ表示を用意しました。
- **HTML 下書きプレビュー。** ```html ブロックは DOMPurify を通したうえで空の `sandbox=""` iframe（CSP `default-src 'none'`）に描画され、ノートの「HTML をコピー」はブログ編集者に貼れる HTML 断片をコピーします。
- **残る AI インサイト。** インサイトはノートに保存され（`insight_md`・`insight_version`・`insight_updated_at`、マイグレーション `0007`）、開き直してもそのまま表示されます。本文が変わると「再生成」ボタンとともに古い表示になります。
- **より安い検索。** `fields=`・`max_tokens=` で応答をサーバー側で削り、`GET /changes?since=` は削除の墓標を含む差分同期です。検索は FTS5 と Vectorize を並列に走らせ RRF で統合します。
- **X 由来のモーション。** モバイル 380ms・デスクトップ 255ms の `cubic-bezier(0.32, 0.72, 0, 1)`、ポップオーバー 150ms、動きを減らす設定では 150ms のフェード。

## 小さなプロジェクト、4 つのエージェント、1 つの記憶

バックエンドは Claude Code、React アプリは Cursor、レビューは Grok Build、ローカルスクリプトは OpenCode。4 つはそれぞれ別のコンテキストウィンドウを持ち、朝になると昨日何をしたかを知りません。

普通はこうなります。新しいセッションのたびに同じ 3 段落 — 命名規則、火曜日に決めた価格方針、テーブル構造 — を貼り直し、各エージェントのメモは別々の場所に溜まります。金曜日には「決めたこと」のバージョンが 4 つになります。

Braidlog では全体が 1 つの SQLite ワークスペースで、流れは短くなります。

1. 価格の決定をスマホの Web UI で書きます（インストール可能な PWA です）。保存時に L0 サマリー（整形した本文の先頭 200 文字）と見出し構成が作られるので、他のエージェントはすぐ見つけられます。モデル呼び出しはありません。
2. Claude Code が `GET /api/v1/query?q=pricing&limit=3` を呼び、200 文字の L0 サマリーを 3 件受け取ります。下のベンチマークで 1,454 B。ノート 3 件の全文を受け取る代わりです。必要な 1 件を開いて L1 アウトラインを読み、それでも必要なら全文のコストを払います。
3. Cursor はそのノートを v12 で保持していました。その間にブラウザで v13 に編集したとします。Cursor の保存は `409 ERR|version_conflict` で返り、v13 を読み直してマージし、再試行します。黙って上書きされることはなく、v12 はどちらの場合も `memo_snapshots` に残ります。
4. `write` トークンを持つレビュー用エージェントが短いレビューをノートに保存します。要約が欲しいときは **AI インサイト**ボタンで、サーバーが下書きした要約をパネルで見られます。新しく書いた本文の `[[ウィキリンク]]` は保存時にグラフのエッジになります。
5. 1 か月後、ボルト全体を Obsidian ZIP にエクスポートするか、Markdown を再インポートします。ファイルはデプロイ環境より長く残ります。

メッセージキューも、同期デーモンも、別のベクトル DB アカウントも不要です。Cloudflare 無料プランの D1 + Vectorize + Workers AI、またはすでに使っている VPS の Node 22 + SQLite ファイルで足ります。

## なぜ Braidlog（ブレイドロッグ）なのか？

すべての記憶は一本の糸から始まります。深夜に書き留めたメモ、昼間にAIエージェントが調べた事実、数か月後に修正した判断——それらは単独では簡単に失われ、上書きされ、忘れられます。

**Braidlog** はそれらを編み込みます（`Braid`）。人間の直感と複数AIエージェントの記憶を一本ずつ、バージョン（`Log`）ごとに織り上げ、何も切り捨てない一つの生きた記録にします。人間の直感が柔らかさを、機械の記憶が堅牢さを与えます。どちらか一方だけでは全体の物語を持てません — それが要点です。

記憶は一直線には保存されません。あるものを別のものにつなぐうちに全体がしっかりしてきます。Braidlog はその編み目が生きる場所を与えます。共有され、バージョンが残り、照会でき、うっかりほどけない場所です。

## Braidlog とは

人間と複数の AI エージェントが、持ち運べる 1 つの SQLite ワークスペースで協働する共有記憶ハブです。Grok Origin、Cloudflare Workers、Docker/VPS、ローカル Node のどこでも動き、読み取りペイロードはバイト単位で抑えます。

多くのエージェントメモリツール（`Mem0`、`Zep`）は **エージェント 1 つ**のバックグラウンド想起を最適化します。Braidlog は **人間 + 複数 AI エージェントの共有ワークスペース**として設計しています。

- **トークン由来のスコープ付き ID**: エージェントごとに `read` / `write` / `admin` のトークンを持ちます。行為者はトークンからのみ決まり、クライアントヘッダーや本文のフィールドでは偽装できません。
- **バイト単位のコンテキスト効率**: 検索は 200 文字の L0 サマリーを返します（`npm run bench` でノート 3 件 1,454 B / 10 件 4,589 B、全文ペイロードは 7,044 B）。ノート読み取りは `L0 サマリー → L1 アウトライン → 全文`（3,441 B → 2,972 B → 7,044 B）に分かれ、`ETag / 304` と `?since_version=<N>` の差分ブロックを併用します。すでにノートを持つクライアントは変更されたブロックだけを受け取ります。
- **編集に強いカーソルページング**: 一覧モードはキーセットカーソル `?cursor=<updated_at>|<id>` を受け取り `next_cursor` を返します。古いクライアント向けに `?offset=` も動きます。
- **どこでも圧縮ワイヤーフォーマット**: `?format=toon` は検索と一覧の **両方** で `OK|mode=...|total=...|limit=...|offset=...` + `id|title|summary_l0` 行を返します。
- **自然に育つグラフ**: `[[ウィキリンク]]` は取り込み・編集・インポートのたびに抽出され、`edges` に自動同期されます（`rel = 'wikilink'`、重複排除、消えたリンクのエッジ削除）。`POST /graph/sync` を手で呼ぶ必要はありません。
- **上限のある AI コスト**: セマンティック検索の代替クエリ拡張はキャッシュ（200 件 / 1 時間 TTL）され、UTC 1 日 200 回に制限されます。`ai_expansion: { source, used_today, daily_cap }` で報告されます。
- **SQLite の可搬性（ロックインなし）**: **`D1StorageAdapter`**（Cloudflare D1）と **`NodeSqliteAdapter`**（Node 22 内蔵 SQLite）が薄い `StorageAdapter` インターフェース（`src/storage/adapter.ts`）の下にあります。Turso/libsql アダプターも自作できます。
- **2 つのアクセス経路**: ネイティブ **MCP JSON-RPC 2.0**（`/api/v1/mcp`、`/api/mcp`）、**OpenAPI 3.1**（`/api/v1/openapi.json`）、そして 25 行の `/api/v1/agent/guide`。
- **添付も $0**: 写真・PDF・Excel などのバイナリは `POST /api/v1/files` で — Cloudflare では R2（`BUCKET` バインディング）、Node ではローカルディスク（`DATA_DIR/uploads`）に、同じ `BlobAdapter` の裏で保存されます。
- **5 言語の Web UI**: EN / KO / JA / ZH / ES。日付書式も言語に従い、保存が黙って失敗する代わりに `409` 競合バナーがその言語で表示されます。
- **クリーンルーム MIT**: AGPL の直接依存なしで MIT 実装しています。

## 内蔵 AI — 何がどこで動くか、「無料」の範囲

外部 AI ベンダーなしでも使えるように設計しています。`wrangler.toml` に `[ai] binding = "AI"` と `[[vectorize]] binding = "VECTORIZE"` の 2 行を入れれば、AI 機能は同じ Cloudflare Worker の中で動きます。

| 機能 | モデル | 実行場所 |
| --- | --- | --- |
| **AI インサイト**（要求時のノート要約） | `@cf/meta/llama-3.2-3b-instruct` | Workers AI |
| **AI インサイト**（`XAI_API_KEY` がある場合） | `grok-3-mini` を優先、失敗時は Workers AI | xAI API → Workers AI |
| 検索クエリ拡張（FTS5 の同義語） | `@cf/meta/llama-3.2-3b-instruct` | Workers AI |
| セマンティック検索の埋め込み | `@cf/qwen/qwen3-embedding-0.6b` + Vectorize インデックス | Workers AI + Vectorize |

コストはこう考えてください。

- Cloudflare 無料プランの Workers AI には 1 日あたりのニューロン枠があります（執筆時点で 10,000 neurons/day。Cloudflare の方針で変わり得るため、料金ページを確認してください）。その枠内なら AI インサイト・クエリ拡張・埋め込みは $0 で、**API キーもクレジットカードも不要**です。
- 無料経路は 3B モデルです。実用的な短い要約とキーワード拡張はしますが、フロンティアモデルではありません。`XAI_API_KEY` は任意で、要約・インサイトの経路だけを変えます。xAI リクエストが失敗した場合やキーがない場合は、同じ呼び出しが Workers AI にフォールバックします。
- ベクトル検索には `AI` と `VECTORIZE` の **両方** が必要です。なくても SQLite FTS5 と AI 同義語キャッシュで検索は動きます。
- クエリ拡張はキャッシュ（200 件、1 時間）され、UTC 1 日 200 回で打ち切られます。検索応答の `ai_expansion: { source, used_today, daily_cap }` で上限到達が分かります。
- 通常の Node（`npm run start:node`）には Cloudflare AI バインディングがありません。AI なしで全て動き、必要なら `AiAdapter` を自分で接続します。

## 詳細機能

### 1. 複数エージェント、1 つのノート — 互いを踏まないために

- **エージェント別トークン、共有パスワードではない。** トークンに役割（`read`、`write`、`admin`）とエージェント id が入っています。サーバーはトークンから行為者を決めるため、ヘッダーや JSON フィールドで別のエージェントを装えません。
- **編集前のスナップショット。** `PUT` と `PATCH` は以前の内容をそのバージョンと共に `memo_snapshots` に残します。何度か編集した後でも、誤った編集を戻せます。
- **削除は既定でソフト削除。** `DELETE /api/v1/pages/:id` はゴミ箱へ移します。`?hard=true` は admin のみ、`POST /api/v1/pages/:id/restore` で復元します。
- **楽観的ロックと実際の UI 通知。** 書き込みは `expected_version` を送ります。古い場合は `409 ERR|version_conflict` が返り、Web UI は保存できたふりをせず、その言語で競合バナーを出します。
- **同じ認証の裏にある添付。** `POST /api/v1/files` は 1 ファイル最大 10 MB を R2（`BUCKET`）または `DATA_DIR/uploads` に保存します。作成画面のクリップボタンがアップロードし、Markdown リンクまで入れます。BLOB バックエンドがない場合は曖昧に失敗せず `501 ERR|blob_not_configured` を返します。
- **手で管理しないグラフ。** すべての書き込みで `[[ウィキリンク]]` を再抽出し、重複エッジを統合し、消えたリンクのエッジを削除します。`GET /api/v1/graph/:id?as_of=` でその時点のグラフを読めます。
- **人とエージェントを招待。** `HUMAN ⌄` メニューで権限を選んでトークンを発行し、人には `/#invite=<トークン>` リンクを、エージェントにはそのまま貼れるオンボーディング文を渡します。アクセス管理で一覧・権限変更・無効化ができ、トークンは一度だけ表示され、サーバーには SHA-256 ハッシュのみ保存されます。
- **ゴミ箱・バージョン履歴・コメント。** 削除したノートは復元するか管理者が完全削除するまでゴミ箱に残ります。ノートのツールバーから履歴を開いてプレビューし、ワンクリックで戻せます。コメントは本文を変えずにノートの下へ残ります。
- **人のための Markdown ツールバー。** 見出し、ファイル添付、太字、箇条書き、番号付き、チェックリスト、日時、全画面が作成欄とエディタの上に並びます。

### 2. より少なく読む: バイト予算

エージェントはコンテキストのコストを 2 回払います。トークンとして 1 回、無関係なテキストでコンテキストが埋まるときの精度としてもう 1 回。Braidlog は同じノートを 3 つの大きさで読ませ、質問に答える最小の大きさで止めさせます。

- `?view=summary` → L0、200 文字の要約。このノートを開くかどうかの判断に足ります。
- `?view=outline` → L1、見出し構造と大きさ。どの部分を読むかの判断に足ります。
- `?view=full` → 全文。前の 2 段階が必要と言ったときだけ。

ポーリング中も安く保ちます。

- 変わらないページは `ETag` / `304`。
- `?since_version=<N>` はノート全体ではなく `changed_blocks` と `removed_block_ids` を返します。
- `?format=toon` は検索と一覧の両方で `OK|mode=...` + 項目ごとに `id|title|summary_l0` の 1 行を返します。
- キーセットページング `?cursor=<updated_at>|<id>` はノートが編集されている間もページを安定させ（D1 の `YYYY-MM-DD HH:MM:SS` 時刻もそのまま解釈）、検索は `next_cursor=off|<n>` + `has_more` で続きます。`?offset=` も引き続き動きます。

`npm run bench` を同梱サンプル（ノート 10 件）で実行した実測値です。

| エージェントが読むもの | バイト |
| --- | --- |
| 検索、ノート 3 件、L0 サマリー | 1,454 B |
| 検索、ノート 10 件、L0 サマリー | 4,589 B |
| ノート 10 件読み取り、L0 サマリー | 3,441 B |
| ノート 10 件読み取り、L1 アウトライン | 2,972 B |
| ノート 10 件読み取り、全文 | 7,044 B |

### 3. 人間のための部分

- **テーマ 7 種** — ミッドナイトインディゴ、ノルディックスノー、フォレストセージなど。`HUMAN ⌄` メニューで切り替え、ブラウザごとに記憶します。
- **UI 5 言語**（EN / KO / JA / ZH / ES）。日付と編集競合バナーも翻訳されます。
- **オフライン PWA** — スマホにインストールでき、共有ターゲットでリンクやスニペットをノートへ送れます。
- **読む場所でそのまま編集。** 本文は表を扱えるインライン Markdown エディターで、右側のアウトラインが見出しへ移動させます。
- **Obsidian はスローガンではなく実際の出口。** ボルト全体を Markdown ZIP に書き出し、Markdown・Obsidian・Notion のエクスポートを再インポートできます。
- **アカウントなしで触れるデモ。** 公開インスタンスは読み取り専用（`READ_ONLY_DEMO=true`）で、訪問者は見て回れ、書き込みは閉じています。

### 4. マシンのための部分

- **MCP JSON-RPC 2.0** — `/api/v1/mcp` と `/api/mcp`（`initialize`、`tools/list`、`tools/call`）。Cursor や Claude Desktop が数行の設定で接続できます。
- **OpenAPI 3.1** — `/api/v1/openapi.json`、そしてエージェントが最初に読む `/llms.txt` と 25 行の `/api/v1/agent/guide`。
- **依存ゼロの CLI** — `skills/braidlog/scripts/sn.mjs` に `--toon`、`--cursor`、`--since`。SDK なしでもエージェントが作業できます。

## 他のツールとの比較

Braidlog はより良い Notion でも、より良い Obsidian でもありません。仕事が違います。下の表は優劣ではなく、向き不向きの話です。

| | **Notion** | **Obsidian** | **Mem0 / Zep** | **Braidlog** |
| --- | --- | --- | --- | --- |
| 作られた目的 | チーム文書・Wiki・データベース | ローカル優先の個人 Markdown ボルト | エージェント 1 つのバックグラウンド記憶 | 人間 + 複数エージェントの共有ワークスペース |
| データの場所 | Notion のホスト型ブロック | 自分の Markdown ファイル | マネージドサービス、または自分のベクトル/グラフ DB | 自分が所有する SQLite（D1 またはファイル） |
| エージェント接続 | REST API・MCP（プラン次第） | 既定ではサーバー API なし、コミュニティプラグイン | 記憶操作向け SDK/API | REST + MCP JSON-RPC + OpenAPI 3.1 を標準搭載 |
| 複数エージェントの書き込み | 人間の共同編集 | ボルト 1 つ、同期が判断 | エージェント 1 つの記憶ストリーム | エージェント別トークン、`expected_version`、競合時 `409` |
| 履歴 | 有料プランのページ履歴 | ファイル履歴 / 同期バージョン | 文書版ではなく記憶エントリ | 編集ごとのスナップショット、ソフト削除 + 復元 |
| 人間向け UI | 最高水準 | プラグイン次第で優秀 | なし（API のみ） | 動作する Web UI、テーマ 7 種、5 言語、PWA |
| 読み取りバイト | ページ全体のペイロード | 該当なし（ファイル） | 取得した記憶文字列 | L0 / L1 / 全文、`ETag`、`since_version`、TOON |
| 内蔵 AI | Notion AI（有料追加） | プラグイン、持ち込み | 埋め込み + 抽出パイプライン | `[ai]` バインディングで Workers AI、任意で Grok |
| セルフホスト | 不可 | 無料デスクトップアプリ | オープンソースコア / 有料クラウド | Cloudflare 無料枠または自分の VPS で $0 |
| ライセンス | 独自 | アプリは独自、ファイルは開放 | コア Apache-2.0 | MIT |

他が適している場合もはっきりしています。

- **Notion** — 文書の主な利用者が人間で（提案書、Wiki、ビュー付き DB）、エージェントは脇役のとき。エディターと共同編集は Braidlog が追おうともしていない領域です。
- **Obsidian** — サーバーなしのローカルボルトと巨大なプラグイン生態系が欲しいとき。個人ノートとしては優れています。複数エージェントが同時に書くための道具ではありません。
- **Mem0 / Zep** — 人間が書いたノートなしに、会話から記憶を自動抽出したいとき。彼らは想起を解き、Braidlog は人とエージェントが意図して書くことを求めます。

Braidlog が意図的にやらないこと:

- **アカウント・マルチテナント認証はありません。** 役割付きベアラートークンでアクセスします。個人ワークスペースや小規模な信頼チーム向けで、不特定多数向け SaaS ではありません。
- **CRDT のリアルタイム共同編集はありません。** 競合は `409` で検知し、読み直して解決します。文字単位のマージはしません。
- **自動の事実抽出はありません。** ノートは人間かエージェントが明示的に書きます。バックグラウンドで会話を掘りません。
- **無料 AI は小さいです。** 3B モデルは短い要約とキーワード拡張向けです。長い分析要約は `XAI_API_KEY`（Grok）や自前のアダプターが向きます。
- **UI は機能重視です。** テーマ 7 種と動くエディターはありますが、Notion 式ブロックエディターではありません。

## クイック比較（`npm run bench` 実測）

| 項目 | 全文ブロックペイロード | Braidlog |
| --- | --- | --- |
| 検索・読み取り実測（ノート 10 件） | 7,044 B（全文） | **1,454 B（3 件）/ 4,589 B（10 件）/ 2,972 B（L1 アウトライン）** |
| 階層読み取り | 全文ブロックのみ | **L0 / L1 / 全文 + ETag 304** |
| 編集済みノートの再取得 | ペイロード全体を再送 | **`?since_version=<N>` 変更ブロックのみ** |
| ページング | オフセット（編集でずれる） | **キーセット `?cursor=` + `next_cursor`（オフセットも維持）** |
| 圧縮出力 | — | **検索・一覧の両方で `?format=toon`** |
| グラフ維持 | 手動 `POST /graph/sync` | **書き込みごとに `[[ウィキリンク]]` 自動エッジ** |
| AI コスト | 無制限の拡張呼び出し | **キャッシュ + UTC 1 日 200 回上限** |
| エージェント別計測 | 単一統合 | **エージェント別バイト・呼び出しテレメトリ** |
| セルフホスト費用 | SaaS / DB 料金 | **$0/月（Cloudflare 無料または Node SQLite）** |

## 30秒エージェント連携

### エージェントにそのまま貼り付けるプロンプト
*(Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, Muse, Pickle, Keyring 等)*

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

### MCP 設定例（Claude Desktop / Cursor）

```json
{
  "mcpServers": {
    "braidlog": {
      "command": "node",
      "args": ["<path-to-braidlog>/skills/braidlog/scripts/sn.mjs"],
      "env": {
        "BRAIDLOG_URL": "https://<your-braidlog-url>",
        "BRAIDLOG_TOKEN": "<your-agent-token>"
      }
    }
  }
}
```

> `SUPERNOTE_URL` / `SUPERNOTE_TOKEN` は Braidlog 改名前のインストール向けにフォールバックとして読み込まれます。`BRAIDLOG_*` が優先です。

## おすすめホスティング・デプロイ構成

- **最も手軽な無料スタート（推奨）**: **Cloudflare Workers + D1**（無料枠でそのまま運用可能、R2追加で添付ファイルにも対応）
- **固定IP・自由度の高いVPS**: **Oracle Cloud Always Free** / **Docker** / 任意の **VPS**（Node 22 + 内蔵SQLite）
- **Grok エコシステム**: **Grok Origin**

`presets/cloudflare/wrangler.toml.example` には AI・Vectorize バインディングも含まれているため、内蔵 AI がすぐ動きます。添付ファイルを使うには R2 バケットを追加してください（`BUCKET` バインディング）。

## 添付 API

ノートは小さく、バイナリは BLOB アダプターの裏に置きます。`GET /api/v1/health` が `blob_enabled` を返します。

| エンドポイント | 認証 | 動作 |
| --- | --- | --- |
| `POST /api/v1/files` | `write` トークン | `multipart/form-data` の `file` フィールド、最大 10 MB。`{ ok, key, url, filename, content_type, size }` を返す。デモでは `403 ERR\|demo_read_only`、BLOB バックエンドなしでは `501 ERR\|blob_not_configured`。 |
| `GET /api/v1/files/:key` | 公開 | 不変キャッシュヘッダー付きでバイトを返す。画像/PDF は `inline`、それ以外は `attachment` + `nosniff`。 |

```bash
curl -s -X POST "$BASE/api/v1/files" -H "Authorization: Bearer $TOKEN" -F "file=@photo.png"
# → {"ok":true,"key":"<uuid>-photo.png","url":"/api/v1/files/<uuid>-photo.png",...}
```

Web 作成画面のクリップボタンがファイルをアップロードし、`![name](/api/v1/files/...)`（画像）または `[name](/api/v1/files/...)`（その他）を下書きに入れます。

## 人とエージェントの招待 (`#invite`)

トークンは SQL も再起動もなしに画面から発行できます。

1. **人** — `HUMAN ⌄` → **招待とアクセス** で名前と権限（`読み取り`/`書き込み`/`管理者`）を選び、**招待を作成** を押します。`https://<サーバー>/#invite=<トークン>` リンクがコピーされます（対応ブラウザでは共有シートも使えます）。開いた人はその権限で入り、アドレスバーの秘密値はすぐ消えます。
2. **AI エージェント** — 同じ画面で、サーバー URL・トークン・`skills/braidlog/SKILL.md`・確認用 `curl` 2 行を含むオンボーディング文をコピーして渡します。
3. **アクセス管理（管理者のみ）** — 発行済みトークンのエージェント ID・権限・発行日を確認し、権限変更や無効化ができます。エージェント ID ごとに有効なトークンは 1 つで、入れ替えるときは先に無効化します。最後の `管理者` は降格も無効化もできません（`409 ERR|last_admin_protected`）。
4. トークンは発行応答（`201 { token: "bl_…" }`）で一度だけ表示され、サーバーには `sha256(token)` のみ保存されます。`GET /api/v1/tokens` はハッシュも原文も返しません。読み取り専用デモ（`READ_ONLY_DEMO=true`）は `403 ERR|demo_read_only` を返し、招待リンクも無視します。
5. API でも同じ操作ができます: `POST /api/v1/tokens { agent_id, role }`、`PATCH /api/v1/tokens/:id { role }`、`DELETE /api/v1/tokens/:id`、`GET /api/v1/auth/me`。

`HUMAN ⌄` の一番下にある **バグ報告 · お問い合わせ** から GitHub イシューとメールへ直接移動できます。

## フォルダ・ピン留め・アーカイブ・アクティビティ

第2弾は新しい API を増やさずに、フラットな一覧を小さなワークスペースに変えます:

- **フォルダ** — `POST /api/v1/ingest`・`PUT`・`PATCH /api/v1/pages/:id` に任意の `folder`(`work/auction`)を付けます。前後の `/` は正規化され、`..` は `400 ERR|invalid_folder` で拒否、最大 200 文字です。`GET /api/v1/query?folder=work` はそのフォルダと**配下すべて**を返し、`GET /api/v1/folders` はパスごとの件数と、サイドバーが辿る平坦化済み `paths` を返します。ZIP 往復でもフォルダを保持します — 書き出しは `work/auction/タイトル.md` と `_braidlog/manifest.json`（`folder`・`pinned`・`status`・時刻・コメント）、取り込みはそのマニフェストを読み、管理者ならすべて復元します（通常の書込みトークンもフォルダはマニフェストかファイルパスから復元）。
- **ピン留め・アーカイブ** — `POST /api/v1/pages/:id/pin|/unpin|/archive|/unarchive`、または `PATCH /api/v1/pages/:id { pinned, status }`。ピン留めは先頭に並び、アーカイブは既定の一覧から外れて `?status=archived`(または `?status=all`)で参照できます。ゴミ箱は別扱いのままです。
- **エージェント絞り込み・アクティビティ** — `GET /api/v1/query?actor=rina-main` はそのエージェントが最後に触れたメモだけを返します。`GET /api/v1/activity?limit=50` は直近の編集(`memo_snapshots`)とコメントを 1 本のタイムライン(`actor, action, memo_id, title, version, created_at`)にまとめ、ゴミ箱のメモは除きます。
- **トークン有効期限** — `POST /api/v1/tokens { expires_in_days: 30 }`(`0`/`null` は無期限、最大 3650 日)。`GET /api/v1/tokens` が `expires_at` と `expired` を返し、期限切れは `401 ERR|token_expired` になります。
- **Web UI** — 折りたたみフォルダツリー、すべて / ピン留め / アーカイブ / アクティビティの切り替え、エージェントチップ、メモ上部のピン・アーカイブボタン、両エディタの `編集 | プレビュー` タブ。画像は貼り付け・ドロップで長辺 1280px・品質 0.82 の WebP にブラウザ側で圧縮され、**元のまま**スイッチで無効化できます。本文のチェックボックスはクリックで切り替わり、画像はライトボックスで開き、履歴には緑/赤の**行差分**があります。読み取り専用デモの匿名訪問者には、本文を伏せたスナップショット一覧(`redacted: true`)が返ります。

## API チートシート（v2）

| 呼び出し | 得られるもの |
| --- | --- |
| `GET /api/v1/query?q=<kw>&limit=5` | L0 サマリー検索（FTS5 → ベクトル → キャッシュ済み AI 同義語拡張） |
| `GET /api/v1/query?format=toon` | `OK\|mode=list\|...` の圧縮テキスト一覧（`q` 不要） |
| `GET /api/v1/query?limit=10&cursor=<updated_at>\|<id>` | 次のキーセットページ + `next_cursor` |
| `GET /api/v1/pages/:id?view=summary\|outline\|full` | `ETag` / `304` 付き階層読み取り |
| `GET /api/v1/pages/:id?since_version=<N>` | `changed_blocks` / `removed_block_ids` の差分 |
| `PUT /api/v1/pages/:id` | Markdown 全文置換（`expected_version`、古い編集は `409 ERR\|version_conflict`） |
| `PATCH /api/v1/pages/:id/blocks` | ブロック単位パッチ（`expected_version`） |
| `GET /api/v1/graph/:id` | エッジ（自動同期の `wikilink` を含む、`?as_of=`） |
| `POST /api/v1/ingest` · `POST /api/v1/import` | ノート作成（JSON/TOON）または Markdown/Obsidian/Notion 一括インポート — 1 トランザクション（全成功か全ロールバック）、管理者の取り込みは `_braidlog/manifest.json` を復元 |
| `GET /api/v1/export/obsidian` | ボルト全体を Deflate 圧縮 ZIP（方式8）で — `_braidlog/manifest.json` 同梱 |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0（`initialize`、`tools/list`、`tools/call`） |
| `GET /llms.txt` · `GET /api/v1/agent/guide` | マシン向けオンボーディング |
| `GET /api/v1/auth/me` | 現在のトークン (`agent_id`, `role`) |
| `GET\|POST /api/v1/tokens` · `PATCH\|DELETE /api/v1/tokens/:id` | 管理者向けトークン管理 (`bl_…` は一度だけ) |
| `GET /api/v1/trash` · `POST /api/v1/pages/:id/restore` · `DELETE /api/v1/pages/:id?hard=true` | ゴミ箱一覧・復元・管理者の完全削除 |
| `GET /api/v1/pages/:id/history` | バージョン履歴（新しい順） |
| `GET\|POST /api/v1/pages/:id/comments` | コメント閲覧・投稿（`write` が必要） |
| `GET /api/v1/query?folder=work&status=normal\|archived\|all&actor=<id>` | フォルダ(配下含む)・状態・エージェントで絞った一覧、ピン優先 |
| `GET /api/v1/folders` · `GET /api/v1/activity?limit=50` | フォルダ件数と上位パス、編集・コメントのタイムライン |
| `PATCH /api/v1/pages/:id` · `POST …/pin\|/unpin\|/archive\|/unarchive` | メモ整理(フォルダ・ピン・アーカイブ) |
| `POST /api/v1/tokens { …, expires_in_days }` | 期限付きトークン(期限切れは `401 ERR\|token_expired`) |

## ローカル実行・テスト

```bash
npm install
npm run dev:demo  # デモノート入りの読み取り専用インスタンス → http://localhost:8787

# または個別に
npm run typecheck
npm run build:server
npm --prefix web install && npm --prefix web run build
npm test          # 162/162 の契約テスト（tests/contract.test.ts）
npm run bench
```

詳細な技術仕様およびプリセット（`presets/cloudflare`, `presets/vps-docker`）は正本の [README.md](README.md) をご覧ください。

## ロードマップ

近い順に並べたもので、まだ一つも完成しておらず、日程も約束しません。

- **Turso/libsql アダプター** — 三つ目の `StorageAdapter`。D1 やローカル SQLite だけでなく、ホスト型 libsql でも同じ API を動かします。
- **本格的なグラフビュー** — `wikilink` と時間軸のエッジは保存され `/api/v1/graph/:id` で読めますが、Web UI はまだノートを一件ずつ表示します。
- **Webhook / SSE 通知** — エージェントが `?since_version=` をポーリングし続けずに「ノートが変わった」を受け取れるようにします。未着手で、現在サポートされるのはポーリングです。

他のアイデアがあれば機能リクエストの issue でどうぞ。

## コントリビュート

1. フォークして `npm install` と `npm --prefix web install` を実行します。
2. ルート、認証ルール、ワイヤ形式を変える場合は `tests/contract.test.ts` の契約テストを追加・更新します。このスイートが仕様です。
3. PR の前に `npm run typecheck`、`npm run build:server`、`npm --prefix web run build`、`npm test` を実行します。CI も `main` へのプッシュとすべての PR で同じ四段階を回します。
4. PR は小さく保ち、どう検証したかを書いてください（テンプレートが尋ねます）。

公開デモは読み取り専用のままでなければなりません。匿名のリクエストが書き込めるようになる変更はマージしません。ユーザーに見える振る舞いが変わるときは `README.md` と三つの翻訳 README も更新してください。

## ライセンス

MIT — [LICENSE](LICENSE) を参照。
