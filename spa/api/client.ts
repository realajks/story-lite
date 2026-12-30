import type {
  AnalysisState, AssistantChatResponse, Chapter, ChapterBrief, ChapterDetail, ChapterPlan, DeAIApplyResult, DeAIRevision, DeAIView, Foreshadow, ForeshadowList, MaterialFile, MaterialsIndex, Note, NoteScope, OutlineTree, PlotPoint, Settings, Story, StoryDetail, StoryQuestion, Storyboard, StoryboardMethodConfig, Storyline, StorylineList, StoryReviewApplyResult, StoryReviewAutoHistory, StoryReviewAutoResult, StoryReviewRevision, StoryReviewView, SynopsisBeat, Volume, WorkRun
} from "../types";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as { error?: string }).error ?? `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

// ===== 故事 =====

export const storyApi = {
  list: () => req<{ stories: Story[] }>("/stories"),
  get: (id: string) => req<StoryDetail>(`/stories/${id}`),
  create: (input: Partial<Story>) =>
    req<{ story: Story; readiness: { ready: boolean; missing: string[] } }>("/stories", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  update: (id: string, input: Partial<Story>) =>
    req<{ story: Story; readiness: { ready: boolean; missing: string[] } }>(`/stories/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input)
    }),
  remove: (id: string) => req<{ ok: true }>(`/stories/${id}`, { method: "DELETE" }),

  // 引导提问
  generateQuestions: (id: string) =>
    req<{ ready: boolean; questions?: { field: string; question: string }[]; note?: string }>(
      `/stories/${id}/questions/generate`,
      { method: "POST" }
    ),
  answerQuestion: (id: string, qid: string, answer: string) =>
    req<{ ok: true }>(`/stories/${id}/questions/${qid}/answer`, {
      method: "POST",
      body: JSON.stringify({ answer })
    }),
  questions: (id: string) => req<{ questions: StoryQuestion[] }>(`/stories/${id}/questions`),
  clearQuestions: (id: string) => req<{ ok: true }>(`/stories/${id}/questions`, { method: "DELETE" }),

  testAI: (provider?: string) =>
    req<{ ok: boolean; message: string }>("/stories/test-ai", {
      method: "POST",
      body: JSON.stringify({ provider })
    })
};

/** 删章级联清理的计数（单章/批量删除共用） */
export interface ChapterCascadeResult {
  notesMoved: number;
  foreshadowsRemoved: number;
  foreshadowRepliesRemoved: number;
  storylineEventsRemoved: number;
  characterEventsRemoved: number;
  pendingRemoved: number;
  /** 删后已无事件的故事线 id（定义保留，可在故事线页手动删除） */
  storylinesNowEmpty: string[];
  /** 故事级快照目录名（在故事 archive/ 下，人工可恢复） */
  snapshotDir?: string;
}

// ===== 大纲 =====

export const outlineApi = {
  tree: (storyId: string) => req<OutlineTree>(`/outline/story/${storyId}`),
  generate: (storyId: string, userIntent?: string) =>
    req<{ result: unknown; tree: OutlineTree }>(`/outline/story/${storyId}/generate`, { method: "POST", body: JSON.stringify({ userIntent: userIntent ?? "" }) }),
  confirm: (storyId: string) => req<{ ok: true; tree: OutlineTree }>(`/outline/story/${storyId}/confirm`, { method: "POST" }),
  updateVolume: (id: string, patch: Partial<Volume>) =>
    req<{ volume: Volume }>(`/outline/volumes/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  /** 生成单卷详细总纲（只返回草稿，不落库） */
  generateVolumeSynopsis: (id: string, userIntent?: string, detailLevel?: "standard" | "detailed") =>
    req<{ result: { theme: string; synopsis: string; beats: SynopsisBeat[]; chars: number }; volume_id: string }>(
      `/outline/volumes/${id}/synopsis`,
      { method: "POST", body: JSON.stringify({ userIntent: userIntent ?? "", detailLevel }) }
    ),
  regenerateVolume: (id: string, userIntent?: string) =>
    req<{ result: { vol_no: number; chapters_count: number }; tree: OutlineTree }>(
      `/outline/volumes/${id}/regenerate`,
      { method: "POST", body: JSON.stringify({ userIntent: userIntent ?? "" }) }
    ),
  deleteVolume: (id: string) =>
    req<{ ok: true; storyId: string; notesMoved?: number; foreshadowsShelved?: number }>(
      `/outline/volumes/${id}`,
      { method: "DELETE" }
    ),
  updateChapter: (id: string, patch: Partial<Chapter>) =>
    req<{ chapter: Chapter }>(`/outline/chapters/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteChapter: (id: string) =>
    req<ChapterCascadeResult & { ok: true; storyId: string }>(`/outline/chapters/${id}`, { method: "DELETE" }),
  /** 批量删除章节（级联删除关联数据；有 AI 任务在跑会 409） */
  batchDeleteChapters: (storyId: string, chapterIds: string[]) =>
    req<ChapterCascadeResult & { ok: true; deleted: { id: string; chapter_no: number; title: string }[]; failed: { id: string; error: string }[]; tree: OutlineTree }>(
      `/outline/story/${storyId}/chapters/batch-delete`,
      { method: "POST", body: JSON.stringify({ chapterIds }) }
    ),
  addChapter: (storyId: string, input: { volumeId?: string; title: string; attributes?: string[]; summary?: string; word_target?: number; reader_emotion?: string; emotion_level?: number; emotion_arc?: string; beat_role?: string; intensity?: number; value_from?: string; value_to?: string; turn?: string; cost?: string; conflict_form?: string; hook?: string; before_chapter_no?: number }) =>
    req<{ chapter: Chapter; tree: OutlineTree }>(`/outline/story/${storyId}/chapters`, { method: "POST", body: JSON.stringify(input) }),
  addVolume: (storyId: string, input?: { title?: string }) =>
    req<{ volume: Volume; tree: OutlineTree }>(`/outline/story/${storyId}/volumes`, { method: "POST", body: JSON.stringify(input ?? {}) })
};

// ===== 章设定 AI 分析（剧情概要 → 属性标签/读者情绪/情绪强度/情绪走向 + 章级结构）=====

export interface ChapterAnalyzeSuggestion {
  attributes?: string[];
  reader_emotion?: string;
  emotion_level?: number;
  emotion_arc?: string;
  beat_role?: string;
  intensity?: number;
  value_from?: string;
  value_to?: string;
  turn?: string;
  cost?: string;
  conflict_form?: string;
  hook?: string;
  lines?: string[];
  reason?: string;
}

export const chapterAnalyzeApi = {
  run: (chapterId: string, userIntent?: string) =>
    req<{ suggestion: ChapterAnalyzeSuggestion; warnings: string[] }>(`/chapters/${chapterId}/analyze`, {
      method: "POST",
      body: JSON.stringify({ userIntent: userIntent ?? "" })
    })
};


// ===== 章级剧情与叙事复核（只读报告，手动触发）=====

export const storyReviewApi = {
  get: (chapterId: string) =>
    req<StoryReviewView>(`/writer/chapters/${chapterId}/review`),
  run: (chapterId: string) =>
    req<StoryReviewView>(`/writer/chapters/${chapterId}/review`, { method: "POST" }),
  /** 自动复核修订：复核 → 低于 85 分则按报告修订并写回 → 再复核，直到达标或达到轮数上限 */
  auto: (chapterId: string, style?: string) =>
    req<StoryReviewAutoResult>(`/writer/chapters/${chapterId}/review/auto`, {
      method: "POST",
      body: JSON.stringify(style ? { style } : {})
    }),
  autoHistory: (chapterId: string) =>
    req<{ history: StoryReviewAutoHistory | null }>(`/writer/chapters/${chapterId}/review/auto`),
  revise: (chapterId: string, style?: string) =>
    req<StoryReviewRevision>(`/writer/chapters/${chapterId}/review/revise`, {
      method: "POST",
      body: JSON.stringify(style ? { style } : {})
    }),
  pendingRevision: (chapterId: string) =>
    req<{ result: StoryReviewRevision | null }>(`/writer/chapters/${chapterId}/review/revise`),
  clearPendingRevision: (chapterId: string) =>
    req<{ ok: true }>(`/writer/chapters/${chapterId}/review/revise`, { method: "DELETE" }),
  applyRevision: (chapterId: string, input: { content: string; expected_updated_at: number; expected_reviewed_at: number }) =>
    req<StoryReviewApplyResult>(`/writer/chapters/${chapterId}/review/apply`, {
      method: "POST",
      body: JSON.stringify(input)
    })
};

// ===== 去AI味（独立工作流）=====

export const deaiApi = {
  get: (chapterId: string) =>
    req<DeAIView>(`/writer/chapters/${chapterId}/deai`),
  /** 第一阶段：检测、标识并给出建议（只读） */
  run: (chapterId: string, input?: { template?: string; style?: string }) =>
    req<DeAIView>(`/writer/chapters/${chapterId}/deai`, {
      method: "POST",
      body: JSON.stringify(input ?? {})
    }),
  /** 第二阶段：按勾选的建议生成修订对照 */
  revise: (chapterId: string, issueIds: string[], style?: string) =>
    req<DeAIRevision>(`/writer/chapters/${chapterId}/deai/revise`, {
      method: "POST",
      body: JSON.stringify({ issue_ids: issueIds, ...(style ? { style } : {}) })
    }),
  pendingRevision: (chapterId: string) =>
    req<{ result: DeAIRevision | null }>(`/writer/chapters/${chapterId}/deai/revise`),
  clearPendingRevision: (chapterId: string) =>
    req<{ ok: true }>(`/writer/chapters/${chapterId}/deai/revise`, { method: "DELETE" }),
  applyRevision: (chapterId: string, input: { content: string; expected_updated_at: number; expected_scanned_at: number }) =>
    req<DeAIApplyResult>(`/writer/chapters/${chapterId}/deai/apply`, {
      method: "POST",
      body: JSON.stringify(input)
    })
};

// ===== 润色对照（后台完成但用户切页后恢复待应用结果）=====

export interface PolishPreviewResult {
  original: string;
  polished: string;
  note: string;
  polish_template?: string;
  content_updated_at: number;
}

export const polishApi = {
  pending: (chapterId: string) =>
    req<{ result: PolishPreviewResult | null }>(`/polish/chapters/${chapterId}`),
  clearPending: (chapterId: string) =>
    req<{ ok: true }>(`/polish/chapters/${chapterId}`, { method: "DELETE" })
};

// ===== 章纲实验管线（卷纲 → 章纲 + 事件表）=====

export const chapterPlanApi = {
  generateVolume: (volumeId: string, userIntent?: string) =>
    req<{ result: { saved: { chapter_no: number; events: number; summary: string }[]; missing: number[]; warnings: string[] } }>(
      `/plan/volumes/${volumeId}/generate`,
      { method: "POST", body: JSON.stringify({ userIntent: userIntent ?? "" }) }
    ),
  generateChapter: (chapterId: string, userIntent?: string) =>
    req<{ result: { plan: ChapterPlan; warnings: string[] } }>(
      `/plan/chapters/${chapterId}/generate`,
      { method: "POST", body: JSON.stringify({ userIntent: userIntent ?? "" }) }
    ),
  get: (chapterId: string) =>
    req<{ plan: ChapterPlan | null; warnings: string[] }>(`/plan/chapters/${chapterId}`),
  save: (chapterId: string, plan: ChapterPlan) =>
    req<{ plan: ChapterPlan; warnings: string[] }>(`/plan/chapters/${chapterId}`, {
      method: "PATCH",
      body: JSON.stringify({ plan })
    }),
  mergeCard: (chapterId: string) =>
    req<{ result: { plan: ChapterPlan; summary: { stakes: boolean; chapterProps: string[]; eventProps: number; payoffs: number; midpoint: boolean }; warnings: string[] } }>(
      `/plan/chapters/${chapterId}/merge-card`,
      { method: "POST" }
    )
};

// ===== 剧情点细纲 AI 分析（情节概述 → 本拍其他字段，纯建议）=====

export interface PlotPointAnalyzeSuggestion {
  function?: string;
  goal?: string;
  obstacle?: string;
  cost?: string;
  intensity?: number;
  pov?: string;
  where?: string;
  props?: string[];
  midpoint?: boolean;
  crosses_chapter?: boolean;
  hook?: string;
  payoff?: string;
  foreshadow?: boolean;
  foreshadow_note?: string;
  resolves_foreshadow?: string[];
  lines?: string[];
  word_estimate?: number;
  reason?: string;
}

export const plotPointAnalyzeApi = {
  run: (plotPointId: string, userIntent?: string) =>
    req<{ suggestion: PlotPointAnalyzeSuggestion; warnings: string[] }>(`/detail/plot-points/${plotPointId}/analyze`, {
      method: "POST",
      body: JSON.stringify({ userIntent: userIntent ?? "" })
    })
};

// ===== 细纲 =====

export const detailApi = {
  get: (chapterId: string) => req<ChapterDetail>(`/detail/chapters/${chapterId}`),
  generate: (chapterId: string, userIntent?: string, detailMethod?: string, opts?: { cardOnly?: boolean; regenerateCard?: boolean }) =>
    req<{ result: unknown; detail: ChapterDetail }>(`/detail/chapters/${chapterId}/generate`, { method: "POST", body: JSON.stringify({ userIntent: userIntent ?? "", detailMethod: detailMethod ?? "", cardOnly: opts?.cardOnly === true, regenerateCard: opts?.regenerateCard === true }) }),
  confirm: (chapterId: string) =>
    req<{ ok: true; detail: ChapterDetail }>(`/detail/chapters/${chapterId}/confirm`, { method: "POST" }),
  /** 手动保存本章规格（无 AI） */
  updateBrief: (chapterId: string, brief: Partial<ChapterBrief>) =>
    req<{ brief: ChapterBrief; detail: ChapterDetail }>(`/detail/chapters/${chapterId}/brief`, { method: "PATCH", body: JSON.stringify(brief) }),
  updatePlotPoint: (
    id: string,
    patch: Partial<PlotPoint> & {
      foreshadow?: boolean;
      foreshadow_note?: string;
      resolves_foreshadow?: string[];
    }
  ) =>
    req<{ plot_point: PlotPoint }>(`/detail/plot-points/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  addPlotPoint: (chapterId: string, beforePlotPointId?: string) =>
    req<{ plot_point: PlotPoint }>(`/detail/chapters/${chapterId}/plot-points`, { method: "POST", body: JSON.stringify({ before_plot_point_id: beforePlotPointId }) }),
  movePlotPoint: (id: string, dir: 1 | -1) =>
    req<{ plot_point: PlotPoint }>(`/detail/plot-points/${id}/move`, { method: "POST", body: JSON.stringify({ dir }) }),
  removePlotPoint: (id: string) => req<{ ok: true }>(`/detail/plot-points/${id}`, { method: "DELETE" })
};

// ===== 章节分镜细纲（事件分镜）=====

export const storyboardApi = {
  get: (chapterId: string) =>
    req<{
      storyboard: Storyboard | null;
      warnings: string[];
      target_words: number;
      method?: { name: string; config: StoryboardMethodConfig };
    }>(`/storyboards/chapters/${chapterId}`),
  save: (chapterId: string, storyboard: Storyboard, status?: "draft" | "confirmed") =>
    req<{ storyboard: Storyboard; warnings: string[]; method?: { name: string; config: StoryboardMethodConfig } }>(`/storyboards/chapters/${chapterId}`, {
      method: "PATCH",
      body: JSON.stringify({ storyboard, ...(status ? { status } : {}) })
    }),
  generate: (chapterId: string, userIntent?: string, method?: string) =>
    req<{ storyboard: Storyboard; warnings: string[] }>(`/storyboards/chapters/${chapterId}/generate`, {
      method: "POST",
      body: JSON.stringify({ userIntent: userIntent ?? "", ...(method ? { method } : {}) })
    }),
  reanalyze: (chapterId: string) =>
    req<{ storyboard: Storyboard; warnings: string[] }>(`/storyboards/chapters/${chapterId}/reanalyze`, {
      method: "POST",
      body: JSON.stringify({})
    })
};

// ===== 伏笔（只读；写只经由细纲剧情点 API）=====

export const foreshadowsApi = {
  story: (storyId: string) => req<ForeshadowList>(`/foreshadows/story/${storyId}`),
  chapter: (chapterId: string) => req<{ foreshadows: Foreshadow[] }>(`/foreshadows/chapter/${chapterId}`),
  setShelved: (id: string, shelved: boolean) =>
    req<{ ok: true }>(`/foreshadows/${id}`, { method: "PATCH", body: JSON.stringify({ shelved }) }),
  remove: (id: string) => req<{ ok: true }>(`/foreshadows/${id}`, { method: "DELETE" }),
  purgeShelved: (storyId: string) =>
    req<{ ok: true; purged: number }>(`/foreshadows/story/${storyId}`, { method: "DELETE" })
};

// ===== 设置 =====

export const settingsApi = {
  get: () => req<Settings>("/settings"),
  save: (patch: {
    provider?: string;
    providers?: Record<string, { apiKey?: string; baseUrl?: string; model?: string }>;
    temperature?: number;
    perFeature?: { material?: number; planner?: number; chapterOutline?: number; writer?: number; modify?: number; polisher?: number; storyReview?: number; deai?: number; deaiRevise?: number; assistant?: number };
    maxTokens?: Record<string, number>;
    aiWriting?: boolean;
    workflowProvider?: Record<string, string>;
    workflowModel?: Record<string, string>;
    workflowEnabled?: Record<string, boolean>;
    planAsk?: boolean;
    thinking?: Record<string, "auto" | "on" | "off">;
    digestEnabled?: boolean;
    digestCreateCharacters?: boolean;
    autoStoryReview?: boolean;
    globalSkill?: { enabled?: boolean; content?: string };
  }) => req<Settings>("/settings", { method: "PUT", body: JSON.stringify(patch) }),
  test: (provider: string) => req<{ ok: boolean; message: string }>(`/settings/test/${provider}`, { method: "POST" }),
  listModels: (body: { baseUrl: string; apiKey?: string }) =>
    req<{ models: string[] }>("/settings/models", { method: "POST", body: JSON.stringify(body) })
};

// ===== 便签 =====

export type NoteInput = { content?: string; title?: string; scope?: NoteScope; targetId?: string | null; archived?: boolean };

export const notesApi = {
  list: (storyId: string, archived = false) => req<{ notes: Note[] }>(`/notes/story/${storyId}${archived ? "?archived=1" : ""}`),
  listVolume: (volumeId: string) => req<{ notes: Note[] }>(`/notes/volume/${volumeId}`),
  listChapter: (chapterId: string) => req<{ notes: Note[] }>(`/notes/chapter/${chapterId}`),
  create: (storyId: string, content: string, input: NoteInput = {}) =>
    req<{ note: Note }>(`/notes/story/${storyId}`, {
      method: "POST",
      body: JSON.stringify({ content, ...input })
    }),
  createForVolume: (volumeId: string, content: string, title?: string) =>
    req<{ note: Note }>(`/notes/volume/${volumeId}`, {
      method: "POST",
      body: JSON.stringify({ content, title })
    }),
  createForChapter: (chapterId: string, content: string, title?: string) =>
    req<{ note: Note }>(`/notes/chapter/${chapterId}`, {
      method: "POST",
      body: JSON.stringify({ content, title })
    }),
  update: (id: string, patch: NoteInput) =>
    req<{ note: Note }>(`/notes/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  remove: (id: string) => req<{ ok: true }>(`/notes/${id}`, { method: "DELETE" }),
  summarize: (id: string) =>
    req<{ note: Note; title: string }>(`/notes/${id}/summarize`, { method: "POST" })
};

// ===== 导出 / 导入 =====

export interface ImportPreviewResult {
  id: string;
  newProjects: { folder: string; title: string }[];
  conflicts: { folder: string; title: string }[];
}

export const exportImportApi = {
  /** 全量导出：下载所有项目 zip（浏览器触发下载） */
  async exportAll(): Promise<void> {
    const res = await fetch("/api/export-import/export/all");
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error ?? `导出失败 HTTP ${res.status}`);
    }
    await downloadBlob(res, "story-outliner-all");
  },

  /** 单项目导出 */
  async exportStory(id: string): Promise<void> {
    const res = await fetch(`/api/export-import/export/story/${id}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error ?? `导出失败 HTTP ${res.status}`);
    }
    await downloadBlob(res, "story");
  },

  /** 上传 zip 获取导入预览（含冲突提示） */
  async importPreview(file: File): Promise<ImportPreviewResult> {
    const res = await fetch("/api/export-import/import/preview", {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: file
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error ?? `解析失败 HTTP ${res.status}`);
    return data as ImportPreviewResult;
  },

  /** 确认导入（overwrite=true 时同名项目全覆盖） */
  async importApply(id: string, overwrite: boolean): Promise<{ imported: { folder: string; title: string }[]; skipped: { folder: string; title: string }[] }> {
    const data = await req<{ imported: { folder: string; title: string }[]; skipped: { folder: string; title: string }[] }>("/export-import/import/apply", {
      method: "POST",
      body: JSON.stringify({ id, overwrite })
    });
    return data;
  }
};

/** 正文导出（成稿整本，供阅读/投稿；与 zip 备份不同） */
export const manuscriptApi = {
  stats: (storyId: string) =>
    req<{ title: string; totalChapters: number; written: number; locked: number; words: number }>(
      `/export-import/export/manuscript/${storyId}?stats=1`
    ),
  async download(storyId: string, scope: "written" | "locked", format: "txt" | "md"): Promise<void> {
    const res = await fetch(
      `/api/export-import/export/manuscript/${storyId}?scope=${scope}&format=${format}`
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error ?? `导出失败 HTTP ${res.status}`);
    }
    await downloadBlob(res, "正文");
  }
};

async function downloadBlob(res: Response, prefix: string): Promise<void> {
  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = disposition.match(/filename="?([^";]+)"?/);
  const filename = match?.[1] ?? `${prefix}-${Date.now()}.zip`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = decodeURIComponent(filename);
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ===== 资料起稿（材料/分析/落库）=====

export const materialsApi = {
  list: (storyId: string) => req<MaterialsIndex>(`/materials/story/${storyId}`),
  file: (storyId: string, fileId: string) => req<{ fileId: string; content: string; markers: { line: number; title: string }[] }>(`/materials/story/${storyId}?file=${encodeURIComponent(fileId)}`),
  add: (storyId: string, payload: { name: string; content: string; category?: string; kind?: "paste" | "upload" }) =>
    req<{ added: MaterialFile[]; index: MaterialsIndex }>(`/materials/story/${storyId}`, { method: "POST", body: JSON.stringify(payload) }),
  addMany: (storyId: string, files: { name: string; content: string; category?: string }[]) =>
    req<{ added: MaterialFile[]; index: MaterialsIndex }>(`/materials/story/${storyId}`, { method: "POST", body: JSON.stringify({ files }) }),
  uploadDocx: async (storyId: string, file: File) => {
    const res = await fetch(`/api/materials/story/${storyId}/docx?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error ?? "docx 上传失败");
    return data as { added: MaterialFile };
  },
  patch: (storyId: string, body: { fileId?: string; patch?: { name?: string; category?: string }; order?: string[] }) =>
    req<{ index: MaterialsIndex }>(`/materials/story/${storyId}`, { method: "PATCH", body: JSON.stringify(body) }),
  remove: (storyId: string, fileId: string) =>
    req<{ ok: true; index: MaterialsIndex }>(`/materials/story/${storyId}`, { method: "DELETE", body: JSON.stringify({ fileId }) }),
  analysis: (storyId: string) => req<{ analysis: AnalysisState | null }>(`/materials/story/${storyId}/analyze`),
  runAnalysis: (storyId: string, mode: "quick" | "faithful") =>
    req<{ analysis: AnalysisState }>(`/materials/story/${storyId}/analyze`, { method: "POST", body: JSON.stringify({ mode }) }),
  resetAnalysis: (storyId: string) => req<{ ok: true }>(`/materials/story/${storyId}/analyze`, { method: "DELETE" }),
  land: (storyId: string) =>
    req<{ ok: true; result: { chaptersCreated: number; contentSaved: number; charactersAdded: number; flowPoints: number; foreshadowsAdded: number; notes: string[] } }>(`/materials/story/${storyId}/land`, { method: "POST" })
};

// ===== 故事线（多线规划）=====

export interface StorylineInput {
  name?: string;
  kind?: "主线" | "支线";
  desc?: string;
  characters?: string[];
  goal?: string;
  state?: "进行中" | "已收束" | "搁置";
  vol_from?: number;
  vol_to?: number | null;
}

export const storylineApi = {
  list: (storyId: string) => req<StorylineList>(`/storylines/story/${storyId}`),
  add: (storyId: string, input: StorylineInput) =>
    req<{ storyline: Storyline }>(`/storylines/story/${storyId}`, { method: "POST", body: JSON.stringify(input) }),
  patch: (lineId: string, input: StorylineInput) =>
    req<{ storyline: Storyline }>(`/storylines/${lineId}`, { method: "PATCH", body: JSON.stringify(input) }),
  remove: (lineId: string) => req<{ ok: true }>(`/storylines/${lineId}`, { method: "DELETE" }),
  /** 按正文归纳本章各线进展（prose 覆盖打底） */
  chronicle: (storyId: string, chapterId: string) =>
    req<{ ok: true; updated: number; lines: string; note?: string }>(`/storylines/story/${storyId}/chronicle/chapters/${chapterId}`, { method: "POST" })
};

// ===== 定稿归纳（章剧情摘要/人物/线/伏笔候选）=====

export interface DigestResult {
  chapter_summary: string;
  characters_updated: number;
  characters_created?: number;
  created_names?: string[];
  suspects?: { name: string; maybe_same_as: string }[];
  /** 只出现一次/戏份极少、已建卡但建议确认是否保留的新人物名 */
  minor_characters?: string[];
  unknown_names: string[];
  lines_updated: number;
  candidates: { id: string; chapter_id: string; hint: string }[];
}

export const digestApi = {
  run: (chapterId: string) => req<{ ok: true; result: DigestResult }>(`/chapters/${chapterId}/digest`, { method: "POST" })
};

// ===== 正文伏笔候选（待确认）=====

export const pendingForeshadowApi = {
  story: (storyId: string) => req<{ candidates: import("../types").PendingForeshadow[] }>(`/foreshadows/story/${storyId}/pending`),
  confirm: (pendingId: string) => req<{ ok: true }>(`/foreshadows/pending/${pendingId}`, { method: "POST" }),
  ignore: (pendingId: string) => req<{ ok: true }>(`/foreshadows/pending/${pendingId}`, { method: "DELETE" })
};

// ===== 创作引导问答（生成前需求澄清）=====

export interface PlanQuestion { id: string; type: "open" | "choice"; question: string; choices: string[]; }
export interface PlanAskResult { done: boolean; question?: PlanQuestion; context_summary?: string; error?: string; }
export interface PlanTurn { role: "ai" | "user"; text: string; }

export const planApi = {
  ask: (storyId: string, payload: { kind: "outline" | "volume" | "detail"; volumeId?: string; chapterId?: string; asked: number; transcript: PlanTurn[] }) =>
    req<PlanAskResult>(`/plan/ask/${storyId}`, { method: "POST", body: JSON.stringify(payload) })
};

// ===== 运行时任务（顶部工作指示条）=====

export interface JobInfo {
  id: string;
  kind: string;
  storyId: string;
  volumeId?: string;
  chapterId?: string;
  label: string;
  /** 同一 kind 下的细分子动作（review_revise / digest 等）；旧服务端可省略 */
  action?: string;
  workflow: string;
  model: string;
  startedAt: number;
  /** 已被用户请求中断（任务收尾前） */
  aborting?: boolean;
  /** 批量任务进度（当前章/总章数） */
  progress?: { current: number; total: number; chapterNo?: number; chapterTitle?: string };
}

export const jobsApi = {
  list: () => req<{ jobs: JobInfo[]; now: number }>("/jobs"),
  /** 中断一个正在运行的任务（AI 推理立刻取消） */
  abort: (id: string) => req<{ ok: boolean; job?: JobInfo }>(`/jobs/${encodeURIComponent(id)}/abort`, { method: "POST" })
};

export const workApi = {
  list: (limit = 50) => req<{ runs: WorkRun[] }>(`/work/runs?limit=${limit}`),
  get: (id: string) => req<{ run: WorkRun }>(`/work/runs/${encodeURIComponent(id)}`),
  abort: (id: string) => req<{ ok: true }>(`/work/runs/${encodeURIComponent(id)}/abort`, { method: "POST" })
};

export const assistantApi = {
  get: (storyId: string) => req<AssistantChatResponse>(`/stories/${encodeURIComponent(storyId)}/assistant`),
  send: (storyId: string, message: string) => req<AssistantChatResponse>(`/stories/${encodeURIComponent(storyId)}/assistant`, {
    method: "POST",
    body: JSON.stringify({ message })
  }),
  confirm: (storyId: string, pendingId: string) => req<AssistantChatResponse>(`/stories/${encodeURIComponent(storyId)}/assistant/confirm`, {
    method: "POST",
    body: JSON.stringify({ pendingId })
  }),
  cancel: (storyId: string, pendingId: string) => req<AssistantChatResponse>(`/stories/${encodeURIComponent(storyId)}/assistant/cancel`, {
    method: "POST",
    body: JSON.stringify({ pendingId })
  })
};

// ===== AI 请求日志（token 消耗统计）=====

export interface AILogRecord {
  ts: number;
  workflow: string;
  jobId?: string;
  storyId?: string;
  provider: string;
  model: string;
  durationMs: number;
  ok: boolean;
  aborted?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cachedTokens?: number;
  /** 输出吞吐量（tok/s） */
  tps?: number;
  error?: string;
}

export interface AILogSummary {
  calls: number;
  ok: number;
  failed: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  totalMs: number;
  tps: number;
}

export const aiLogsApi = {
  list: (opts: { limit?: number; workflow?: string; storyId?: string; since?: number; until?: number } = {}) => {
    const q = new URLSearchParams();
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.workflow) q.set("workflow", opts.workflow);
    if (opts.storyId) q.set("storyId", opts.storyId);
    if (opts.since) q.set("since", String(opts.since));
    if (opts.until) q.set("until", String(opts.until));
    const qs = q.toString();
    return req<{ records: AILogRecord[]; summary: AILogSummary; now: number }>(`/ai-logs${qs ? "?" + qs : ""}`);
  }
};
