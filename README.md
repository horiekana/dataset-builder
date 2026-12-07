# Walking Video Dataset Builder

研究用の歩行動画データセット作成ツールです。現時点では、動画ファイルと外部ツールで作成済みのSRT字幕ファイルを読み込み、またはfaster-whisperで動画から字幕下書きを作成し、ブラウザ上で動画再生、現在秒数コピー、字幕一覧表示、字幕編集、字幕の追加・削除、発話区間編集、代表フレーム指定、SRT上書き保存、発話単位の内部master形式への正規化、モデル別データセット出力、発話ごとの動画クリップ書き出しを行います。

字幕間の `+` を押すと、その位置に空字幕を追加します。新しい字幕は基本2秒間で、次の字幕が近い場合は次の開始時刻までの区間になります。SRTは `Command+S`、または `Ctrl+S` で上書き保存します。連続する字幕を選んだ状態で `Command+Shift+M`、または `Ctrl+Shift+M` を押すと、選択した字幕を結合できます。データセット出力では `master.jsonl`、Qwen2.5-VL用JSONL、LLaVA用JSON、TRL/SFTTrainer用JSONLをチェックボックスで選択できます。`master.jsonl` はデフォルトONです。

この段階では、文字起こし機能は実装していません。

## 構成

```text
dataset/
  raw/
    videos/
  processed/
    audio/
    clips/
    frames/
  annotations/
    videos.jsonl
    master.jsonl
  exports/
backend/
  app/
frontend/
  src/
    core/
    exporters/
```

## Backend

通常は、ルートディレクトリで次の1コマンドだけ実行します。

```bash
python run.py
```

起動後、ブラウザで `http://127.0.0.1:5173` が開きます。止めるときはターミナルで `Ctrl+C` を押します。

通常の起動では、画面（frontend）を完成版としてビルドしてから表示します（起動時に数秒かかります）。Macがスリープしても作業中の画面はリセットされません。

ブラウザを自動で開かない場合:

```bash
python run.py --no-open
```

コードを編集しながら確認したい場合は、開発モードで起動します。保存したコードがすぐ画面に反映されますが、スリープなどで接続が切れると画面が自動でリロードされ、保存していない作業内容は消えます。

```bash
python run.py --dev
```

## 初回セットアップ

初回だけ、backend と frontend の依存関係をインストールします。

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

`faster-whisper` は初回の文字起こし時にモデルをダウンロードします。文字起こしでは `base`、`small`、`kotoba-whisper v2.0` を選択できます。まずは軽い `base`、精度を上げたい場合は `small` を使います。`kotoba-whisper v2.0`（[kotoba-tech/kotoba-whisper-v2.0-faster](https://huggingface.co/kotoba-tech/kotoba-whisper-v2.0-faster)）は large-v3 を日本語向けに蒸留したモデルで、日本語の精度が高い代わりに時間がかかります。初回は約1.5GBをダウンロードします。配布元の推奨に合わせて `chunk_length=15`、`condition_on_previous_text=False` で実行します。また、音声を無音の区切りで分けてから区切りごとに書き起こす方式（faster-whisper の `BatchedInferencePipeline`）を使い、区間の境目で同じ発話が二重に書き起こされるのを防ぎます（古い faster-whisper では通常の方式に戻ります）。

どのモデルでも、文字起こしの直後に、時間が重なっていて同じ文（または一方が他方に含まれる文）の字幕を1つにまとめます。時間が重ならない繰り返し（別の人が同じ言葉を言った場合など）や「はい」「うん」などの返事はまとめません。まとめた件数は `.transcription.json` の `removed_duplicate_count` に記録されます。

### 誤認識の自動置き換え

ルートディレクトリの `asr_corrections.txt` に「誤り => 正しい」の形で書いた対応表を使い、文字起こし直後の字幕を機械的に置き換えます（例：`テンジブロック => 点字ブロック`）。`#` で始まる行は無視されます。ファイルがない場合はアプリ内の既定の対応表を使います。

文字起こしの条件（モデル、言語、置き換え表、置き換えた件数）は、作成したSRTと同じフォルダに `{SRT名}.transcription.json` として保存されます。

なお、faster-whisper の `initial_prompt` / `hotwords` に専門用語のリストを渡す方式は、無音や雑音の区間で単語リストがそのまま字幕として出力されたため採用していません。

別の場所から続けて:

```bash
cd ../frontend
npm install
```

以後はルートディレクトリで `python run.py` を使えます。

## データ保存先

データの保存先は `.env` の `DATASET_DIR` で指定できます。未設定の場合は従来通り、アプリ本体の `dataset/` を使います。
画面上部の「データ保存先」欄からも変更できます。変更すると `.env` が更新され、以後の読み込み・書き出しに使われます。

```bash
cp .env.example .env
```

`.env` を開いて、保存したい場所に変更します。

```env
DATASET_DIR=/Users/kanahorie/Documents/修士研究/歩行データセット
```

この設定を入れると、動画、SRT、内部クリップ、代表フレーム、書き出し結果は指定したフォルダに保存されます。アプリ内部のパス表記はこれまで通り `dataset/...` の形で扱います。

## Backend API

API:

- `POST /api/videos`: 動画ファイルを `dataset/raw/videos/` に保存します。
- `GET /api/videos/{video_id}/stream`: 保存済み動画をブラウザ再生用に返します。
- `POST /api/srt`: SRTファイルを `dataset/annotations/` に保存し、字幕配列を返します。同名ファイルがある場合は `_001` のような連番を付けます。代表フレーム情報を持つ同名の編集済みSRTがある場合は、その保存版を再利用します。
- `POST /api/srt/parse`: SRTファイルを保存せずにパース結果だけ返します。
- `POST /api/srt/save`: 画面で編集・追加・削除した字幕本文と区間を、読み込み済みSRTファイルへ上書き保存します。代表フレーム時刻は同じフォルダの `{SRT名}.representative_frames.json` に保存します。字幕をすべて削除した場合は空のSRTとして保存します。
- `GET /api/projects`: `Command+S` で保存した動画・SRTの組と、最後に作業した字幕番号を一覧で返します。
- `GET /api/projects/{project_id}`: 保存済みの動画、SRT、代表フレーム時刻をまとめて読み込みます。
- `POST /api/projects/{project_id}/progress`: 最後に操作した字幕番号を保存します。
- `POST /api/transcribe`: 動画から音声を抽出し、faster-whisperで字幕下書きを作成します。結果は `dataset/annotations/` にSRTとして保存され、画面の字幕一覧に読み込まれます。
- `POST /api/master/utterances`: 編集済み字幕を内部master形式に正規化し、`dataset/annotations/master.jsonl` を更新します。代表フレーム画像は `dataset/processed/frames/{video_id}/`、動画クリップは `dataset/processed/clips/{video_id}/` に書き出します。選択された形式は `dataset/exports/export_.../` にまとめて出力します。

`videos.jsonl` は読み込んだ動画の登録台帳です。現時点の `master.jsonl` 書き出しだけなら必須ではありませんが、複数動画の `video_id`、元ファイル名、保存先パスを後から確認できるように残しています。
`video_id` は元動画ファイル名ベースで作成します。たとえば `テスト用2.mp4` は `video_テスト用2` になり、同じIDが既にある場合は `video_テスト用2_001` のように連番を付けます。

動画とSRTを読み込んだ状態で `Command+S` を押すと、`annotations/projects.jsonl` に作業の組が保存されます。次回以降は画面上部の「保存済みの作業」から選ぶと、動画、SRT、代表フレーム時刻を複製せずに再開できます。
字幕をクリック・編集すると、最後に作業した字幕番号も保存されます。保存済みの作業を開くと、その字幕まで自動で移動します。

文字起こし結果が細かく分かれた場合は、同じ話者の字幕を2件以上選び、「選択を結合」を押してください。間に別の話者の字幕があっても結合でき、その字幕は残ります。間に同じ話者の字幕がある場合は、飛ばさずに選択してください。結合した区間には間の発話も含まれます。代表フレームが設定されている場合は、結合した区間の中央に最も近いものを引き継ぎます。

各字幕の「話者」で「歩行訓練士」「視覚障害者」「未選択」を指定できます。初期値は歩行訓練士で、従来の話者情報がない字幕にも適用されます。自動文字起こしでは話者を自動判別しないため、確認して変更してください。話者は `Command+S` で代表フレーム情報と同じJSONに保存され、プロジェクトを再開すると復元されます。master.jsonlには `speaker` として `trainer`、`visually_impaired`、または `null` が記録されます。モデル別形式には話者は追加しません。異なる話者同士や、話者が設定済みの字幕と未選択の字幕は結合できません。

保存済み作業を開いた状態で文字起こしを実行すると、既存字幕を残したまま新しい候補を確認できます。追加したい候補を選び「選択を追加して別保存」を押すと、字幕・代表フレーム情報・話者情報を含めて別のSRTとプロジェクトに保存します。既存字幕と時間が重なる候補は表示されますが、自動では除外されません。追加後に話者と代表フレームを確認してください。新しい文字起こしのSRTも別ファイルとして保存されます。

SRTの返却形式:

```json
[
  {
    "index": 1,
    "start_time": 72.4,
    "end_time": 78.7,
    "text": "subtitle text"
  }
]
```

`master.jsonl` の1行は発話1件です。`clip_path` にクリップの相対パス、`representative_frame_path`、`image_path`、`frame_paths` に代表フレーム画像パスが入ります。書き出し時は、同じ `video_id` の古いクリップと代表フレームを削除してから現在の編集済み区間だけを書き出します。
アプリ上で直接打ち込み編集した発話区間は、`start_time`、`end_time`、`duration` に反映されます。
動画クリップは区間の正確さを優先し、ffmpeg の `libx264 -crf 18 -preset veryfast` で高品質再エンコードします。

モデル別出力は必ず内部master形式を経由します。出力前に、`id`、`start_time`、`end_time`、`instruction`、`answer`、`split`、`image_path`、`clip_path` が揃っているかを検証します。字幕本文が空、代表フレーム未設定、区間不正の場合は出力せずエラーにします。

出力フォルダ例:

```text
dataset/exports/export_20260708T120000Z_video_example/
  manifest.json
  media/
    clips/
    images/
  master/
    master.jsonl
  qwen/
    train.jsonl
    val.jsonl
    test.jsonl
  llava/
    train.json
    val.json
    test.json
  trl/
    train.jsonl
    val.jsonl
    test.jsonl
```

`manifest.json` には、出力日時、件数、選択形式、データ分割、アプリバージョン、出力ファイル一覧が入ります。

### 学習に使わないフラグ

各字幕の「学習に使わない」にチェックを入れると、その字幕は学習用データから除外されます。除外理由は任意で、プルダウン（経路説明／訓練特有の発話／対話・雑談／映像に対象なし／聞き取り不明瞭／研究者・教授への発話／その他）から選びます。発話分析用の版（v2）では、この欄を「分析から除く」の意味で使い、研究者・教授に向けた発話に「研究者・教授への発話」を選びます。

- フラグと理由は `{SRT名}.representative_frames.json` に `exclude_from_training` / `exclude_reason` として保存されます。SRT本体は変わりません。
- 書き出し時、除外した字幕も `master.jsonl` には残り、`split` は `excluded`、`exclude_from_training: true` になります。
- Qwen / LLaVA / TRL 形式の train / val / test には含まれません。train / val / test の分割は除外していない字幕だけで行います。
- `manifest.json` の `excluded_count` に除外件数が入ります。
- 除外した字幕も、書き出し時には代表フレームの設定が必要です（クリップと代表フレームも書き出されます）。

TRL/SFTTrainer用JSONLはVLM向けに、`image` 列と structured `messages.content` を出力します。`messages[0].content` は `{"type": "image"}` と `{"type": "text"}` の配列です。`video` には対応する動画クリップのパスも残しますが、SFTTrainerでまず使う主入力は代表フレーム画像です。

```json
{
  "sample_id": "sample_000001",
  "video_id": "video_001",
  "start_time": 72.4,
  "end_time": 78.7,
  "duration": 6.3,
  "video_path": "dataset/raw/videos/example.mp4",
  "clip_path": "dataset/processed/clips/video_001/sample_000001.mp4",
  "image_path": "dataset/processed/frames/video_001/sample_000001.jpg",
  "representative_frame_path": "dataset/processed/frames/video_001/sample_000001.jpg",
  "frame_paths": [
    "dataset/processed/frames/video_001/sample_000001.jpg"
  ],
  "representative_time": 75.2,
  "instruction": "この歩行動画クリップと代表フレームを見て、発話内容を答えてください。",
  "answer": "edited subtitle text",
  "split": "train",
  "transcript": "edited subtitle text",
  "scene_description": "",
  "notes": "",
  "annotation_status": "draft"
}
```

## 手動起動

必要な場合は、従来どおり別ターミナルで個別起動できます（開発モード。スリープ後に画面がリセットされる点は `python run.py --dev` と同じです）。

```bash
cd frontend
npm run dev
```

ブラウザで `http://localhost:5173` を開きます。

バックエンドURLを変える場合:

```bash
VITE_API_BASE_URL=http://localhost:8000 npm run dev
```
