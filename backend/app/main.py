from __future__ import annotations

import json
import filecmp
import os
import re
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field


ROOT_DIR = Path(__file__).resolve().parents[2]


def load_env_file(path: Path) -> None:
    if not path.exists():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("\"'")
        if key and key not in os.environ:
            os.environ[key] = value


def configured_dataset_dir() -> Path:
    raw_value = os.getenv("DATASET_DIR", "").strip()
    if not raw_value:
        return ROOT_DIR / "dataset"

    return normalize_dataset_dir(raw_value)


def normalize_dataset_dir(raw_value: str) -> Path:
    dataset_path = Path(raw_value).expanduser()
    if not dataset_path.is_absolute():
        dataset_path = ROOT_DIR / dataset_path
    return dataset_path.resolve()


load_env_file(ROOT_DIR / ".env")

DATASET_VIRTUAL_ROOT = "dataset"
DATASET_DIR = configured_dataset_dir()


def configure_dataset_paths(dataset_dir: Path) -> None:
    global DATASET_DIR
    global RAW_VIDEO_DIR
    global ANNOTATION_DIR
    global PROCESSED_CLIP_DIR
    global PROCESSED_FRAME_DIR
    global PROCESSED_AUDIO_DIR
    global EXPORT_DIR
    global VIDEOS_JSONL
    global MASTER_JSONL
    global PROJECTS_JSONL

    DATASET_DIR = dataset_dir.resolve()
    RAW_VIDEO_DIR = DATASET_DIR / "raw" / "videos"
    ANNOTATION_DIR = DATASET_DIR / "annotations"
    PROCESSED_CLIP_DIR = DATASET_DIR / "processed" / "clips"
    PROCESSED_FRAME_DIR = DATASET_DIR / "processed" / "frames"
    PROCESSED_AUDIO_DIR = DATASET_DIR / "processed" / "audio"
    EXPORT_DIR = DATASET_DIR / "exports"
    VIDEOS_JSONL = ANNOTATION_DIR / "videos.jsonl"
    MASTER_JSONL = ANNOTATION_DIR / "master.jsonl"
    PROJECTS_JSONL = ANNOTATION_DIR / "projects.jsonl"


configure_dataset_paths(DATASET_DIR)

VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm"}
SRT_EXTENSIONS = {".srt"}
APP_VERSION = "0.2.0"
DEFAULT_INSTRUCTION = "この歩行動画クリップと代表フレームを見て、発話内容を答えてください。"
SUPPORTED_EXPORT_FORMATS = {"master", "qwen", "llava", "trl"}

# 文字起こし後に機械的に置き換える誤認識の対応表。asr_corrections.txt があればそちらを優先する。
# （initial_prompt / hotwords に単語リストを渡す方式は、単語リストがそのまま字幕に出る誤動作が起きたため使わない）
ASR_CORRECTIONS_PATH = ROOT_DIR / "asr_corrections.txt"
DEFAULT_ASR_CORRECTIONS = [
    ("テンジブロック", "点字ブロック"),
    ("天地ブロック", "点字ブロック"),
    ("ノータリー", "ロータリー"),
]


class VideoUploadResponse(BaseModel):
    video_id: str
    filename: str
    stored_path: str
    stream_url: str


class SubtitleItem(BaseModel):
    index: int | None
    start_time: float
    end_time: float
    text: str
    representative_time: float | None = None
    speaker: Literal["trainer", "visually_impaired"] | None = "trainer"
    exclude_from_training: bool = False
    exclude_reason: str = ""


class SrtUploadResponse(BaseModel):
    subtitle_id: str
    filename: str
    stored_path: str
    subtitles: list[SubtitleItem]


class SrtSaveRequest(BaseModel):
    path: str
    subtitles: list[SubtitleItem]
    video_id: str | None = None
    video_path: str | None = None
    last_worked_subtitle_index: int | None = None


class SrtSaveResponse(BaseModel):
    path: str
    count: int
    representative_frames_path: str
    project_id: str | None = None
    last_worked_subtitle_index: int | None = None


class SavedProjectSummary(BaseModel):
    project_id: str
    video_id: str
    video_filename: str
    srt_filename: str
    updated_at: str
    last_worked_subtitle_index: int | None = None


class SavedProjectsResponse(BaseModel):
    projects: list[SavedProjectSummary]


class SavedProjectLoadResponse(BaseModel):
    project_id: str
    video: VideoUploadResponse
    srt: SrtUploadResponse
    last_worked_subtitle_index: int | None = None


class ProjectProgressRequest(BaseModel):
    last_worked_subtitle_index: int = Field(ge=1)


class TranscribeRequest(BaseModel):
    video_id: str
    video_path: str
    model_size: str = "base"
    language: str = "ja"


class MasterSubtitleInput(BaseModel):
    index: int | None = None
    start_time: float
    end_time: float
    text: str
    representative_time: float | None = None
    speaker: Literal["trainer", "visually_impaired"] | None = "trainer"
    exclude_from_training: bool = False
    exclude_reason: str = ""


class MasterExportRequest(BaseModel):
    video_id: str
    video_path: str
    subtitles: list[MasterSubtitleInput]
    export_clips: bool = False
    export_formats: list[str] = Field(default_factory=lambda: ["master"])


class MasterExportResponse(BaseModel):
    path: str
    count: int
    video_id: str
    clip_count: int = 0
    frame_count: int = 0
    export_path: str | None = None
    manifest_path: str | None = None
    selected_formats: list[str] = []
    files: list[str] = []


class DatasetSettingsResponse(BaseModel):
    dataset_dir: str
    virtual_root: str = DATASET_VIRTUAL_ROOT


class DatasetSettingsRequest(BaseModel):
    dataset_dir: str


class DatasetDirectoryPickerResponse(BaseModel):
    dataset_dir: str | None = None


def write_env_value(path: Path, key: str, value: str) -> None:
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    next_lines: list[str] = []
    found = False

    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in line:
            next_lines.append(line)
            continue

        current_key = line.split("=", 1)[0].strip()
        if current_key == key:
            next_lines.append(f"{key}={value}")
            found = True
        else:
            next_lines.append(line)

    if not found:
        next_lines.append(f"{key}={value}")

    path.write_text("\n".join(next_lines) + "\n", encoding="utf-8")


def ensure_dataset_dirs() -> None:
    for directory in (
        RAW_VIDEO_DIR,
        ANNOTATION_DIR,
        PROCESSED_CLIP_DIR,
        PROCESSED_FRAME_DIR,
        PROCESSED_AUDIO_DIR,
        EXPORT_DIR,
    ):
        directory.mkdir(parents=True, exist_ok=True)


def relative_to_root(path: Path) -> str:
    resolved_path = path.resolve()
    try:
        dataset_relative = resolved_path.relative_to(DATASET_DIR.resolve())
        if dataset_relative == Path("."):
            return DATASET_VIRTUAL_ROOT
        return (Path(DATASET_VIRTUAL_ROOT) / dataset_relative).as_posix()
    except ValueError:
        return resolved_path.relative_to(ROOT_DIR.resolve()).as_posix()


def safe_filename(filename: str) -> str:
    name = Path(filename).name.strip()
    stem = Path(name).stem
    suffix = Path(name).suffix.lower()
    safe_stem = re.sub(r"[^\w_.-]+", "_", stem, flags=re.UNICODE).strip("._")
    return f"{safe_stem or 'file'}{suffix}"


def safe_identifier(value: str) -> str:
    safe_value = re.sub(r"[^\w.-]+", "_", value, flags=re.UNICODE).strip("._-")
    return safe_value or "item"


def unique_path(directory: Path, filename: str) -> Path:
    candidate = directory / filename
    if not candidate.exists():
        return candidate

    stem = candidate.stem
    suffix = candidate.suffix
    counter = 1
    while True:
        candidate = directory / f"{stem}_{counter:03d}{suffix}"
        if not candidate.exists():
            return candidate
        counter += 1


def save_upload(file: UploadFile, directory: Path, allowed_extensions: set[str]) -> Path:
    original_name = file.filename or "uploaded"
    filename = safe_filename(original_name)
    suffix = Path(filename).suffix.lower()

    if suffix not in allowed_extensions:
        allowed = ", ".join(sorted(allowed_extensions))
        raise HTTPException(status_code=400, detail=f"Unsupported file type. Allowed: {allowed}")

    existing_path = directory / filename
    destination = unique_path(directory, filename)

    with destination.open("wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    if existing_path.exists() and existing_path != destination and filecmp.cmp(existing_path, destination, shallow=False):
        destination.unlink()
        return existing_path

    return destination


def unique_video_id(original_filename: str) -> str:
    base_id = f"video_{safe_identifier(Path(original_filename or 'video').stem)}"
    used_ids = {
        str(record.get("video_id"))
        for record in read_jsonl(VIDEOS_JSONL) + read_jsonl(MASTER_JSONL)
        if record.get("video_id")
    }

    if base_id not in used_ids and not clip_directory(base_id).exists() and not frame_directory(base_id).exists():
        return base_id

    counter = 1
    while True:
        candidate = f"{base_id}_{counter:03d}"
        if candidate not in used_ids and not clip_directory(candidate).exists() and not frame_directory(candidate).exists():
            return candidate
        counter += 1


def save_srt_upload(file: UploadFile) -> Path:
    original_name = file.filename or "subtitle.srt"
    filename = safe_filename(original_name)
    suffix = Path(filename).suffix.lower()

    if suffix not in SRT_EXTENSIONS:
        allowed = ", ".join(sorted(SRT_EXTENSIONS))
        raise HTTPException(status_code=400, detail=f"Unsupported file type. Allowed: {allowed}")

    existing_path = ANNOTATION_DIR / filename
    if existing_path.exists() and representative_frames_path(existing_path).exists():
        return existing_path

    destination = unique_path(ANNOTATION_DIR, filename)

    with destination.open("wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    uploaded_bytes = destination.read_bytes()
    for existing_path in ANNOTATION_DIR.glob("*.srt"):
        if existing_path == destination:
            continue
        try:
            if existing_path.read_bytes() == uploaded_bytes:
                destination.unlink()
                return existing_path
        except OSError:
            continue

    return destination


def decode_srt_bytes(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "cp932", "shift_jis"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_srt_timestamp(value: str) -> float:
    match = re.fullmatch(
        r"\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*",
        value,
    )
    if not match:
        raise ValueError(f"Invalid SRT timestamp: {value}")

    hours, minutes, seconds, milliseconds = match.groups()
    millis = int(milliseconds.ljust(3, "0")[:3])
    return int(hours) * 3600 + int(minutes) * 60 + int(seconds) + millis / 1000


def parse_srt(content: str) -> list[SubtitleItem]:
    normalized = content.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return []

    blocks = re.split(r"\n{2,}", normalized)
    subtitles: list[SubtitleItem] = []

    for block in blocks:
        lines = [line.strip() for line in block.split("\n") if line.strip()]
        if not lines:
            continue

        index: int | None = None
        timing_line_position = 0

        if lines[0].isdigit():
            index = int(lines[0])
            timing_line_position = 1

        if timing_line_position >= len(lines) or "-->" not in lines[timing_line_position]:
            continue

        start_text, end_text = [part.strip() for part in lines[timing_line_position].split("-->", 1)]
        end_text = end_text.split(" ", 1)[0].strip()

        try:
            start_time = parse_srt_timestamp(start_text)
            end_time = parse_srt_timestamp(end_text)
        except ValueError:
            continue

        text = "\n".join(lines[timing_line_position + 1 :]).strip()
        subtitles.append(
            SubtitleItem(
                index=index,
                start_time=start_time,
                end_time=end_time,
                text=text,
            )
        )

    return subtitles


def format_srt_timestamp(seconds: float) -> str:
    total_milliseconds = max(0, round(seconds * 1000))
    hours = total_milliseconds // 3_600_000
    minutes = (total_milliseconds % 3_600_000) // 60_000
    secs = (total_milliseconds % 60_000) // 1000
    millis = total_milliseconds % 1000
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def build_srt(subtitles: list[SubtitleItem]) -> str:
    blocks: list[str] = []
    for idx, subtitle in enumerate(subtitles, start=1):
        text = subtitle.text.replace("\r\n", "\n").replace("\r", "\n").strip()
        blocks.append(
            "\n".join(
                [
                    str(idx),
                    f"{format_srt_timestamp(subtitle.start_time)} --> {format_srt_timestamp(subtitle.end_time)}",
                    text,
                ]
            )
        )
    if not blocks:
        return ""
    return "\n\n".join(blocks) + "\n"


def representative_frames_path(srt_path: Path) -> Path:
    return srt_path.with_name(f"{srt_path.stem}.representative_frames.json")


def load_representative_frames(srt_path: Path, subtitles: list[SubtitleItem]) -> list[SubtitleItem]:
    metadata_path = representative_frames_path(srt_path)
    if not metadata_path.exists():
        return subtitles

    try:
        payload = json.loads(metadata_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return subtitles

    entries = payload.get("representative_frames", [])
    if not isinstance(entries, list):
        return subtitles

    entries_by_index = {
        entry.get("index"): entry
        for entry in entries
        if isinstance(entry, dict) and isinstance(entry.get("index"), int)
    }

    for index, subtitle in enumerate(subtitles, start=1):
        entry = entries_by_index.get(index)
        if not entry:
            continue
        try:
            saved_start = float(entry["start_time"])
            saved_end = float(entry["end_time"])
        except (KeyError, TypeError, ValueError):
            continue

        if (
            abs(saved_start - subtitle.start_time) > 0.001
            or abs(saved_end - subtitle.end_time) > 0.001
            or entry.get("text") != subtitle.text
        ):
            continue

        # 学習除外フラグ（代表フレームの有無とは独立）
        subtitle.exclude_from_training = bool(entry.get("exclude_from_training", False))
        subtitle.exclude_reason = str(entry.get("exclude_reason") or "")
        if "speaker" in entry and entry["speaker"] in ("trainer", "visually_impaired", None):
            subtitle.speaker = entry["speaker"]

        try:
            frame_time = float(entry["representative_time"])
        except (KeyError, TypeError, ValueError):
            continue
        if subtitle.start_time <= frame_time <= subtitle.end_time:
            subtitle.representative_time = round(frame_time, 3)

    return subtitles


def write_representative_frames(srt_path: Path, subtitles: list[SubtitleItem]) -> Path:
    entries = []
    for index, subtitle in enumerate(subtitles, start=1):
        entry = {
            "index": index,
            "start_time": round(subtitle.start_time, 3),
            "end_time": round(subtitle.end_time, 3),
            "text": subtitle.text,
            "speaker": subtitle.speaker,
            "representative_time": (
                round(subtitle.representative_time, 3) if subtitle.representative_time is not None else None
            ),
        }
        if subtitle.exclude_from_training:
            entry["exclude_from_training"] = True
            entry["exclude_reason"] = subtitle.exclude_reason.strip()
        entries.append(entry)

    metadata_path = representative_frames_path(srt_path)
    payload = {
        "version": 1,
        "srt_filename": srt_path.name,
        "representative_frames": entries,
    }
    metadata_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return metadata_path


def resolve_annotation_path(relative_path: str) -> Path:
    requested_path = resolve_dataset_path(relative_path)
    try:
        requested_path.relative_to(ANNOTATION_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid annotation path") from exc
    if requested_path.suffix.lower() not in SRT_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Only SRT files can be saved")
    return requested_path


def next_sample_number(records: list[dict]) -> int:
    max_number = 0
    for record in records:
        sample_id = str(record.get("sample_id", ""))
        match = re.fullmatch(r"sample_(\d+)", sample_id)
        if match:
            max_number = max(max_number, int(match.group(1)))
    return max_number + 1


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []

    records: list[dict] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return records


def write_jsonl(path: Path, records: list[dict]) -> None:
    with path.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")


def registered_video(stored_path: Path) -> dict | None:
    relative_path = relative_to_root(stored_path)
    for record in reversed(read_jsonl(VIDEOS_JSONL)):
        if record.get("stored_path") == relative_path:
            return record
    return None


def project_id_for(video_id: str, srt_path: Path) -> str:
    return f"project_{safe_identifier(video_id)}__{safe_identifier(srt_path.stem)}"


def save_project(
    video_id: str,
    video_path: Path,
    srt_path: Path,
    last_worked_subtitle_index: int | None = None,
) -> dict:
    project_id = project_id_for(video_id, srt_path)
    existing_records = read_jsonl(PROJECTS_JSONL)
    existing_record = next((item for item in existing_records if item.get("project_id") == project_id), None)
    if last_worked_subtitle_index is None and existing_record is not None:
        last_worked_subtitle_index = existing_record.get("last_worked_subtitle_index")

    record = {
        "project_id": project_id,
        "video_id": video_id,
        "video_path": relative_to_root(video_path),
        "video_filename": video_path.name,
        "srt_path": relative_to_root(srt_path),
        "srt_filename": srt_path.name,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "last_worked_subtitle_index": last_worked_subtitle_index,
    }
    updated_records = [item for item in existing_records if item.get("project_id") != project_id]
    updated_records.append(record)
    write_jsonl(PROJECTS_JSONL, updated_records)
    return record


def update_project_progress(project_id: str, last_worked_subtitle_index: int) -> dict:
    records = read_jsonl(PROJECTS_JSONL)
    for record in records:
        if record.get("project_id") != project_id:
            continue
        record["last_worked_subtitle_index"] = last_worked_subtitle_index
        record["updated_at"] = datetime.now(timezone.utc).isoformat()
        write_jsonl(PROJECTS_JSONL, records)
        return record

    raise HTTPException(status_code=404, detail="保存済みの作業が見つかりません。")


def saved_projects() -> list[dict]:
    projects: list[dict] = []
    for record in read_jsonl(PROJECTS_JSONL):
        try:
            video_path = resolve_dataset_path(str(record["video_path"]))
            srt_path = resolve_annotation_path(str(record["srt_path"]))
            video_path.relative_to(RAW_VIDEO_DIR.resolve())
        except (KeyError, HTTPException, ValueError):
            continue

        if not video_path.exists() or not srt_path.exists():
            continue
        projects.append(record)

    return sorted(projects, key=lambda record: str(record.get("updated_at", "")), reverse=True)


def resolve_dataset_path(relative_path: str) -> Path:
    requested_relative = Path(relative_path)
    if requested_relative.is_absolute():
        requested_path = requested_relative.resolve()
    else:
        parts = requested_relative.parts
        if parts and parts[0] == DATASET_VIRTUAL_ROOT:
            requested_path = (DATASET_DIR / Path(*parts[1:])).resolve()
        else:
            requested_path = (DATASET_DIR / requested_relative).resolve()

    try:
        requested_path.relative_to(DATASET_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid dataset path") from exc
    return requested_path


def clip_directory(video_id: str) -> Path:
    clip_dir = (PROCESSED_CLIP_DIR / video_id).resolve()
    try:
        clip_dir.relative_to(PROCESSED_CLIP_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid video_id") from exc
    return clip_dir


def frame_directory(video_id: str) -> Path:
    frame_dir = (PROCESSED_FRAME_DIR / video_id).resolve()
    try:
        frame_dir.relative_to(PROCESSED_FRAME_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid video_id") from exc
    return frame_dir


def clear_existing_clips(video_id: str) -> None:
    clip_dir = clip_directory(video_id)
    if clip_dir.exists():
        shutil.rmtree(clip_dir)


def clear_existing_frames(video_id: str) -> None:
    frame_dir = frame_directory(video_id)
    if frame_dir.exists():
        shutil.rmtree(frame_dir)


def write_clip(video_path: Path, video_id: str, sample_id: str, start_time: float, duration: float) -> str:
    ffmpeg_path = shutil.which("ffmpeg")
    if not ffmpeg_path:
        raise HTTPException(status_code=500, detail="ffmpeg is not installed")

    clip_dir = clip_directory(video_id)
    clip_dir.mkdir(parents=True, exist_ok=True)
    output_path = clip_dir / f"{sample_id}.mp4"

    command = [
        ffmpeg_path,
        "-y",
        "-ss",
        f"{start_time:.3f}",
        "-i",
        str(video_path),
        "-t",
        f"{duration:.3f}",
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-preset",
        "veryfast",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        str(output_path),
    ]

    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        detail = result.stderr.strip().splitlines()[-1] if result.stderr.strip() else "ffmpeg failed"
        raise HTTPException(status_code=500, detail=f"Failed to write clip {sample_id}: {detail}")

    return relative_to_root(output_path)


def write_representative_frame(video_path: Path, video_id: str, sample_id: str, frame_time: float) -> str:
    ffmpeg_path = shutil.which("ffmpeg")
    if not ffmpeg_path:
        raise HTTPException(status_code=500, detail="ffmpeg is not installed")

    frame_dir = frame_directory(video_id)
    frame_dir.mkdir(parents=True, exist_ok=True)
    output_path = frame_dir / f"{sample_id}.jpg"

    command = [
        ffmpeg_path,
        "-y",
        "-ss",
        f"{frame_time:.3f}",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-q:v",
        "2",
        str(output_path),
    ]

    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        detail = result.stderr.strip().splitlines()[-1] if result.stderr.strip() else "ffmpeg failed"
        raise HTTPException(status_code=500, detail=f"Failed to write representative frame {sample_id}: {detail}")

    return relative_to_root(output_path)


def read_frame_preview(video_path: Path, frame_time: float) -> bytes:
    ffmpeg_path = shutil.which("ffmpeg")
    if not ffmpeg_path:
        raise HTTPException(status_code=500, detail="ffmpeg is not installed")
    if frame_time < 0:
        raise HTTPException(status_code=400, detail="Frame time must be greater than or equal to 0")

    command = [
        ffmpeg_path,
        "-ss",
        f"{frame_time:.3f}",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-vf",
        "scale=480:-1",
        "-q:v",
        "3",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "pipe:1",
    ]

    result = subprocess.run(command, capture_output=True)
    if result.returncode != 0 or not result.stdout:
        detail = result.stderr.decode("utf-8", errors="replace").strip().splitlines()
        message = detail[-1] if detail else "ffmpeg failed"
        raise HTTPException(status_code=500, detail=f"Failed to create frame preview: {message}")

    return result.stdout


def extract_audio_for_transcription(video_path: Path, video_id: str) -> Path:
    ffmpeg_path = shutil.which("ffmpeg")
    if not ffmpeg_path:
        raise HTTPException(status_code=500, detail="ffmpeg is not installed")

    audio_dir = (PROCESSED_AUDIO_DIR / video_id).resolve()
    try:
        audio_dir.relative_to(PROCESSED_AUDIO_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid video_id") from exc

    audio_dir.mkdir(parents=True, exist_ok=True)
    output_path = audio_dir / "transcription.wav"
    command = [
        ffmpeg_path,
        "-y",
        "-i",
        str(video_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        str(output_path),
    ]

    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        detail = result.stderr.strip().splitlines()[-1] if result.stderr.strip() else "ffmpeg failed"
        raise HTTPException(status_code=500, detail=f"Failed to extract audio: {detail}")

    return output_path


def load_asr_corrections() -> list[tuple[str, str]]:
    if not ASR_CORRECTIONS_PATH.exists():
        return list(DEFAULT_ASR_CORRECTIONS)

    corrections: list[tuple[str, str]] = []
    for raw_line in ASR_CORRECTIONS_PATH.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=>" not in line:
            continue
        wrong, right = [part.strip() for part in line.split("=>", 1)]
        if wrong and wrong != right:
            corrections.append((wrong, right))
    return corrections


def _normalize_for_duplicate(text: str) -> str:
    return re.sub(r"[\s、。，．,.!?！？「」『』…ー〜~]", "", text)


def remove_duplicate_segments(subtitles: list[SubtitleItem], min_overlap_ratio: float = 0.3) -> int:
    """文字起こしで同じ音声が二重に書き起こされた字幕を1つにまとめる。

    次の字幕が直前の字幕と時間が重なっていて（短い方の長さの min_overlap_ratio 以上）、
    文が同じか、一方がもう一方に含まれるときだけ、長い方の文を残して時間をつなぐ。
    時間が重ならない繰り返し（別の人が同じ言葉を言った、言い直した等）は残す。
    """
    backchannels = {"はい", "うん", "そう", "そうそう", "ええ", "はいはい", "うんうん"}
    kept: list[SubtitleItem] = []
    removed = 0
    for subtitle in subtitles:
        if kept:
            previous = kept[-1]
            current_text = _normalize_for_duplicate(subtitle.text)
            previous_text = _normalize_for_duplicate(previous.text)
            overlap = min(previous.end_time, subtitle.end_time) - max(previous.start_time, subtitle.start_time)
            shorter = max(1e-3, min(previous.end_time - previous.start_time, subtitle.end_time - subtitle.start_time))
            same = (
                bool(current_text)
                and current_text not in backchannels
                and (
                    current_text == previous_text
                    or (len(current_text) >= 3 and current_text in previous_text)
                    or (len(previous_text) >= 3 and previous_text in current_text)
                )
            )
            if same and overlap >= min_overlap_ratio * shorter:
                if len(current_text) > len(previous_text):
                    previous.text = subtitle.text
                previous.end_time = max(previous.end_time, subtitle.end_time)
                removed += 1
                continue
        kept.append(subtitle)
    for index, subtitle in enumerate(kept, start=1):
        subtitle.index = index
    subtitles[:] = kept
    return removed


def apply_asr_corrections(subtitles: list[SubtitleItem], corrections: list[tuple[str, str]]) -> int:
    replaced = 0
    for subtitle in subtitles:
        text = subtitle.text
        for wrong, right in corrections:
            if wrong in text:
                replaced += text.count(wrong)
                text = text.replace(wrong, right)
        subtitle.text = text
    return replaced


# 文字起こしに使える Whisper モデル（画面の選択肢の値 → 読み込むモデルと、追加の設定）
# kotoba-whisper は large-v3 を日本語向けに蒸留したモデル。初回は約1.5GBをダウンロードする。
# 設定（chunk_length・condition_on_previous_text）はモデル配布元の推奨どおり。base・small はこれまでと同じ設定。
WHISPER_MODELS: dict[str, tuple[str, dict]] = {
    "base": ("base", {}),
    "small": ("small", {}),
    "kotoba-whisper-v2.0": (
        "kotoba-tech/kotoba-whisper-v2.0-faster",
        {"chunk_length": 15, "condition_on_previous_text": False, "batched": True},
    ),
}


def transcribe_audio(audio_path: Path, model_size: str, language: str) -> list[SubtitleItem]:
    if model_size not in WHISPER_MODELS:
        raise HTTPException(status_code=400, detail=f"未対応のモデルです: {model_size}")
    model_name, extra_options = WHISPER_MODELS[model_size]
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise HTTPException(
            status_code=500,
            detail="faster-whisper がインストールされていません。`cd backend && source .venv/bin/activate && pip install -r requirements.txt` を実行してください。",
        ) from exc

    try:
        model = WhisperModel(model_name, device="cpu", compute_type="int8")
        options = dict(extra_options)
        use_batched = options.pop("batched", False)

        def run(word_timestamps: bool) -> list:
            if use_batched:
                # 音声を無音（VAD）の区切りで分けて、区切りごとに独立に書き起こす。
                # 通常の方式は区間の境目で少し前に戻って読み直すため、同じ発話が二重に出ることがある。
                try:
                    from faster_whisper import BatchedInferencePipeline

                    batched = BatchedInferencePipeline(model=model)
                    segments, _info = batched.transcribe(
                        str(audio_path),
                        language=language or None,
                        beam_size=5,
                        batch_size=8,
                        word_timestamps=word_timestamps,
                        chunk_length=options.get("chunk_length", 15),
                    )
                    return list(segments)
                except (ImportError, TypeError):
                    pass  # 古い faster-whisper では通常の方式に戻す
            segments, _info = model.transcribe(
                str(audio_path),
                language=language or None,
                vad_filter=True,
                beam_size=5,
                word_timestamps=word_timestamps,
                **options,
            )
            return list(segments)  # 実際の文字起こしはここで行われる

        try:
            segments = run(word_timestamps=True)
        except Exception:
            if not extra_options:
                raise
            # 単語ごとの時刻が取れないモデルだった場合は、区間の時刻だけで文字起こしする
            segments = run(word_timestamps=False)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Transcription failed: {exc}") from exc

    subtitles: list[SubtitleItem] = []
    for idx, segment in enumerate(segments, start=1):
        text = segment.text.strip()
        if not text:
            continue
        start_time, end_time = segment_speech_bounds(segment)
        subtitles.append(
            SubtitleItem(
                index=idx,
                start_time=round(start_time, 3),
                end_time=round(end_time, 3),
                text=text,
            )
        )

    return subtitles


def segment_speech_bounds(segment: object) -> tuple[float, float]:
    words = getattr(segment, "words", None) or []
    timed_words = [
        word
        for word in words
        if getattr(word, "start", None) is not None and getattr(word, "end", None) is not None
    ]
    if timed_words:
        return float(timed_words[0].start), float(timed_words[-1].end)

    return float(segment.start), float(segment.end)


def save_transcribed_srt(video_path: Path, subtitles: list[SubtitleItem]) -> Path:
    filename = safe_filename(f"{video_path.stem}_transcribed.srt")
    destination = unique_path(ANNOTATION_DIR, filename)
    destination.write_text(build_srt(subtitles), encoding="utf-8")
    return destination


def write_export_jsonl(path: Path, records: list[dict]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    return relative_to_root(path)


def write_export_json(path: Path, payload: object) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return relative_to_root(path)


def unique_export_directory(video_id: str) -> Path:
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    base_name = f"export_{timestamp}_{safe_identifier(video_id)}"
    return unique_path(EXPORT_DIR, base_name)


def split_records(records: list[dict]) -> dict[str, list[dict]]:
    total = len(records)
    if total == 0:
        return {"train": [], "val": [], "test": []}

    if total == 1:
        split_names = ["train"]
    elif total == 2:
        split_names = ["train", "val"]
    else:
        train_count = max(1, round(total * 0.8))
        val_count = max(1, round(total * 0.1))
        if train_count + val_count >= total:
            train_count = max(1, total - 2)
            val_count = 1
        test_count = total - train_count - val_count
        split_names = ["train"] * train_count + ["val"] * val_count + ["test"] * test_count

    result = {"train": [], "val": [], "test": []}
    for idx, record in enumerate(records):
        split = split_names[min(idx, len(split_names) - 1)]
        record["split"] = split
        result[split].append(record)
    return result


def export_media_file(source_relative_path: str, export_root: Path, media_kind: str) -> str:
    source_path = resolve_dataset_path(source_relative_path)
    if not source_path.exists():
        raise HTTPException(status_code=500, detail=f"Media file not found: {source_relative_path}")

    destination = export_root / "media" / media_kind / source_path.name
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source_path, destination)
    return destination.relative_to(export_root).as_posix()


def validate_master_records(records: list[dict]) -> None:
    required_fields = ("id", "start_time", "end_time", "instruction", "answer", "split")
    for idx, record in enumerate(records, start=1):
        missing = [field for field in required_fields if record.get(field) in (None, "")]
        if missing:
            raise HTTPException(status_code=400, detail=f"{idx}件目の必須項目が不足しています: {', '.join(missing)}")

        image_path = record.get("image_path") or record.get("representative_frame_path")
        clip_path = record.get("clip_path")
        if not image_path:
            raise HTTPException(status_code=400, detail=f"{idx}件目に代表フレーム画像がありません。")
        if not clip_path:
            raise HTTPException(status_code=400, detail=f"{idx}件目に動画クリップがありません。")
        if record["end_time"] <= record["start_time"]:
            raise HTTPException(status_code=400, detail=f"{idx}件目の終了時刻は開始時刻より後にしてください。")


def export_master(records_by_split: dict[str, list[dict]], export_root: Path) -> list[str]:
    records = [record for split in ("train", "val", "test", "excluded") for record in records_by_split.get(split, [])]
    return [write_export_jsonl(export_root / "master" / "master.jsonl", records)]


def qwen_record(record: dict) -> dict:
    return {
        "id": record["id"],
        "split": record["split"],
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "image", "image": record["image_path"]},
                    {"type": "video", "video": record["clip_path"]},
                    {"type": "text", "text": record["instruction"]},
                ],
            },
            {"role": "assistant", "content": [{"type": "text", "text": record["answer"]}]},
        ],
        "metadata": {
            "start_time": record["start_time"],
            "end_time": record["end_time"],
            "duration": record["duration"],
            "video_id": record["video_id"],
        },
    }


def export_qwen(records_by_split: dict[str, list[dict]], export_root: Path) -> list[str]:
    files: list[str] = []
    for split in ("train", "val", "test"):
        records = records_by_split[split]
        files.append(write_export_jsonl(export_root / "qwen" / f"{split}.jsonl", [qwen_record(record) for record in records]))
    return files


def llava_record(record: dict) -> dict:
    return {
        "id": record["id"],
        "image": record["image_path"],
        "video": record["clip_path"],
        "conversations": [
            {"from": "human", "value": f"<image>\n{record['instruction']}"},
            {"from": "gpt", "value": record["answer"]},
        ],
        "metadata": {
            "split": record["split"],
            "start_time": record["start_time"],
            "end_time": record["end_time"],
            "duration": record["duration"],
            "video_id": record["video_id"],
        },
    }


def export_llava(records_by_split: dict[str, list[dict]], export_root: Path) -> list[str]:
    files: list[str] = []
    for split in ("train", "val", "test"):
        records = records_by_split[split]
        files.append(write_export_json(export_root / "llava" / f"{split}.json", [llava_record(record) for record in records]))
    return files


def trl_record(record: dict) -> dict:
    return {
        "id": record["id"],
        "split": record["split"],
        "image": record["image_path"],
        "video": record["clip_path"],
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "image"},
                    {"type": "text", "text": record["instruction"]},
                ],
            },
            {
                "role": "assistant",
                "content": [
                    {"type": "text", "text": record["answer"]},
                ],
            },
        ],
        "start_time": record["start_time"],
        "end_time": record["end_time"],
        "duration": record["duration"],
    }


def export_trl(records_by_split: dict[str, list[dict]], export_root: Path) -> list[str]:
    files: list[str] = []
    for split in ("train", "val", "test"):
        records = records_by_split[split]
        files.append(write_export_jsonl(export_root / "trl" / f"{split}.jsonl", [trl_record(record) for record in records]))
    return files


def run_selected_exporters(records_by_split: dict[str, list[dict]], export_root: Path, selected_formats: list[str]) -> list[str]:
    files: list[str] = []
    if "master" in selected_formats:
        files.extend(export_master(records_by_split, export_root))
    if "qwen" in selected_formats:
        files.extend(export_qwen(records_by_split, export_root))
    if "llava" in selected_formats:
        files.extend(export_llava(records_by_split, export_root))
    if "trl" in selected_formats:
        files.extend(export_trl(records_by_split, export_root))
    return files


app = FastAPI(title="Walking Video Dataset Builder API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1):\d+",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
    ensure_dataset_dirs()


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/settings/dataset", response_model=DatasetSettingsResponse)
def get_dataset_settings() -> DatasetSettingsResponse:
    return DatasetSettingsResponse(dataset_dir=str(DATASET_DIR))


@app.get("/api/settings/dataset/select", response_model=DatasetDirectoryPickerResponse)
def select_dataset_directory() -> DatasetDirectoryPickerResponse:
    osascript_path = shutil.which("osascript")
    if not osascript_path:
        raise HTTPException(status_code=501, detail="フォルダ選択はmacOSでのみ利用できます。")

    result = subprocess.run(
        [
            osascript_path,
            "-e",
            'POSIX path of (choose folder with prompt "データ保存先フォルダを選択してください")',
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        if "User canceled" in result.stderr or "-128" in result.stderr:
            return DatasetDirectoryPickerResponse()
        raise HTTPException(status_code=500, detail="フォルダ選択を開けませんでした。")

    selected_path = result.stdout.strip()
    return DatasetDirectoryPickerResponse(dataset_dir=selected_path or None)


@app.post("/api/settings/dataset", response_model=DatasetSettingsResponse)
def update_dataset_settings(request: DatasetSettingsRequest) -> DatasetSettingsResponse:
    raw_dataset_dir = request.dataset_dir.strip()
    if not raw_dataset_dir:
        raise HTTPException(status_code=400, detail="データ保存先を入力してください。")

    next_dataset_dir = normalize_dataset_dir(raw_dataset_dir)
    configure_dataset_paths(next_dataset_dir)
    ensure_dataset_dirs()
    os.environ["DATASET_DIR"] = str(DATASET_DIR)
    write_env_value(ROOT_DIR / ".env", "DATASET_DIR", str(DATASET_DIR))

    return DatasetSettingsResponse(dataset_dir=str(DATASET_DIR))


@app.get("/api/projects", response_model=SavedProjectsResponse)
def list_saved_projects() -> SavedProjectsResponse:
    projects = [
        SavedProjectSummary(
            project_id=str(record["project_id"]),
            video_id=str(record["video_id"]),
            video_filename=str(record["video_filename"]),
            srt_filename=str(record["srt_filename"]),
            updated_at=str(record["updated_at"]),
            last_worked_subtitle_index=record.get("last_worked_subtitle_index"),
        )
        for record in saved_projects()
    ]
    return SavedProjectsResponse(projects=projects)


@app.post("/api/projects/{project_id}/progress", response_model=SavedProjectSummary)
def save_project_progress(project_id: str, request: ProjectProgressRequest) -> SavedProjectSummary:
    record = update_project_progress(project_id, request.last_worked_subtitle_index)
    return SavedProjectSummary(
        project_id=str(record["project_id"]),
        video_id=str(record["video_id"]),
        video_filename=str(record["video_filename"]),
        srt_filename=str(record["srt_filename"]),
        updated_at=str(record["updated_at"]),
        last_worked_subtitle_index=record.get("last_worked_subtitle_index"),
    )


@app.get("/api/projects/{project_id}", response_model=SavedProjectLoadResponse)
def load_saved_project(project_id: str) -> SavedProjectLoadResponse:
    record = next((item for item in saved_projects() if item.get("project_id") == project_id), None)
    if record is None:
        raise HTTPException(status_code=404, detail="保存済みの作業が見つかりません。")

    video_path = resolve_dataset_path(str(record["video_path"]))
    srt_path = resolve_annotation_path(str(record["srt_path"]))
    subtitles = load_representative_frames(srt_path, parse_srt(decode_srt_bytes(srt_path.read_bytes())))
    video_id = str(record["video_id"])

    return SavedProjectLoadResponse(
        project_id=project_id,
        video=VideoUploadResponse(
            video_id=video_id,
            filename=video_path.name,
            stored_path=relative_to_root(video_path),
            stream_url=f"/api/videos/{video_id}/stream?path={relative_to_root(video_path)}",
        ),
        srt=SrtUploadResponse(
            subtitle_id=f"srt_{srt_path.stem}",
            filename=srt_path.name,
            stored_path=relative_to_root(srt_path),
            subtitles=subtitles,
        ),
        last_worked_subtitle_index=record.get("last_worked_subtitle_index"),
    )


@app.post("/api/videos", response_model=VideoUploadResponse)
def upload_video(file: Annotated[UploadFile, File(...)]) -> VideoUploadResponse:
    ensure_dataset_dirs()
    stored_path = save_upload(file, RAW_VIDEO_DIR, VIDEO_EXTENSIONS)
    video_record = registered_video(stored_path)
    if video_record is None:
        video_id = unique_video_id(file.filename or stored_path.name)
        video_record = {
            "video_id": video_id,
            "filename": file.filename,
            "stored_path": relative_to_root(stored_path),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        with VIDEOS_JSONL.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(video_record, ensure_ascii=False) + "\n")
    else:
        video_id = str(video_record["video_id"])

    return VideoUploadResponse(
        video_id=video_id,
        filename=file.filename or stored_path.name,
        stored_path=relative_to_root(stored_path),
        stream_url=f"/api/videos/{video_id}/stream?path={relative_to_root(stored_path)}",
    )


@app.get("/api/videos/{video_id}/stream")
def stream_video(video_id: str, path: str) -> FileResponse:
    requested_path = resolve_dataset_path(path)

    try:
        requested_path.relative_to(RAW_VIDEO_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid video path") from exc

    if not requested_path.exists():
        raise HTTPException(status_code=404, detail="Video not found")

    return FileResponse(requested_path)


@app.get("/api/frame-preview")
def frame_preview(video_path: str, time: float) -> Response:
    requested_path = resolve_dataset_path(video_path)

    try:
        requested_path.relative_to(RAW_VIDEO_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid video path") from exc

    if requested_path.suffix.lower() not in VIDEO_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Invalid video file type")
    if not requested_path.exists():
        raise HTTPException(status_code=404, detail="Video not found")

    return Response(
        content=read_frame_preview(requested_path, time),
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=3600"},
    )


@app.post("/api/srt", response_model=SrtUploadResponse)
async def upload_srt(file: Annotated[UploadFile, File(...)]) -> SrtUploadResponse:
    ensure_dataset_dirs()
    stored_path = save_srt_upload(file)
    raw = stored_path.read_bytes()
    content = decode_srt_bytes(raw)
    subtitles = load_representative_frames(stored_path, parse_srt(content))

    return SrtUploadResponse(
        subtitle_id=f"srt_{Path(stored_path).stem}",
        filename=file.filename or stored_path.name,
        stored_path=relative_to_root(stored_path),
        subtitles=subtitles,
    )


@app.post("/api/srt/parse", response_model=list[SubtitleItem])
async def parse_srt_file(file: Annotated[UploadFile, File(...)]) -> list[SubtitleItem]:
    raw = await file.read()
    return parse_srt(decode_srt_bytes(raw))


@app.post("/api/srt/save", response_model=SrtSaveResponse)
def save_srt(request: SrtSaveRequest) -> SrtSaveResponse:
    ensure_dataset_dirs()
    if request.last_worked_subtitle_index is not None and not (
        1 <= request.last_worked_subtitle_index <= len(request.subtitles)
    ):
        raise HTTPException(status_code=400, detail="作業中の字幕番号が範囲外です。")

    for subtitle in request.subtitles:
        if subtitle.end_time <= subtitle.start_time:
            raise HTTPException(status_code=400, detail="Each subtitle end_time must be greater than start_time")
        if subtitle.representative_time is not None and not (
            subtitle.start_time <= subtitle.representative_time <= subtitle.end_time
        ):
            raise HTTPException(status_code=400, detail="Representative frame time must be within the subtitle range")

    stored_path = resolve_annotation_path(request.path)
    stored_path.write_text(build_srt(request.subtitles), encoding="utf-8")
    metadata_path = write_representative_frames(stored_path, request.subtitles)
    project_id = None
    if request.video_id and request.video_path:
        video_path = resolve_dataset_path(request.video_path)
        try:
            video_path.relative_to(RAW_VIDEO_DIR.resolve())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid video path") from exc
        if not video_path.exists():
            raise HTTPException(status_code=404, detail="Video not found")
        project_id = save_project(
            request.video_id,
            video_path,
            stored_path,
            request.last_worked_subtitle_index,
        )["project_id"]

    return SrtSaveResponse(
        path=relative_to_root(stored_path),
        count=len(request.subtitles),
        representative_frames_path=relative_to_root(metadata_path),
        project_id=project_id,
        last_worked_subtitle_index=request.last_worked_subtitle_index,
    )


@app.post("/api/srt/save-copy", response_model=SrtSaveResponse)
def save_srt_copy(request: SrtSaveRequest) -> SrtSaveResponse:
    original = resolve_annotation_path(request.path)
    if not original.is_file():
        raise HTTPException(status_code=404, detail="元の字幕ファイルが見つかりません。")
    destination = unique_path(ANNOTATION_DIR, f"{original.stem}_統合.srt")
    return save_srt(request.model_copy(update={"path": relative_to_root(destination)}))


@app.post("/api/transcribe", response_model=SrtUploadResponse)
def transcribe_video(request: TranscribeRequest) -> SrtUploadResponse:
    ensure_dataset_dirs()
    if not request.video_id:
        raise HTTPException(status_code=400, detail="video_id is required")

    video_path = resolve_dataset_path(request.video_path)
    if not video_path.exists():
        raise HTTPException(status_code=404, detail="Video file not found")

    audio_path = extract_audio_for_transcription(video_path, request.video_id)
    subtitles = transcribe_audio(audio_path, request.model_size, request.language)
    duplicate_count = remove_duplicate_segments(subtitles)
    corrections = load_asr_corrections()
    replaced_count = apply_asr_corrections(subtitles, corrections)
    if not subtitles:
        raise HTTPException(status_code=500, detail="文字起こし結果が空でした。音声が含まれているか確認してください。")

    stored_path = save_transcribed_srt(video_path, subtitles)
    # 再現性のため、文字起こし条件をSRTと同じ場所に記録する
    write_export_json(
        stored_path.with_name(f"{stored_path.stem}.transcription.json"),
        {
            "srt_filename": stored_path.name,
            "video_path": request.video_path,
            "model_size": request.model_size,
            "model_name": WHISPER_MODELS.get(request.model_size, (request.model_size, {}))[0],
            "model_options": WHISPER_MODELS.get(request.model_size, (request.model_size, {}))[1],
            "language": request.language,
            "corrections": [{"wrong": wrong, "right": right} for wrong, right in corrections],
            "replaced_count": replaced_count,
            "removed_duplicate_count": duplicate_count,
            "created_at": datetime.now(timezone.utc).isoformat(),
        },
    )
    return SrtUploadResponse(
        subtitle_id=f"srt_{Path(stored_path).stem}",
        filename=stored_path.name,
        stored_path=relative_to_root(stored_path),
        subtitles=subtitles,
    )


@app.post("/api/master/utterances", response_model=MasterExportResponse)
def export_utterances(request: MasterExportRequest) -> MasterExportResponse:
    ensure_dataset_dirs()

    if not request.video_id:
        raise HTTPException(status_code=400, detail="video_id is required")
    if not request.subtitles:
        raise HTTPException(status_code=400, detail="subtitles are required")

    selected_formats = list(dict.fromkeys(request.export_formats or ["master"]))
    invalid_formats = [export_format for export_format in selected_formats if export_format not in SUPPORTED_EXPORT_FORMATS]
    if invalid_formats:
        raise HTTPException(status_code=400, detail=f"Unsupported export format: {', '.join(invalid_formats)}")

    video_path = resolve_dataset_path(request.video_path)
    if not video_path.exists():
        raise HTTPException(status_code=404, detail="Video file not found")

    for idx, subtitle in enumerate(request.subtitles, start=1):
        if subtitle.end_time <= subtitle.start_time:
            raise HTTPException(status_code=400, detail=f"{idx}件目の終了時刻は開始時刻より後にしてください。")
        if not subtitle.text.strip():
            raise HTTPException(status_code=400, detail=f"{idx}件目のanswerが空です。字幕本文を入力してください。")
        if subtitle.representative_time is None:
            raise HTTPException(status_code=400, detail=f"{idx}件目に代表フレームがありません。")
        if not (subtitle.start_time <= subtitle.representative_time <= subtitle.end_time):
            raise HTTPException(status_code=400, detail=f"{idx}件目の代表フレーム秒数が字幕区間外です。")

    existing_records = read_jsonl(MASTER_JSONL)
    kept_records = [record for record in existing_records if record.get("video_id") != request.video_id]
    sample_number = next_sample_number(kept_records)
    created_at = datetime.now(timezone.utc).isoformat()
    export_root = unique_export_directory(request.video_id)

    clear_existing_clips(request.video_id)
    clear_existing_frames(request.video_id)

    canonical_records: list[dict] = []
    clip_count = 0
    frame_count = 0
    for subtitle in request.subtitles:
        transcript = subtitle.text.strip()
        sample_id = f"sample_{sample_number:06d}"
        sample_number += 1
        duration = round(subtitle.end_time - subtitle.start_time, 3)

        clip_path = write_clip(
            video_path=video_path,
            video_id=request.video_id,
            sample_id=sample_id,
            start_time=subtitle.start_time,
            duration=duration,
        )
        clip_count += 1

        representative_frame_path = write_representative_frame(
            video_path=video_path,
            video_id=request.video_id,
            sample_id=sample_id,
            frame_time=subtitle.representative_time,
        )
        frame_count += 1

        canonical_records.append(
            {
                "id": sample_id,
                "sample_id": sample_id,
                "video_id": request.video_id,
                "start_time": round(subtitle.start_time, 3),
                "end_time": round(subtitle.end_time, 3),
                "duration": duration,
                "video_path": request.video_path,
                "clip_path": clip_path,
                "image_path": representative_frame_path,
                "representative_frame_path": representative_frame_path,
                "frame_paths": [representative_frame_path],
                "representative_time": round(subtitle.representative_time, 3),
                "instruction": DEFAULT_INSTRUCTION,
                "answer": transcript,
                "split": "",
                "transcript": transcript,
                "speaker": subtitle.speaker,
                "scene_description": "",
                "notes": "",
                "annotation_status": "draft",
                "exclude_from_training": subtitle.exclude_from_training,
                "exclude_reason": subtitle.exclude_reason.strip() if subtitle.exclude_from_training else "",
                "created_at": created_at,
            }
        )

    export_records: list[dict] = []
    for record in canonical_records:
        export_record = dict(record)
        export_record["original_clip_path"] = record["clip_path"]
        export_record["original_image_path"] = record["image_path"]
        export_record["clip_path"] = export_media_file(record["clip_path"], export_root, "clips")
        export_record["image_path"] = export_media_file(record["image_path"], export_root, "images")
        export_record["representative_frame_path"] = export_record["image_path"]
        export_record["frame_paths"] = [export_record["image_path"]]
        export_records.append(export_record)

    training_records = [record for record in export_records if not record["exclude_from_training"]]
    excluded_records = [record for record in export_records if record["exclude_from_training"]]
    records_by_split = split_records(training_records)
    for record in excluded_records:
        record["split"] = "excluded"
    records_by_split["excluded"] = excluded_records
    canonical_by_id = {record["id"]: record for record in canonical_records}
    for export_record in export_records:
        canonical_record = canonical_by_id[export_record["id"]]
        canonical_record["split"] = export_record["split"]

    validate_master_records(export_records)
    write_jsonl(MASTER_JSONL, kept_records + canonical_records)

    files = run_selected_exporters(records_by_split, export_root, selected_formats)
    split_counts = {split: len(records) for split, records in records_by_split.items()}
    manifest = {
        "app_version": APP_VERSION,
        "created_at": created_at,
        "video_id": request.video_id,
        "record_count": len(export_records),
        "clip_count": clip_count,
        "frame_count": frame_count,
        "selected_formats": selected_formats,
        "split_strategy": {"train": 0.8, "val": 0.1, "test": 0.1},
        "excluded_count": len(excluded_records),
        "split_counts": split_counts,
        "files": [Path(file_path).relative_to(relative_to_root(export_root)).as_posix() if file_path.startswith(relative_to_root(export_root)) else file_path for file_path in files],
    }
    manifest_path = write_export_json(export_root / "manifest.json", manifest)

    return MasterExportResponse(
        path=relative_to_root(MASTER_JSONL),
        count=len(export_records),
        video_id=request.video_id,
        clip_count=clip_count,
        frame_count=frame_count,
        export_path=relative_to_root(export_root),
        manifest_path=manifest_path,
        selected_formats=selected_formats,
        files=files + [manifest_path],
    )
