import React, { useState, useEffect } from 'react';
import {
  Code2,
  FolderOpen,
  Terminal,
  FileCode,
  ExternalLink,
  X,
  Loader2,
  Zap,
  Sparkles,
  Save,
  Eye,
  ShieldCheck,
  FileText,
} from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  generateJavaScriptScript,
  generateTypeDefinition,
  generateVoixJsLibrary,
  generateStructuredCodebaseScript,
  generateCodeProject,
  openInExternalEditor,
} from '../services/codeGenService';
import { VoixProject } from '../types';

type GeneratorTab = 'dialogue' | 'project';

interface CodeGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: VoixProject;
  projectPath: string | null;
  isWatching: boolean;
  activeWatchPath: string | null;
  onToggleWatcher: (enable: boolean, path: string) => Promise<void>;
  /** Save the current project (Save As when it has no path) and return the path. */
  onEnsureProjectSaved: () => Promise<string | null>;
  onShowToast?: (msg: string) => void;
}

export const CodeGeneratorModal: React.FC<CodeGeneratorModalProps> = ({
  isOpen,
  onClose,
  project,
  projectPath,
  isWatching,
  activeWatchPath,
  onToggleWatcher,
  onEnsureProjectSaved,
  onShowToast,
}) => {
  const [tab, setTab] = useState<GeneratorTab>('dialogue');
  const [targetDir, setTargetDir] = useState('');
  const [projectName, setProjectName] = useState(project.name || 'my_video');
  const [format, setFormat] = useState<'js' | 'yaml'>('js');
  const [jsStyle, setJsStyle] = useState<'fluent' | 'screenplay' | 'classic'>('fluent');
  const [includeSnippets, setIncludeSnippets] = useState(true);
  const [enableWatch, setEnableWatch] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSavingProject, setIsSavingProject] = useState(false);
  const [generatedFilePath, setGeneratedFilePath] = useState<string | null>(null);
  const [previewSnippet, setPreviewSnippet] = useState('');

  useEffect(() => {
    if (isOpen) {
      const defaultDir = projectPath
        ? projectPath.split(/[\\/]/).slice(0, -1).join('/') || '.'
        : '.';
      setTargetDir(defaultDir);
      setProjectName(project.name || 'my_video');
    }
  }, [isOpen, projectPath, project.name]);

  useEffect(() => {
    if (isOpen) {
      const snippet =
        format === 'js'
          ? generateJavaScriptScript(project, { style: jsStyle })
          : generateStructuredCodebaseScript(project);
      setPreviewSnippet(snippet);
    }
  }, [isOpen, format, jsStyle, project]);

  const handlePickDirectory = async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: 'Select Destination Folder for the Dialogue Script',
      });
      if (picked && typeof picked === 'string') {
        setTargetDir(picked);
      }
    } catch (e) {
      console.warn('Directory pick cancelled or unavailable:', e);
    }
  };

  const handleGenerate = async () => {
    if (!targetDir.trim()) return;
    setIsGenerating(true);
    try {
      const isJs = format === 'js';
      const scriptCode = isJs
        ? generateJavaScriptScript(project, { style: jsStyle })
        : generateStructuredCodebaseScript(project);
      const typeDef = isJs && includeSnippets ? generateTypeDefinition(project) : undefined;
      const voixLib = isJs && includeSnippets ? generateVoixJsLibrary(project) : undefined;

      const generatedPath = await generateCodeProject(
        targetDir.trim(),
        projectName.trim(),
        scriptCode,
        format,
        typeDef,
        voixLib,
        includeSnippets
      );
      setGeneratedFilePath(generatedPath);
      const ext = isJs ? '.js' : '.script.yaml';
      onShowToast?.(`Generated dialogue script: ${projectName}${ext}`);

      if (enableWatch) {
        await onToggleWatcher(true, generatedPath);
      }
    } catch (err) {
      onShowToast?.(`Generation error: ${String(err)}`);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleOpenEditor = async (path: string | null) => {
    if (!path) {
      onShowToast?.('Generate or save a file first');
      return;
    }
    try {
      await openInExternalEditor(path);
      onShowToast?.('Opened in VS Code / editor');
    } catch (err) {
      onShowToast?.(`Could not open editor: ${String(err)}`);
    }
  };

  const handleSaveProjectYaml = async (): Promise<string | null> => {
    setIsSavingProject(true);
    try {
      const path = await onEnsureProjectSaved();
      if (path) onShowToast?.(`Saved project YAML: ${path.split(/[\\/]/).pop()}`);
      return path;
    } catch (err) {
      onShowToast?.(`Save failed: ${String(err)}`);
      return null;
    } finally {
      setIsSavingProject(false);
    }
  };

  const handleWatchProjectYaml = async () => {
    const path = projectPath || (await handleSaveProjectYaml());
    if (!path) return;
    try {
      await onToggleWatcher(true, path);
    } catch (err) {
      onShowToast?.(`Could not watch project: ${String(err)}`);
    }
  };

  if (!isOpen) return null;

  const isProjectWatched = Boolean(projectPath && activeWatchPath === projectPath);
  const isScriptWatched = Boolean(
    activeWatchPath && activeWatchPath !== projectPath && isWatching
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-[#141619] border border-[#2e3135] rounded-xl shadow-2xl w-full max-w-2xl flex flex-col max-h-[90vh] overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#25282c] flex items-center justify-between bg-[#191b1f]">
          <div className="flex items-center gap-2">
            <Code2 className="w-5 h-5 text-[#8ab4f8]" />
            <h2 className="text-sm font-semibold text-[#e3e3e3] flex items-center gap-2">
              Dialogue Script &amp; VS Code Sync
              <span className="text-[10px] font-mono font-normal px-2 py-0.5 rounded bg-[#1c293a] text-[#8ab4f8] border border-[#2b415e]">
                Safe voice-only merge
              </span>
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#8e918f] hover:text-[#e3e3e3] rounded transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 flex gap-1 border-b border-[#25282c] bg-[#17191c]">
          {[
            {
              id: 'dialogue' as const,
              label: 'Dialogue script',
              icon: <Code2 className="w-3.5 h-3.5" />,
            },
            {
              id: 'project' as const,
              label: 'Project YAML',
              icon: <FileText className="w-3.5 h-3.5" />,
            },
          ].map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => setTab(entry.id)}
              className={`px-3 py-2 -mb-px text-xs font-mono border-b-2 inline-flex items-center gap-1.5 transition ${
                tab === entry.id
                  ? 'border-[#8ab4f8] text-[#c2e7ff] bg-[#141619]'
                  : 'border-transparent text-[#8e918f] hover:text-[#c4c7c5]'
              }`}
            >
              {entry.icon}
              {entry.label}
            </button>
          ))}
        </div>

        {/* Content Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 text-xs">
          {tab === 'dialogue' ? (
            <>
              {/* Concept Banner */}
              <div className="bg-[#131d27] border border-[#20364e] rounded-lg p-3.5 flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-emerald-300 flex-shrink-0 mt-0.5" />
                <div className="text-[#c2e7ff] space-y-1">
                  <p className="font-semibold text-white">
                    Edit dialogue in code. Keep the artwork in the GUI.
                  </p>
                  <p className="text-[11px] text-[#9ac3e6] leading-relaxed">
                    This workflow replaces <strong>voice lines only</strong>. Images, telops,
                    shapes, BGM and other timeline items stay exactly where they are. Unchanged
                    lines reuse their synthesized audio; new or edited lines are voiced on save.
                    Save in VS Code and Voix refreshes the preview automatically.
                  </p>
                </div>
              </div>

              {/* Form Fields */}
              <div className="bg-[#181a1e] border border-[#26282d] rounded-lg p-4 space-y-3">
                {/* Format Selector */}
                <div>
                  <label className="text-[11px] font-mono text-[#8e918f] block mb-1.5">
                    Dialogue format:
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setFormat('js')}
                      className={`p-2.5 rounded border text-left transition flex flex-col justify-between ${
                        format === 'js'
                          ? 'bg-[#1a2b3c] border-[#3b82f6] text-white shadow-xs'
                          : 'bg-[#121316] border-[#2e3137] text-[#a8aaa8] hover:border-[#3f434c]'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-semibold text-xs flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                          JavaScript / TypeScript
                        </span>
                        <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-[#2563eb]/30 text-[#93c5fd]">
                          Recommended
                        </span>
                      </div>
                      <span className="text-[10px] text-[#8e918f] font-mono leading-tight">
                        .js + voix.d.ts (loops, functions, full autocomplete)
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setFormat('yaml')}
                      className={`p-2.5 rounded border text-left transition flex flex-col justify-between ${
                        format === 'yaml'
                          ? 'bg-[#1a2b3c] border-[#3b82f6] text-white shadow-xs'
                          : 'bg-[#121316] border-[#2e3137] text-[#a8aaa8] hover:border-[#3f434c]'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-semibold text-xs">Dialogue YAML</span>
                        <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-[#32363e] text-[#a8aaa8]">
                          Declarative
                        </span>
                      </div>
                      <span className="text-[10px] text-[#8e918f] font-mono leading-tight">
                        .script.yaml (line-by-line, valid YAML, no code comments)
                      </span>
                    </button>
                  </div>

                  {format === 'js' && (
                    <div className="mt-2.5 p-2 rounded-lg bg-[#111215] border border-[#23262d] flex items-center justify-between gap-2">
                      <span className="text-[10px] font-mono uppercase text-[#808388]">
                        Script syntax:
                      </span>
                      <div className="flex gap-1">
                        {[
                          { id: 'fluent', label: 'Fluent API' },
                          { id: 'screenplay', label: 'Screenplay DSL' },
                          { id: 'classic', label: 'Classic (z/m)' },
                        ].map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => setJsStyle(s.id as 'fluent' | 'screenplay' | 'classic')}
                            className={`px-2 py-1 rounded text-[10px] font-mono transition border ${
                              jsStyle === s.id
                                ? 'bg-blue-600/20 text-blue-300 border-blue-500/50'
                                : 'bg-[#16171b] text-[#808388] border-transparent hover:border-[#2d3038] hover:text-[#c4c7c5]'
                            }`}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-[11px] font-mono text-[#8e918f] block mb-1">
                    Destination folder:
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={targetDir}
                      onChange={(e) => setTargetDir(e.target.value)}
                      placeholder="/home/user/my_video_project"
                      className="flex-1 bg-[#121316] border border-[#2e3137] rounded px-3 py-1.5 text-xs text-[#e3e3e3] font-mono placeholder-[#5f6368] focus:outline-none focus:border-[#8ab4f8]"
                    />
                    <button
                      type="button"
                      onClick={handlePickDirectory}
                      className="px-3 py-1.5 bg-[#202328] hover:bg-[#2b3038] border border-[#32363e] text-[#c4c7c5] hover:text-white rounded text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[#8ab4f8]" />
                      Browse...
                    </button>
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-mono text-[#8e918f] block mb-1">
                    File name:
                  </label>
                  <input
                    type="text"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="project_name"
                    className="w-full bg-[#121316] border border-[#2e3137] rounded px-3 py-1.5 text-xs text-[#e3e3e3] font-mono placeholder-[#5f6368] focus:outline-none focus:border-[#8ab4f8]"
                  />
                </div>

                <div className="pt-2 border-t border-[#22252a] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <label className="flex items-center gap-2 cursor-pointer select-none text-[#c4c7c5]">
                    <input
                      type="checkbox"
                      checked={includeSnippets}
                      onChange={(e) => setIncludeSnippets(e.target.checked)}
                      className="accent-[#3b82f6] rounded"
                    />
                    <span>Editor config &amp; IntelliSense (.vscode/, voix.d.ts)</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer select-none text-[#c4c7c5]">
                    <input
                      type="checkbox"
                      checked={enableWatch}
                      onChange={(e) => setEnableWatch(e.target.checked)}
                      className="accent-[#3b82f6] rounded"
                    />
                    <span className="font-semibold text-[#8ab4f8]">Watch for saves</span>
                  </label>
                </div>
              </div>

              {/* Generated file */}
              {generatedFilePath && (
                <div className="bg-[#14231b] border border-[#21432f] rounded-lg p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-emerald-300 text-[11px] font-semibold">
                      <Zap className="w-3.5 h-3.5" />
                      Dialogue script generated
                    </div>
                    <div className="mt-0.5 text-[10px] font-mono text-emerald-200/80 truncate">
                      {generatedFilePath}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleOpenEditor(generatedFilePath)}
                    className="flex-shrink-0 px-3 py-1.5 bg-[#1e252f] hover:bg-[#283340] border border-[#304154] text-[#8ab4f8] rounded text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open in VS Code
                  </button>
                </div>
              )}

              {/* Generated Code Preview */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[#8e918f] text-[11px] font-mono">
                  <span className="flex items-center gap-1.5">
                    <FileCode className="w-3.5 h-3.5 text-[#8ab4f8]" />
                    Preview ({projectName}
                    {format === 'js' ? '.js' : '.script.yaml'})
                  </span>
                  <span className="text-[#6f7276]">
                    {format === 'js' ? 'ES module + voix.d.ts' : 'Valid dialogue YAML'}
                  </span>
                </div>
                <pre className="bg-[#0f1012] border border-[#242629] rounded-lg p-3 text-[11px] font-mono text-[#a8b1bd] max-h-48 overflow-y-auto leading-relaxed select-text">
                  {previewSnippet}
                </pre>
              </div>
            </>
          ) : (
            <>
              {/* Project YAML banner */}
              <div className="bg-[#171f2b] border border-[#2a3b50] rounded-lg p-3.5 flex items-start gap-3">
                <FileText className="w-5 h-5 text-[#f8b26a] flex-shrink-0 mt-0.5" />
                <div className="text-[#d7e3f1] space-y-1">
                  <p className="font-semibold text-white">Edit the whole project as YAML</p>
                  <p className="text-[11px] text-[#a9bdd2] leading-relaxed">
                    Save the project, then open the <code className="bg-[#223143] px-1 rounded">.voix.yaml</code>{' '}
                    file in VS Code. Every save replaces the full project (items, characters,
                    assets and timeline settings). This is the direct-edit mode — use it when you
                    want to edit art placement or settings as text, not just dialogue.
                  </p>
                </div>
              </div>

              <div className="bg-[#181a1e] border border-[#26282d] rounded-lg p-4 space-y-3">
                <div>
                  <span className="text-[11px] font-mono text-[#8e918f] block mb-1">
                    Project file:
                  </span>
                  <div className="bg-[#121316] border border-[#2e3137] rounded px-3 py-2 font-mono text-[11px] text-[#e3e3e3] break-all">
                    {projectPath || 'Not saved yet — save the project to create a .voix.yaml file.'}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSaveProjectYaml()}
                    disabled={isSavingProject}
                    className="px-3 py-1.5 bg-[#202328] hover:bg-[#2b3038] border border-[#32363e] text-[#c4c7c5] hover:text-white rounded text-xs inline-flex items-center gap-1.5 transition disabled:opacity-40"
                  >
                    {isSavingProject ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5 text-[#8ab4f8]" />
                    )}
                    {projectPath ? 'Save current project' : 'Save project as...'}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleWatchProjectYaml()}
                    disabled={isProjectWatched}
                    className="px-3 py-1.5 bg-[#14231b] hover:bg-[#1b3125] border border-[#21432f] text-emerald-300 rounded text-xs inline-flex items-center gap-1.5 transition disabled:opacity-45"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    {isProjectWatched ? 'Watching project' : 'Watch project YAML'}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleOpenEditor(projectPath)}
                    disabled={!projectPath}
                    className="px-3 py-1.5 bg-[#1e252f] hover:bg-[#283340] border border-[#304154] text-[#8ab4f8] rounded text-xs inline-flex items-center gap-1.5 transition disabled:opacity-40"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open in VS Code
                  </button>
                </div>

                <p className="text-[10px] text-[#8e918f] leading-relaxed border-t border-[#22252a] pt-2">
                  Tip: stop the watcher before doing large GUI edits, otherwise every app save
                  also reloads the file. The watcher is ideal for text-first sessions.
                </p>
              </div>
            </>
          )}

          {/* Watcher Status Badge */}
          {isWatching && activeWatchPath && (
            <div className="bg-[#14231b] border border-[#21432f] rounded-lg p-2.5 flex items-center justify-between text-xs text-emerald-300">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse flex-shrink-0" />
                <span className="flex-shrink-0">
                  {isScriptWatched ? 'Dialogue watcher active:' : 'Project watcher active:'}
                </span>
                <span className="font-mono text-emerald-200 truncate">
                  {activeWatchPath.split(/[\\/]/).pop()}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void onToggleWatcher(false, activeWatchPath)}
                className="text-[11px] text-rose-300 hover:text-rose-200 underline font-mono cursor-pointer flex-shrink-0"
              >
                Stop
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[#111315] border-t border-[#222528] flex items-center justify-between">
          <div className="text-[10px] font-mono text-[#6f7276]">
            {tab === 'dialogue'
              ? 'Voice-only sync — art, text, shapes and BGM are preserved.'
              : 'Full-project sync — every item is replaced on save.'}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 bg-[#25282c] hover:bg-[#30343a] text-xs text-[#e3e3e3] rounded transition cursor-pointer"
            >
              Close
            </button>
            {tab === 'dialogue' && (
              <button
                type="button"
                onClick={handleGenerate}
                disabled={isGenerating || !targetDir.trim()}
                className="px-4 py-1.5 bg-[#1b3a57] hover:bg-[#234b70] disabled:bg-[#1a1c20] text-[#8ab4f8] disabled:text-[#5f6368] border border-[#2b517a] disabled:border-[#2a2c30] rounded text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:cursor-not-allowed shadow-sm"
              >
                {isGenerating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Terminal className="w-3.5 h-3.5" />
                )}
                Generate &amp; Sync
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
