import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_EXPORT_FORMATS, EXPORT_FORMAT_OPTIONS } from "./exporters";
import { createSpeakerOverlapSelector } from "./subtitleOverlaps.mjs";
import { mergeSubtitles } from "./mergeSubtitles.mjs";
import { getInsertSubtitleTimes } from "./insertSubtitleTimes.mjs";
import { parseSeconds, secondsInputIsValid } from "./secondsInput.mjs";
import { sortSubtitlesByTime } from "./sortSubtitles.mjs";
import { findSubtitleIndexAtTime } from "./subtitleAtTime.mjs";
import { EMPTY_HISTORY, endHistoryGroup, recordHistory, redoHistory, undoHistory } from "./undoHistory.mjs";

const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

const ReviewRow = React.memo(function ReviewRow({ subtitle, idx, active, onSeek, onEdit }) {
  const speaker = subtitle.speaker === "trainer" ? "歩行訓練士" : subtitle.speaker === "visually_impaired" ? "視覚障害者" : "話者未選択";
  return (
    <article className="review-row" data-active={active} data-speaker={subtitle.speaker || "unknown"} data-review-index={idx}>
      <button className="review-row-main" type="button" onClick={() => onSeek(subtitle.start_time)} title="この字幕から連続再生">
        <span className="review-meta">
          <strong>No. {idx + 1}</strong>
          <span>{speaker}</span>
          {subtitle.exclude_from_training && <span>学習除外：{subtitle.exclude_reason?.trim() || "理由未設定"}</span>}
        </span>
        <span className="review-text">{subtitle.text || "（字幕なし）"}</span>
        <span className="review-timing">{formatTime(subtitle.start_time)} - {formatTime(subtitle.end_time)} <strong>{formatSeconds(subtitle.end_time - subtitle.start_time)} 秒</strong></span>
      </button>
      <button className="review-edit" type="button" onClick={() => onEdit(idx)} aria-label={`No. ${idx + 1} を編集`}>編集</button>
    </article>
  );
});

function SubtitleReview({ subtitles, currentTime, follow, onSeek, onEdit, savedScroll, initialIndex }) {
  const listRef = useRef(null);
  const skipInitialFollowRef = useRef(Number.isInteger(initialIndex) && initialIndex >= 0 && initialIndex < subtitles.length);
  const activeIndices = useMemo(() => subtitles.reduce((indices, subtitle, idx) => {
    if (subtitle.start_time <= currentTime && currentTime < subtitle.end_time) indices.push(idx);
    return indices;
  }, []), [subtitles, currentTime]);
  const activeKey = activeIndices.join(",");

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const list = listRef.current;
      if (!list) return;
      const row = Number.isInteger(initialIndex) ? list.querySelector(`[data-review-index="${initialIndex}"]`) : null;
      if (row) {
        list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3;
      } else {
        list.scrollTop = savedScroll.current;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [savedScroll, initialIndex]);

  useEffect(() => {
    if (skipInitialFollowRef.current) {
      skipInitialFollowRef.current = false;
      return;
    }
    if (!follow || !activeKey || !listRef.current) return;
    const list = listRef.current;
    const row = list.querySelector(`[data-review-index="${activeKey.split(",")[0]}"]`);
    if (!row) return;
    const listRect = list.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    list.scrollTop += rowRect.top - listRect.top - list.clientHeight / 3;
  }, [activeKey, follow]);

  return (
    <div className="subtitle-list review-list" ref={listRef} onScroll={(event) => { savedScroll.current = event.currentTarget.scrollTop; }}>
      {subtitles.length ? subtitles.map((subtitle, idx) => (
        <ReviewRow key={idx} subtitle={subtitle} idx={idx} active={activeIndices.includes(idx)} onSeek={onSeek} onEdit={onEdit} />
      )) : <div className="empty-state">字幕がありません。</div>}
    </div>
  );
}

function formatTime(seconds) {
  const totalMilliseconds = Math.round(seconds * 1000);
  const hours = Math.floor(totalMilliseconds / 3600000);
  const minutes = Math.floor((totalMilliseconds % 3600000) / 60000);
  const secs = Math.floor((totalMilliseconds % 60000) / 1000);
  const millis = totalMilliseconds % 1000;

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function formatSeconds(seconds) {
  return Number(seconds || 0).toFixed(3);
}

function keepRepresentativeFrameInRange(subtitle) {
  if (
    subtitle.representative_time === null ||
    subtitle.representative_time === undefined ||
    subtitle.end_time <= subtitle.start_time ||
    (subtitle.start_time <= subtitle.representative_time && subtitle.representative_time <= subtitle.end_time)
  ) {
    return subtitle;
  }

  return { ...subtitle, representative_time: subtitle.end_time };
}

function representativeFramePreviewUrl(video, subtitle) {
  if (!video?.stored_path || subtitle.representative_time === null || subtitle.representative_time === undefined) {
    return "";
  }

  const params = new URLSearchParams({
    video_path: video.stored_path,
    time: formatSeconds(subtitle.representative_time),
  });
  return `${API_BASE}/api/frame-preview?${params.toString()}`;
}

const EXCLUDE_REASON_OPTIONS = [
  "経路説明",
  "訓練特有の発話",
  "対話・雑談",
  "映像に対象なし",
  "聞き取り不明瞭",
  "研究者・教授への発話",
  "その他",
];

// 以前の候補名で保存された理由を新しい候補名にそろえる
const LEGACY_EXCLUDE_REASONS = {
  "経路説明（映像に根拠なし）": "経路説明",
  "映像に対象が写っていない": "映像に対象なし",
};

function normalizeExcludeReason(reason) {
  const value = (reason || "").trim();
  return LEGACY_EXCLUDE_REASONS[value] ?? value;
}

const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "email", "tel", "password", "number"]);

function isTextEditingElement(element) {
  if (!element) return false;
  if (element.isContentEditable) return true;
  if (element.tagName === "TEXTAREA") return true;
  return element.tagName === "INPUT" && TEXT_INPUT_TYPES.has((element.type || "text").toLowerCase());
}

function createSubtitle(startTime = 0, endTime = startTime + 2) {
  return {
    index: null,
    start_time: startTime,
    end_time: endTime,
    start_time_input: formatSeconds(startTime),
    end_time_input: formatSeconds(endTime),
    text: "",
    representative_time: null,
    speaker: "trainer",
    exclude_from_training: false,
    exclude_reason: "",
  };
}

function SubtitleInsertButtons({ onInsert, disabled }) {
  return (
    <div className="subtitle-insert-divider">
      <div className="subtitle-insert-buttons">
        <button type="button" className="insert-trainer" disabled={disabled}
          aria-label="歩行訓練士の字幕を追加" onClick={() => onInsert("trainer")}>
          + 訓練士
        </button>
        <button type="button" className="insert-visually-impaired" disabled={disabled}
          aria-label="視覚障害者の字幕を追加" onClick={() => onInsert("visually_impaired")}>
          + 視覚障害者
        </button>
      </div>
    </div>
  );
}

async function uploadFile(endpoint, file) {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch(`${API_BASE}${endpoint}`, {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.detail || "Upload failed");
  }

  return response.json();
}

async function postJson(endpoint, payload) {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.detail || "Request failed");
  }

  return response.json();
}

async function getJson(endpoint) {
  const response = await fetch(`${API_BASE}${endpoint}`);

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.detail || "Request failed");
  }

  return response.json();
}

const SubtitleRow = React.memo(function SubtitleRow({ subtitle, idx, active, selected, busy, showDivider, video, actions }) {
  return (
                <React.Fragment>
                <article
                  className={`subtitle-row ${active ? "active" : ""} ${selected ? "selected" : ""} ${subtitle.exclude_from_training ? "excluded" : ""}`}
                  data-speaker={subtitle.speaker ?? "unknown"}
                  id={`subtitle-row-${idx + 1}`}
                  onFocusCapture={() => actions.current.rememberWorkPosition(idx)}
                >
                  <div className="subtitle-controls">
                    <label className="subtitle-selection">
                      <input
                        aria-label={`No. ${idx + 1} を結合対象に選択`}
                        checked={selected}
                        disabled={busy}
                        onChange={() => actions.current.toggleSubtitleSelection(idx)}
                        type="checkbox"
                      />
                      <span>No. {idx + 1}</span>
                    </label>
                    <button
                      className="subtitle-jump"
                      onClick={() => actions.current.jumpToSubtitle(subtitle, idx)}
                      type="button"
                    >
                      {formatTime(subtitle.start_time)}
                    </button>
                    <div className="time-fields">
                    <label className="time-field">
                      <span>start</span>
                      <input
                        className={!secondsInputIsValid(subtitle.start_time_input ?? "") ? "invalid" : ""}
                        inputMode="decimal"
                        min="0"
                        onBlur={() => actions.current.normalizeSubtitleTime(idx, "start_time")}
                        onChange={(event) => actions.current.updateSubtitleTime(idx, "start_time", event.target.value, event.nativeEvent.isComposing)}
                        onCompositionEnd={(event) => actions.current.updateSubtitleTime(idx, "start_time", event.currentTarget.value)}
                        step="0.001"
                        type="text"
                        value={subtitle.start_time_input ?? formatSeconds(subtitle.start_time)}
                      />
                    </label>
                    <label className="time-field">
                      <span>end</span>
                      <input
                        className={!secondsInputIsValid(subtitle.end_time_input ?? "") ? "invalid" : ""}
                        inputMode="decimal"
                        min="0"
                        onBlur={() => actions.current.normalizeSubtitleTime(idx, "end_time")}
                        onChange={(event) => actions.current.updateSubtitleTime(idx, "end_time", event.target.value, event.nativeEvent.isComposing)}
                        onCompositionEnd={(event) => actions.current.updateSubtitleTime(idx, "end_time", event.currentTarget.value)}
                        step="0.001"
                        type="text"
                        value={subtitle.end_time_input ?? formatSeconds(subtitle.end_time)}
                      />
                    </label>
                    </div>
                    <div className={subtitle.end_time <= subtitle.start_time ? "duration invalid" : "duration"}>
                      {formatSeconds(subtitle.end_time - subtitle.start_time)} sec
                    </div>
                    <div className="representative-frame-control">
                      <span>representative</span>
                      <button onClick={() => actions.current.setRepresentativeFrame(idx)} type="button">
                        現在を設定
                      </button>
                      {subtitle.representative_time !== null && subtitle.representative_time !== undefined ? (
                        <>
                          <button
                            className="representative-time"
                            onClick={() => actions.current.jumpToRepresentativeFrame(subtitle, idx)}
                            type="button"
                          >
                            {formatSeconds(subtitle.representative_time)}
                          </button>
                          <button onClick={() => actions.current.clearRepresentativeFrame(idx)} type="button">
                            解除
                          </button>
                        </>
                      ) : (
                        <em>未設定</em>
                      )}
                    </div>
                    <div className="speaker-field" role="group" aria-label={`No. ${idx + 1} の話者`}>
                      <span>話者</span>
                      <div className="speaker-options">
                        <label>
                          <input
                            type="checkbox"
                            checked={subtitle.speaker === "trainer"}
                            onChange={(event) => actions.current.updateSubtitleSpeaker(idx, event.target.checked ? "trainer" : "")}
                          />
                          <span>歩行訓練士</span>
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={subtitle.speaker === "visually_impaired"}
                            onChange={(event) => actions.current.updateSubtitleSpeaker(idx, event.target.checked ? "visually_impaired" : "")}
                          />
                          <span>視覚障害者</span>
                        </label>
                      </div>
                    </div>
                    <div className="exclude-control">
                      <label>
                        <input
                          checked={Boolean(subtitle.exclude_from_training)}
                          onChange={(event) => actions.current.updateSubtitleExclusion(idx, { exclude_from_training: event.target.checked })}
                          type="checkbox"
                        />
                        <span>学習に使わない</span>
                      </label>
                      {subtitle.exclude_from_training && (
                        <select
                          aria-label={`No. ${idx + 1} の除外理由`}
                          className="exclude-reason"
                          onChange={(event) => actions.current.updateSubtitleExclusion(idx, { exclude_reason: event.target.value })}
                          value={subtitle.exclude_reason || ""}
                        >
                          <option value="">理由を選択（任意）</option>
                          {EXCLUDE_REASON_OPTIONS.map((reason) => (
                            <option key={reason} value={reason}>
                              {reason}
                            </option>
                          ))}
                          {subtitle.exclude_reason && !EXCLUDE_REASON_OPTIONS.includes(subtitle.exclude_reason) && (
                            <option value={subtitle.exclude_reason}>{subtitle.exclude_reason}</option>
                          )}
                        </select>
                      )}
                    </div>
                    <div className="subtitle-edit-actions">
                      <button className="danger" onClick={() => actions.current.deleteSubtitle(idx)} type="button">
                        削除
                      </button>
                    </div>
                  </div>
                  <div className="subtitle-main">
                    <textarea
                      aria-label={`${formatTime(subtitle.start_time)} の字幕`}
                      className="subtitle-editor"
                      onBlur={() => actions.current.endCurrentHistoryGroup()}
                      onChange={(event) => actions.current.updateSubtitleText(idx, event.target.value)}
                      rows={Math.max(2, subtitle.text.split("\n").length)}
                      value={subtitle.text}
                    />
                    <div className="representative-preview">
                      {representativeFramePreviewUrl(video, subtitle) ? (
                        <button
                          aria-label="代表フレームの位置へ移動"
                          className="representative-preview-button"
                          onClick={() => actions.current.jumpToRepresentativeFrame(subtitle, idx)}
                          type="button"
                        >
                          <img
                            alt=""
                            loading="lazy"
                            src={representativeFramePreviewUrl(video, subtitle)}
                          />
                        </button>
                      ) : (
                        <div className="representative-preview-empty">代表フレーム未設定</div>
                      )}
                    </div>
                  </div>
                </article>
                {(showDivider) && (
                  <SubtitleInsertButtons disabled={busy} onInsert={(speaker) => actions.current.addSubtitleAtPosition(idx + 1, speaker)} />
                )}
                </React.Fragment>
  );
});

export default function App() {
  const subtitleActionsRef = useRef(null);
  const videoRef = useRef(null);
  const reviewScrollRef = useRef(0);
  const copyToastTimerRef = useRef(null);
  const historyRef = useRef(EMPTY_HISTORY);
  const stopAtTimeRef = useRef(null);
  const lastPersistedProgressRef = useRef({ projectId: null, index: null });
  const [video, setVideo] = useState(null);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [srt, setSrt] = useState(null);
  const [transcriptionCandidates, setTranscriptionCandidates] = useState(null);
  const [selectedCandidates, setSelectedCandidates] = useState([]);
  const [activeSubtitleIndex, setActiveSubtitleIndex] = useState(null);
  const [selectedSubtitleIndices, setSelectedSubtitleIndices] = useState([]);
  const [speakerFilter, setSpeakerFilter] = useState("all");
  const [workspaceMode, setWorkspaceMode] = useState("edit");
  const [reviewFollow, setReviewFollow] = useState(true);
  const [currentVideoTime, setCurrentVideoTime] = useState(0);
  const [isUploadingVideo, setIsUploadingVideo] = useState(false);
  const [isUploadingSrt, setIsUploadingSrt] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isSavingSrt, setIsSavingSrt] = useState(false);
  const [isExportingMaster, setIsExportingMaster] = useState(false);
  const [isExportingClips, setIsExportingClips] = useState(false);
  const [selectedExportFormats, setSelectedExportFormats] = useState(DEFAULT_EXPORT_FORMATS);
  const [transcriptionModelSize, setTranscriptionModelSize] = useState("base");
  const [datasetDir, setDatasetDir] = useState("");
  const [datasetDirInput, setDatasetDirInput] = useState("");
  const [isSavingDatasetDir, setIsSavingDatasetDir] = useState(false);
  const [isChoosingDatasetDir, setIsChoosingDatasetDir] = useState(false);
  const [savedProjects, setSavedProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [currentProjectId, setCurrentProjectId] = useState(null);
  const [showFileInputs, setShowFileInputs] = useState(false);
  const [isLoadingProject, setIsLoadingProject] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  const [error, setError] = useState("");

  const videoUrl = useMemo(() => {
    if (!video?.stream_url) return "";
    return `${API_BASE}${video.stream_url}`;
  }, [video]);

  const selectSpeakerOverlaps = useMemo(() => createSpeakerOverlapSelector(), []);
  const speakerOverlaps = selectSpeakerOverlaps(srt?.subtitles ?? []);

  const activityMessage = isExportingClips
    ? "選択された形式のデータセットを書き出しています..."
    : isLoadingProject
    ? "保存済みの作業を読み込んでいます..."
    : isChoosingDatasetDir
    ? "フォルダを選択しています..."
    : isSavingDatasetDir
    ? "データ保存先を変更しています..."
    : isTranscribing
    ? "faster-whisperで文字起こししています..."
    : isSavingSrt
    ? "SRTを保存しています..."
    : isExportingMaster
    ? "master.jsonlに書き出しています..."
    : "ファイルを読み込んでいます...";

  function normalizeLoadedSubtitles(result) {
    return {
      ...result,
      subtitles: result.subtitles.map((subtitle) => ({
        ...subtitle,
        start_time_input: formatSeconds(subtitle.start_time),
        end_time_input: formatSeconds(subtitle.end_time),
        representative_time: subtitle.representative_time ?? null,
        speaker: subtitle.speaker ?? null,
        exclude_from_training: subtitle.exclude_from_training ?? false,
        exclude_reason: normalizeExcludeReason(subtitle.exclude_reason),
      })),
    };
  }

  async function refreshSavedProjects() {
    const result = await getJson("/api/projects");
    setSavedProjects(result.projects);
  }

  useEffect(() => {
    let ignore = false;

    async function loadDatasetSettings() {
      try {
        const result = await getJson("/api/settings/dataset");
        if (ignore) return;
        setDatasetDir(result.dataset_dir);
        setDatasetDirInput(result.dataset_dir);
      } catch (settingsError) {
        if (!ignore) {
          setError(settingsError.message);
        }
      }
    }

    loadDatasetSettings();
    refreshSavedProjects().catch((settingsError) => {
      if (!ignore) {
        setError(settingsError.message);
      }
    });

    return () => {
      ignore = true;
    };
  }, []);

  async function applyDatasetDir(nextDatasetDir) {
    if (!nextDatasetDir.trim()) {
      setError("データ保存先を入力してください。");
      return;
    }

    setError("");
    setStatusMessage("");
    setIsSavingDatasetDir(true);
    try {
      const result = await postJson("/api/settings/dataset", {
        dataset_dir: nextDatasetDir,
      });
      setDatasetDir(result.dataset_dir);
      setDatasetDirInput(result.dataset_dir);
      setVideo(null);
      setSrt(null);
      historyRef.current = EMPTY_HISTORY;
      setTranscriptionCandidates(null);
      setSelectedCandidates([]);
      setActiveSubtitleIndex(null);
      setSelectedSubtitleIndices([]);
      setSavedProjects([]);
      setSelectedProjectId("");
      setCurrentProjectId(null);
      lastPersistedProgressRef.current = { projectId: null, index: null };
      stopAtTimeRef.current = null;
      setCurrentVideoTime(0);
      await refreshSavedProjects();
      setStatusMessage("データ保存先を変更しました。動画とSRTを読み込み直してください。");
    } catch (settingsError) {
      setError(settingsError.message);
    } finally {
      setIsSavingDatasetDir(false);
    }
  }

  async function saveDatasetDir() {
    await applyDatasetDir(datasetDirInput);
  }

  async function chooseDatasetDir() {
    setError("");
    setStatusMessage("");
    setIsChoosingDatasetDir(true);
    try {
      const result = await getJson("/api/settings/dataset/select");
      if (result.dataset_dir) {
        setDatasetDirInput(result.dataset_dir);
        await applyDatasetDir(result.dataset_dir);
      }
    } catch (settingsError) {
      setError(settingsError.message);
    } finally {
      setIsChoosingDatasetDir(false);
    }
  }

  async function openSavedProject() {
    if (!selectedProjectId) {
      return;
    }

    setError("");
    setStatusMessage("");
    setIsLoadingProject(true);
    try {
      const result = await getJson(`/api/projects/${encodeURIComponent(selectedProjectId)}`);
      setVideo(result.video);
      setSrt(normalizeLoadedSubtitles(result.srt));
      historyRef.current = EMPTY_HISTORY;
      setShowFileInputs(false);
      setTranscriptionCandidates(null);
      setSelectedCandidates([]);
      setSelectedSubtitleIndices([]);
      const resumeIndex = result.last_worked_subtitle_index;
      const canResume = Number.isInteger(resumeIndex) && resumeIndex >= 1 && resumeIndex <= result.srt.subtitles.length;
      setActiveSubtitleIndex(canResume ? resumeIndex - 1 : null);
      setCurrentProjectId(result.project_id);
      lastPersistedProgressRef.current = { projectId: result.project_id, index: canResume ? resumeIndex : null };
      stopAtTimeRef.current = null;
      setCurrentVideoTime(0);
      setStatusMessage(
        canResume
          ? `${result.video.filename} と ${result.srt.filename} を読み込みました。前回は No. ${resumeIndex} まで作業していました。`
          : `${result.video.filename} と ${result.srt.filename} を読み込みました。`,
      );
      if (canResume) {
        window.setTimeout(() => {
          document.getElementById(`subtitle-row-${resumeIndex}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 0);
      }
    } catch (projectError) {
      setError(projectError.message);
    } finally {
      setIsLoadingProject(false);
    }
  }

  function toggleExportFormat(format) {
    setSelectedExportFormats((currentFormats) => {
      if (currentFormats.includes(format)) {
        return currentFormats.filter((currentFormat) => currentFormat !== format);
      }
      return [...currentFormats, format];
    });
  }

  async function handleVideoChange(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    setError("");
    setStatusMessage("");
    setIsUploadingVideo(true);
    try {
      const result = await uploadFile("/api/videos", file);
      setVideo(result);
      setTranscriptionCandidates(null);
      setSelectedCandidates([]);
      setCurrentVideoTime(0);
      stopAtTimeRef.current = null;
      setActiveSubtitleIndex(null);
      setSelectedSubtitleIndices([]);
      setCurrentProjectId(null);
      lastPersistedProgressRef.current = { projectId: null, index: null };
    } catch (uploadError) {
      setError(uploadError.message);
    } finally {
      setIsUploadingVideo(false);
    }
  }

  async function handleSrtChange(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    setError("");
    setStatusMessage("");
    setIsUploadingSrt(true);
    try {
      const result = await uploadFile("/api/srt", file);
      setSrt(normalizeLoadedSubtitles(result));
      historyRef.current = EMPTY_HISTORY;
      setTranscriptionCandidates(null);
      setSelectedCandidates([]);
      setActiveSubtitleIndex(null);
      setSelectedSubtitleIndices([]);
      setCurrentProjectId(null);
      lastPersistedProgressRef.current = { projectId: null, index: null };
    } catch (uploadError) {
      setError(uploadError.message);
    } finally {
      setIsUploadingSrt(false);
    }
  }

  async function transcribeVideo() {
    if (!video) {
      setError("先に動画ファイルを選択してください。");
      return;
    }

    setError("");
    setStatusMessage("");
    setIsTranscribing(true);
    try {
      const result = await postJson("/api/transcribe", {
        video_id: video.video_id,
        video_path: video.stored_path,
        model_size: transcriptionModelSize,
        language: "ja",
      });
      if (srt) {
        setTranscriptionCandidates(normalizeLoadedSubtitles(result));
        setSelectedCandidates([]);
        setStatusMessage(`${result.subtitles.length} 件の文字起こし候補を作成しました。追加する発話を選択してください。`);
        return;
      }
      setSrt(normalizeLoadedSubtitles(result));
      historyRef.current = EMPTY_HISTORY;
      setActiveSubtitleIndex(null);
      setSelectedSubtitleIndices([]);
      setCurrentProjectId(null);
      lastPersistedProgressRef.current = { projectId: null, index: null };
      setStatusMessage(`${result.filename} を ${result.subtitles.length} 件の字幕下書きとして作成しました。`);
    } catch (transcribeError) {
      setError(transcribeError.message);
    } finally {
      setIsTranscribing(false);
    }
  }

  async function integrateCandidates() {
    if (!video || !srt || !transcriptionCandidates || !selectedCandidates.length) return;
    if (validateSubtitleTimes() !== -1) {
      setError("字幕の開始・終了時刻を確認してください。");
      return;
    }
    const added = selectedCandidates.map((index) => transcriptionCandidates.subtitles[index]);
    const merged = [...srt.subtitles, ...added].sort((a, b) => a.start_time - b.start_time || a.end_time - b.end_time);
    setError("");
    setIsSavingSrt(true);
    try {
      const result = await postJson("/api/srt/save-copy", {
        path: srt.stored_path,
        video_id: video.video_id,
        video_path: video.stored_path,
        subtitles: merged.map((subtitle, idx) => ({
          index: idx + 1,
          start_time: subtitle.start_time,
          end_time: subtitle.end_time,
          text: subtitle.text,
          representative_time: subtitle.representative_time,
          speaker: subtitle.speaker ?? null,
          exclude_from_training: Boolean(subtitle.exclude_from_training),
          exclude_reason: subtitle.exclude_from_training ? subtitle.exclude_reason || "" : "",
        })),
      });
      setSrt((current) => ({ ...current, filename: result.path.split("/").pop(), stored_path: result.path, subtitles: merged }));
      historyRef.current = EMPTY_HISTORY;
      setCurrentProjectId(result.project_id);
      setShowFileInputs(false);
      setSelectedProjectId(result.project_id || "");
      setActiveSubtitleIndex(null);
      lastPersistedProgressRef.current = { projectId: result.project_id, index: null };
      setSelectedSubtitleIndices([]);
      setTranscriptionCandidates(null);
      setSelectedCandidates([]);
      await refreshSavedProjects();
      setStatusMessage(`${added.length} 件を追加し、${result.path} に別の作業として保存しました。追加した字幕の話者と代表フレームを確認してください。`);
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setIsSavingSrt(false);
    }
  }

  function showOverlappingSubtitle(index) {
    setSpeakerFilter("all");
    setSelectedSubtitleIndices([]);
    rememberWorkPosition(index);
    window.setTimeout(() => {
      document.getElementById(`subtitle-row-${index + 1}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 0);
  }

  function jumpToSubtitle(subtitle, idx) {
    if (!videoRef.current) {
      setError("先に動画ファイルを選択してください。");
      return;
    }

    videoRef.current.currentTime = subtitle.start_time;
    stopAtTimeRef.current = subtitle.end_time;
    videoRef.current.play().catch(() => {});
    setCurrentVideoTime(subtitle.start_time);
    rememberWorkPosition(idx);
    setError("");
  }

  const seekReviewSubtitle = React.useCallback((time) => {
    if (!videoRef.current) return;
    stopAtTimeRef.current = null;
    videoRef.current.currentTime = time;
    setCurrentVideoTime(time);
    videoRef.current.play().catch(() => {});
  }, []);

  const editReviewSubtitle = React.useCallback((idx) => {
    setSpeakerFilter("all");
    setWorkspaceMode("edit");
    setActiveSubtitleIndex(idx);
    window.setTimeout(() => document.getElementById(`subtitle-row-${idx + 1}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 0);
  }, []);

  // 確認画面から「編集」に戻るとき、動画の再生位置にある字幕の編集欄を表示する
  function switchToEditMode() {
    if (workspaceMode === "edit") return;
    const playbackTime = videoRef.current ? videoRef.current.currentTime : currentVideoTime;
    const idx = findSubtitleIndexAtTime(srt?.subtitles, playbackTime);
    if (idx === null) {
      setWorkspaceMode("edit");
      return;
    }
    editReviewSubtitle(idx);
  }

  function rememberWorkPosition(idx) {
    setActiveSubtitleIndex(idx);

    if (!currentProjectId) return;

    const subtitleNumber = idx + 1;
    if (
      lastPersistedProgressRef.current.projectId === currentProjectId &&
      lastPersistedProgressRef.current.index === subtitleNumber
    ) {
      return;
    }

    lastPersistedProgressRef.current = { projectId: currentProjectId, index: subtitleNumber };
    postJson(`/api/projects/${encodeURIComponent(currentProjectId)}/progress`, {
      last_worked_subtitle_index: subtitleNumber,
    })
      .then((project) => {
        setSavedProjects((projects) =>
          projects.map((item) => (item.project_id === project.project_id ? project : item)),
        );
      })
      .catch((progressError) => {
        lastPersistedProgressRef.current = { projectId: null, index: null };
        setError(progressError.message);
      });
  }

  function handleVideoTimeUpdate(event) {
    const videoElement = event.currentTarget;
    const currentTime = videoElement.currentTime;
    setCurrentVideoTime(currentTime);

    if (stopAtTimeRef.current !== null && currentTime >= stopAtTimeRef.current) {
      videoElement.pause();
      videoElement.currentTime = stopAtTimeRef.current;
      setCurrentVideoTime(stopAtTimeRef.current);
      stopAtTimeRef.current = null;
    }
  }

  // 字幕一覧を変える操作の直前に呼び、変更前の字幕一覧を履歴に積む。
  // groupKey を渡すと、同じ欄への連続入力を1つの操作として扱う。
  function pushHistory(groupKey = null) {
    if (!srt) return;
    historyRef.current = recordHistory(historyRef.current, srt.subtitles, groupKey);
  }

  function endCurrentHistoryGroup() {
    historyRef.current = endHistoryGroup(historyRef.current);
  }

  function showToast(message) {
    setCopyMessage(message);
    if (copyToastTimerRef.current) {
      window.clearTimeout(copyToastTimerRef.current);
    }
    copyToastTimerRef.current = window.setTimeout(() => {
      setCopyMessage("");
    }, 1800);
  }

  function applyHistoryStep(step, doneMessage, emptyMessage) {
    if (!srt) return;
    if (!step) {
      showToast(emptyMessage);
      return;
    }
    historyRef.current = step.history;
    stopAtTimeRef.current = null;
    setSrt({ ...srt, subtitles: step.value });
    setSelectedSubtitleIndices([]);
    setActiveSubtitleIndex((currentIndex) =>
      currentIndex === null || !step.value.length ? null : Math.min(currentIndex, step.value.length - 1),
    );
    setError("");
    showToast(doneMessage);
  }

  function undoLastChange() {
    if (!srt) return;
    applyHistoryStep(undoHistory(historyRef.current, srt.subtitles), "1つ前の操作を取り消しました。", "取り消せる操作はありません。");
  }

  function redoLastChange() {
    if (!srt) return;
    applyHistoryStep(redoHistory(historyRef.current, srt.subtitles), "取り消した操作をやり直しました。", "やり直せる操作はありません。");
  }

  function clearSubtitleStop() {
    stopAtTimeRef.current = null;
  }

  function seekVideoBy(seconds) {
    const player = videoRef.current;
    if (!player || !Number.isFinite(player.duration)) return;
    const nextTime = Math.max(0, Math.min(player.duration, player.currentTime + seconds));
    stopAtTimeRef.current = null;
    player.currentTime = nextTime;
    setCurrentVideoTime(nextTime);
  }

  function updateSubtitleText(idx, text) {
    pushHistory(`text:${idx}`);
    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;

      const subtitles = currentSrt.subtitles.map((subtitle, subtitleIndex) => {
        if (subtitleIndex !== idx) return subtitle;
        return { ...subtitle, text };
      });

      return { ...currentSrt, subtitles };
    });
  }

  function updateSubtitleExclusion(idx, changes) {
    rememberWorkPosition(idx);
    pushHistory();
    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;

      const subtitles = currentSrt.subtitles.map((subtitle, subtitleIndex) => {
        if (subtitleIndex !== idx) return subtitle;
        const updated = { ...subtitle, ...changes };
        if (changes.exclude_from_training === true && !updated.exclude_reason) {
          updated.exclude_reason = "研究者・教授への発話";
        }
        return updated;
      });

      return { ...currentSrt, subtitles };
    });
  }

  function updateSubtitleSpeaker(idx, speaker) {
    if (speakerFilter !== "all" && speaker !== speakerFilter) {
      setSelectedSubtitleIndices((indices) => indices.filter((index) => index !== idx));
    }
    pushHistory();
    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;
      return {
        ...currentSrt,
        subtitles: currentSrt.subtitles.map((subtitle, subtitleIndex) =>
          subtitleIndex === idx ? { ...subtitle, speaker: speaker || null } : subtitle,
        ),
      };
    });
  }

  function updateSubtitleTime(idx, field, value, isComposing = false) {
    const seconds = parseSeconds(value);
    const inputField = `${field}_input`;

    pushHistory(`time:${idx}:${field}`);
    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;

      const subtitles = currentSrt.subtitles.map((subtitle, subtitleIndex) => {
        if (subtitleIndex !== idx) return subtitle;
        if (isComposing || seconds === null) {
          return { ...subtitle, [inputField]: value };
        }
        return keepRepresentativeFrameInRange({ ...subtitle, [field]: seconds, [inputField]: value });
      });

      return { ...currentSrt, subtitles };
    });
  }

  function normalizeSubtitleTime(idx, field) {
    // 欄を離れたときの整形。値が変わるときだけ、入力中の操作と同じ1つの操作として記録する。
    const target = srt?.subtitles?.[idx];
    if (target) {
      const rawInput = target[`${field}_input`] ?? String(target[field]);
      const parsed = parseSeconds(rawInput);
      if (parsed !== null && (parsed !== target[field] || formatSeconds(parsed) !== rawInput)) {
        pushHistory(`time:${idx}:${field}`);
      }
    }
    endCurrentHistoryGroup();
    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;

      const inputField = `${field}_input`;
      const subtitles = currentSrt.subtitles.map((subtitle, subtitleIndex) => {
        if (subtitleIndex !== idx) return subtitle;
        const rawValue = subtitle[inputField] ?? String(subtitle[field]);
        const seconds = parseSeconds(rawValue);
        if (seconds === null) return subtitle;
        return keepRepresentativeFrameInRange({ ...subtitle, [field]: seconds, [inputField]: formatSeconds(seconds) });
      });

      return { ...currentSrt, subtitles };
    });
  }

  function setRepresentativeFrame(idx) {
    if (!videoRef.current) {
      setError("先に動画ファイルを選択してください。");
      return;
    }

    rememberWorkPosition(idx);

    const targetSubtitle = srt?.subtitles?.[idx];
    if (targetSubtitle && currentVideoTime >= targetSubtitle.start_time && currentVideoTime <= targetSubtitle.end_time) {
      pushHistory();
    }

    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;

      const subtitle = currentSrt.subtitles[idx];
      if (!subtitle) return currentSrt;

      if (currentVideoTime < subtitle.start_time || currentVideoTime > subtitle.end_time) {
        setError("代表フレームは字幕区間内の再生位置で設定してください。");
        setActiveSubtitleIndex(idx);
        return currentSrt;
      }

      const subtitles = currentSrt.subtitles.map((item, subtitleIndex) => {
        if (subtitleIndex !== idx) return item;
        return { ...item, representative_time: currentVideoTime };
      });

      setError("");
      return { ...currentSrt, subtitles };
    });
  }

  function jumpToRepresentativeFrame(subtitle, idx) {
    if (!videoRef.current || subtitle.representative_time === null || subtitle.representative_time === undefined) {
      return;
    }

    stopAtTimeRef.current = null;
    videoRef.current.currentTime = subtitle.representative_time;
    videoRef.current.pause();
    setCurrentVideoTime(subtitle.representative_time);
    rememberWorkPosition(idx);
  }

  function clearRepresentativeFrame(idx) {
    rememberWorkPosition(idx);
    const targetSubtitle = srt?.subtitles?.[idx];
    if (targetSubtitle && targetSubtitle.representative_time !== null && targetSubtitle.representative_time !== undefined) {
      pushHistory();
    }
    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;

      const subtitles = currentSrt.subtitles.map((subtitle, subtitleIndex) => {
        if (subtitleIndex !== idx) return subtitle;
        return { ...subtitle, representative_time: null };
      });

      return { ...currentSrt, subtitles };
    });
  }

  function autoSetMissingRepresentativeFrames() {
    const hasMissingFrame = srt?.subtitles?.some(
      (subtitle) =>
        (subtitle.representative_time === null || subtitle.representative_time === undefined) &&
        subtitle.end_time > subtitle.start_time,
    );
    if (hasMissingFrame) pushHistory();
    setSrt((currentSrt) => {
      if (!currentSrt?.subtitles?.length) {
        setError("字幕がありません。");
        return currentSrt;
      }

      let updatedCount = 0;
      const subtitles = currentSrt.subtitles.map((subtitle) => {
        if (subtitle.representative_time !== null && subtitle.representative_time !== undefined) {
          return subtitle;
        }
        if (subtitle.end_time <= subtitle.start_time) {
          return subtitle;
        }

        updatedCount += 1;
        return {
          ...subtitle,
          representative_time: subtitle.start_time + (subtitle.end_time - subtitle.start_time) / 2,
        };
      });

      setError("");
      setStatusMessage(`${updatedCount} 件の代表フレームを区間中央に自動設定しました。`);
      return { ...currentSrt, subtitles };
    });
  }

  function toggleSubtitleSelection(idx) {
    rememberWorkPosition(idx);
    setSelectedSubtitleIndices((currentIndices) =>
      currentIndices.includes(idx)
        ? currentIndices.filter((currentIndex) => currentIndex !== idx)
        : [...currentIndices, idx].sort((left, right) => left - right),
    );
  }

  function mergeSelectedSubtitles() {
    if (!srt) return;

    const selectedIndices = [...selectedSubtitleIndices].sort((left, right) => left - right);
    if (selectedIndices.length < 2) {
      setError("結合する字幕を2件以上選択してください。");
      return;
    }

    let result;
    try {
      result = mergeSubtitles(srt.subtitles, selectedIndices);
    } catch (mergeError) {
      setError(mergeError.message);
      return;
    }
    pushHistory();
    setSrt((currentSrt) => currentSrt ? { ...currentSrt, subtitles: result.subtitles } : currentSrt);
    setSelectedSubtitleIndices([]);
    rememberWorkPosition(result.firstIndex);
    setError("");
    setStatusMessage(`選択した ${selectedIndices.length} 件を結合しました。間の別話者の字幕は残ります。Command + S で保存できます。`);
  }

  function addSubtitleAtPosition(insertIndex, speaker) {
    if (!srt) {
      setError("先にSRTファイルを選択してください。");
      return;
    }

    if (!videoRef.current || videoRef.current.readyState < 1) {
      setError("字幕を追加する前に動画を読み込んでください。");
      return;
    }
    const times = getInsertSubtitleTimes(videoRef.current.currentTime);
    if (!times) {
      setError("字幕を追加するには、動画を0秒より先に進めてください。");
      return;
    }

    const boundedInsertIndex = Math.min(Math.max(insertIndex, 0), srt.subtitles.length);
    rememberWorkPosition(boundedInsertIndex);
    setSelectedSubtitleIndices([]);
    if (speakerFilter !== "all" && speakerFilter !== speaker) setSpeakerFilter("all");

    pushHistory();
    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;

      const subtitles = [...currentSrt.subtitles];
      const { startTime, endTime } = times;
      const nextSubtitle = createSubtitle(startTime, endTime);
      nextSubtitle.speaker = speaker;
      subtitles.splice(boundedInsertIndex, 0, nextSubtitle);

      setError("");
      return { ...currentSrt, subtitles };
    });
  }

  function deleteSubtitle(idx) {
    pushHistory();
    setSelectedSubtitleIndices([]);
    setSrt((currentSrt) => {
      if (!currentSrt) return currentSrt;

      const subtitles = currentSrt.subtitles.filter((_, subtitleIndex) => subtitleIndex !== idx);
      stopAtTimeRef.current = null;
      setActiveSubtitleIndex((currentIndex) => {
        if (currentIndex === null) return null;
        if (currentIndex === idx) return null;
        if (currentIndex > idx) return currentIndex - 1;
        return currentIndex;
      });
      setError("");
      return { ...currentSrt, subtitles };
    });
  }

  async function copyCurrentVideoTime() {
    if (!videoRef.current) {
      setError("先に動画ファイルを選択してください。");
      return;
    }
    const value = formatSeconds(videoRef.current.currentTime);

    try {
      await navigator.clipboard.writeText(value);
      setCopyMessage(`現在秒数 ${value} をコピーしました。`);
      setError("");

      if (copyToastTimerRef.current) {
        window.clearTimeout(copyToastTimerRef.current);
      }
      copyToastTimerRef.current = window.setTimeout(() => {
        setCopyMessage("");
      }, 1800);
    } catch {
      setError("現在秒数をコピーできませんでした。");
    }
  }

  function validateSubtitleTimes() {
    if (!srt?.subtitles?.length) return -1;
    const invalidIndex = srt.subtitles.findIndex((subtitle) => {
      const hasInvalidInput =
        !secondsInputIsValid(subtitle.start_time_input ?? String(subtitle.start_time)) ||
        !secondsInputIsValid(subtitle.end_time_input ?? String(subtitle.end_time));
      return hasInvalidInput || subtitle.end_time <= subtitle.start_time;
    });
    return invalidIndex;
  }

  async function saveSrtFile() {
    if (!srt) {
      setError("SRTファイルを読み込んでください。");
      return;
    }

    const invalidIndex = validateSubtitleTimes();
    if (invalidIndex !== -1) {
      setError(`${invalidIndex + 1}件目の終了時刻は開始時刻より後にしてください。`);
      setActiveSubtitleIndex(invalidIndex);
      return;
    }

    // 保存のたびに字幕を時系列順（開始時刻順）に並べ替える。
    // 選択中・作業中の字幕は、並べ替え後も同じ字幕を指すように位置を付け替える。
    const { subtitles: sortedSubtitles, newIndexOf, changed: wasReordered } = sortSubtitlesByTime(srt.subtitles);
    const sortedActiveIndex = activeSubtitleIndex === null ? null : newIndexOf[activeSubtitleIndex] ?? null;
    if (wasReordered) {
      setSrt({ ...srt, subtitles: sortedSubtitles });
      setActiveSubtitleIndex(sortedActiveIndex);
      setSelectedSubtitleIndices((currentIndices) =>
        currentIndices
          .map((index) => newIndexOf[index])
          .filter((index) => index !== undefined)
          .sort((left, right) => left - right),
      );
    }

    setError("");
    setStatusMessage("");
    setIsSavingSrt(true);

    try {
      const result = await postJson("/api/srt/save", {
        path: srt.stored_path,
        subtitles: sortedSubtitles.map((subtitle, idx) => ({
          index: idx + 1,
          start_time: subtitle.start_time,
          end_time: subtitle.end_time,
          text: subtitle.text,
          representative_time: subtitle.representative_time,
          speaker: subtitle.speaker ?? null,
          exclude_from_training: Boolean(subtitle.exclude_from_training),
          exclude_reason: subtitle.exclude_from_training ? subtitle.exclude_reason || "" : "",
        })),
        video_id: video?.video_id ?? null,
        video_path: video?.stored_path ?? null,
        last_worked_subtitle_index: sortedActiveIndex === null ? null : sortedActiveIndex + 1,
      });
      const savedAt = new Date().toLocaleTimeString("ja-JP", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      });
      if (result.project_id) {
        setSelectedProjectId(result.project_id);
        setCurrentProjectId(result.project_id);
        setShowFileInputs(false);
        lastPersistedProgressRef.current = {
          projectId: result.project_id,
          index: result.last_worked_subtitle_index,
        };
        await refreshSavedProjects();
      }
      setStatusMessage(
        `${result.path} と代表フレーム情報を ${result.count} 件の字幕で保存しました。` +
          `${wasReordered ? "字幕を時系列順に並べ替えました。" : ""}（保存時刻: ${savedAt}）`,
      );
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setIsSavingSrt(false);
    }
  }

  useEffect(() => {
    function handleKeyDown(event) {
      const hasCommandModifier = event.metaKey || event.ctrlKey;

      // Command + Z で字幕一覧の操作を取り消し、Command + Shift + Z でやり直す。
      // 文字の入力欄にカーソルがあるときは、ブラウザ標準の「入力の取り消し」に任せる。
      if (hasCommandModifier && event.key.toLowerCase() === "z") {
        if (isTextEditingElement(event.target)) return;
        event.preventDefault();
        if (!isSavingSrt && !isExportingMaster && !isExportingClips && !isTranscribing) {
          if (event.shiftKey) {
            redoLastChange();
          } else {
            undoLastChange();
          }
        }
        return;
      }

      if (hasCommandModifier && event.shiftKey && event.key.toLowerCase() === "m") {
        event.preventDefault();
        if (!isSavingSrt && !isExportingMaster && !isExportingClips && !isTranscribing) {
          mergeSelectedSubtitles();
        }
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!isSavingSrt && !isExportingMaster && !isExportingClips && !isTranscribing) {
          saveSrtFile();
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  function validateDatasetExportInputs() {
    if (!video || !srt?.subtitles?.length) {
      setError("動画ファイルとSRTファイルを読み込んでください。");
      return false;
    }

    const invalidIndex = validateSubtitleTimes();
    if (invalidIndex !== -1) {
      setError(`${invalidIndex + 1}件目の終了時刻は開始時刻より後にしてください。`);
      setActiveSubtitleIndex(invalidIndex);
      return false;
    }

    const emptyTextIndex = srt.subtitles.findIndex((subtitle) => !subtitle.text.trim());
    if (emptyTextIndex !== -1) {
      setError(`${emptyTextIndex + 1}件目のanswerが空です。字幕本文を入力してください。`);
      setActiveSubtitleIndex(emptyTextIndex);
      return false;
    }

    const missingFrameIndex = srt.subtitles.findIndex(
      (subtitle) => subtitle.representative_time === null || subtitle.representative_time === undefined,
    );
    if (missingFrameIndex !== -1) {
      setError(`${missingFrameIndex + 1}件目に代表フレームがありません。`);
      setActiveSubtitleIndex(missingFrameIndex);
      return false;
    }

    const invalidFrameIndex = srt.subtitles.findIndex(
      (subtitle) => subtitle.representative_time < subtitle.start_time || subtitle.representative_time > subtitle.end_time,
    );
    if (invalidFrameIndex !== -1) {
      setError(`${invalidFrameIndex + 1}件目の代表フレーム秒数が字幕区間外です。`);
      setActiveSubtitleIndex(invalidFrameIndex);
      return false;
    }

    if (!selectedExportFormats.length) {
      setError("出力形式を1つ以上選択してください。");
      return false;
    }

    return true;
  }

  async function exportSelectedDataset() {
    if (!validateDatasetExportInputs()) return;

    setError("");
    setStatusMessage("");
    setIsExportingClips(true);

    try {
      const result = await postJson("/api/master/utterances", {
        video_id: video.video_id,
        video_path: video.stored_path,
        export_clips: true,
        export_formats: selectedExportFormats,
        subtitles: srt.subtitles.map((subtitle, idx) => ({
          index: idx + 1,
          start_time: subtitle.start_time,
          end_time: subtitle.end_time,
          text: subtitle.text,
          representative_time: subtitle.representative_time,
          speaker: subtitle.speaker ?? null,
          exclude_from_training: Boolean(subtitle.exclude_from_training),
          exclude_reason: subtitle.exclude_from_training ? subtitle.exclude_reason || "" : "",
        })),
      });
      setStatusMessage(
        `${result.export_path} に ${result.count} 件の発話（うち学習除外 ${srt.subtitles.filter((subtitle) => subtitle.exclude_from_training).length} 件）、${result.clip_count} 件のクリップ、${result.frame_count} 件の代表フレームを書き出しました。`,
      );
    } catch (exportError) {
      setError(exportError.message);
    } finally {
      setIsExportingMaster(false);
      setIsExportingClips(false);
    }
  }

  useLayoutEffect(() => {
    subtitleActionsRef.current = {
      rememberWorkPosition,
      toggleSubtitleSelection,
      jumpToSubtitle,
      normalizeSubtitleTime,
      updateSubtitleTime,
      setRepresentativeFrame,
      jumpToRepresentativeFrame,
      clearRepresentativeFrame,
      updateSubtitleSpeaker,
      updateSubtitleExclusion,
      deleteSubtitle,
      updateSubtitleText,
      addSubtitleAtPosition,
      endCurrentHistoryGroup,
    };
  });

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <h1>Walking Dataset Builder</h1>
          <p>動画とSRTを読み込み、再生しながら字幕区間を確認します。</p>
        </div>
        <div className="status-pill">master.jsonl 未保存</div>
      </header>

      <div className="setup-row">
      <section className="dataset-settings-card" aria-label="データ保存先">
        <label className="dataset-dir-field">
          <span>データ保存先</span>
          <input
            onChange={(event) => setDatasetDirInput(event.target.value)}
            placeholder="/Users/kanahorie/Documents/修士研究/歩行データセット"
            type="text"
            value={datasetDirInput}
          />
        </label>
        <button
          className="export-button secondary"
          disabled={isSavingDatasetDir || isChoosingDatasetDir || !datasetDirInput.trim() || datasetDirInput === datasetDir}
          onClick={saveDatasetDir}
          type="button"
        >
          {isSavingDatasetDir ? "適用中..." : "適用"}
        </button>
        <button
          className="export-button secondary"
          disabled={isSavingDatasetDir || isChoosingDatasetDir}
          onClick={chooseDatasetDir}
          type="button"
        >
          {isChoosingDatasetDir ? "選択中..." : "フォルダを選択"}
        </button>
      </section>

      <section className="saved-project-card" aria-label="保存済みの作業">
        <label className="saved-project-field">
          <span>保存済みの作業</span>
          <select
            disabled={isLoadingProject || !savedProjects.length}
            onChange={(event) => setSelectedProjectId(event.target.value)}
            value={selectedProjectId}
          >
            <option value="">{savedProjects.length ? "保存済みの作業を選択" : "保存済みの作業はありません"}</option>
            {savedProjects.map((project) => (
              <option key={project.project_id} value={project.project_id}>
                {project.video_filename} / {project.srt_filename}
                {project.last_worked_subtitle_index ? ` (No. ${project.last_worked_subtitle_index} まで)` : ""}
              </option>
            ))}
          </select>
        </label>
        <button
          className="export-button secondary"
          disabled={!selectedProjectId || isLoadingProject}
          onClick={openSavedProject}
          type="button"
        >
          {isLoadingProject ? "読み込み中..." : "開く"}
        </button>
      </section>

      </div>
      <section className={`toolbar ${currentProjectId && !showFileInputs ? "toolbar-compact" : ""}`} aria-label="ファイル読み込みと書き出し">
        <div className={`toolbar-card import-card ${currentProjectId && !showFileInputs ? "import-card-compact" : ""}`} aria-label="インポート">
          {(!currentProjectId || showFileInputs) && <label className="file-field">
            <span>動画ファイル</span>
            <input type="file" accept="video/*,.mkv" onChange={handleVideoChange} />
          </label>}
          <div className="subtitle-import-group">
            {(!currentProjectId || showFileInputs) && <label className="file-field">
              <span>SRT字幕</span>
              <input type="file" accept=".srt" onChange={handleSrtChange} />
            </label>}
            <div className="transcribe-controls">
              <label className="select-field">
                <span>Whisperモデル</span>
                <select
                  disabled={isUploadingVideo || isUploadingSrt || isTranscribing || isSavingSrt || isExportingClips}
                  onChange={(event) => setTranscriptionModelSize(event.target.value)}
                  value={transcriptionModelSize}
                >
                  <option value="base">base</option>
                  <option value="small">small</option>
                  <option value="kotoba-whisper-v2.0">kotoba-whisper v2.0（日本語向け・時間がかかる）</option>
                </select>
              </label>
              <button
                className="export-button secondary transcribe-button"
                disabled={!video || isUploadingVideo || isUploadingSrt || isTranscribing || isSavingSrt || isExportingClips}
                onClick={transcribeVideo}
                type="button"
              >
                {isTranscribing ? "文字起こし中..." : "文字起こし"}
              </button>
            </div>
            {currentProjectId && (
              <button
                className="pane-action-button import-toggle"
                onClick={() => setShowFileInputs((shown) => !shown)}
                type="button"
              >
                {showFileInputs ? "ファイル選択を閉じる" : "別のファイルを選択"}
              </button>
            )}
          </div>
        </div>
        <div className="toolbar-card export-card" aria-label="書き出し">
          <fieldset className="export-format-field">
            <legend>出力形式</legend>
            <div className="export-format-options">
              {EXPORT_FORMAT_OPTIONS.map((option) => (
                <label className="export-format-option" key={option.id}>
                  <input
                    checked={selectedExportFormats.includes(option.id)}
                    disabled={isTranscribing || isSavingSrt || isExportingMaster || isExportingClips}
                    onChange={() => toggleExportFormat(option.id)}
                    type="checkbox"
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <button
            className="export-button"
            disabled={
              !video ||
              !srt?.subtitles?.length ||
              !selectedExportFormats.length ||
              isSavingSrt ||
              isTranscribing ||
              isExportingMaster ||
              isExportingClips
            }
            onClick={exportSelectedDataset}
            type="button"
          >
            {isExportingClips ? "書き出し中..." : "書き出し"}
          </button>
        </div>
      </section>

      <div className="workspace-toolbar">
      {(isUploadingVideo ||
        isUploadingSrt ||
        isLoadingProject ||
        isChoosingDatasetDir ||
        isSavingDatasetDir ||
        isTranscribing ||
        isSavingSrt ||
        isExportingMaster ||
        isExportingClips ||
        statusMessage ||
        error) && (
        <div className={error ? "message error" : "message"}>
          {error || statusMessage || activityMessage}
        </div>
      )}

      <div className="workspace-mode" role="group" aria-label="画面切り替え">
        <button type="button" aria-pressed={workspaceMode === "edit"} onClick={switchToEditMode}>編集</button>
        <button type="button" aria-pressed={workspaceMode === "review"} onClick={() => { stopAtTimeRef.current = null; setWorkspaceMode("review"); }}>確認</button>
      </div>
      </div>
      <section className={`workspace${workspaceMode === "review" ? " workspace-review" : ""}`}>
        <div className="video-pane">
          <div className="pane-header">
            <h2>動画</h2>
            <span>{video?.filename || "未選択"}</span>
          </div>
          {videoUrl ? (
            <>
              <video
                ref={videoRef}
                className="video-player"
                controls
                onLoadedMetadata={(event) => {
                  event.currentTarget.playbackRate = playbackRate;
                  setCurrentVideoTime(event.currentTarget.currentTime);
                }}
                onPause={clearSubtitleStop}
                onRateChange={(event) => setPlaybackRate(event.currentTarget.playbackRate)}
                onTimeUpdate={handleVideoTimeUpdate}
                preload="metadata"
                src={videoUrl}
              />
              <div className="video-timebar">
                <div className="current-time-group">
                  <div className="video-seek-buttons">
                    <button type="button" onClick={() => seekVideoBy(-5)} title="5秒戻す" aria-label="5秒戻す">↶ 5秒</button>
                    <button type="button" onClick={() => seekVideoBy(5)} title="5秒進む" aria-label="5秒進む">5秒 ↷</button>
                  </div>
                  <label className="playback-rate">
                    <span>再生速度</span>
                    <select
                      value={playbackRate}
                      onChange={(event) => {
                        const rate = Number(event.target.value);
                        setPlaybackRate(rate);
                        if (videoRef.current) videoRef.current.playbackRate = rate;
                      }}
                    >
                      <option value={0.5}>0.5倍</option>
                      <option value={0.75}>0.75倍</option>
                      <option value={1}>1倍</option>
                      <option value={1.25}>1.25倍</option>
                      <option value={1.5}>1.5倍</option>
                      <option value={2}>2倍</option>
                    </select>
                  </label>
                  <div className="current-time-display">
                    <span>現在秒数</span>
                    <button
                      className="current-time-button"
                      onClick={copyCurrentVideoTime}
                      title="現在秒数をコピー"
                      type="button"
                    >
                      {formatSeconds(currentVideoTime)}
                    </button>
                  </div>
                </div>
                {speakerOverlaps.length > 0 && (
                  <section className="overlap-warning" aria-label="同じ話者の字幕の重なり">
                    <strong>同じ話者の字幕が重なっています（{speakerOverlaps.length}組）</strong>
                    <ul>
                      {speakerOverlaps.map((overlap) => (
                        <li key={`${overlap.firstIndex}-${overlap.secondIndex}`}>
                          <span>{overlap.speaker === "trainer" ? "歩行訓練士" : "視覚障害者"}</span>
                          <button type="button" onClick={() => showOverlappingSubtitle(overlap.firstIndex)}>No. {overlap.firstIndex + 1}</button>
                          <span>と</span>
                          <button type="button" onClick={() => showOverlappingSubtitle(overlap.secondIndex)}>No. {overlap.secondIndex + 1}</button>
                          <span>{formatSeconds(overlap.startTime)} - {formatSeconds(overlap.endTime)} 秒</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </>
          ) : (
            <div className="empty-state">動画ファイルを選択してください。</div>
          )}
        </div>

        <div className="subtitle-pane">
          {workspaceMode === "review" ? (
            <>
              <div className="pane-header review-header">
                <div><h2>字幕確認</h2><span>{srt ? `${srt.subtitles.length} 件` : "未選択"}</span></div>
                <label><input type="checkbox" checked={reviewFollow} onChange={(event) => setReviewFollow(event.target.checked)} /> 自動追従</label>
              </div>
              {srt ? <SubtitleReview key={srt.stored_path} subtitles={srt.subtitles} currentTime={currentVideoTime} follow={reviewFollow} onSeek={seekReviewSubtitle} onEdit={editReviewSubtitle} savedScroll={reviewScrollRef} initialIndex={activeSubtitleIndex} /> : <div className="empty-state">SRTファイルを選択してください。</div>}
            </>
          ) : (
            <>
          <div className="pane-header subtitle-pane-header">
            <div>
              <div className="subtitle-title-line">
                <h2>字幕一覧</h2>
                <select
                  aria-label="話者で字幕を絞り込む"
                  className="speaker-filter"
                  value={speakerFilter}
                  onChange={(event) => {
                    setSpeakerFilter(event.target.value);
                    setSelectedSubtitleIndices([]);
                  }}
                >
                  <option value="all">全て</option>
                  <option value="trainer">歩行訓練士</option>
                  <option value="visually_impaired">視覚障害者</option>
                </select>
              </div>
            </div>
            <div className="pane-actions">
              <button
                className="pane-action-button merge-subtitles-button"
                disabled={selectedSubtitleIndices.length < 2 || isTranscribing || isSavingSrt || isExportingMaster || isExportingClips}
                onClick={mergeSelectedSubtitles}
                title="選択した同じ話者の字幕を結合 (Command + Shift + M)"
                type="button"
              >
                選択を結合{selectedSubtitleIndices.length ? ` (${selectedSubtitleIndices.length})` : ""}
              </button>
              <button
                className="pane-action-button"
                disabled={!srt?.subtitles?.length || isTranscribing || isSavingSrt || isExportingMaster || isExportingClips}
                onClick={autoSetMissingRepresentativeFrames}
                type="button"
              >
                代表フレーム自動設定
              </button>
            </div>
            <span className="subtitle-count">
              {srt
                ? `${speakerFilter === "all" ? srt.subtitles.length : srt.subtitles.filter((subtitle) => subtitle.speaker === speakerFilter).length} 件（全 ${srt.subtitles.length} 件・学習除外 ${srt.subtitles.filter((subtitle) => subtitle.exclude_from_training).length} 件）`
                : "未選択"}
            </span>
          </div>
          {transcriptionCandidates && (
            <section className="candidate-review" aria-label="文字起こし候補">
              <div className="candidate-heading">
                <strong>新しい文字起こし候補</strong>
                <span>{selectedCandidates.length} 件選択</span>
              </div>
              <div className="candidate-list">
                {transcriptionCandidates.subtitles.map((candidate, idx) => {
                  const overlaps = srt.subtitles.filter((subtitle) => candidate.start_time < subtitle.end_time && subtitle.start_time < candidate.end_time);
                  return (
                    <div className="candidate-row" key={idx}>
                      <label>
                        <input type="checkbox" checked={selectedCandidates.includes(idx)} onChange={(event) => setSelectedCandidates((current) => event.target.checked ? [...current, idx] : current.filter((item) => item !== idx))} />
                        <span>{candidate.text}</span>
                      </label>
                      <button type="button" className="candidate-time" onClick={() => {
                        if (!videoRef.current) return;
                        videoRef.current.currentTime = candidate.start_time;
                        stopAtTimeRef.current = candidate.end_time;
                        videoRef.current.play().catch(() => {});
                      }}>{formatTime(candidate.start_time)} - {formatTime(candidate.end_time)}</button>
                      {overlaps.length > 0 && <span className="candidate-overlap">重なる既存字幕: {overlaps.map((item) => item.text).join(" / ")}</span>}
                    </div>
                  );
                })}
              </div>
              <div className="candidate-actions">
                <button className="pane-action-button" type="button" disabled={isSavingSrt || selectedCandidates.length === transcriptionCandidates.subtitles.length} onClick={() => setSelectedCandidates(transcriptionCandidates.subtitles.map((_, idx) => idx))}>全選択</button>
                <button className="pane-action-button" type="button" disabled={isSavingSrt || !selectedCandidates.length} onClick={() => setSelectedCandidates([])}>選択を解除</button>
                <button className="pane-action-button" type="button" disabled={!selectedCandidates.length || isSavingSrt} onClick={integrateCandidates}>選択を追加して別保存</button>
                <button className="pane-action-button" type="button" disabled={isSavingSrt} onClick={() => { setTranscriptionCandidates(null); setSelectedCandidates([]); }}>候補を閉じる</button>
              </div>
            </section>
          )}
          {srt?.subtitles?.length ? (
            <div className="subtitle-list">
              {speakerFilter !== "all" && !srt.subtitles.some((subtitle) => subtitle.speaker === speakerFilter) && (
                <div className="empty-state">
                  <span>該当する字幕はありません。</span>
                  <SubtitleInsertButtons
                    disabled={isTranscribing || isSavingSrt || isExportingMaster || isExportingClips}
                    onInsert={(speaker) => addSubtitleAtPosition(srt.subtitles.length, speaker)}
                  />
                </div>
              )}
              {(speakerFilter === "all" || srt.subtitles.some((subtitle) => subtitle.speaker === speakerFilter)) && <SubtitleInsertButtons
                disabled={isTranscribing || isSavingSrt || isExportingMaster || isExportingClips}
                onInsert={(speaker) => addSubtitleAtPosition(speakerFilter === "all" ? 0 : srt.subtitles.findIndex((subtitle) => subtitle.speaker === speakerFilter), speaker)}
              />}
              {srt.subtitles.map((subtitle, idx) => speakerFilter !== "all" && subtitle.speaker !== speakerFilter ? null : (
                <SubtitleRow
                  key={idx}
                  subtitle={subtitle}
                  idx={idx}
                  active={activeSubtitleIndex === idx}
                  selected={selectedSubtitleIndices.includes(idx)}
                  busy={isTranscribing || isSavingSrt || isExportingMaster || isExportingClips}
                  showDivider={speakerFilter !== "all" || idx < srt.subtitles.length - 1}
                  video={video}
                  actions={subtitleActionsRef}
                />
              ))}
              {speakerFilter === "all" && <SubtitleInsertButtons
                disabled={isTranscribing || isSavingSrt || isExportingMaster || isExportingClips}
                onInsert={(speaker) => addSubtitleAtPosition(srt.subtitles.length, speaker)}
              />}
            </div>
          ) : srt ? (
            <div className="empty-state">
              <SubtitleInsertButtons
                disabled={isTranscribing || isSavingSrt || isExportingMaster || isExportingClips}
                onInsert={(speaker) => addSubtitleAtPosition(0, speaker)}
              />
            </div>
          ) : (
            <div className="empty-state">SRTファイルを選択してください。</div>
          )}
            </>
          )}
        </div>
      </section>
      {copyMessage && <div className="copy-toast">{copyMessage}</div>}
    </main>
  );
}
