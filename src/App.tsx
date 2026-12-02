// Voix live application
import { useCallback, useEffect, useRef, useState } from 'react';
import { PanelRightOpen } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Header, type RecentProjectEntry } from './components/Header';
import { VideoPreview } from './components/VideoPreview';
import { ScriptEditor } from './components/ScriptEditor';
import { Timeline } from './components/Timeline';
import { CharacterModal } from './components/CharacterModal';
import { TtsModal } from './components/TtsModal';
import { ExportModal } from './components/ExportModal';
import { AiVideoGeneratorModal } from './components/AiVideoGeneratorModal';
import { TachieImportModal } from './components/TachieImportModal';
import { SettingsModal } from './components/SettingsModal';
import { ProjectSettingsModal } from './components/ProjectSettingsModal';
import { AssetAuditModal } from './components/AssetAuditModal';
import { ItemInspector } from './components/ItemInspector';
import { QuickDialogueBar } from './components/QuickDialogueBar';
import { SoundEffectPaletteModal } from './components/SoundEffectPaletteModal';
import { JumpCutModal } from './components/JumpCutModal';
import { GitHistoryModal } from './components/GitHistoryModal';
import { CodeGeneratorModal } from './components/CodeGeneratorModal';
import {
  VideoChangeModal,
  VideoChangeAction,
  CompanionSrtInfo,
} from './components/VideoChangeModal';
import {
  startWatchingFile,
  stopWatchingFile,
  evaluateJavaScriptScript,
} from './services/codeGenService';
import { parseScriptWithConfig } from './utils/scriptParser';
import { addSnapshotKeyframe } from './render/keyframes';
import { parseSrt, SrtCue } from './utils/srt';
import {
  nudgeTimelineItems,
  rippleDeleteTimelineItems,
  respaceVoiceItems,
  filterSubtitlesAndDialogue,
  countSubtitlesAndDialogue,
  companionSrtPathForVideo,
} from './utils/timelineEdit';
import {
  AudioItem,
  Character,
  ImageItem,
  Marker,
  ShapeItem,
  TextItem,
  TimelineItem,
  TrackKind,
  TrackState,
  VoiceItem,
  VoixProject,
} from './types';
import { defaultCharacters } from './utils/defaultCharacters';
import { ttsManager } from './services/tts/TTSManager';
import { aquestalkSpeakerIdForCharacter } from './services/tts/AquestalkProvider';
import { VoicevoxProvider } from './services/tts/VoicevoxProvider';
import {
  autosaveProject,
  autosaveProjectOnUnload,
  exportProjectSrt,
  loadAutosaveProject,
  openProjectFile,
  projectWithDuration,
  readProjectPath,
  saveProjectFile,
} from './services/projectService';
import {
  DEFAULT_SUBTITLE_STYLE,
  computeProjectDuration,
  createEmptyProject,
  itemsFromYamlText,
  itemsToYamlSnippet,
  projectFromYaml,
} from './utils/projectYaml';
import { loadCharactersFromConfig, loadSettingsFromConfig, saveCharactersToConfig } from './services/configService';
import { setProjectBaseDir, clearResolvedImageCache } from './utils/imageUtils';
import { describeYmmpImport, openYmmpProject, readYmmpPath } from './services/ymmpImport';
import { auditProjectAssets, describeMissingAssets } from './services/assetAudit';
import { replaceProjectAssetPath } from './utils/projectAssets';
import type { YmmpImportStats } from './utils/ymmp';
import { loadCachedAudio, isTauriRuntime } from './services/audioCache';
import { mediaUrlFor, forgetMediaUrl } from './utils/mediaUrl';
import { probeMedia, forgetMediaProbe, MediaInfo } from './services/mediaProbe';
import { appLog } from './utils/appLog';
import { loadImage, clearImageCache } from './render/imageCache';
import { detectSpeechFromVideo, measureImportedAudio } from './services/exportService';
import { TachieImportResult } from './services/tachieService';
import { ScriptLinePrompt, formatSpeechWithPersona } from './services/aiService';
import { matchCharacter, ParsedScriptLine, ParsedYamlConfig, DEFAULT_LINE_GAP } from './utils/scriptParser';
import { soundEffectManager } from './utils/soundEffects';
import { voiceAudioPlayer } from './services/voicePlayer';
import type { VoicePlaybackOptions } from './services/voicePlayer';
import { buildVoiceTtsOptions } from './services/tts/voiceParams';

const AUTOSAVE_LOCAL_KEY = 'voix_project_autosave_v2';
const RECENT_PROJECTS_KEY = 'voix_recent_projects_v1';
const VIDEO_EXTENSIONS = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v'];
const AUDIO_EXTENSIONS = ['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac', 'opus'];
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
const PROJECT_EXTENSIONS = ['yaml', 'yml', 'voix', 'json'];

function loadRecentProjects(): RecentProjectEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is RecentProjectEntry =>
          Boolean(entry) &&
          typeof entry.path === 'string' &&
          typeof entry.name === 'string' &&
          typeof entry.savedAt === 'number'
      )
      .slice(0, 8);
  } catch {
    return [];
  }
}

function fileExtension(path: string): string {
  return path.split('.').pop()?.toLowerCase() || '';
}

function mergeCharacter(c: Character): Character {
  const isZunda = c.id === 'zundamon';
  const isMetan = c.id === 'metan';
  const isReimu = c.id === 'reimu';
  const isMarisa = c.id === 'marisa';
  const id = isZunda ? 'zundamon' : isMetan ? 'metan' : isReimu ? 'reimu' : isMarisa ? 'marisa' : c.id;
  const def = defaultCharacters.find((d) => d.id === id);
  if (!def) return { ...c };
  const idleIsLargeBase64 = c.avatar?.idle?.startsWith('data:') && c.avatar.idle.length > 500;
  const isDefaultAsset = (p?: string) => !p || p.startsWith('/characters/');
  const idle = isDefaultAsset(c.avatar?.idle) ? def.avatar.idle : (idleIsLargeBase64 ? def.avatar.idle : c.avatar?.idle || def.avatar.idle);
  const speaking = isDefaultAsset(c.avatar?.speaking) ? def.avatar.speaking : (c.avatar?.speaking || def.avatar.speaking);
  const blinking = isDefaultAsset(c.avatar?.blinking) ? def.avatar.blinking : (c.avatar?.blinking || def.avatar.blinking);
  const expressions = {
    ...def.avatar.expressions,
    ...(c.avatar?.expressions || {}),
  };
  if (def.avatar.expressions) {
    Object.keys(def.avatar.expressions).forEach((k) => {
      if (isDefaultAsset(expressions[k])) {
        expressions[k] = def.avatar.expressions![k];
      }
    });
  }

  // customX/customY are pixel coordinates in the project frame. Keep saved
  // placements as-is (resized characters can sit anywhere vertically); only
  // drop values that are not finite numbers.
  const validCoord = (value: number | undefined) =>
    value === undefined || (Number.isFinite(value) && Math.abs(value) < 100000);
  const hasInvalidCoords = !validCoord(c.customX) || !validCoord(c.customY);

  return {
    ...def,
    ...c,
    id: def.id,
    name: def.name,
    customX: hasInvalidCoords ? undefined : c.customX,
    customY: hasInvalidCoords ? undefined : c.customY,
    avatar: {
      ...def.avatar,
      idle,
      speaking,
      blinking,
      expressions,
    },
    subtitleStyle: {
      ...def.subtitleStyle,
      ...c.subtitleStyle,
      fontSize: Math.max(c.subtitleStyle?.fontSize ?? 0, def.subtitleStyle?.fontSize ?? 60),
      strokeWidth: Math.max(c.subtitleStyle?.strokeWidth ?? 0, def.subtitleStyle?.strokeWidth ?? 10),
      outerStrokeWidth: Math.max(c.subtitleStyle?.outerStrokeWidth ?? 0, def.subtitleStyle?.outerStrokeWidth ?? 18),
      shadowBlur: Math.max(c.subtitleStyle?.shadowBlur ?? 0, def.subtitleStyle?.shadowBlur ?? 14),
      shadowOffsetY: Math.max(c.subtitleStyle?.shadowOffsetY ?? 0, def.subtitleStyle?.shadowOffsetY ?? 6),
      letterSpacing: Math.max(c.subtitleStyle?.letterSpacing ?? 0, def.subtitleStyle?.letterSpacing ?? 2),
      fontFamily: c.subtitleStyle?.fontFamily || def.subtitleStyle.fontFamily,
    },
  };
}

function sanitizeCharacterList(list: Character[], appendDefaults = true): Character[] {
  const seen = new Set<string>();
  const result: Character[] = [];
  list.forEach((character) => {
    const merged = mergeCharacter(character);
    if (seen.has(merged.id)) return;
    seen.add(merged.id);
    result.push(merged);
  });
  // Ensure default characters (Maker Girl, Tech Girl, etc.) are present.
  // Skipped for imported projects: their script defines exactly which
  // characters exist, and injecting defaults would add "mystery" cast members.
  if (!appendDefaults) return result;
  defaultCharacters.forEach((def) => {
    if (!seen.has(def.id)) {
      seen.add(def.id);
      result.push(def);
    }
  });
  return result;
}

/** True when any requested item or its track is locked. */
function selectionHasLockedItems(project: VoixProject, ids: string[]): boolean {
  const idSet = new Set(ids);
  return project.items.some((item) => {
    if (!idSet.has(item.id)) return false;
    const trackKind: TrackKind = item.type === 'voice' ? 'voice' : item.type;
    return Boolean(
      item.locked ||
        project.tracks?.find((track) => track.id === trackKind)?.locked
    );
  });
}

function loadInitialProject(): VoixProject {
  clearImageCache();
  try {
    const saved = localStorage.getItem(AUTOSAVE_LOCAL_KEY);
    if (saved) {
      const project = projectFromYaml(saved);
      project.characters =
        project.characters.length > 0
          ? sanitizeCharacterList(project.characters)
          : defaultCharacters;
      return project;
    }
  } catch (err) {
    console.warn('[App] Could not restore autosave:', err);
  }
  const project = createEmptyProject();
  project.characters = defaultCharacters;
  return project;
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function App() {
  const [project, setProject] = useState<VoixProject>(loadInitialProject);
  const projectRef = useRef<VoixProject>(project);

  // Ensure all default characters (Maker Girl, Tech Girl) are available and updated to high-res assets
  useEffect(() => {
    setProject((prev) => {
      const existingIds = new Set(prev.characters.map((c) => c.id));
      const missing = defaultCharacters.filter((d) => !existingIds.has(d.id));
      const updatedExisting = prev.characters.map(mergeCharacter);
      return {
        ...prev,
        characters: [...missing, ...updatedExisting],
      };
    });
  }, []);

  const [projectPath, setProjectPath] = useState<string | null>(null);
  const projectPathRef = useRef<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProjectEntry[]>(loadRecentProjects);
  const [isDirty, setIsDirty] = useState(false);

  const undoRef = useRef<VoixProject[]>([]);
  const redoRef = useRef<VoixProject[]>([]);
  const lastItemHistoryRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });

  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const videoSrcRef = useRef<string | null>(null);
  const [rawVideoPath, setRawVideoPath] = useState<string | null>(null);
  const rawVideoPathRef = useRef<string | null>(null);
  const [videoDuration, setVideoDuration] = useState<number>(15);
  const videoDurationRef = useRef<number>(15);
  const [videoLoading, setVideoLoading] = useState(false);
  const videoLoadingRef = useRef<boolean>(false);
  const [videoInfo, setVideoInfo] = useState<MediaInfo | null>(null);
  const videoInfoRef = useRef<MediaInfo | null>(null);
  const [videoLoadError, setVideoLoadError] = useState<string | null>(null);

  const [currentTime, setCurrentTime] = useState<number>(0);
  const currentTimeRef = useRef<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const isPlayingRef = useRef<boolean>(false);

  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const selectedItemIdRef = useRef<string | null>(null);
  const selectedItemIdsRef = useRef<string[]>([]);
  const clipboardRef = useRef<TimelineItem[]>([]);
  /** Last "Copy as YAML" snippet. System clipboard is a fallback for paste. */
  const yamlClipboardRef = useRef<string>('');
  const [inspectedItemId, setInspectedItemId] = useState<string | null>(null);

  // Modals
  const [isCharModalOpen, setIsCharModalOpen] = useState(false);
  const [isTtsModalOpen, setIsTtsModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isAiVideoModalOpen, setIsAiVideoModalOpen] = useState(false);
  const [isTachieModalOpen, setIsTachieModalOpen] = useState(false);
  const [tachieTargetCharId, setTachieTargetCharId] = useState<string | null>(null);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [isProjectSettingsOpen, setIsProjectSettingsOpen] = useState(false);
  const [isAssetAuditOpen, setIsAssetAuditOpen] = useState(false);
  const [isSePaletteOpen, setIsSePaletteOpen] = useState(false);
  const [isJumpCutOpen, setIsJumpCutOpen] = useState(false);
  const [isGitModalOpen, setIsGitModalOpen] = useState(false);
  const [isCodeGenOpen, setIsCodeGenOpen] = useState(false);
  const [isVideoChangeModalOpen, setIsVideoChangeModalOpen] = useState(false);
  const [pendingVideoChange, setPendingVideoChange] = useState<{
    path: string;
    companionSrt: CompanionSrtInfo | null;
    voiceCount: number;
    textCount: number;
    totalItemsCount: number;
  } | null>(null);
  const [isWatchingCode, setIsWatchingCode] = useState(false);
  const [activeWatchPath, setActiveWatchPath] = useState<string | null>(null);
  const unlistenWatcherRef = useRef<(() => void) | null>(null);
  const [isTranscribing, setIsTranscribing] = useState(false);
  /** Preview master volume (0-3). Voices use a WebAudio gain (can exceed 1);
   * BGM/SE <audio> elements are capped at 1 by the browser. */
  const [masterVolume, setMasterVolume] = useState(() => {
    const v = Number(localStorage.getItem('masterVolume'));
    return Number.isFinite(v) && v > 0 ? v : 1;
  });

  useEffect(() => {
    localStorage.setItem('masterVolume', String(masterVolume));
    voiceAudioPlayer.setMasterVolume(masterVolume);
  }, [masterVolume]);
  const [isGeneratingAiVideo, setIsGeneratingAiVideo] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [terminalOverlayEnabled, setTerminalOverlayEnabled] = useState(true);
  const autosaveEnabledRef = useRef(true);
  const closingRef = useRef(false);

  // Panel layout (persisted)
  const [isScriptCollapsed, setIsScriptCollapsed] = useState(() => {
    return localStorage.getItem('voix_script_collapsed') === 'true';
  });
  const [scriptWidth, setScriptWidth] = useState(() => {
    const saved = localStorage.getItem('voix_script_width');
    return saved ? Math.max(280, Math.min(800, parseInt(saved))) : 460;
  });
  const [isTimelineCollapsed, setIsTimelineCollapsed] = useState(() => {
    return localStorage.getItem('voix_timeline_collapsed') === 'true';
  });
  const [timelineHeight, setTimelineHeight] = useState(() => {
    const saved = localStorage.getItem('voix_timeline_height');
    return saved ? Math.max(160, Math.min(520, parseInt(saved))) : 250;
  });

  const totalDuration = Math.max(
    computeProjectDuration(project.items, videoDuration),
    project.timeline.duration || 0
  );
  const totalDurationRef = useRef(totalDuration);
  totalDurationRef.current = totalDuration;
  rawVideoPathRef.current = rawVideoPath;
  videoDurationRef.current = videoDuration;
  selectedItemIdRef.current = selectedItemId;
  selectedItemIdsRef.current = selectedItemIds;

  const characters = project.characters;
  const tracks = project.tracks || [];

  const undoRefState = {
    canUndo: undoRef.current.length > 0,
    canRedo: redoRef.current.length > 0,
  };

  /* ------------------------------------------------------------------ */
  /* Project mutation & history                                          */
  /* ------------------------------------------------------------------ */

  const commitProject = useCallback(
    (updater: (previous: VoixProject) => VoixProject, record = true) => {
      const previous = projectRef.current;
      const next = updater(previous);
      if (!next || next === previous) return;
      if (record) {
        undoRef.current.push(previous);
        if (undoRef.current.length > 100) undoRef.current.shift();
        redoRef.current = [];
      }
      projectRef.current = next;
      setProject(next);
      setIsDirty(true);
    },
    []
  );

  const updateItem = useCallback(
    (id: string, updates: Partial<TimelineItem>, record = true) => {
      let shouldRecord = record;
      if (record) {
        const now = performance.now();
        const last = lastItemHistoryRef.current;
        shouldRecord = !(last.id === id && now - last.time < 700);
        lastItemHistoryRef.current = { id, time: now };
      }
      commitProject(
        (previous) => ({
          ...previous,
          items: previous.items.map((item) =>
            item.id === id ? ({ ...item, ...updates } as TimelineItem) : item
          ),
        }),
        shouldRecord
      );
    },
    [commitProject]
  );

  const updateTrack = useCallback(
    (id: TrackKind, updates: Partial<TrackState>) => {
      commitProject((previous) => ({
        ...previous,
        tracks: (previous.tracks || []).map((track) =>
          track.id === id ? { ...track, ...updates } : track
        ),
      }));
    },
    [commitProject]
  );

  const beginTransform = useCallback(() => {
    undoRef.current.push(projectRef.current);
    if (undoRef.current.length > 100) undoRef.current.shift();
    redoRef.current = [];
  }, []);

  const handleSelectItem = useCallback((id: string | null, additive = false) => {
    if (!id) {
      selectedItemIdsRef.current = [];
      setSelectedItemIds([]);
      setSelectedItemId(null);
      return;
    }
    const previous = selectedItemIdsRef.current;
    const next = additive
      ? previous.includes(id)
        ? previous.filter((entry) => entry !== id)
        : [...previous, id]
      : [id];
    const primary = next.includes(id) ? id : next[next.length - 1] ?? null;
    selectedItemIdsRef.current = next;
    setSelectedItemIds(next);
    setSelectedItemId(primary);
  }, []);

  const videoLoadTokenRef = useRef(0);

  const syncVideoSource = useCallback(
    (path: string | null, force = false) => {
      // Skip redundant reload if the exact same video is already loaded or in-flight
      if (
        !force &&
        path &&
        path === rawVideoPathRef.current &&
        (videoSrcRef.current || videoLoadingRef.current)
      ) {
        appLog('App', `syncVideoSource: skipped redundant reload for path=${path}`);
        return;
      }
      appLog('App', `syncVideoSource: path=${path} force=${force}`);
      rawVideoPathRef.current = path;
      setRawVideoPath(path);
      const token = ++videoLoadTokenRef.current;
      setVideoSrc(null);
      videoSrcRef.current = null;
      setVideoLoadError(null);
      setVideoInfo(null);
      videoInfoRef.current = null;
      if (!path) {
        setVideoLoading(false);
        videoLoadingRef.current = false;
        return;
      }
      if (force) {
        forgetMediaUrl(path);
        forgetMediaProbe(path);
      }
      setVideoLoading(true);
      videoLoadingRef.current = true;

      // Resolve the streaming URL and probe metadata in parallel. The probe
      // gives the real duration for long/fragmented files where WebKitGTK
      // reports Infinity, while the URL lets playback start immediately.
      void mediaUrlFor(path)
        .then((url) => {
          appLog(
            'App',
            `syncVideoSource resolved: ${url} (token=${token}, current=${videoLoadTokenRef.current})`
          );
          if (videoLoadTokenRef.current === token) {
            setVideoSrc(url);
            videoSrcRef.current = url;
          }
        })
        .catch((err) => {
          appLog('App', `syncVideoSource failed: ${err}`);
          console.warn('[App] video load failed:', err);
          if (videoLoadTokenRef.current === token) {
            setVideoSrc(null);
            videoSrcRef.current = null;
            setVideoLoadError(String(err));
          }
        })
        .finally(() => {
          if (videoLoadTokenRef.current === token) {
            setVideoLoading(false);
            videoLoadingRef.current = false;
          }
        });

      void probeMedia(path).then((info) => {
        if (!info || videoLoadTokenRef.current !== token) return;
        appLog(
          'App',
          `probe_media: duration=${info.duration} size=${info.width}x${info.height} fps=${info.fps} codecs=${info.videoCodec}/${info.audioCodec}`
        );
        videoInfoRef.current = info;
        setVideoInfo(info);
        if (info.duration > 0.01 && Number.isFinite(info.duration)) {
          setVideoDuration(info.duration);
          videoDurationRef.current = info.duration;
        }
        commitProject((previous) => {
          if (rawVideoPathRef.current !== path) return previous;
          const nextTimeline = { ...previous.timeline };
          let changed = false;
          // Never shrink a hand-edited timeline; only extend it so the video
          // is reachable end-to-end.
          if (
            info.duration > 0.01 &&
            (nextTimeline.duration || 0) < info.duration - 0.05
          ) {
            nextTimeline.duration = Number(
              Math.max(nextTimeline.duration || 0, info.duration).toFixed(2)
            );
            changed = true;
          }
          // Adopt the source resolution only for a pristine 16:9 project.
          const pristine =
            previous.items.length === 0 &&
            nextTimeline.width === 1920 &&
            nextTimeline.height === 1080;
          if (pristine && info.width >= 320 && info.height >= 200) {
            nextTimeline.width = info.width;
            nextTimeline.height = info.height;
            changed = true;
          }
          return changed ? { ...previous, timeline: nextTimeline } : previous;
        }, false);
      });
    },
    [commitProject]
  );

  const handleReloadVideo = useCallback(() => {
    const path = rawVideoPathRef.current;
    if (path) syncVideoSource(path, true);
  }, [syncVideoSource]);

  const recordRecentProject = useCallback((name: string, path: string | null) => {
    if (!path) return;
    setRecentProjects((previous) => {
      const next = [
        { path, name: name || path.split('/').pop() || path, savedAt: Date.now() },
        ...previous.filter((entry) => entry.path !== path),
      ].slice(0, 8);
      try {
        localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const clearRecentProjects = useCallback(() => {
    setRecentProjects([]);
    try {
      localStorage.removeItem(RECENT_PROJECTS_KEY);
    } catch {}
  }, []);

  const applyProject = useCallback(
    (loaded: VoixProject, path: string | null) => {
      // Bundles store assets relative to the project file — resolve them there.
      setProjectBaseDir(path ? path.slice(0, Math.max(0, path.lastIndexOf('/'))) || null : null);
      // Switching projects must not serve stale image Data URLs / sprites from the previous project.
      clearResolvedImageCache();
      clearImageCache();
      const next: VoixProject = {
        ...loaded,
        characters:
          loaded.characters.length > 0
            ? sanitizeCharacterList(loaded.characters, false)
            : defaultCharacters,
      };
      projectRef.current = next;
      setProject(next);
      setProjectPath(path);
      projectPathRef.current = path;
      if (path) recordRecentProject(next.name, path);
      setIsDirty(false);
      undoRef.current = [];
      redoRef.current = [];
      lastItemHistoryRef.current = { id: '', time: 0 };
      setSelectedItemId(null);
      setSelectedItemIds([]);
      selectedItemIdsRef.current = [];
      setInspectedItemId(null);
      setIsPlaying(false);
      isPlayingRef.current = false;
      setCurrentTime(0);
      currentTimeRef.current = 0;
      setVideoDuration(next.timeline.duration || 15);
      videoDurationRef.current = next.timeline.duration || 15;
      syncVideoSource(next.timeline.videoPath || null);
    },
    [syncVideoSource, recordRecentProject]
  );

  // Restore the native autosave from ~/.config/voix/autosave.voix.yaml
  useEffect(() => {
    let cancelled = false;
    void loadAutosaveProject().then((restored) => {
      if (cancelled || !restored) return;
      applyProject(restored, null);
    });
    return () => {
      cancelled = true;
    };
  }, [applyProject]);

  const handleUndo = useCallback(() => {
    const previous = undoRef.current.pop();
    if (!previous) return;
    redoRef.current.push(projectRef.current);
    projectRef.current = previous;
    setProject(previous);
    setIsDirty(true);
  }, []);

  const handleRedo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(projectRef.current);
    projectRef.current = next;
    setProject(next);
    setIsDirty(true);
  }, []);

  /* ------------------------------------------------------------------ */
  /* Audio helpers                                                       */
  /* ------------------------------------------------------------------ */

  const stopAllAudio = useCallback(() => {
    voiceAudioPlayer.stopAll();
  }, []);

  const playVoiceAudio = useCallback(
    (
      id: string,
      source: Blob | string,
      volume = 1,
      offset = 0,
      audioKey?: string,
      options?: VoicePlaybackOptions
    ) => {
      void voiceAudioPlayer.playVoice(id, source, volume, offset, audioKey, options);
    },
    []
  );

  const hydrationAttemptsRef = useRef<Map<string, string>>(new Map());
  const hydrationInFlightRef = useRef<Set<string>>(new Set());

  const ensureVoiceAudio = useCallback(
    async (id: string, force = false, allowSynthesize = true): Promise<string | null> => {
      const item = projectRef.current.items.find((it) => it.id === id);
      if (!item || item.type !== 'voice') return null;
      if (!force && item.audioBlobUrl) return item.audioBlobUrl;
      if (!item.text.trim()) return null;

      const character =
        projectRef.current.characters.find((c) => c.id === item.characterId) ||
        projectRef.current.characters[0];
      if (!character) return null;

      hydrationAttemptsRef.current.set(id, item.text);
      updateItem(id, { isSynthesizing: true }, false);
      try {
        let blob: Blob | undefined;
        let duration = item.duration;
        let phonemes = item.phonemes;
        let audioKey = item.audioKey;

        // A saved key describes the exact synthesis parameters. If the item
        // was tuned after saving (or an older cache baked in the volume), the
        // key no longer matches and the clip must be synthesized again.
        const expectedKey = ttsManager.getCacheKey(
          character.ttsProviderId,
          aquestalkSpeakerIdForCharacter(character) ?? character.speakerId,
          item.text,
          buildVoiceTtsOptions(item)
        );
        if (audioKey && audioKey !== expectedKey) {
          audioKey = undefined;
        }

        if (!force && audioKey) {
          const cached = await loadCachedAudio(audioKey);
          if (cached && cached.blob.size > 0) {
            blob = cached.blob;
            duration = cached.duration || duration;
          }
        }

        if (!blob) {
          if (!allowSynthesize) {
            // During background hydration, don't trigger online TTS synthesis for missing audio
            updateItem(id, { isSynthesizing: false }, false);
            return null;
          }
          const result = await ttsManager.synthesize(
            character.ttsProviderId,
            aquestalkSpeakerIdForCharacter(character) ?? character.speakerId,
            item.text,
            buildVoiceTtsOptions(item),
            !force
          );
          blob = result.audioBlob;
          duration = result.duration;
          phonemes = result.phonemes;
          audioKey = result.audioKey;
        }

        if (!blob) throw new Error('No audio data returned');
        const audioBlobUrl = URL.createObjectURL(blob);
        hydrationAttemptsRef.current.delete(id);
        updateItem(
          id,
          {
            audioBlob: blob,
            audioBlobUrl,
            phonemes,
            duration: Math.max(0.2, duration),
            audioKey,
            isSynthesizing: false,
          },
          false
        );
        return audioBlobUrl;
      } catch (err) {
        console.warn('[App] TTS synthesis failed:', err);
        updateItem(id, { isSynthesizing: false }, false);
        return null;
      }
    },
    [updateItem]
  );

  const autoSynthTimersRef = useRef<Map<string, number>>(new Map());

  const scheduleVoiceResynthesis = useCallback(
    (id: string) => {
      const previous = autoSynthTimersRef.current.get(id);
      if (previous) window.clearTimeout(previous);
      const timer = window.setTimeout(() => {
        autoSynthTimersRef.current.delete(id);
        void ensureVoiceAudio(id);
      }, 650);
      autoSynthTimersRef.current.set(id, timer);
    },
    [ensureVoiceAudio]
  );

  /**
   * Inspector edits that change the spoken audio invalidate the cached WAV
   * immediately and re-synthesize after typing/sliding settles. Other fields
   * (expression, position, volume) stay instant and don't call the engine.
   */
  const handleInspectorUpdate = useCallback(
    (id: string, updates: Partial<TimelineItem>) => {
      const item = projectRef.current.items.find((entry) => entry.id === id);
      const affectsAudio =
        item?.type === 'voice' &&
        ['text', 'characterId', 'speedScale', 'pitchScale', 'intonationScale', 'prePhonemeLength', 'postPhonemeLength', 'pauseLengthScale'].some((key) =>
          Object.prototype.hasOwnProperty.call(updates, key)
        );

      if (!affectsAudio) {
        updateItem(id, updates);
        return;
      }

      const nextText =
        typeof (updates as Partial<VoiceItem>).text === 'string'
          ? (updates as Partial<VoiceItem>).text || ''
          : (item as VoiceItem).text;
      const timer = autoSynthTimersRef.current.get(id);
      if (timer) {
        window.clearTimeout(timer);
        autoSynthTimersRef.current.delete(id);
      }

      updateItem(id, {
        ...updates,
        audioBlob: undefined,
        audioBlobUrl: undefined,
        audioKey: undefined,
        phonemes: undefined,
        isSynthesizing: nextText.trim().length > 0,
      } as Partial<TimelineItem>);

      if (nextText.trim().length > 0) {
        scheduleVoiceResynthesis(id);
      }
    },
    [scheduleVoiceResynthesis, updateItem]
  );

  useEffect(() => {
    return () => {
      autoSynthTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      autoSynthTimersRef.current.clear();
    };
  }, []);

  // Hydrate audio from disk cache for projects loaded from YAML without re-synthesizing.
  useEffect(() => {
    let cancelled = false;
    const pending = project.items.filter((item) => {
      if (item.type !== 'voice') return false;
      if (!item.text.trim() || item.audioBlobUrl || item.isSynthesizing) return false;
      if (hydrationInFlightRef.current.has(item.id)) return false;
      return hydrationAttemptsRef.current.get(item.id) !== item.text;
    });
    if (pending.length === 0) return;

    // Process with a controlled pool (max 6 in flight) to prevent thread/socket exhaustion
    const queue = [...pending];
    const CONCURRENCY = 6;
    let active = 0;

    const pump = () => {
      if (cancelled) return;
      while (active < CONCURRENCY && queue.length > 0) {
        const item = queue.shift()!;
        active++;
        hydrationInFlightRef.current.add(item.id);
        void ensureVoiceAudio(item.id, false, false).finally(() => {
          hydrationInFlightRef.current.delete(item.id);
          active--;
          pump();
        });
      }
    };
    pump();

    return () => {
      cancelled = true;
    };
  }, [project.items, ensureVoiceAudio]);

  /* ------------------------------------------------------------------ */
  /* Playback                                                            */
  /* ------------------------------------------------------------------ */

  const playedItemIdsRef = useRef<Set<string>>(new Set());
  const playedSeIdsRef = useRef<Set<string>>(new Set());
  const playTimerRef = useRef<number | null>(null);
  const lastPlayTimestampRef = useRef<number>(0);

  const handleSeek = useCallback(
    (time: number) => {
      const clamped = Math.max(0, Math.min(totalDurationRef.current, time));
      currentTimeRef.current = clamped;
      setCurrentTime(clamped);
      playedItemIdsRef.current.clear();
      playedSeIdsRef.current.clear();
      stopAllAudio();
    },
    [stopAllAudio]
  );

  const handleTogglePlay = useCallback(() => {
    if (!isPlayingRef.current) {
      if (currentTimeRef.current >= totalDurationRef.current - 0.02) {
        handleSeek(0);
      }
      playedItemIdsRef.current.clear();
      playedSeIdsRef.current.clear();
      stopAllAudio();
    }
    const next = !isPlayingRef.current;
    isPlayingRef.current = next;
    setIsPlaying(next);
  }, [handleSeek, stopAllAudio]);

  useEffect(() => {
    if (!isPlaying) {
      if (playTimerRef.current) {
        cancelAnimationFrame(playTimerRef.current);
        playTimerRef.current = null;
      }
      stopAllAudio();
      return;
    }

    lastPlayTimestampRef.current = performance.now();

    const tick = (now: number) => {
      const delta = Math.min((now - lastPlayTimestampRef.current) / 1000, 1.0);
      lastPlayTimestampRef.current = now;
      const nextTime = currentTimeRef.current + delta;

      if (nextTime >= totalDurationRef.current) {
        currentTimeRef.current = totalDurationRef.current;
        setCurrentTime(totalDurationRef.current);
        isPlayingRef.current = false;
        setIsPlaying(false);
        stopAllAudio();
        return;
      }

      currentTimeRef.current = nextTime;
      setCurrentTime(nextTime);

      const currentProject = projectRef.current;
      const voiceMuted = currentProject.tracks?.find((t) => t.id === 'voice')?.muted === true;
      voiceAudioPlayer.setMuted(voiceMuted);

      for (const item of currentProject.items) {
        if (item.type !== 'voice') continue;

        // 1. SE trigger decoupled from voice speech start (respects item.seOffset)
        if (item.se && !voiceMuted && !playedSeIdsRef.current.has(item.id)) {
          const seTriggerTime = item.startTime + (item.seOffset ?? 0);
          if (nextTime >= seTriggerTime && nextTime < item.startTime + item.duration + 2.0) {
            playedSeIdsRef.current.add(item.id);
            soundEffectManager.play(item.se);
          }
        }

        // 2. Voice speech trigger
        const end = item.startTime + item.duration;
        if (nextTime < item.startTime || nextTime >= end) continue;
        if (playedItemIdsRef.current.has(item.id)) continue;
        playedItemIdsRef.current.add(item.id);

        if (voiceMuted) continue;

        const offset = Math.max(0, currentTimeRef.current - item.startTime);
        const source = item.audioBlob || item.audioBlobUrl;
        if (source) {
          playVoiceAudio(item.id, source, item.volumeScale ?? 1, offset, item.audioKey, {
            duration: Math.max(0, item.duration - offset),
            fadeIn: item.fadeIn ?? 0,
            fadeOut: item.fadeOut ?? 0,
          });
        } else {
          void ensureVoiceAudio(item.id).then((url) => {
            if (!url) return;
            if (!isPlayingRef.current) return;
            if (
              currentTimeRef.current >= item.startTime &&
              currentTimeRef.current < item.startTime + item.duration
            ) {
              const currentOffset = Math.max(0, currentTimeRef.current - item.startTime);
              playVoiceAudio(item.id, url, item.volumeScale ?? 1, currentOffset, item.audioKey, {
                duration: Math.max(0, item.duration - currentOffset),
                fadeIn: item.fadeIn ?? 0,
                fadeOut: item.fadeOut ?? 0,
              });
            }
          });
        }
      }

      playTimerRef.current = requestAnimationFrame(tick);
    };

    playTimerRef.current = requestAnimationFrame(tick);

    return () => {
      if (playTimerRef.current) {
        cancelAnimationFrame(playTimerRef.current);
        playTimerRef.current = null;
      }
    };
  }, [isPlaying, ensureVoiceAudio, playVoiceAudio, stopAllAudio]);

  /* ------------------------------------------------------------------ */
  /* Persistence                                                         */
  /* ------------------------------------------------------------------ */

  const handleSaveProject = useCallback(
    async (saveAs = false) => {
      const current = projectRef.current;
      const toSave: VoixProject = {
        ...current,
        timeline: {
          ...current.timeline,
          videoPath: rawVideoPathRef.current || undefined,
          duration: totalDurationRef.current,
        },
      };
      try {
        const result = await saveProjectFile(
          toSave,
          saveAs ? null : projectPathRef.current
        );
        if (!result) return;
        projectRef.current = result.project;
        setProject(result.project);
        setProjectPath(result.path);
        projectPathRef.current = result.path;
        setIsDirty(false);
        recordRecentProject(result.project.name, result.path);
        setToast(`Saved ${result.path.split('/').pop()}`);
      } catch (err) {
        console.error('[App] save failed:', err);
        setToast(`Save failed: ${String(err)}`);
      }
    },
    [recordRecentProject]
  );

  const handleOpenProject = useCallback(async () => {
    try {
      const result = await openProjectFile();
      if (!result) return;
      applyProject(result.project, result.path);
      setToast(`Opened ${result.path.split('/').pop()}`);
    } catch (err) {
      console.error('[App] open failed:', err);
      setToast(`Open failed: ${String(err)}`);
    }
  }, [applyProject]);

  const handleOpenRecentProject = useCallback(
    async (path: string) => {
      try {
        const loaded = await readProjectPath(path);
        applyProject(loaded, path);
        setToast(`Opened ${path.split('/').pop()}`);
      } catch (err) {
        console.error('[App] open recent failed:', err);
        setToast(`Open failed: ${String(err)}`);
        setRecentProjects((previous) => {
          const next = previous.filter((entry) => entry.path !== path);
          try {
            localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(next));
          } catch {}
          return next;
        });
      }
    },
    [applyProject]
  );

  const handleNewProject = useCallback(() => {
    const fresh = createEmptyProject('Untitled Project');
    fresh.characters = defaultCharacters;
    applyProject(fresh, null);
    setToast('New project');
  }, [applyProject]);

  const handleApplyProjectSettings = useCallback(
    (next: {
      name: string;
      timeline: VoixProject['timeline'];
      tracks: TrackState[];
      items: TimelineItem[];
      notes?: string;
    }) => {
      if ((next.timeline.videoPath || null) !== (rawVideoPathRef.current || null)) {
        syncVideoSource(next.timeline.videoPath || null);
      }
      commitProject((previous) => ({
        ...previous,
        name: next.name,
        timeline: {
          ...next.timeline,
          duration: Math.max(
            next.timeline.duration || 0,
            computeProjectDuration(next.items, videoDurationRef.current)
          ),
        },
        tracks: next.tracks,
        items: next.items,
        notes: next.notes,
      }));
      setToast('Project settings applied');
    },
    [commitProject, syncVideoSource]
  );

  useEffect(() => {
    if (!autosaveEnabledRef.current) return;
    const timer = window.setTimeout(() => {
      void autosaveProject(projectWithDuration(projectRef.current, videoDurationRef.current));
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [project, videoDuration]);

  // Make the final edit durable even if the app is closed before the debounce.
  useEffect(() => {
    const flush = () => {
      if (!autosaveEnabledRef.current) return;
      autosaveProjectOnUnload(projectWithDuration(projectRef.current, videoDurationRef.current));
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // Tauri close requests can be paused until the native autosave is written.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (closingRef.current) return;
        if (!autosaveEnabledRef.current) return;
        event.preventDefault();
        try {
          await autosaveProject(projectWithDuration(projectRef.current, videoDurationRef.current));
        } finally {
          closingRef.current = true;
          await getCurrentWindow().close();
        }
      })
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      })
      .catch((err) => console.warn('[App] close handler failed:', err));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    void saveCharactersToConfig(characters);
  }, [characters]);

  // Apply configured TTS engines (custom VOICEVOX-compatible endpoints).
  useEffect(() => {
    let cancelled = false;
    void loadSettingsFromConfig().then((settings) => {
      if (cancelled) return;
      autosaveEnabledRef.current = settings.autosave !== false;
      setTerminalOverlayEnabled(settings.enableTerminalOverlay !== false);
      if (settings.voicevoxEndpoint) {
        ttsManager.registerProvider(
          new VoicevoxProvider('voicevox', 'VOICEVOX', settings.voicevoxEndpoint)
        );
      }
      ttsManager.configureAquestalk(
        settings.aquestalkDir,
        settings.aquestalkDefaultVoice,
        settings.aquestalkSpeed
      );
      (settings.ttsProviders || []).forEach((provider) => {
        if (!provider.id || !provider.endpoint) return;
        ttsManager.registerProvider(
          new VoicevoxProvider(provider.id, provider.name || provider.id, provider.endpoint)
        );
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Pull shared characters.json once, but only to seed a brand-new (empty)
  // project. It must never inject characters into an open/imported project:
  // stale entries from previous projects appeared as "mystery" cast members.
  useEffect(() => {
    let cancelled = false;
    loadCharactersFromConfig()
      .then((configCharacters) => {
        if (cancelled || !configCharacters || configCharacters.length === 0) return;
        const current = projectRef.current;
        if (current.items.length === 0) {
          const sanitized = sanitizeCharacterList(configCharacters);
          commitProject((previous) => ({ ...previous, characters: sanitized }), false);
        }
      })
      .catch((err) => console.warn('[App] character config load failed:', err));
    return () => {
      cancelled = true;
    };
  }, [commitProject]);

  /* ------------------------------------------------------------------ */
  /* Video                                                               */
  /* ------------------------------------------------------------------ */

  const applyVideoPathWithAction = useCallback(
    (path: string, action: VideoChangeAction, cues?: SrtCue[]) => {
      syncVideoSource(path, true);
      commitProject((previousProject) => {
        let nextItems = previousProject.items;
        if (action === 'clear_subtitles') {
          nextItems = filterSubtitlesAndDialogue(previousProject.items);
        } else if (action === 'clear_all') {
          nextItems = [];
        } else if (action === 'import_srt' && cues && cues.length > 0) {
          const withoutSubtitles = filterSubtitlesAndDialogue(previousProject.items);
          const importedItems: TextItem[] = cues.map((cue) => ({
            id: newId('text'),
            type: 'text',
            layer: 5,
            startTime: Number(cue.start.toFixed(2)),
            duration: Math.max(0.1, Number((cue.end - cue.start).toFixed(2))),
            name: `Subtitle: ${cue.text.split('\n')[0].slice(0, 28)}`,
            text: cue.text,
            style: { ...DEFAULT_SUBTITLE_STYLE },
            xPercent: 50,
            yPercent: 88,
            widthPercent: 90,
            align: 'center',
            rotation: 0,
            opacity: 1,
          }));
          nextItems = [...withoutSubtitles, ...importedItems];
        }

        const nextTimeline = {
          ...previousProject.timeline,
          videoPath: path,
        };

        return {
          ...previousProject,
          timeline: nextTimeline,
          items: nextItems,
        };
      });

      if (action !== 'keep') {
        setSelectedItemId(null);
        setSelectedItemIds([]);
        setInspectedItemId(null);
        setCurrentTime(0);
        currentTimeRef.current = 0;
      }

      const name = path.split(/[\\/]/).pop() || path;
      if (action === 'clear_subtitles') {
        setToast(`Video loaded: ${name} (cleared previous subtitles & dialogue)`);
      } else if (action === 'import_srt') {
        setToast(`Video loaded: ${name} (imported ${cues?.length || 0} subtitles)`);
      } else if (action === 'clear_all') {
        setToast(`Video loaded: ${name} (cleared timeline)`);
      } else {
        setToast(`Video loaded: ${name}`);
      }
    },
    [commitProject, syncVideoSource]
  );

  const requestVideoPathChange = useCallback(
    async (fileOrPath: File | string) => {
      let path: string | null = null;
      if (typeof fileOrPath === 'string') {
        path = fileOrPath;
      } else {
        const p = (fileOrPath as unknown as { path?: string }).path;
        if (p && typeof p === 'string') {
          path = p;
        }
      }

      if (!path) {
        if (isTauriRuntime()) {
          try {
            const picked = await openDialog({
              title: 'Select background video',
              multiple: false,
              filters: [{ name: 'Video Files', extensions: VIDEO_EXTENSIONS }],
            });
            if (picked && typeof picked === 'string') {
              path = picked;
            } else {
              return;
            }
          } catch (err) {
            console.warn('[App] native video pick failed:', err);
            return;
          }
        } else {
          // Browser fallback (only works for small clips in pure browser mode)
          const url = URL.createObjectURL(fileOrPath as File);
          setRawVideoPath(null);
          rawVideoPathRef.current = null;
          setVideoSrc((previous) => {
            if (previous?.startsWith('blob:')) {
              try {
                URL.revokeObjectURL(previous);
              } catch {}
            }
            return url;
          });
          return;
        }
      }

      if (!path) return;

      const current = projectRef.current;
      const isSameVideo = (current.timeline.videoPath || '') === path;
      if (isSameVideo) {
        syncVideoSource(path, true);
        return;
      }

      const { voiceCount, textCount, totalCount } = countSubtitlesAndDialogue(current.items);
      if (totalCount === 0) {
        // No dialogue or subtitles exist, apply directly
        applyVideoPathWithAction(path, 'keep');
        return;
      }

      // Check stored preference
      const behavior = (localStorage.getItem('voix_video_change_behavior') as VideoChangeAction) || 'ask';
      if (behavior === 'clear_subtitles' || behavior === 'keep' || behavior === 'clear_all') {
        applyVideoPathWithAction(path, behavior);
        return;
      }

      // 'ask' behavior: probe for companion .srt
      let companionSrt: CompanionSrtInfo | null = null;
      if (isTauriRuntime() && path) {
        try {
          const srtPath = companionSrtPathForVideo(path);
          if (srtPath) {
            const content = await invoke<string>('read_text_file', { path: srtPath });
            if (content && content.trim().length > 0) {
              const cues = parseSrt(content);
              if (cues.length > 0) {
                companionSrt = {
                  path: srtPath,
                  fileName: srtPath.split(/[\\/]/).pop() || 'subtitles.srt',
                  cues,
                };
              }
            }
          }
        } catch {
          // companion srt not found or unreadable, ignore
        }
      }

      setPendingVideoChange({
        path,
        companionSrt,
        voiceCount,
        textCount,
        totalItemsCount: current.items.length,
      });
      setIsVideoChangeModalOpen(true);
    },
    [applyVideoPathWithAction, syncVideoSource]
  );

  const applyVideoPath = useCallback(
    (path: string | null) => {
      if (path) {
        void requestVideoPathChange(path);
      } else {
        syncVideoSource(null);
        commitProject(
          (previousProject) => ({
            ...previousProject,
            timeline: { ...previousProject.timeline, videoPath: undefined },
          }),
          false
        );
      }
    },
    [commitProject, requestVideoPathChange, syncVideoSource]
  );

  const handleVideoSelect = useCallback(
    async (fileOrPath: File | string) => {
      await requestVideoPathChange(fileOrPath);
    },
    [requestVideoPathChange]
  );

  const handlePickVideoNative = useCallback(async () => {
    try {
      const picked = await openDialog({
        title: 'Select background video',
        multiple: false,
        filters: [{ name: 'Video Files', extensions: VIDEO_EXTENSIONS }],
      });
      if (picked && typeof picked === 'string') {
        await requestVideoPathChange(picked);
      }
    } catch (err) {
      console.warn('[App] native video pick failed:', err);
    }
  }, [requestVideoPathChange]);

  const handleVideoMetadataLoaded = useCallback(
    (loadedDuration: number, width?: number, height?: number) => {
      const probed = videoInfoRef.current;
      const usableDuration =
        Number.isFinite(loadedDuration) && loadedDuration > 0
          ? loadedDuration
          : probed?.duration ?? 0;
      if (usableDuration > 0.01) {
        setVideoDuration(usableDuration);
        videoDurationRef.current = usableDuration;
      }

      commitProject((prev) => {
        let changed = false;
        const nextTimeline = { ...prev.timeline };
        if (usableDuration > 0.01) {
          const maxEnd = prev.items.reduce(
            (m, it) => Math.max(m, it.startTime + (it.duration || 0)),
            0
          );
          const targetDuration = Number(Math.max(usableDuration, maxEnd, 5).toFixed(2));
          if (Math.abs(nextTimeline.duration - targetDuration) > 0.05) {
            nextTimeline.duration = targetDuration;
            changed = true;
          }
        }
        const usableWidth = width && width >= 320 ? width : probed?.width;
        const usableHeight = height && height >= 200 ? height : probed?.height;
        const pristine =
          prev.items.length === 0 &&
          nextTimeline.width === 1920 &&
          nextTimeline.height === 1080;
        if (pristine && usableWidth && usableHeight) {
          if (nextTimeline.width !== usableWidth || nextTimeline.height !== usableHeight) {
            nextTimeline.width = usableWidth;
            nextTimeline.height = usableHeight;
            changed = true;
          }
        }
        return changed ? { ...prev, timeline: nextTimeline } : prev;
      }, false);
    },
    [commitProject]
  );

  // Restore the background video referenced by the autosaved project.
  useEffect(() => {
    const initialPath = projectRef.current.timeline.videoPath;
    if (initialPath) {
      syncVideoSource(initialPath);
    }
    setVideoDuration(projectRef.current.timeline.duration || 15);
    videoDurationRef.current = projectRef.current.timeline.duration || 15;
  }, [syncVideoSource]);

  /* ------------------------------------------------------------------ */
  /* Item creation                                                       */
  /* ------------------------------------------------------------------ */

  const pickMediaPath = async (kind: 'image' | 'audio'): Promise<string | null> => {
    try {
      const picked = await openDialog({
        title: kind === 'image' ? 'Add image' : 'Add audio',
        multiple: false,
        filters:
          kind === 'image'
            ? [{ name: 'Images', extensions: IMAGE_EXTENSIONS }]
            : [{ name: 'Audio', extensions: AUDIO_EXTENSIONS }],
      });
      return typeof picked === 'string' ? picked : null;
    } catch (err) {
      console.warn('[App] media picker failed:', err);
      return null;
    }
  };

  const addImageFromPath = useCallback(
    async (path: string) => {
      const current = projectRef.current;
      const image = await loadImage(path);
      const naturalWidth = image?.naturalWidth || 640;
      const naturalHeight = image?.naturalHeight || 640;
      const maxWidth = current.timeline.width * 0.55;
      const scale = Math.min(1, maxWidth / naturalWidth);
      const width = Math.max(32, Math.round(naturalWidth * scale));
      const height = Math.max(32, Math.round(naturalHeight * scale));
      const item: ImageItem = {
        id: newId('image'),
        type: 'image',
        layer: 3,
        startTime: currentTimeRef.current,
        duration: 4,
        name: path.split('/').pop() || 'Image',
        src: path,
        x: Math.round((current.timeline.width - width) / 2),
        y: Math.round((current.timeline.height - height) / 2),
        width,
        height,
        opacity: 1,
        rotation: 0,
        flipH: false,
      };
      commitProject((previous) => ({ ...previous, items: [...previous.items, item] }));
      handleSelectItem(item.id);
      setInspectedItemId(item.id);
      setToast(`Added image: ${item.name}`);
    },
    [commitProject]
  );

  const addAudioFromPath = useCallback(
    async (path: string) => {
      const duration = Math.max(0.5, await measureImportedAudio(path));
      const item: AudioItem = {
        id: newId('audio'),
        type: 'audio',
        layer: 1,
        startTime: currentTimeRef.current,
        duration,
        name: path.split('/').pop() || 'Audio',
        src: path,
        volume: 0.8,
        isBgm: false,
        loop: false,
        fadeIn: 0,
        fadeOut: 0,
      };
      commitProject((previous) => ({ ...previous, items: [...previous.items, item] }));
      handleSelectItem(item.id);
      setInspectedItemId(item.id);
      setToast(`Added audio: ${item.name}`);
    },
    [commitProject]
  );

  const handleAddItem = useCallback(
    (type: TimelineItem['type']) => {
      const current = projectRef.current;
      if (type === 'voice') {
        const character =
          current.characters.find((c) => c.id === characters[0]?.id) || current.characters[0];
        const item: VoiceItem = {
          id: newId('voice'),
          type: 'voice',
          layer: 2,
          startTime: currentTimeRef.current,
          duration: 1.5,
          name: character ? `${character.name}: New line` : 'New line',
          characterId: character?.id || '',
          text: '',
          expression: 'default',
          speedScale: 1,
          pitchScale: 0,
          volumeScale: 1,
          isSynthesizing: false,
        };
        commitProject((previous) => ({ ...previous, items: [...previous.items, item] }));
        handleSelectItem(item.id);
        setInspectedItemId(item.id);
        return;
      }

      if (type === 'text') {
        const item: TextItem = {
          id: newId('text'),
          type: 'text',
          layer: 4,
          startTime: currentTimeRef.current,
          duration: 3,
          name: 'Text',
          text: 'Text',
          style: {
            ...DEFAULT_SUBTITLE_STYLE,
            fontSize: 72,
            strokeWidth: 6,
            outerStrokeWidth: 0,
            bgStyle: 'pill',
          },
          xPercent: 50,
          yPercent: 28,
          widthPercent: 80,
          align: 'center',
          rotation: 0,
          opacity: 1,
        };
        commitProject((previous) => ({ ...previous, items: [...previous.items, item] }));
        handleSelectItem(item.id);
        setInspectedItemId(item.id);
        return;
      }

      if (type === 'image') {
        void pickMediaPath('image').then((path) => {
          if (path) void addImageFromPath(path);
        });
        return;
      }

      if (type === 'shape') {
        const width = current.timeline.width;
        const height = current.timeline.height;
        const item: ShapeItem = {
          id: newId('shape'),
          type: 'shape',
          layer: 3,
          startTime: currentTimeRef.current,
          duration: 3,
          name: 'Shape',
          shape: 'rectangle',
          x: Math.round(width / 2 - 200),
          y: Math.round(height / 2 - 120),
          width: 400,
          height: 240,
          fillColor: '#3b82f6',
          strokeColor: '#ffffff',
          strokeWidth: 0,
          cornerRadius: 16,
          opacity: 1,
          rotation: 0,
        };
        commitProject((previous) => ({ ...previous, items: [...previous.items, item] }));
        handleSelectItem(item.id);
        setInspectedItemId(item.id);
        return;
      }

      if (type === 'audio') {
        void pickMediaPath('audio').then((path) => {
          if (path) void addAudioFromPath(path);
        });
      }
    },
    [addAudioFromPath, addImageFromPath, characters, commitProject]
  );

  /* ------------------------------------------------------------------ */
  /* Script / TTS actions                                                */
  /* ------------------------------------------------------------------ */

  const handleAddVoiceItem = async (
    characterId: string,
    text: string,
    startTime: number,
    expression = 'default'
  ) => {
    const current = projectRef.current;
    const character = current.characters.find((c) => c.id === characterId) || current.characters[0];
    if (!character) return;

    const existingVoices = current.items.filter(
      (item): item is VoiceItem => item.type === 'voice'
    );
    let scheduledStart = Math.max(0, startTime);
    existingVoices.forEach((item) => {
      const end = item.startTime + item.duration;
      if (scheduledStart >= item.startTime - 0.05 && scheduledStart < end + DEFAULT_LINE_GAP) {
        scheduledStart = Math.max(scheduledStart, end + DEFAULT_LINE_GAP);
      }
    });

    const item: VoiceItem = {
      id: newId('voice'),
      type: 'voice',
      layer: 2,
      name: `${character.name}: ${text.slice(0, 12)}`,
      characterId: character.id,
      text,
      expression,
      startTime: Number(scheduledStart.toFixed(2)),
      duration: 1.5,
      speedScale: 1,
      pitchScale: 0,
      volumeScale: 1,
      isSynthesizing: true,
    };

    commitProject((previous) => ({ ...previous, items: [...previous.items, item] }));
    handleSelectItem(item.id);
    await ensureVoiceAudio(item.id);
  };

  const handleQuickAddVoiceLine = useCallback(
    async (
      characterId: string,
      text: string,
      options?: { expression?: string; se?: string; anim?: string }
    ): Promise<number> => {
      const current = projectRef.current;
      const character = current.characters.find((c) => c.id === characterId) || current.characters[0];
      if (!character) return 1.5;

      const item: VoiceItem = {
        id: newId('voice'),
        type: 'voice',
        layer: 2,
        name: `${character.name}: ${text.slice(0, 14)}`,
        characterId: character.id,
        text,
        expression: options?.expression || 'default',
        se: options?.se,
        anim: options?.anim || 'none',
        startTime: Number(currentTimeRef.current.toFixed(2)),
        duration: 1.5,
        speedScale: 1,
        pitchScale: 0,
        volumeScale: 1,
        isSynthesizing: true,
      };

      commitProject((previous) => ({ ...previous, items: [...previous.items, item] }));
      handleSelectItem(item.id);
      await ensureVoiceAudio(item.id);

      const updated = projectRef.current.items.find((it) => it.id === item.id) as VoiceItem | undefined;
      return updated?.duration ?? 1.5;
    },
    [commitProject, ensureVoiceAudio, handleSelectItem]
  );

  const handleInsertSeItem = useCallback(
    (presetId: string, name: string, duration: number) => {
      const item: AudioItem = {
        id: newId('audio'),
        type: 'audio',
        layer: 1,
        startTime: Number(currentTimeRef.current.toFixed(2)),
        duration: Math.max(0.3, duration),
        name: `SE: ${name}`,
        src: `se:${presetId}`,
        volume: 0.8,
        isBgm: false,
        loop: false,
        fadeIn: 0,
        fadeOut: 0,
      };
      commitProject((previous) => ({ ...previous, items: [...previous.items, item] }));
      handleSelectItem(item.id);
      setToast(`Added sound effect: ${name}`);
    },
    [commitProject, handleSelectItem]
  );

  const handleApplySeToSelectedVoice = useCallback(
    (presetId: string) => {
      const selectedId = selectedItemIdRef.current;
      if (!selectedId) return;
      updateItem(selectedId, { se: presetId });
      setToast(`Applied sound effect: ${presetId}`);
    },
    [updateItem]
  );

  const handleApplySpeechMarkers = useCallback(
    (segments: { start: number; end: number }[]) => {
      const newMarkers: Marker[] = segments.map((seg, i) => ({
        id: newId('marker'),
        time: seg.start,
        label: `Talk ${i + 1}`,
        color: '#34d399',
      }));
      commitProject((previous) => ({
        ...previous,
        markers: [...(previous.markers || []), ...newMarkers].sort((a, b) => a.time - b.time),
      }));
      setToast(`Added ${newMarkers.length} speech markers`);
      setIsJumpCutOpen(false);
    },
    [commitProject]
  );

  const handleApplyVoicePlaceholders = useCallback(
    (segments: { start: number; end: number }[]) => {
      const current = projectRef.current;
      const char1 = current.characters[0] || defaultCharacters[0];
      const char2 = current.characters[1] || defaultCharacters[1] || char1;
      const newItems: VoiceItem[] = segments.map((seg, i) => {
        const char = i % 2 === 0 ? char1 : char2;
        return {
          id: newId('voice'),
          type: 'voice',
          layer: 2,
          startTime: seg.start,
          duration: Math.max(0.8, Number((seg.end - seg.start).toFixed(2))),
          name: `${char.name}: [Talk ${i + 1}]`,
          characterId: char.id,
          text: `Line ${i + 1}`,
          expression: 'default',
          speedScale: 1,
          pitchScale: 0,
          volumeScale: 1,
          anim: 'none',
        };
      });
      commitProject((previous) => ({
        ...previous,
        items: [...previous.items, ...newItems],
      }));
      setToast(`Generated ${newItems.length} dialogue items`);
      setIsJumpCutOpen(false);
    },
    [commitProject]
  );

  const handleSynthesizeItem = async (id: string) => {
    await ensureVoiceAudio(id, true);
  };

  const handleDeleteItems = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      if (selectionHasLockedItems(projectRef.current, ids)) {
        setToast('Track is locked. Unlock it before deleting items.');
        return;
      }
      commitProject((previous) => ({
        ...previous,
        items: previous.items.filter((item) => !idSet.has(item.id)),
      }));
      setSelectedItemId((current) => (current && idSet.has(current) ? null : current));
      setSelectedItemIds((previous) => previous.filter((id) => !idSet.has(id)));
      setInspectedItemId((current) => (current && idSet.has(current) ? null : current));
      if (ids.length > 1) setToast(`Deleted ${ids.length} items`);
    },
    [commitProject]
  );

  const handleDeleteItem = useCallback(
    (id: string) => handleDeleteItems([id]),
    [handleDeleteItems]
  );

  /** Move selected items by a time delta (one frame by default from the UI). */
  const handleNudgeItems = useCallback(
    (ids: string[], delta: number) => {
      if (ids.length === 0 || delta === 0) return;
      const current = projectRef.current.items;
      if (nudgeTimelineItems(current, ids, delta) === current) return;
      commitProject((previous) => ({
        ...previous,
        items: nudgeTimelineItems(previous.items, ids, delta),
      }));
    },
    [commitProject]
  );

  /** Delete items and close the gaps they leave behind. */
  const handleRippleDeleteItems = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      if (selectionHasLockedItems(projectRef.current, ids)) {
        setToast('Track is locked. Unlock it before deleting items.');
        return;
      }
      const result = rippleDeleteTimelineItems(projectRef.current.items, ids);
      if (result.removed === 0) return;
      const idSet = new Set(ids);
      commitProject((previous) => ({ ...previous, items: result.items }));
      setSelectedItemId((current) => (current && idSet.has(current) ? null : current));
      setSelectedItemIds((previous) => previous.filter((id) => !idSet.has(id)));
      setInspectedItemId((current) => (current && idSet.has(current) ? null : current));
      setToast(
        `Ripple deleted ${result.removed} item${result.removed === 1 ? '' : 's'} · closed ${result.removedDuration.toFixed(2)}s`
      );
    },
    [commitProject]
  );

  const handleRespaceVoices = useCallback(() => {
    const result = respaceVoiceItems(projectRef.current.items, DEFAULT_LINE_GAP);
    if (result.shiftedCount > 0) {
      commitProject((previous) => ({ ...previous, items: result.items }));
      setToast(`Adjusted timing: added ${DEFAULT_LINE_GAP}s breathing room across ${result.shiftedCount} voice lines`);
    } else {
      setToast(`Voice line timings are already well-spaced (≥${DEFAULT_LINE_GAP}s)`);
    }
  }, [commitProject]);

  /** Ripple-shift overlapping voice lines so only one character talks at a
   * time. Durations are preserved; later lines move to right after the
   * previous line ends (+20ms). Other tracks are untouched. */
  const handleResolveVoiceOverlaps = useCallback(() => {
    const current = projectRef.current;
    const voices = current.items
      .filter((item) => item.type === 'voice')
      .sort((a, b) => a.startTime - b.startTime);
    let prevEnd = -Infinity;
    const shifts = new Map<string, number>();
    for (const item of voices) {
      const end = item.startTime + item.duration;
      if (item.startTime < prevEnd - 0.01) {
        const newStart = Math.max(0, prevEnd + 0.02);
        shifts.set(item.id, Number(newStart.toFixed(2)));
        prevEnd = newStart + item.duration;
      } else {
        prevEnd = end;
      }
    }
    if (shifts.size === 0) {
      setToast('No overlapping voice lines — all dialogue is sequential.');
      return;
    }
    commitProject((prev) => ({
      ...prev,
      items: prev.items.map((item) => {
        const start = shifts.get(item.id);
        return start !== undefined && item.type === 'voice'
          ? ({ ...item, startTime: start } as typeof item)
          : item;
      }),
    }));
    setToast(`Resolved overlaps: nudged ${shifts.size} voice line(s) forward (undo: Ctrl+Z)`);
  }, [commitProject]);

  const handleClearSubtitles = useCallback(() => {
    const current = projectRef.current;
    const { totalCount } = countSubtitlesAndDialogue(current.items);
    if (totalCount === 0) {
      setToast('No subtitles or dialogue items to clear.');
      return;
    }
    if (
      !window.confirm(
        `Are you sure you want to clear all ${totalCount} subtitles and dialogue items from the timeline? (Can be undone with Ctrl+Z)`
      )
    ) {
      return;
    }
    commitProject((prev) => {
      const remainingItems = filterSubtitlesAndDialogue(prev.items);
      const nextTimeline = { ...prev.timeline };
      if (videoDurationRef.current > 0.01) {
        const maxEnd = remainingItems.reduce(
          (m, it) => Math.max(m, it.startTime + (it.duration || 0)),
          0
        );
        nextTimeline.duration = Number(Math.max(videoDurationRef.current, maxEnd, 5).toFixed(2));
      }
      return {
        ...prev,
        timeline: nextTimeline,
        items: remainingItems,
      };
    });
    setSelectedItemId(null);
    setSelectedItemIds([]);
    setInspectedItemId(null);
    setToast(`Cleared ${totalCount} subtitle and dialogue items (Ctrl+Z to Undo)`);
  }, [commitProject]);

  const handleDuplicateItems = useCallback(
    (ids: string[]) => {
      const originals = projectRef.current.items.filter((item) => ids.includes(item.id));
      if (originals.length === 0) return;
      const minStart = Math.min(...originals.map((item) => item.startTime));
      const maxEnd = Math.max(...originals.map((item) => item.startTime + item.duration));
      const shift = maxEnd - minStart + DEFAULT_LINE_GAP;
      const clones = originals.map(
        (item) =>
          ({
            ...item,
            id: newId(item.type),
            name: `${item.name} copy`,
            startTime: Number((item.startTime + shift).toFixed(3)),
          }) as TimelineItem
      );
      commitProject((previous) => ({ ...previous, items: [...previous.items, ...clones] }));
      const cloneIds = clones.map((clone) => clone.id);
      selectedItemIdsRef.current = cloneIds;
      setSelectedItemIds(cloneIds);
      setSelectedItemId(cloneIds[0] ?? null);
      if (clones.length > 1) setToast(`Duplicated ${clones.length} items`);
    },
    [commitProject]
  );

  const handleDuplicateItem = useCallback(
    (id: string) => handleDuplicateItems([id]),
    [handleDuplicateItems]
  );

  const handleCopyItems = useCallback((ids: string[]) => {
    const items = projectRef.current.items.filter((entry) => ids.includes(entry.id));
    if (items.length === 0) return;
    clipboardRef.current = items.map((item) => ({ ...item }) as TimelineItem);
    setToast(
      items.length > 1
        ? `Copied ${items.length} items`
        : `Copied ${items[0].name || items[0].type}`
    );
  }, []);

  const handlePasteItems = useCallback(() => {
    const sources = clipboardRef.current;
    if (sources.length === 0) return;
    const baseStart = Math.min(...sources.map((source) => source.startTime));
    const targetStart = currentTimeRef.current;
    const clones = sources.map(
      (source) =>
        ({
          ...source,
          id: newId(source.type),
          name: `${source.name || source.type} copy`,
          startTime: Number((targetStart + (source.startTime - baseStart)).toFixed(3)),
        }) as TimelineItem
    );
    commitProject((previous) => ({ ...previous, items: [...previous.items, ...clones] }));
    const cloneIds = clones.map((clone) => clone.id);
    selectedItemIdsRef.current = cloneIds;
    setSelectedItemIds(cloneIds);
    setSelectedItemId(cloneIds[0] ?? null);
    setInspectedItemId(cloneIds[0] ?? null);
    setToast(
      clones.length > 1 ? `Pasted ${clones.length} items at playhead` : 'Pasted item at playhead'
    );
  }, [commitProject]);

  /** Copy selected items as an editable YAML snippet (system + app clipboard). */
  const handleCopyItemsYaml = useCallback((ids: string[]) => {
    const items = projectRef.current.items.filter((entry) => ids.includes(entry.id));
    if (items.length === 0) return;
    const yaml = itemsToYamlSnippet(items);
    yamlClipboardRef.current = yaml;
    navigator.clipboard?.writeText(yaml).catch(() => {});
    setToast(
      items.length > 1
        ? `Copied ${items.length} items as YAML`
        : `Copied ${items[0].name || items[0].type} as YAML`
    );
  }, []);

  /** Paste a YAML snippet (app clipboard first, system clipboard fallback). */
  const handlePasteYamlItems = useCallback(async () => {
    let text = yamlClipboardRef.current;
    if (!text) {
      try {
        text = await navigator.clipboard.readText();
      } catch {
        text = '';
      }
    }
    const parsed = itemsFromYamlText(text);
    if (parsed.length === 0) {
      setToast('No Voix YAML to paste — copy an item as YAML first (Ctrl+Shift+C)');
      return;
    }
    const baseStart = Math.min(...parsed.map((source) => source.startTime));
    const targetStart = currentTimeRef.current;
    const clones = parsed.map(
      (source) =>
        ({
          ...source,
          id: newId(source.type),
          startTime: Number((targetStart + (source.startTime - baseStart)).toFixed(3)),
        }) as TimelineItem
    );
    commitProject((previous) => ({ ...previous, items: [...previous.items, ...clones] }));
    const cloneIds = clones.map((clone) => clone.id);
    selectedItemIdsRef.current = cloneIds;
    setSelectedItemIds(cloneIds);
    setSelectedItemId(cloneIds[0] ?? null);
    setInspectedItemId(cloneIds[0] ?? null);
    setToast(
      clones.length > 1
        ? `Pasted ${clones.length} items from YAML`
        : 'Pasted item from YAML'
    );
  }, [commitProject]);

  const handleSplitItem = async (id: string, splitTime: number) => {
    const current = projectRef.current;
    const item = current.items.find((it) => it.id === id);
    if (!item || splitTime <= item.startTime || splitTime >= item.startTime + item.duration) return;

    const trackKind: TrackKind = item.type === 'voice' ? 'voice' : item.type;
    if (current.tracks?.find((track) => track.id === trackKind)?.locked) {
      setToast('Track is locked. Unlock it before splitting items.');
      return;
    }

    const endTime = item.startTime + item.duration;

    if (item.type === 'voice') {
      const splitRatio = (splitTime - item.startTime) / item.duration;
      const cutIndex = Math.max(1, Math.floor(item.text.length * splitRatio));
      const firstText = item.text.slice(0, cutIndex).trim();
      const secondText = item.text.slice(cutIndex).trim();
      if (!firstText || !secondText) return;

      updateItem(id, {
        text: firstText,
        subtitleText: undefined,
        duration: splitTime - item.startTime,
        audioBlob: undefined,
        audioBlobUrl: undefined,
        audioKey: undefined,
        isSynthesizing: true,
      } as Partial<TimelineItem>);
      await ensureVoiceAudio(id, true);

      // The first half may resynthesize shorter/longer than the original
      // split point. Start the second half just after it and keep every
      // voice setting (speed, pitch, expression, animation, volume).
      const first = projectRef.current.items.find((entry) => entry.id === id);
      const firstEnd = first ? first.startTime + first.duration : splitTime;
      const secondStart = Number(Math.max(splitTime, firstEnd + DEFAULT_LINE_GAP).toFixed(2));
      const clone: VoiceItem = {
        ...item,
        id: newId('voice'),
        name: `${item.name} (2)`,
        text: secondText,
        subtitleText: undefined,
        startTime: secondStart,
        duration: Math.max(0.2, endTime - splitTime),
        audioBlob: undefined,
        audioBlobUrl: undefined,
        audioKey: undefined,
        phonemes: undefined,
        isSynthesizing: true,
      };
      commitProject((previous) => ({ ...previous, items: [...previous.items, clone] }));
      handleSelectItem(clone.id);
      await ensureVoiceAudio(clone.id);
      setToast('Split voice item');
      return;
    }

    if (item.type === 'text') {
      const splitRatio = (splitTime - item.startTime) / item.duration;
      const cutIndex = Math.max(1, Math.floor(item.text.length * splitRatio));
      const firstText = item.text.slice(0, cutIndex).trim();
      const secondText = item.text.slice(cutIndex).trim();
      if (!firstText || !secondText) return;
      const clone: TextItem = {
        ...item,
        id: newId('text'),
        name: `${item.name} (2)`,
        text: secondText,
        startTime: splitTime,
        duration: endTime - splitTime,
      };
      updateItem(id, { text: firstText, duration: splitTime - item.startTime });
      commitProject((previous) => ({ ...previous, items: [...previous.items, clone] }));
      setToast('Split text item');
      return;
    }

    if (item.type === 'audio') {
      const clone: AudioItem = {
        ...item,
        id: newId('audio'),
        name: `${item.name} (2)`,
        startTime: splitTime,
        duration: endTime - splitTime,
        offset: Math.max(0, item.offset ?? 0) + (splitTime - item.startTime),
      };
      updateItem(id, { duration: splitTime - item.startTime });
      commitProject((previous) => ({ ...previous, items: [...previous.items, clone] }));
      setToast('Split audio item');
      return;
    }

    setToast('Only voice, text, and audio items can be split.');
  };

  const handleSplitSelected = useCallback(() => {
    const id = selectedItemIdRef.current;
    if (!id) return;
    void handleSplitItem(id, currentTimeRef.current);
  }, [handleSplitItem]);

  const handleAddMarker = useCallback(() => {
    const time = Math.max(0, Number(currentTimeRef.current.toFixed(3)));
    const marker: Marker = {
      id: newId('marker'),
      time,
      label: `Marker ${(projectRef.current.markers?.length ?? 0) + 1}`,
      color: '#fbbf24',
    };
    commitProject((previous) => ({
      ...previous,
      markers: [...(previous.markers ?? []), marker].sort((a, b) => a.time - b.time),
    }));
    setToast(`Marker added at ${time.toFixed(2)}s`);
  }, [commitProject]);

  /** Add a transform keyframe at the playhead for the selected visual item. */
  const handleAddKeyframeAtPlayhead = useCallback(() => {
    const selection = selectedItemIdsRef.current;
    const id = selection.length === 1 ? selection[0] : selectedItemIdRef.current;
    if (!id) {
      setToast('Select a text, image or shape item to add a keyframe.');
      return;
    }
    const item = projectRef.current.items.find((entry) => entry.id === id);
    if (
      !item ||
      (item.type !== 'text' && item.type !== 'image' && item.type !== 'shape' && item.type !== 'voice')
    ) {
      setToast('Keyframes are available for text, image, shape and voice items.');
      return;
    }
    const local = currentTimeRef.current - item.startTime;
    if (local < 0 || local > item.duration) {
      setToast('Move the playhead inside the item to add a keyframe.');
      return;
    }
    const result = addSnapshotKeyframe(item, currentTimeRef.current);
    if (result.existed) {
      setToast(`Keyframe already exists at +${result.keyframe.time.toFixed(2)}s`);
      setInspectedItemId(item.id);
      return;
    }
    updateItem(item.id, { keyframes: result.keyframes } as Partial<TimelineItem>);
    setToast(`Keyframe added at +${result.keyframe.time.toFixed(2)}s`);
    setInspectedItemId(item.id);
  }, [updateItem]);

  /** Import SubRip cues as styled text items on the text lane. */
  const handleImportSubtitles = useCallback(async () => {
    try {
      const picked = await openDialog({
        title: 'Import subtitles',
        multiple: false,
        filters: [{ name: 'SubRip subtitles', extensions: ['srt'] }],
      });
      if (!picked || typeof picked !== 'string') return;
      const content = await invoke<string>('read_text_file', { path: picked });
      const cues = parseSrt(content);
      if (cues.length === 0) {
        setToast('No subtitle cues found in that file.');
        return;
      }
      const items: TextItem[] = cues.map((cue) => ({
        id: newId('text'),
        type: 'text',
        layer: 5,
        startTime: Number(cue.start.toFixed(2)),
        duration: Math.max(0.1, Number((cue.end - cue.start).toFixed(2))),
        name: `Subtitle: ${cue.text.split('\n')[0].slice(0, 28)}`,
        text: cue.text,
        style: { ...DEFAULT_SUBTITLE_STYLE },
        xPercent: 50,
        yPercent: 88,
        widthPercent: 90,
        align: 'center',
        rotation: 0,
        opacity: 1,
      }));
      const lastEnd = Math.max(...cues.map((cue) => cue.end));
      commitProject((previous) => {
        const nextTimeline = { ...previous.timeline };
        if (nextTimeline.duration < lastEnd) {
          nextTimeline.duration = Number(lastEnd.toFixed(2));
        }
        return { ...previous, timeline: nextTimeline, items: [...previous.items, ...items] };
      });
      const fileName = picked.split(/[\\/]/).pop() || picked;
      setToast(`Imported ${items.length} subtitle cues from ${fileName}`);
    } catch (err) {
      console.error('[App] subtitle import failed:', err);
      setToast(`Subtitle import failed: ${String(err)}`);
    }
  }, [commitProject]);

  /** Import a Yukkuri Movie Maker 4 project (`.ymmp`) as a Voix project. */
  const finishYmmpImport = useCallback(
    async (imported: VoixProject, stats: YmmpImportStats, fileName: string) => {
      applyProject(imported, null);
      setIsDirty(true);
      let message = `Imported ${fileName}: ${describeYmmpImport(stats)}`;
      try {
        const missing = describeMissingAssets(await auditProjectAssets(imported));
        if (missing) message += ` · ${missing} — open Assets to relink`;
      } catch (err) {
        console.warn('[App] YMM4 asset audit failed:', err);
      }
      setToast(message);
    },
    [applyProject]
  );

  const handleImportYmmp = useCallback(async () => {
    try {
      const result = await openYmmpProject({
        existingCharacters: projectRef.current.characters,
        fallbackCharacters: defaultCharacters,
      });
      if (!result) return;
      const fileName = result.path.split(/[\\/]/).pop() || result.path;
      await finishYmmpImport(result.project, result.stats, fileName);
    } catch (err) {
      console.error('[App] YMM4 import failed:', err);
      setToast(`YMM4 import failed: ${String(err)}`);
    }
  }, [finishYmmpImport]);

  /** Rewrite all references to a moved media file after the asset audit. */
  const handleRelinkAsset = useCallback(
    (oldPath: string, newPath: string) => {
      commitProject((previous) => replaceProjectAssetPath(previous, oldPath, newPath));
      const name = newPath.split(/[\\/]/).pop() || newPath;
      setToast(`Relinked asset: ${name}`);
    },
    [commitProject]
  );

  /** Export the current voice lines as a SubRip file for players / YMM4. */
  const handleExportSubtitles = useCallback(async () => {
    try {
      const path = await exportProjectSrt(projectRef.current);
      if (path) setToast(`Exported subtitles: ${path.split('/').pop()}`);
    } catch (err) {
      console.error('[App] subtitle export failed:', err);
      setToast(`Subtitle export failed: ${String(err)}`);
    }
  }, []);

  const handleDeleteMarker = useCallback(
    (id: string) => {
      const marker = projectRef.current.markers?.find((entry) => entry.id === id);
      commitProject((previous) => ({
        ...previous,
        markers: (previous.markers ?? []).filter((entry) => entry.id !== id),
      }));
      if (marker) setToast(`Marker removed (${marker.time.toFixed(2)}s)`);
    },
    [commitProject]
  );

  const handlePlaySingle = async (item: VoiceItem) => {
    stopAllAudio();
    const url = await ensureVoiceAudio(item.id);
    if (url) playVoiceAudio(item.id, url, item.volumeScale ?? 1);
  };

  const voiceResynthTimersRef = useRef<Map<string, number>>(new Map());

  const handleUpdateCharacter = (id: string, updates: Partial<Character>) => {
    const existing = projectRef.current.characters.find((c) => c.id === id);
    const voiceChanged =
      Boolean(existing) &&
      ((updates.ttsProviderId !== undefined &&
        updates.ttsProviderId !== existing!.ttsProviderId) ||
        (updates.speakerId !== undefined && updates.speakerId !== existing!.speakerId));

    if (!voiceChanged) {
      commitProject((previous) => ({
        ...previous,
        characters: previous.characters.map((c) => (c.id === id ? { ...c, ...updates } : c)),
      }));
      return;
    }

    const nextSpeakerId = updates.speakerId ?? existing!.speakerId;
    const nextProviderId = updates.ttsProviderId ?? existing!.ttsProviderId;
    const affected = projectRef.current.items.filter(
      (item): item is VoiceItem => item.type === 'voice' && item.characterId === id
    );

    // Cached WAVs belong to the previous voice; drop them so the next play or
    // export synthesizes with the newly selected character/style.
    commitProject((previous) => ({
      ...previous,
      characters: previous.characters.map((c) => (c.id === id ? { ...c, ...updates } : c)),
      items: previous.items.map((item) =>
        item.type === 'voice' && item.characterId === id
          ? {
              ...item,
              audioBlob: undefined,
              audioBlobUrl: undefined,
              audioKey: undefined,
              phonemes: undefined,
              isSynthesizing: true,
            }
          : item
      ),
    }));

    // Do not let the previous voice keep playing over the new selection.
    stopAllAudio();

    if (affected.length === 0) return;

    // Debounce while the user auditions styles, then refresh every line that
    // still belongs to this character so durations stay in sync.
    const previousTimer = voiceResynthTimersRef.current.get(id);
    if (previousTimer) window.clearTimeout(previousTimer);
    const timer = window.setTimeout(() => {
      voiceResynthTimersRef.current.delete(id);
      const character = projectRef.current.characters.find((c) => c.id === id);
      if (
        !character ||
        character.speakerId !== nextSpeakerId ||
        character.ttsProviderId !== nextProviderId
      ) {
        return;
      }
      const pending = projectRef.current.items
        .filter(
          (item): item is VoiceItem => item.type === 'voice' && item.characterId === id
        )
        .map((item) => item.id);
      if (pending.length === 0) return;
      setToast(
        `Voice changed — re-synthesizing ${pending.length} line${pending.length === 1 ? '' : 's'}`
      );
      void (async () => {
        for (const itemId of pending) {
          const current = projectRef.current.characters.find((c) => c.id === id);
          // A newer voice selection supersedes this re-synthesis pass.
          if (
            !current ||
            current.speakerId !== nextSpeakerId ||
            current.ttsProviderId !== nextProviderId
          ) {
            break;
          }
          await ensureVoiceAudio(itemId);
        }
      })();
    }, 500);
    voiceResynthTimersRef.current.set(id, timer);
  };

  const handleToggleCharacterFlip = (id: string) => {
    const character = projectRef.current.characters.find((c) => c.id === id);
    if (!character) return;
    handleUpdateCharacter(id, { flipH: !character.flipH });
  };

  /* ------------------------------------------------------------------ */
  /* AI / script YAML                                                    */
  /* ------------------------------------------------------------------ */

  const handleAutoTranscribe = async () => {
    setIsTranscribing(true);
    try {
      const segments = await detectSpeechFromVideo(rawVideoPathRef.current || '');
      if (segments.length === 0) {
        setToast('No speech segments detected');
        return;
      }
      const dialoguePairs = [
        ['ここからスタートなのだ！', '何が起こるか楽しみですわね。'],
        ['画面をしっかり見ててほしいのだ！', '油断せず集中していきましょう。'],
        ['うわっ、すごいことが起きたのだ！', 'これは絶対に見逃せない見どころですわ！'],
        ['危ない！前方に注意なのだ！', '落ち着いて華麗に対処してくださいまし！'],
        ['やったー！大成功なのだ！', '素晴らしい結果を残せましたわね！'],
        ['まだまだ見せ場はこれからなのだ！', '最後まで応援よろしくお願いしますわ！'],
      ];
      const current = projectRef.current;
      const newClips: VoiceItem[] = [];

      for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        const isZunda = i % 2 === 0;
        const character =
          (isZunda ? current.characters[0] : current.characters[1]) || current.characters[0];
        if (!character) continue;
        const pair = dialoguePairs[Math.floor(i / 2) % dialoguePairs.length];
        const lineText = formatSpeechWithPersona(character.name, isZunda ? pair[0] : pair[1]);
        const expression = i % 4 === 2 ? 'shock' : i % 4 === 3 ? 'smile' : 'default';
        try {
          const result = await ttsManager.synthesize(
            character.ttsProviderId,
            aquestalkSpeakerIdForCharacter(character) ?? character.speakerId,
            lineText,
            { speedScale: 1, pitchScale: 0 }
          );
          const audioBlobUrl = URL.createObjectURL(result.audioBlob);
          newClips.push({
            id: newId('voice'),
            type: 'voice',
            layer: 2,
            name: `${character.name}: ${lineText.slice(0, 12)}`,
            characterId: character.id,
            text: lineText,
            expression,
            startTime: segment.start,
            duration: Math.max(result.duration, 0.6),
            speedScale: 1,
            pitchScale: 0,
            audioBlob: result.audioBlob,
            audioBlobUrl,
            audioKey: result.audioKey,
            phonemes: result.phonemes,
            isSynthesizing: false,
          });
        } catch (err) {
          console.warn('[App] auto caption synthesis failed:', lineText, err);
        }
      }

      if (newClips.length > 0) {
        commitProject((previous) => ({ ...previous, items: [...previous.items, ...newClips] }));
        setToast(`Added ${newClips.length} auto caption lines`);
      }
    } catch (err) {
      console.error('[App] auto transcription failed:', err);
      setToast(`Auto captions failed: ${String(err)}`);
    } finally {
      setIsTranscribing(false);
    }
  };

  const handleGenerateFullAiVideo = async (scriptLines: ScriptLinePrompt[]) => {
    setIsGeneratingAiVideo(true);
    try {
      const current = projectRef.current;
      let currentStart = 0.5;
      const newItems: VoiceItem[] = [];

      for (let i = 0; i < scriptLines.length; i++) {
        const line = scriptLines[i];
        const character =
          current.characters.find((c) => c.id === line.characterId) || current.characters[0];
        if (!character) continue;
        try {
          const result = await ttsManager.synthesize(
            character.ttsProviderId,
            aquestalkSpeakerIdForCharacter(character) ?? character.speakerId,
            line.text,
            { speedScale: 1, pitchScale: 0 }
          );
          const audioBlobUrl = URL.createObjectURL(result.audioBlob);
          const duration = Math.max(result.duration, 0.6);
          newItems.push({
            id: newId('voice'),
            type: 'voice',
            layer: 2,
            name: `${character.name}: ${(line.subtitleText || line.text).slice(0, 12)}`,
            characterId: character.id,
            text: line.text,
            subtitleText: line.subtitleText || line.text,
            expression: line.expression || 'default',
            expressionTimeline: line.expressionTimeline,
            startTime: currentStart,
            duration,
            speedScale: 1,
            pitchScale: 0,
            audioBlob: result.audioBlob,
            audioBlobUrl,
            audioKey: result.audioKey,
            phonemes: result.phonemes,
            isSynthesizing: false,
            se: line.se,
            seOffset: typeof line.seOffset === 'number' ? line.seOffset : 0,
            anim: line.anim,
            terminal: line.terminal,
          });
          const pauseGap =
            typeof line.pauseAfter === 'number' && !isNaN(line.pauseAfter)
              ? line.pauseAfter
              : DEFAULT_LINE_GAP;
          currentStart += duration + pauseGap;
        } catch (err) {
          console.warn('[App] AI video synthesis failed:', line.text, err);
        }
      }

      if (newItems.length > 0) {
        commitProject((previous) => ({
          ...previous,
          items: [...previous.items.filter((item) => item.type !== 'voice'), ...newItems],
        }));
        handleSeek(0);
        setIsPlaying(true);
        isPlayingRef.current = true;
        setToast(`Generated ${newItems.length} dialogue lines`);
      }
    } finally {
      setIsGeneratingAiVideo(false);
    }
  };

  const handleSyncFromYaml = async (
    lines: ParsedScriptLine[],
    config?: ParsedYamlConfig
  ): Promise<void> => {
    const current = projectRef.current;
    let updatedCharacters = current.characters;

    if (config?.characters) {
      let hasUpdates = false;
      updatedCharacters = current.characters.map((character) => {
        const entryKey = Object.keys(config.characters!).find((key) => {
          const matched = matchCharacter(key, [character]);
          return matched && matched.id === character.id;
        });
        if (!entryKey) return character;
        const conf = config.characters![entryKey];
        hasUpdates = true;
        const subtitle = (conf.subtitles || conf.subtitle) as
          | Record<string, unknown>
          | undefined;
        return {
          ...character,
          position: conf.position ?? character.position,
          customX: conf.x ?? character.customX,
          customY: conf.y ?? character.customY,
          scale: conf.scale ?? character.scale,
          flipH: conf.flip ?? conf.flipH ?? character.flipH,
          subtitleStyle: subtitle
            ? { ...character.subtitleStyle, ...subtitle }
            : character.subtitleStyle,
        };
      });
      if (!hasUpdates) updatedCharacters = current.characters;
    }

    if (lines.length === 0) {
      commitProject((previous) => ({
        ...previous,
        characters: updatedCharacters,
        items: previous.items.filter((item) => item.type !== 'voice'),
      }));
      return;
    }

    let currentStart = 0;
    const newItems: VoiceItem[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.isPauseOnly && line.pauseBefore) {
        currentStart += line.pauseBefore;
        continue;
      }

      const character = matchCharacter(line.speaker, updatedCharacters);
      const speed = typeof line.speed === 'number' ? line.speed : 1;
      const pitch = typeof line.pitch === 'number' ? line.pitch : 0;
      const expression = line.expression || 'default';
      const startTime =
        line.startTime !== undefined ? Math.max(line.startTime, currentStart) : currentStart;

      const existing = current.items.find(
        (item) =>
          item.type === 'voice' &&
          item.characterId === character.id &&
          item.text === line.text &&
          Math.abs((item.speedScale || 1) - speed) < 0.01 &&
          Math.abs((item.pitchScale || 0) - pitch) < 0.01 &&
          Boolean(item.audioBlob)
      ) as VoiceItem | undefined;

      if (existing) {
        newItems.push({
          ...existing,
          startTime,
          expression,
          expressionTimeline: line.expressionTimeline !== undefined ? line.expressionTimeline : existing.expressionTimeline,
          terminal: line.terminal || existing.terminal,
          se: line.se !== undefined ? line.se : existing.se,
          anim: line.anim !== undefined ? line.anim : existing.anim,
          flipH: line.flipH !== undefined ? line.flipH : existing.flipH,
          scale: line.scale !== undefined ? line.scale : existing.scale,
        });
        currentStart = startTime + existing.duration + DEFAULT_LINE_GAP;
        continue;
      }

      try {
        const result = await ttsManager.synthesize(
          character.ttsProviderId,
          aquestalkSpeakerIdForCharacter(character) ?? character.speakerId,
          line.text,
          { speedScale: speed, pitchScale: pitch }
        );
        const audioBlobUrl = URL.createObjectURL(result.audioBlob);
        const duration = Math.max(result.duration, 0.6);
        newItems.push({
          id: newId('voice'),
          type: 'voice',
          layer: 2,
          name: `${character.name}: ${line.text.slice(0, 12)}`,
          characterId: character.id,
          text: line.text,
          expression,
          expressionTimeline: line.expressionTimeline,
          startTime,
          duration,
          speedScale: speed,
          pitchScale: pitch,
          audioBlob: result.audioBlob,
          audioBlobUrl,
          audioKey: result.audioKey,
          phonemes: result.phonemes,
          isSynthesizing: false,
          terminal: line.terminal,
          se: line.se,
          anim: line.anim,
          flipH: line.flipH,
          scale: line.scale,
        });
        currentStart = startTime + duration + DEFAULT_LINE_GAP;
      } catch (err) {
        console.warn('[App] YAML sync synthesis failed:', line.text, err);
        newItems.push({
          id: newId('voice'),
          type: 'voice',
          layer: 2,
          name: `${character.name}: ${line.text.slice(0, 12)}`,
          characterId: character.id,
          text: line.text,
          expression,
          expressionTimeline: line.expressionTimeline,
          startTime,
          duration: 1.5,
          speedScale: speed,
          pitchScale: pitch,
          isSynthesizing: false,
          terminal: line.terminal,
          se: line.se,
          anim: line.anim,
          flipH: line.flipH,
          scale: line.scale,
        });
        currentStart = startTime + 1.5 + DEFAULT_LINE_GAP;
      }
    }

    commitProject((previous) => ({
      ...previous,
      characters: updatedCharacters,
      items: [...previous.items.filter((item) => item.type !== 'voice'), ...newItems],
    }));
  };

  const handleToggleWatcher = useCallback(
    async (enable: boolean, path: string) => {
      if (unlistenWatcherRef.current) {
        unlistenWatcherRef.current();
        unlistenWatcherRef.current = null;
      }
      if (activeWatchPath) {
        await stopWatchingFile(activeWatchPath);
      }
      if (!enable) {
        setIsWatchingCode(false);
        setActiveWatchPath(null);
        return;
      }
      try {
        const unlisten = await startWatchingFile(path, async (payload) => {
          appLog('App', `File watcher detected change in ${payload.path}`);
          try {
            // First check if it's a JavaScript / TypeScript file
            if (payload.path.endsWith('.js') || payload.path.endsWith('.ts')) {
              const result = evaluateJavaScriptScript(
                payload.content,
                projectRef.current.characters
              );
              if (result.error) {
                setToast(`JS Error: ${result.error}`);
                console.warn('[Watcher] JS error:', result.error);
                return;
              }
              if (result.items.length > 0) {
                commitProject(
                  (prev) => ({
                    ...prev,
                    name: result.title || prev.name,
                    items: result.items,
                    timeline: {
                      ...prev.timeline,
                      ...(result.config || {}),
                      duration: computeProjectDuration(result.items, videoDurationRef.current),
                    },
                  }),
                  true
                );
                setToast(`Hot-reloaded ${result.items.length} items from ${payload.path.split(/[\\/]/).pop()}`);
                return;
              }
            }

            // Fallback: check if it's a full project YAML
            try {
              const restored = projectFromYaml(payload.content);
              if (restored && restored.items && restored.items.length > 0) {
                commitProject(() => restored, true);
                setToast(`Hot-reloaded project from VS Code`);
                return;
              }
            } catch {}

            // Fallback: parse as script lines and sync
            const { lines, config } = parseScriptWithConfig(payload.content);
            if (lines.length > 0) {
              await handleSyncFromYaml(lines, config);
              setToast(`Hot-reloaded script (${lines.length} lines) from VS Code`);
            }
          } catch (e) {
            console.warn('Failed to parse hot-reloaded script:', e);
          }
        });
        unlistenWatcherRef.current = unlisten;
        setIsWatchingCode(true);
        setActiveWatchPath(path);
        setToast(`Live watching ${path.split(/[\\/]/).pop()} for VS Code edits`);
      } catch (err) {
        setToast(`Failed to watch file: ${String(err)}`);
      }
    },
    [activeWatchPath, commitProject, handleSyncFromYaml]
  );

  useEffect(() => {
    return () => {
      if (unlistenWatcherRef.current) {
        unlistenWatcherRef.current();
      }
    };
  }, []);

  /* ------------------------------------------------------------------ */
  /* Tachie import                                                       */
  /* ------------------------------------------------------------------ */

  const handleTachieImportSuccess = (
    result: TachieImportResult,
    mode: 'update' | 'add' = 'add',
    targetCharId?: string
  ) => {
    clearImageCache();
    if (mode === 'update' && targetCharId) {
      commitProject((previous) => ({
        ...previous,
        characters: previous.characters.map((character) =>
          character.id === targetCharId
            ? {
                ...character,
                name: character.name || result.character_name,
                avatar: {
                  idle: result.avatar_data_url,
                  speaking: result.speaking_data_url || result.avatar_data_url,
                  blinking: result.expressions?.blinking || result.avatar_data_url,
                  expressions: result.expressions || character.avatar.expressions,
                },
              }
            : character
        ),
      }));
      setToast(`Updated tachie: ${result.character_name}`);
      return;
    }

    const newCharacter: Character = {
      id: newId('char'),
      name: result.character_name,
      ttsProviderId: 'voicevox',
      speakerId: result.speaker_id,
      styleId: result.speaker_id,
      position: characters.length % 2 === 0 ? 'left' : 'right',
      avatar: {
        idle: result.avatar_data_url,
        speaking: result.speaking_data_url || result.avatar_data_url,
        blinking: result.expressions?.blinking || result.avatar_data_url,
        expressions: result.expressions,
      },
      subtitleStyle: {
        ...DEFAULT_SUBTITLE_STYLE,
        outerStrokeColor: result.theme_color,
        outerStrokeWidth: 14,
      },
    };
    commitProject((previous) => ({
      ...previous,
      characters: [...previous.characters, newCharacter],
    }));
    setToast(`Added character: ${result.character_name}`);
  };

  /* ------------------------------------------------------------------ */
  /* Native drag & drop                                                  */
  /* ------------------------------------------------------------------ */

  const dropHandlerRef = useRef<(paths: string[]) => void>(() => {});

  /** Download a http(s) URL asset (image/audio) and add it to the timeline. */
  const addMediaFromUrl = useCallback(async (url: string) => {
    try {
      const path = await invoke<string>('download_to_cache', { url: url.trim() });
      const ext = fileExtension(path);
      if (AUDIO_EXTENSIONS.includes(ext)) {
        await addAudioFromPath(path);
      } else if (IMAGE_EXTENSIONS.includes(ext)) {
        await addImageFromPath(path);
      } else {
        // Unknown extension: sniff the first bytes via binary read is
        // overkill; assume image (the common case for web grabs).
        await addImageFromPath(path);
      }
      setToast(`Downloaded: ${path.split('/').pop()}`);
    } catch (err) {
      setToast(`Download failed: ${String(err)}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  dropHandlerRef.current = (paths: string[]) => {
    if (paths.length === 0) return;
    let filePath = paths[0].trim();
    if (/^https?:\/\//i.test(filePath)) {
      void addMediaFromUrl(filePath);
      return;
    }
    if (filePath.startsWith('file://')) {
      try {
        filePath = decodeURIComponent(new URL(filePath).pathname);
      } catch {
        filePath = filePath.slice(7);
      }
    }
    const ext = fileExtension(filePath);
    if (VIDEO_EXTENSIONS.includes(ext)) {
      applyVideoPath(filePath);
      return;
    }
    if (AUDIO_EXTENSIONS.includes(ext)) {
      void addAudioFromPath(filePath);
      return;
    }
    if (IMAGE_EXTENSIONS.includes(ext)) {
      void addImageFromPath(filePath);
      return;
    }
    if (ext === 'ymmp') {
      void readYmmpPath(filePath, {
        existingCharacters: projectRef.current.characters,
        fallbackCharacters: defaultCharacters,
      })
        .then((result) => {
          const fileName = filePath.split(/[\\/]/).pop() || filePath;
          return finishYmmpImport(result.project, result.stats, fileName);
        })
        .catch((err) => setToast(`YMM4 import failed: ${String(err)}`));
      return;
    }
    if (PROJECT_EXTENSIONS.includes(ext)) {
      readProjectPath(filePath)
        .then((loaded) => {
          applyProject(loaded, filePath);
          setToast(`Opened ${filePath.split('/').pop()}`);
        })
        .catch((err) => setToast(`Open failed: ${String(err)}`));
      return;
    }
    if (ext === 'zip' || ext === 'psd') {
      setTachieTargetCharId(null);
      setIsTachieModalOpen(true);
    }
  };

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    try {
      getCurrentWindow()
        .onDragDropEvent((event) => {
          if (event.payload.type === 'drop' && event.payload.paths.length > 0) {
            dropHandlerRef.current(event.payload.paths);
          }
        })
        .then((un) => {
          unlisten = un;
        })
        .catch((err) => console.warn('[App] DragDrop listener warning:', err));
    } catch (err) {
      console.warn('[App] getCurrentWindow DragDrop error:', err);
    }
    return () => unlisten?.();
  }, []);

  // Paste a web URL (image/audio) anywhere in the app to download it into
  // the timeline. Text/image clipboard content used elsewhere is untouched
  // (inputs keep their native paste; we only act on bare http(s) URLs).
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const text = event.clipboardData?.getData('text/plain')?.trim();
      if (text && /^https?:\/\/\S+$/i.test(text)) {
        void addMediaFromUrl(text);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [addMediaFromUrl]);

  /* ------------------------------------------------------------------ */
  /* Keyboard shortcuts                                                  */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const editable =
        event.target instanceof HTMLElement &&
        (event.target.tagName === 'INPUT' ||
          event.target.tagName === 'TEXTAREA' ||
          event.target.tagName === 'SELECT' ||
          event.target.isContentEditable);

      const mod = event.ctrlKey || event.metaKey;

      if (mod) {
        const key = event.key.toLowerCase();
        if (key === 's') {
          event.preventDefault();
          void handleSaveProject(event.shiftKey);
          return;
        }
        if (key === 'o') {
          event.preventDefault();
          void handleOpenProject();
          return;
        }
        if (key === 'n') {
          event.preventDefault();
          handleNewProject();
          return;
        }
        if (key === 'e') {
          event.preventDefault();
          setIsExportModalOpen(true);
          return;
        }
        if (key === ',') {
          event.preventDefault();
          setIsSettingsModalOpen((value) => !value);
          return;
        }
        if (!editable && key === 'z') {
          event.preventDefault();
          if (event.shiftKey) handleRedo();
          else handleUndo();
          return;
        }
        if (!editable && key === 'y') {
          event.preventDefault();
          handleRedo();
          return;
        }
        if (!editable && key === 'a') {
          event.preventDefault();
          const allIds = projectRef.current.items.map((item) => item.id);
          selectedItemIdsRef.current = allIds;
          setSelectedItemIds(allIds);
          setSelectedItemId(allIds[allIds.length - 1] ?? null);
          return;
        }
        if (!editable && key === 'd') {
          event.preventDefault();
          const selection = selectedItemIdsRef.current;
          if (selection.length > 0) handleDuplicateItems(selection);
          return;
        }
        if (!editable && key === 'c' && event.shiftKey) {
          event.preventDefault();
          const selection = selectedItemIdsRef.current;
          if (selection.length > 0) handleCopyItemsYaml(selection);
          return;
        }
        if (!editable && key === 'c') {
          event.preventDefault();
          const selection = selectedItemIdsRef.current;
          if (selection.length > 0) handleCopyItems(selection);
          return;
        }
        if (!editable && key === 'v' && event.shiftKey) {
          event.preventDefault();
          void handlePasteYamlItems();
          return;
        }
        if (!editable && key === 'v') {
          event.preventDefault();
          handlePasteItems();
          return;
        }
        return;
      }

      if (editable) return;

      if (event.key === 'Escape') {
        handleSelectItem(null);
        return;
      }

      if (event.code === 'Space') {
        event.preventDefault();
        handleTogglePlay();
        return;
      }
      if (event.key === 'Home') {
        event.preventDefault();
        handleSeek(0);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        const selection = selectedItemIdsRef.current;
        const ids =
          selection.length > 0
            ? selection
            : selectedItemIdRef.current
              ? [selectedItemIdRef.current]
              : [];
        if (ids.length === 0) return;
        if (event.shiftKey) handleRippleDeleteItems(ids);
        else handleDeleteItems(ids);
        return;
      }
      if (event.key.toLowerCase() === 's') {
        event.preventDefault();
        handleSplitSelected();
        return;
      }
      if (event.key.toLowerCase() === 'm') {
        event.preventDefault();
        handleAddMarker();
        return;
      }
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        handleAddKeyframeAtPlayhead();
        return;
      }
      if (
        event.altKey &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
        (selectedItemIdsRef.current.length > 0 || selectedItemIdRef.current)
      ) {
        event.preventDefault();
        const selection =
          selectedItemIdsRef.current.length > 0
            ? selectedItemIdsRef.current
            : [selectedItemIdRef.current!];
        const step = event.shiftKey
          ? 1
          : 1 / (projectRef.current.timeline.fps || 30);
        handleNudgeItems(selection, event.key === 'ArrowLeft' ? -step : step);
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        handleSeek(currentTimeRef.current - (event.shiftKey ? 1 : 1 / 30));
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        handleSeek(currentTimeRef.current + (event.shiftKey ? 1 : 1 / 30));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    handleCopyItems,
    handleCopyItemsYaml,
    handleDeleteItems,
    handleNudgeItems,
    handleRippleDeleteItems,
    handleDuplicateItems,
    handleAddKeyframeAtPlayhead,
    handleAddMarker,
    handleNewProject,
    handleOpenProject,
    handlePasteItems,
    handlePasteYamlItems,
    handleRedo,
    handleSaveProject,
    handleSeek,
    handleSelectItem,
    handleSplitSelected,
    handleTogglePlay,
    handleUndo,
  ]);

  /* ------------------------------------------------------------------ */
  /* Panel resizing                                                      */
  /* ------------------------------------------------------------------ */

  const handleToggleScriptCollapsed = () => {
    setIsScriptCollapsed((previous) => {
      const next = !previous;
      localStorage.setItem('voix_script_collapsed', String(next));
      return next;
    });
  };

  const handleToggleTimelineCollapsed = () => {
    setIsTimelineCollapsed((previous) => {
      const next = !previous;
      localStorage.setItem('voix_timeline_collapsed', String(next));
      return next;
    });
  };

  const handleStartHorizontalResize = (event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = scriptWidth;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const delta = startX - moveEvent.clientX;
      const nextWidth = Math.max(280, Math.min(window.innerWidth - 380, startWidth + delta));
      setScriptWidth(nextWidth);
      localStorage.setItem('voix_script_width', String(nextWidth));
    };
    const onMouseUp = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleStartVerticalResize = (event: React.MouseEvent) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = timelineHeight;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'row-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const delta = startY - moveEvent.clientY;
      const nextHeight = Math.max(160, Math.min(window.innerHeight - 260, startHeight + delta));
      setTimelineHeight(nextHeight);
      localStorage.setItem('voix_timeline_height', String(nextHeight));
    };
    const onMouseUp = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  /* ------------------------------------------------------------------ */
  /* Render                                                              */
  /* ------------------------------------------------------------------ */

  const voiceItems = project.items.filter(
    (item): item is VoiceItem => item.type === 'voice'
  );
  const inspectedItem =
    (inspectedItemId
      ? project.items.find((item) => item.id === inspectedItemId)
      : null) || null;
  const projectForExport: VoixProject = {
    ...project,
    timeline: {
      ...project.timeline,
      duration: totalDuration,
      videoPath: rawVideoPath || undefined,
    },
  };

  return (
    <div className="voix-geo h-screen w-screen flex flex-col bg-[#101112] text-[#e3e3e3] overflow-hidden select-none font-sans">
      <Header
        projectName={project.name}
        onProjectNameChange={(name) =>
          commitProject((previous) => ({ ...previous, name }), false)
        }
        onVideoSelect={handleVideoSelect}
        onAutoTranscribe={handleAutoTranscribe}
        onImportSubtitles={() => void handleImportSubtitles()}
        onImportYmmp={() => void handleImportYmmp()}
        onExportSubtitles={() => void handleExportSubtitles()}
        onClearSubtitles={handleClearSubtitles}
        onResolveVoiceOverlaps={handleResolveVoiceOverlaps}
        onOpenCharacterSettings={() => setIsCharModalOpen(true)}
        onOpenSettings={() => setIsSettingsModalOpen(true)}
        onOpenProjectSettings={() => setIsProjectSettingsOpen(true)}
        onOpenGitHistory={() => setIsGitModalOpen(true)}
        onOpenCodeGen={() => setIsCodeGenOpen(true)}
        isWatchingCode={isWatchingCode}
        onOpenAssets={() => setIsAssetAuditOpen(true)}
        onExportVideo={() => setIsExportModalOpen(true)}
        onOpenAiVideoGenerator={() => setIsAiVideoModalOpen(true)}
        hasVideo={Boolean(videoSrc)}
        itemCount={project.items.length}
        isTranscribing={isTranscribing}
        masterVolume={masterVolume}
        onMasterVolumeChange={setMasterVolume}
        onSaveProject={() => void handleSaveProject(false)}
        onSaveProjectAs={() => void handleSaveProject(true)}
        onOpenProject={() => void handleOpenProject()}
        onNewProject={handleNewProject}
        recentProjects={recentProjects}
        onOpenRecentProject={(path) => void handleOpenRecentProject(path)}
        onClearRecentProjects={clearRecentProjects}
        onUndo={handleUndo}
        onRedo={handleRedo}
        canUndo={undoRefState.canUndo}
        canRedo={undoRefState.canRedo}
        isDirty={isDirty}
        projectPath={projectPath}
      />

      <main className="flex-1 flex overflow-hidden p-3 gap-3 min-h-0">
        <div className="flex-1 flex flex-col justify-start min-w-0 pr-1 overflow-hidden">
          <VideoPreview
            videoSrc={videoSrc}
            items={project.items}
            characters={characters}
            currentTime={currentTime}
            duration={totalDuration}
            isPlaying={isPlaying}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeek}
            onVideoDurationLoaded={handleVideoMetadataLoaded}
            onVideoDrop={handleVideoSelect}
            onToggleCharacterFlip={handleToggleCharacterFlip}
            width={project.timeline.width}
            height={project.timeline.height}
            tracks={tracks}
            showTerminal={terminalOverlayEnabled}
            videoVolume={project.timeline.videoVolume ?? 1}
            masterVolume={masterVolume}
            ducking={project.timeline.ducking}
            onReloadVideo={handleReloadVideo}
            onPickVideo={() => void handlePickVideoNative()}
            videoInfo={videoInfo}
            loadError={videoLoadError}
            loading={videoLoading}
            videoOffset={project.timeline.videoOffset ?? 0}
            videoSpeed={project.timeline.videoSpeed ?? 1}
            videoFit={project.timeline.videoFit ?? 'contain'}
            videoMotion={project.timeline.videoMotion ?? 'none'}
            videoMotionAmount={project.timeline.videoMotionAmount ?? 0.12}
            backgroundColor={project.timeline.backgroundColor}
            onCharacterMove={(id, x, y) =>
              handleUpdateCharacter(id, {
                customX: typeof x === 'number' && !Number.isNaN(x) ? x : undefined,
                customY: typeof y === 'number' && !Number.isNaN(y) ? y : undefined,
              })
            }
            onCharacterScale={(id, scale, position) =>
              handleUpdateCharacter(id, { scale, ...position })
            }
            onVisualItemMove={(id, x, y) => updateItem(id, { x, y })}
            onVisualItemInspect={(id) => {
              handleSelectItem(id);
              setInspectedItemId(id);
            }}
          />
        </div>

        {!isScriptCollapsed && (
          <div
            onMouseDown={handleStartHorizontalResize}
            className="w-3 flex items-center justify-center cursor-col-resize group select-none relative z-10 mx-0.5 flex-shrink-0 hover:bg-[#8e918f]/10 rounded-xs transition-colors"
            title="Drag to resize Script panel (double-click to reset)"
            onDoubleClick={() => setScriptWidth(460)}
          >
            <div className="w-1 h-12 rounded-xs bg-[#2e3135] group-hover:bg-[#8e918f] transition-colors" />
          </div>
        )}

        {!isScriptCollapsed ? (
          <div
            style={{ width: `${scriptWidth}px` }}
            className="flex flex-col flex-shrink-0 min-w-0 h-full"
          >
            <ScriptEditor
              items={voiceItems}
              characters={characters}
              markers={project.markers ?? []}
              currentTime={currentTime}
              selectedItemId={selectedItemId}
              isPlaying={isPlaying}
              onAddItem={handleAddVoiceItem}
              onUpdateItem={handleUpdateVoiceItem}
              onDeleteItem={handleDeleteItem}
              onDuplicateItem={handleDuplicateItem}
              onSplitItem={handleSplitItem}
              onSeek={handleSeek}
              onPlaySingle={handlePlaySingle}
              onSynthesizeItem={handleSynthesizeItem}
              onSyncFromYaml={handleSyncFromYaml}
              onSelectItem={handleSelectItem}
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={handleToggleScriptCollapsed}
            className="w-5 h-16 self-center rounded-l-xs bg-[#1e2023] hover:bg-[#282a2e] border-l border-y border-[#3c4043] text-[#8e918f] hover:text-[#8ab4f8] flex items-center justify-center transition flex-shrink-0 ml-1"
            title="Expand Script & Captions panel"
          >
            <PanelRightOpen className="w-3.5 h-3.5" />
          </button>
        )}
      </main>

      <QuickDialogueBar
        characters={characters}
        currentTime={currentTime}
        onAddVoiceLine={handleQuickAddVoiceLine}
        onSeek={handleSeek}
        onOpenSePalette={() => setIsSePaletteOpen(true)}
      />

      {!isTimelineCollapsed && (
        <div
          onMouseDown={handleStartVerticalResize}
          className="h-3 flex items-center justify-center cursor-row-resize group select-none relative z-10 mx-4 flex-shrink-0 hover:bg-[#8e918f]/10 rounded transition-colors"
          title="Drag to resize Timeline height (double-click to reset)"
          onDoubleClick={() => setTimelineHeight(250)}
        >
          <div className="h-1 w-16 rounded-full bg-[#2e3135] group-hover:bg-[#8e918f] transition-colors" />
        </div>
      )}

      {!isTimelineCollapsed ? (
        <div
          style={{ height: `${timelineHeight}px` }}
          className="px-4 pb-4 flex-shrink-0 overflow-hidden relative"
        >
          <Timeline
            items={project.items}
            characters={characters}
            currentTime={currentTime}
            duration={totalDuration}
            isPlaying={isPlaying}
            onToggleCollapse={handleToggleTimelineCollapsed}
            selectedItemId={selectedItemId}
            selectedItemIds={selectedItemIds}
            tracks={tracks}
            hasVideo={Boolean(videoSrc)}
            videoName={rawVideoPath?.split('/').pop()}
            onPickVideo={handlePickVideoNative}
            onFileDrop={(fileOrPath) => {
              if (typeof fileOrPath === 'string') {
                const ext = fileExtension(fileOrPath);
                if (VIDEO_EXTENSIONS.includes(ext)) {
                  applyVideoPath(fileOrPath);
                } else if (AUDIO_EXTENSIONS.includes(ext)) {
                  void addAudioFromPath(fileOrPath);
                } else if (IMAGE_EXTENSIONS.includes(ext)) {
                  void addImageFromPath(fileOrPath);
                }
              } else {
                void handleVideoSelect(fileOrPath);
              }
            }}
            onSeek={handleSeek}
            onUpdateItem={updateItem}
            onBeginTransform={beginTransform}
            onSelectItem={(id, additive) => {
              handleSelectItem(id, additive);
              if (id && isScriptCollapsed) setIsScriptCollapsed(false);
            }}
            onDeleteItem={handleDeleteItem}
            onDeleteItems={handleDeleteItems}
            onRippleDeleteSelected={() => handleRippleDeleteItems(selectedItemIdsRef.current)}
            onNudgeSelected={(direction) =>
              handleNudgeItems(
                selectedItemIdsRef.current,
                direction / (project.timeline.fps || 30)
              )
            }
            onDuplicateSelected={() => handleDuplicateItems(selectedItemIdsRef.current)}
            onAddItem={handleAddItem}
            onUpdateTrack={updateTrack}
            onInspectItem={(id) => {
              handleSelectItem(id);
              setInspectedItemId(id);
            }}
            onSplitSelected={handleSplitSelected}
            markers={project.markers ?? []}
            onAddMarker={handleAddMarker}
            onDeleteMarker={handleDeleteMarker}
            onOpenJumpCut={() => setIsJumpCutOpen(true)}
            onOpenSePalette={() => setIsSePaletteOpen(true)}
            onRespaceVoices={handleRespaceVoices}
            onClearSubtitles={handleClearSubtitles}
          />
        </div>
      ) : (
        <div className="h-6 mx-4 mb-2 flex items-center justify-between px-3 bg-[#131416] border border-[#222426] rounded-md text-[11px] text-[#8e918f]">
          <span className="font-mono">Timeline (Collapsed)</span>
          <button
            type="button"
            onClick={handleToggleTimelineCollapsed}
            className="text-[#8ab4f8] hover:underline"
          >
            ▲ Expand
          </button>
        </div>
      )}

      <CharacterModal
        isOpen={isCharModalOpen}
        onClose={() => setIsCharModalOpen(false)}
        characters={characters}
        onUpdateCharacter={handleUpdateCharacter}
        onAddCharacter={(character) =>
          commitProject((previous) => ({
            ...previous,
            characters: [...previous.characters, character],
          }))
        }
        onDeleteCharacter={(id) =>
          commitProject((previous) => ({
            ...previous,
            characters: previous.characters.filter((character) => character.id !== id),
          }))
        }
        onOpenTachieImport={(targetId?: string) => {
          setTachieTargetCharId(targetId || null);
          setIsTachieModalOpen(true);
        }}
      />

      <AiVideoGeneratorModal
        isOpen={isAiVideoModalOpen}
        onClose={() => setIsAiVideoModalOpen(false)}
        characters={characters}
        existingVoiceItems={project.items.filter((item): item is VoiceItem => item.type === 'voice')}
        onGenerateVideo={handleGenerateFullAiVideo}
        isGenerating={isGeneratingAiVideo}
        rawVideoPath={rawVideoPath}
        hasVideo={Boolean(videoSrc)}
      />

      <TachieImportModal
        isOpen={isTachieModalOpen}
        onClose={() => {
          setIsTachieModalOpen(false);
          setTachieTargetCharId(null);
        }}
        characters={characters}
        targetCharacterId={tachieTargetCharId}
        onImportSuccess={handleTachieImportSuccess}
      />

      <TtsModal isOpen={isTtsModalOpen} onClose={() => setIsTtsModalOpen(false)} />

      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        onSettingsSaved={(saved) => {
          autosaveEnabledRef.current = saved.autosave !== false;
          setTerminalOverlayEnabled(saved.enableTerminalOverlay !== false);
          setToast('Settings saved to ~/.config/voix/settings.yaml');
        }}
      />

      <ProjectSettingsModal
        isOpen={isProjectSettingsOpen}
        project={project}
        computedDuration={totalDuration}
        onClose={() => setIsProjectSettingsOpen(false)}
        onApply={handleApplyProjectSettings}
      />

      <AssetAuditModal
        isOpen={isAssetAuditOpen}
        project={project}
        onClose={() => setIsAssetAuditOpen(false)}
        onRelink={handleRelinkAsset}
      />

      <ItemInspector
        isOpen={Boolean(inspectedItem)}
        item={inspectedItem}
        characters={characters}
        projectWidth={project.timeline.width}
        projectHeight={project.timeline.height}
        currentTime={currentTime}
        onClose={() => setInspectedItemId(null)}
        onUpdate={handleInspectorUpdate}
        onDelete={handleDeleteItem}
        onSeek={handleSeek}
        onSynthesize={handleSynthesizeItem}
        onDuplicate={handleDuplicateItem}
        onCopyAsYaml={(id) => handleCopyItemsYaml([id])}
      />

      <ExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        project={projectForExport}
        videoPath={rawVideoPath}
        videoDuration={videoDuration}
      />

      <SoundEffectPaletteModal
        isOpen={isSePaletteOpen}
        onClose={() => setIsSePaletteOpen(false)}
        currentTime={currentTime}
        onInsertSeItem={handleInsertSeItem}
        onApplySeToSelectedVoice={handleApplySeToSelectedVoice}
        hasSelectedVoice={Boolean(project.items.find((it) => it.id === selectedItemId && it.type === 'voice'))}
      />

      <JumpCutModal
        isOpen={isJumpCutOpen}
        onClose={() => setIsJumpCutOpen(false)}
        videoPath={rawVideoPath}
        videoDuration={videoDuration || totalDuration}
        onApplySpeechMarkers={handleApplySpeechMarkers}
        onApplyVoicePlaceholders={handleApplyVoicePlaceholders}
      />

      <GitHistoryModal
        isOpen={isGitModalOpen}
        onClose={() => setIsGitModalOpen(false)}
        projectPath={projectPath}
        project={project}
        onRestoreProject={(restored) => {
          commitProject(() => restored);
        }}
        onSaveCurrentProject={async () => {
          await handleSaveProject(false);
        }}
        onShowToast={(msg) => setToast(msg)}
      />

      <CodeGeneratorModal
        isOpen={isCodeGenOpen}
        onClose={() => setIsCodeGenOpen(false)}
        project={project}
        projectPath={projectPath}
        isWatching={isWatchingCode}
        activeWatchPath={activeWatchPath}
        onToggleWatcher={handleToggleWatcher}
        onShowToast={(msg) => setToast(msg)}
      />

      <VideoChangeModal
        isOpen={isVideoChangeModalOpen}
        onClose={() => {
          setIsVideoChangeModalOpen(false);
          setPendingVideoChange(null);
        }}
        newVideoPath={pendingVideoChange?.path || ''}
        currentVideoPath={project.timeline.videoPath || null}
        voiceCount={pendingVideoChange?.voiceCount || 0}
        textCount={pendingVideoChange?.textCount || 0}
        totalItemsCount={pendingVideoChange?.totalItemsCount || 0}
        companionSrt={pendingVideoChange?.companionSrt || null}
        onConfirm={(action, remember) => {
          if (remember) {
            localStorage.setItem(
              'voix_video_change_behavior',
              action === 'import_srt' ? 'clear_subtitles' : action
            );
          }
          if (pendingVideoChange) {
            applyVideoPathWithAction(
              pendingVideoChange.path,
              action,
              pendingVideoChange.companionSrt?.cues
            );
          }
          setIsVideoChangeModalOpen(false);
          setPendingVideoChange(null);
        }}
      />

      {toast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] px-3 py-1.5 bg-[#1a1c1f] border border-[#2e3135] rounded-sm text-xs font-mono text-[#c4c7c5] max-w-[80vw] truncate">
          {toast}
        </div>
      )}
    </div>
  );

  // Local alias keeps the ScriptEditor prop name readable.
  function handleUpdateVoiceItem(id: string, updates: Partial<VoiceItem>) {
    if (typeof updates.text === 'string') {
      hydrationAttemptsRef.current.delete(id);
    }
    updateItem(id, updates);
  }
}

export default App;
