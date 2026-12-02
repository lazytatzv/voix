# CLI / GUI 協調アーキテクチャ

Voix の設計方針: **CLI（AI 向け headless パイプライン）と GUI（人間の編集環境）は、
ほぼ同じ機能を同じファイルに対して持つ**。どちらかで行った変更がもう片方から
そのまま見えるので、「AI が準備 → 人間が仕上げ」の往復が途切れない。

## 1. 唯一の真実は YAML

```
*.voix.yaml   プロジェクト（タイムライン・キャラ・アイテム全部）
              CLI が生成する / GUI が Import・保存する / 手でも AI でも編集する
```

- GUI の保存形式 = CLI の入力形式。**変換レイヤーは存在しない**
- GUI はコメントとキー順を保持して保存するので、手編集・AI 編集との相性が良い
- アイテム単位でも `Ctrl+Shift+C / V` で YAML スニペットを往復できる
  （YAML が第一級の編集手段）

## 2. レンダラーは 1 つ

- プレビューも headless 書き出しも同じ `src/render/overlayRenderer.ts` の
  `drawOverlayFrame` を使う。**プレビューで見た通りに書き出される**
- 口パク（mouthStyle）、キーフレーム補間、BGM ダッキングのカーブも同一実装
- GUI 側の「見た目が違う」バグは構造的に起きない（同じコードを通るため）

## 3. 設定も共有

| ファイル | 役割 | GUI | CLI |
|---|---|---|---|
| `~/.config/voix/config.yaml` | アプリ設定の正本（TTS エンジンの場所等） | 設定画面 | スクリプト・レンダラが参照 |
| `<作品>.voix.yaml` | プロジェクト | Import/Export/編集 | build_dialogue → render |
| `characters/profiles.yaml` | キャラ設定の正本 | プロジェクト YAML 経由で反映 | build_dialogue がマージ |
| `presets/<名前>/` | チャンネル毎の見た目+キャラ | プロジェクト経由 | `--preset <名前>` |

設定画面で変えた TTS の場所は CLI の合成（synth.mjs 呼び出し）にも効く。

## 4. 役割分担（最終ゴールのワークフロー）

```
人間: plot を書く
AI  : 台本 YAML を書く（AGENTS.md のルールに従う）→ build_dialogue.py でプロジェクト化
人間: GUI で微調整（字幕・立ち絵・動き・AI Propose）→ Export
AI  : （必要なら）YAML を直接修正して再生成。GUI に再 Import
```

- AI は書き出し（エンコード）までやる必要がない。**プロジェクト YAML が完成品の入口**
- GUI の AI 機能（AI Propose、Auto-Tune、セリフ生成）は「GUI 内で完結する補助」で、
  CLI パイプラインと同じキャラ設定（profiles.yaml 由来の speechStyle /
  expressionNotes）を使うので、提案の質がリポジトリの知識に追従して上がる

## 5. 追加機能を入れるときのチェックリスト

新しい機能は原則として「CLI と GUI のどちらでも触れる」形にする:

1. データは `.voix.yaml` のキーとして表現する（GUI 専用の隠し状態を作らない）
2. 描画は `overlayRenderer.ts` に入れる（プレビュー=書き出し）
3. CLI からの設定方法を AGENTS.md か GUIDE-jp.md に書く
