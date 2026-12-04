# Voix 使い方ガイド（日本語）

GUI（Yukkuri movie studio）での制作フローと、細かい調整の方法をまとめます。
CLI（AI 向け）での自動制作は `HEADLESS_GUIDE.md`、テンプレート×台本の分離は
`voix-videos/docs/GUIDE-jp.md` と `voix-videos/docs/SCRIPT-SYNTAX-jp.md` を
参照してください。

---

## 1. 基本の制作フロー

1. **Import Project** で `project.voix.yaml`（バンドル）か `<作品>.voix.yaml` を開く
2. タイムラインの音声アイテムを選択 → インスペクタでテキスト編集
3. **Re-synthesize** ボタンでその場で音声合成（AquesTalk）して試聴できる
4. 書き出しは Export から（1080p / 60fps / CRF18 / slow 推奨）

## 2. BGM / SE の扱い

- **BGM は必ず `isBgm: true` を付ける**。タイムラインの音声トラックは
  自動段組みされ、BGM は最上段、SE は空いている下の段に自動で並ぶため
  重なって見えにくくなることはない
- BGM は本番で音声に自動的に**ダッキング**（セリフ中は音量を下げる）される
  （headless レンダー機能）
- fade in / fade out は `fadeIn` / `fadeOut`（秒）で指定
- 本番用のフリー BGM に差し替えるときは、YAML の `audio` アイテムの
  `src` を差し替えるだけで OK。音量は `volume`（0.1〜0.3 推奨）

```yaml
- id: bgm_1
  type: audio
  src: /path/to/bgm.mp3
  isBgm: true
  loop: true
  startTime: 0
  volume: 0.13
  fadeIn: 1.6
  fadeOut: 4.0
```

## 3. 字幕（吹き出し）の細かい調整

字幕スタイルは**キャラクターごと**に `subtitleStyle` で持つ。
調整方法は 2 通り:

### GUI で調整
- **Character Modal**（キャラクター編集画面）から字幕スタイルを編集
- フォントサイズ / 色 / 縁取り / 影 / 字間 / 行間 / 吹き出しの色と枠線 /
  表示位置（yOffsetPercent）などが触れる

### YAML で調整（正確）
プロジェクト YAML の `characters[].subtitleStyle` を直接編集:

```yaml
subtitleStyle:
  fontSize: 44
  fontFamily: "'Zen Maru Gothic', 'Zen Kaku Gothic New', sans-serif"
  fontWeight: '900'
  textColor: '#24406b'      # 文字色
  strokeColor: '#ffffff'    # 縁取り色
  strokeWidth: 0            # 縁取り幅（0 = なし）
  outerStrokeColor: '#ffffff'
  outerStrokeWidth: 0
  hasShadow: false
  letterSpacing: 1
  lineHeight: 1.18
  bgStyle: none
  yOffsetPercent: 10.5      # 画面下からの位置（%）
  maxWidthPercent: 72       # 吹き出しの最大幅（画面比）
  bubble:
    enabled: true
    fillColor: '#fffdf8'
    borderColor: '#f06a9a'  # 話者色の枠
    borderWidth: 5
    radius: 32
    shadow: true
```

### テキストアイテム（自由なテロップ）
`text` アイテムはアイテムごとに `style` を持つ。インスペクタ、または
YAML で fontSize / stroke / 位置（xPercent, yPercent）/ アニメーションを
個別指定できる。**キーフレーム**（`keyframes`）で時間ベースの動きも付けられる。

## 4. イラスト・見出し素材の作り方（オーロラ動画の実例）

オーロラ動画の素材はすべてスクリプト生成（Python + PIL）:

| スクリプト | 生成物 |
|---|---|
| `build_aurora_art.py` | 背景（空・オーロラの帯・パネル・きらきら） |
| `make_aurora_diagrams.py` | 解説図（太陽風・磁場の図解） |
| `build_aurora_characters.py` / `scripts/extract_sd_sprites.py` | 立ち絵のスプライト（PSD から抽出・クロップ） |
| `make_aurora_thumbnail.py` | サムネ |

見出し・キャプションは画像ではなく**テキストとしてレンダー**される
（`templates/*.yaml` の fonts / headings / captions で制御）。
手描き風フォント（Yusei Magic）＋縁取りで「マーカー風」に描画。

新規作品の素材を作るときは:
1. 背景は PIL スクリプトか、AI 画像生成で作って `assets/<作品>/art/` に置く
2. テンプレート `templates/whiteboard_yukkuri.yaml` の `background.layers`
   のパスを差し替える
3. 台本 `*_script.yaml` に `artDir` を指定

## 5. 設定（config.yaml）

- 設定ファイルは `~/.config/voix/config.yaml`（**ここが正本**。
  `settings.yaml` / `settings.json` は互換ミラーなので編集しない）
- AquesTalk（ゆっくり）の設定:

```yaml
tts:
  aquestalk:
    dir: ~/yukkurier            # synth.mjs のある場所
    default_voice: f1           # f1=霊夢, f2=魔理沙
    speed: 100
```

- 設定画面の「未接続」表示は `~` 展開のバグだった（v0.1.0-next で修正）。
  正しくは synth.mjs が見つかれば「接続済み」になる

## 6. 行ごとの字幕・動き調整（インスペクタ）

セリフアイテムを選ぶとインスペクタに:

- **Subtitle — this line**: この行だけ字幕プリセットを適用し、フォントサイズ /
  文字色 / 太さ / 行間 / 字間 / X・Y 位置 / 最大幅 / 縁取り / 影 / 背景帯 /
  ルビ / 吹き出しと枠色を変えられる（キャラ設定は変更しない。「reset」で戻す）。
  X=50% が画面中央、最大幅は 20〜100%。ゆくろぼ向けには帯なしの
  `yukuRobo_*` プリセットがあり、通常・要点・ツッコミ・ささやきを選べる
- **AI Propose（動き・表情・字幕）**: 1 クリックで AI がその行に合った動き
  （キーフレーム）・表情・字幕調整を提案して適用。API キー未設定時は
  ヒューリスティック（感嘆系→pop+驚き顔、説明系→うなずき）で動く
- **キーフレーム**: Scale / X / Y / Rotation をセリフの時間軸で動かせる
  （ズームイン、にゅっと寄る、揺れる等）。タイムラインのダイヤで確認
- **Expression timeline**: セリフの途中で表情を切り替える（+ At playhead で再生位置に追加）

## 7. よくある操作

| やりたいこと | 方法 |
|---|---|
| セリフの速度を行ごとに変える | `speedScale`（voice item）または台本の `speed:` |
| 表情を変える | voice item の `expression:`（smile / shock / trouble / angry） |
| セリフ中に表情を切り替える | `expressionTimeline: [{time: 1.2, expression: shock}]` |
| 口パク | 口スプライト（mouths a/i/u/e/o）を登録すれば自動 |
| 立ち絵に白縁を付ける | キャラに `edgeColor: '#ffffff'` / `edgeWidth: 10` |
| 立ち絵を動かす | `idleMotion: bob / sway / float`（amount / speed） |
| 一時停止を入れる | 台本の `pause:`（秒） |
| チャプター | セクション区切りが自動で chapters.txt になる |
| 字幕 SRT | `--srt-name`（headless）または Export 時 |
| 本番レンダーを速く | headless に `--workers=N`（例: 8）。オーバーレイ描画を N プロセスで並列化（30秒超の長編は既定で4）。出力は1ワーカーとビット同一 |
| 台本 YAML → プロジェクト YAML | **台本コンパイラ**: `pnpm exec tsx scripts/compile-script.mts --script <work>_script.yaml --preset <name> --out <work>.voix.yaml`。preset/template 読み込み・TTS 計測・react/telop/art/card/steps/quiz を全部処理する（`scripts/render-headless.mts` でそのままレンダー可） |

## 8. VS Code で台詞を書く（コード同期）

ヘッダーの `</>`（**Dialogue Script & VS Code Sync**）から。GUI で絵・テロップ・
BGM を組み立てたあと、**台詞だけ**をエディタで書きたいときに使う。

### セーフティ設計（大事なところ）

- 同期で差し替わるのは**音声アイテムだけ**。画像・テロップ・図形・BGM・
  キーフレームは一切変わらない
- テキストが変わっていない行は**音声を再合成しない**（キャッシュを再利用）。
  変更・追加行だけ VOICEVOX / AquesTalk で合成される
- 生成されるのは**台本専用ファイル**（`<name>.js` か `<name>.script.yaml`）で、
  プロジェクトファイル（`.voix.yaml`）とは別物。YAML モードでも `/* */` のような
  不正なコメントは出ない

### 手順

1. モーダルの **Dialogue script** タブで形式（JS / YAML）と保存先を選ぶ
2. **Generate & Sync** → 生成フォルダが VS Code で開ける。ウォッチは自動ON
3. エディタで保存（Ctrl+S）するたびに Voix が台詞を同期してプレビュー更新

```yaml
# <name>.script.yaml の例（有効なYAMLそのもの）
config:
  characters:
    zundamon: { position: left, scale: 1.0 }
dialogue:
  - z(smile): "こんにちはなのだ！"
  - pause: 0.5
  - m: "解説していくね。"
```

JS モードは `z("...")` / `m.smile("...")` / `wait(1.0)` / ループや変数が使えて、
`voix.d.ts` で入力補完が効く。`wait()` は「標準の行間 0.5 秒」に**上乗せ**する
追加ポーズとして扱われるので、GUI で作った間隔と往復しても timing がずれない。

### Project YAML タブ（全体直接編集）

プロジェクト全体（全アイテム・キャラ・設定）を `.voix.yaml` として保存し、
VS Code で直接編集するモード。保存するたび**プロジェクト全体**が差し替わる。
テキストファーストの作業向き。GUI で大きく編集するときはウォッチを止めるのが安全。
