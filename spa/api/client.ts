import type {
  AnalysisState, Chapter, ChapterDetail, Foreshadow, ForeshadowList, MaterialFile, MaterialsIndex, Note, NoteScope, OutlineTree, PlotPoint, Settings, Story, StoryDetail, StoryQuestion, Storyline, StorylineList, Volume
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

// ===== 大纲 =====

export const outlineApi = {
  tree: (storyId: string) => req<OutlineTree>(`/outline/story/${storyId}`),
  generate: (storyId: string, userIntent?: string) =>
    req<{ result: unknown; tree: OutlineTree }>(`/outline/story/${storyId}/generate`, { method: "POST", body: JSON.stringify({ userIntent: userIntent ?? "" }) }),
  confirm: (storyId: string) => req<{ ok: true; tree: OutlineTree }>(`/outline/story/${storyId}/confirm`, { method: "POST" }),
  updateVolume: (id: string, patch: Partial<Volume>) =>
    req<{ volume: Volume }>(`/outline/volumes/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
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
    req<{ ok: true; storyId: string; notesMoved?: number; foreshadowsShelved?: number }>(`/outline/chapters/${id}`, { method: "DELETE" }),
  addChapter: (storyId: string, input: { volumeId?: string; title: string; attributes?: string[]; summary?: string; word_target?: number; before_chapter_no?: number }) =>
    req<{ chapter: Chapter; tree: OutlineTree }>(`/outline/story/${storyId}/chapters`, { method: "POST", body: JSON.stringify(input) }),
  addVolume: (storyId: string, input?: { title?: string }) =>
    req<{ volume: Volume; tree: OutlineTree }>(`/outline/story/${storyId}/volumes`, { method: "POST", body: JSON.stringify(input ?? {}) })
};

// ===== 细纲 =====

export const detailApi = {
  get: (chapterId: string) => req<ChapterDetail>(`/detail/chapters/${chapterId}`),
  generate: (chapterId: string, userIntent?: string, detailMethod?: string) =>
    req<{ result: unknown; detail: ChapterDetail }>(`/detail/chapters/${chapterId}/generate`, { method: "POST", body: JSON.stringify({ userIntent: userIntent ?? "", detailMethod: detailMethod ?? "" }) }),
  confirm: (chapterId: string) =>
    req<{ ok: true; detail: ChapterDetail }>(`/detail/chapters/${chapterId}/confirm`, { method: "POST" }),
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
    perFeature?: { planner?: number; writer?: number; reviewer?: number; polisher?: number; learner?: number };
    maxTokens?: Record<string, number>;
    aiWriting?: boolean;
    workflowProvider?: Record<string, string>;
    workflowEnabled?: Record<string, boolean>;
    planAsk?: boolean;
    thinking?: Record<string, "auto" | "on" | "off">;
    digestEnabled?: boolean;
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
  workflow: string;
  model: string;
  startedAt: number;
}

export const jobsApi = {
  list: () => req<{ jobs: JobInfo[]; now: number }>("/jobs")
};
