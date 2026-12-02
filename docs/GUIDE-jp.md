# Voix 使い方ガイド（日本語）

GUI（Yukkuri movie studio）での制作フローと、細かい調整の方法をまとめます。
CLI（AI 向け）での自動制作は `HEADLESS_GUIDE.md`、テンプレート×台本の分離は
`voix-videos/HEADLESS_GUIDE.md` を参照してください。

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

- **Subtitle tweaks — this line only**: この行だけフォントサイズ / 文字色 /
  Y 位置 / 吹き出し枠色を変えられる（キャラ設定は変更しない。「reset」で戻す）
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
