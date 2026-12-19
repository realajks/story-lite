"use client";

import { useEffect, useRef, useState } from "react";
import { exportImportApi } from "../api/client";
import ExportManuscriptDialog from "./ExportManuscriptDialog";

/**
 * 设计稿导入/导出（固定模板 Markdown）：
 * 上传/粘贴 → 解析预览 → 勾选 AI 补全项 → 后台导入（可关页面）
 * 导出：把当前故事的卷章/环节还原成同一模板，便于外部修改后再导入。
 */

interface Preview {
  token: string;
  mode?: "volumes" | "collection" | "single";
  parsed_by?: "rules" | "ai";
  rule_error?: string;
  title: string;
  meta: { type?: string; structure?: string; time_span?: string; core_characters?: string; core_theme?: string };
  totals: { volumes: number; chapters: number; beats: number; extras: number };
  volumes: { vol_no: number; title: string; chapter_from: number; chapter_to: number; chapter_count: number; beats: number; function_preview: string }[];
  gaps: string[];
}

interface Report {
  status: "running" | "done" | "failed";
  counts: { volumes: number; chapters: number; characters: number; storylines: number; details: number; synopsis: number; attributes: number };
  warnings: string[];
  gaps: string[];
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

interface JobInfo {
  label: string;
  progress?: { current: number; total: number; chapterNo?: number; chapterTitle?: string };
}

export default function DesignStudioPanel({
  storyId,
  storyTitle,
  hasStructure,
  onChanged
}: {
  storyId: string;
  storyTitle?: string;
  /** 当前故事是否已有卷章（导入会清空、旧目录留档） */
  hasStructure: boolean;
  onChanged: () => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [parsing, setParsing] = useState(false);
  const [msg, setMsg] = useState<{ kind: "info" | "error" | "success" | "warn"; text: string } | null>(null);
  const [options, setOptions] = useState({ aiCharacters: true, aiStorylines: true, aiAttributes: true, aiVolumeSynopsis: true, buildDetails: true, splitChapters: true });
  const [running, setRunning] = useState(false);
  const [job, setJob] = useState<JobInfo | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [expBusy, setExpBusy] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  // 进入时读取上次导入结果
  useEffect(() => {
    void fetch(`/api/design/status?storyId=${storyId}`).then((r) => r.json()).then((d) => {
      setReport(d.report ?? null);
      if (d.job) { setRunning(true); setJob(d.job); }
    }).catch(() => { /* ignore */ });
  }, [storyId]);

  const startPolling = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(async () => {
      try {
        const d = await fetch(`/api/design/status?storyId=${storyId}`).then((r) => r.json()) as { report?: Report; job?: JobInfo };
        setReport(d.report ?? null);
        setJob(d.job ?? null);
        if (!d.job || d.report?.status !== "running") {
          setRunning(false);
          if (d.report && d.report.status !== "running") {
            if (timer.current) clearInterval(timer.current);
            await onChanged();
          }
        }
      } catch { /* 下次再试 */ }
    }, 3000);
  };

  const pickFile = async (f: File) => {
    setFileName(f.name);
    setMsg(null);
    try {
      const t = await f.text();
      if (!t.trim()) throw new Error("文件是空的");
      setText(t);
      setPreview(null);
      setMsg({ kind: "info", text: `已读取「${f.name}」（${t.length.toLocaleString()} 字符），点「解析预览」继续。` });
    } catch (e) {
      setMsg({ kind: "error", text: `读取失败：${(e as Error).message}` });
    }
  };

  const parse = async () => {
    if (!text.trim()) { setMsg({ kind: "error", text: "请先上传或粘贴设计稿 Markdown。" }); return; }
    setParsing(true);
    setMsg(null);
    try {
      const res = await fetch("/api/design/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, name: fileName })
      });
      const d = await res.json().catch(() => ({})) as Preview & { error?: string };
      if (!res.ok) throw new Error(d.error ?? "解析失败");
      setPreview(d);
      const by = d.parsed_by === "ai" ? "AI 解析" : "规则解析";
      if (d.mode === "collection") {
        setOptions((o) => ({ ...o, aiStorylines: false, aiVolumeSynopsis: false, buildDetails: false, splitChapters: true }));
        setMsg({ kind: "success", text: `${by}成功：短篇集 ${d.totals.volumes} 篇（每篇将成一卷，导入时拆章）。` });
      } else if (d.mode === "single") {
        setOptions((o) => ({ ...o, aiStorylines: false, buildDetails: false, splitChapters: true }));
        setMsg({ kind: "success", text: `${by}成功：单篇故事（导入时拆成 3–6 章）。` });
      } else {
        setMsg({ kind: "success", text: `${by}成功：${d.totals.volumes} 卷 / ${d.totals.chapters} 章 / ${d.totals.beats} 个环节。` });
      }
      if (d.rule_error) setMsg({ kind: "info", text: `规则解析没认出来，已用 AI 提取（${d.rule_error}）。请核对识别结果。` });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setParsing(false);
    }
  };

  const apply = async () => {
    if (!preview) return;
    if (hasStructure && !window.confirm(
      `当前故事已有卷章结构。导入会清空现有卷/章（旧目录自动留档可回滚，但正文也会一起移走）。\n\n确定覆盖导入？`
    )) return;
    setRunning(true);
    setJob(null);
    setReport(null);
    setMsg({ kind: "info", text: "导入已启动：在后台执行，可关闭本页或切换页面，进度见顶部指示灯。" });
    try {
      const res = await fetch("/api/design/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storyId, token: preview.token, replace: hasStructure, options })
      });
      const d = await res.json().catch(() => ({})) as { error?: string; jobId?: string; needReplace?: boolean };
      if (!res.ok) {
        if (d.needReplace) throw new Error("当前故事已有卷章，请确认覆盖后重试（勾选「覆盖现有结构」）");
        throw new Error(d.error ?? "导入启动失败");
      }
      startPolling();
    } catch (e) {
      setRunning(false);
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const exportDoc = async (download: boolean) => {
    setExpBusy(true);
    try {
      const url = `/api/design/export?storyId=${storyId}${download ? "&download=1" : ""}`;
      if (download) {
        const a = document.createElement("a");
        a.href = url;
        a.download = "";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setMsg({ kind: "success", text: "已开始下载设计稿 Markdown。" });
      } else {
        const t = await fetch(url).then((r) => r.text());
        setText(t);
        setPreview(null);
        setFileName("（当前故事导出）");
        setMsg({ kind: "info", text: "已把当前故事导出到上方输入框，可直接修改后重新解析导入。" });
      }
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setExpBusy(false);
    }
  };

  const toggle = (k: keyof typeof options) => setOptions((o) => ({ ...o, [k]: !o[k] }));

  const exportZip = async () => {
    setZipBusy(true);
    try {
      await exportImportApi.exportStory(storyId);
      setMsg({ kind: "success", text: "项目 zip 已开始下载（备份 / 迁移用）。" });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message || "导出项目失败" });
    } finally {
      setZipBusy(false);
    }
  };

  return (
    <div className="content">
      <h2 style={{ fontSize: 17, marginBottom: 6 }}>📥 设计稿 · 导入 / 导出</h2>
      <div className="card-sub" style={{ marginBottom: 12 }}>
        固定模板：文件头五项（类型/结构/时间跨度/核心人物/核心主题）+ 每卷「## 第X卷：卷名（第A—B章）」与章表 + 「# 附录」里每章「### 第N章《章名》」「#### 环节N」细纲。
        导入会建卷章、转剧情点、起草角色与故事线；导出可把当前故事还原成同一模板，改完再导入。AI 解析与导入时的 AI 补全统一使用独立的「资料分析」工作流模型，可在 AI 设置中单独配置。
      </div>

      {msg && <div className={`notice ${msg.kind}`} style={{ whiteSpace: "pre-line" }}>{msg.text}</div>}

      <div className="card">
        <div className="card-title">📦 项目导出</div>
        <div className="card-sub">
          导出成稿正文（txt / markdown，适合投稿和外部排版）或导出项目 zip（备份 / 迁移）。其他页面不再显示这两个入口。
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <button className="btn primary" onClick={() => setExportOpen(true)} title="把整本已写正文导出为 txt / markdown">
            📖 导出正文
          </button>
          <button className="btn" onClick={() => void exportZip()} disabled={zipBusy} title="导出此项目为 zip（备份 / 迁移用，不是成稿）">
            {zipBusy ? "导出中…" : "导出项目"}
          </button>
          <span className="ed-stat">正文导出按卷 → 章顺序；项目导出包含故事数据与设置，用于备份或迁移。</span>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          ① 选择或粘贴设计稿
          <span style={{ flex: 1 }} />
          <button className="btn sm" onClick={() => fileRef.current?.click()}>📄 选择 .md 文件</button>
          <input
            ref={fileRef}
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            style={{ display: "none" }}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void pickFile(f); e.target.value = ""; }}
          />
        </div>
        {fileName && <div className="card-sub">当前文件：{fileName}</div>}
        <textarea
          value={text}
          onChange={(e) => { setText(e.target.value); setPreview(null); }}
          placeholder="把设计稿 Markdown 粘贴到这里（或上面的「选择 .md 文件」）。"
          style={{ minHeight: 180, fontFamily: "ui-monospace, monospace", fontSize: 12 }}
        />
        <div style={{ display: "flex", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
          <button className="btn primary" onClick={() => void parse()} disabled={parsing || running || !text.trim()}>
            {parsing ? "解析中…" : "🔍 解析预览"}
          </button>
          <button className="btn" onClick={() => void exportDoc(true)} disabled={expBusy || !hasStructure}>
            {expBusy ? "导出中…" : "⬇ 导出当前故事为设计稿"}
          </button>
          <button className="btn" onClick={() => void exportDoc(false)} disabled={expBusy || !hasStructure} title="把导出的 Markdown 放到上方输入框，便于直接改">
            ↪ 导出到编辑框
          </button>
          {!hasStructure && <span className="card-sub" style={{ margin: 0, alignSelf: "center" }}>（当前故事还没有卷章，暂无可导出内容）</span>}
        </div>
      </div>

      {preview && (
        <div className="card">
          <div className="card-title">② 解析预览 · 《{preview.title}》</div>
          <div className="card-sub" style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
            {preview.mode === "collection"
              ? <span>短篇集：{preview.totals.volumes} 篇（每篇一卷，导入时拆章）</span>
              : preview.mode === "single"
                ? <span>单篇故事：导入时拆成 3–6 章</span>
                : <span>{preview.totals.volumes} 卷 / {preview.totals.chapters} 章 / {preview.totals.beats} 个环节</span>}
            {preview.meta.type && <span>类型：{preview.meta.type}</span>}
            {preview.meta.structure && <span>结构：{preview.meta.structure}</span>}
            {preview.meta.core_characters && <span>核心人物：{preview.meta.core_characters}</span>}
          </div>
          <table style={{ width: "100%", fontSize: 13, marginTop: 8 }}>
            <thead>
              <tr style={{ color: "var(--text-faint)", textAlign: "left" }}>
                <th>{preview.mode === "collection" ? "篇" : "卷"}</th><th>名称</th><th>章范围</th><th>章数</th><th>环节</th>
              </tr>
            </thead>
            <tbody>
              {preview.volumes.map((v) => (
                <tr key={v.vol_no}>
                  <td>第 {v.vol_no} {preview.mode === "collection" ? "篇" : "卷"}</td>
                  <td>{v.title}</td>
                  <td>{preview.mode === "collection" ? "导入时拆章" : `${v.chapter_from}–${v.chapter_to}`}</td>
                  <td>{v.chapter_count}</td>
                  <td>{v.beats}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.gaps.length > 0 && (
            <div className="notice warn" style={{ marginTop: 10 }}>
              <b>检测到缺口（导入后需补）</b>
              <div style={{ whiteSpace: "pre-line" }}>{preview.gaps.join("\n")}</div>
            </div>
          )}

          <div className="card-title" style={{ fontSize: 13, marginTop: 12 }}>③ 导入选项</div>
          <div style={{ display: "grid", gap: 6, fontSize: 13 }}>
            {([
              ...(preview.mode === "collection"
                ? [["splitChapters", "短篇集：让 AI 把每篇拆成 3–6 章（按篇字数分配）"] as [keyof typeof options, string]]
                : []),
              ["aiCharacters", "AI 起草角色卡（身份/动机/关系，标注待校订）"],
              ["aiStorylines", "AI 归纳故事线（主线+支线，含活跃卷范围）"],
              ["aiAttributes", "AI 推断章节属性标签（开端/冲突/高潮…）"],
              ["aiVolumeSynopsis", `AI 合成卷总纲（${preview.totals.volumes} 卷 × 2000–3500 字，较慢）`],
              ["buildDetails", `附录转剧情点 + 本章规格（${preview.totals.beats} 个环节，最慢）`]
            ] as [keyof typeof options, string][]).map(([k, label]) => (
              <label key={k} style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
                <input type="checkbox" style={{ width: "auto", marginTop: 3 }} checked={options[k]} onChange={() => toggle(k)} />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <div style={{ display: "flex", gap: 10, marginTop: 12, alignItems: "center" }}>
            <button className="btn primary" onClick={() => void apply()} disabled={running}>
              {running ? "导入中…" : hasStructure ? "⚠ 覆盖导入" : "开始导入"}
            </button>
            {hasStructure && <span className="card-sub" style={{ margin: 0 }}>当前故事已有卷章：导入会清空现有结构（旧目录留档）。</span>}
          </div>
        </div>
      )}

      {running && (
        <div className="card">
          <div className="card-title">导入进行中</div>
          <div className="notice info" style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <span className="spinner" />
            <div>
              {job?.progress
                ? `${job.label}（${job.progress.current}/${job.progress.total}）`
                : job?.label ?? "准备中…"}
              <div style={{ fontSize: 12, marginTop: 4 }}>任务在服务端执行，可关闭页面/切换标签；进度也可看顶部指示灯。</div>
            </div>
          </div>
        </div>
      )}

      {report && report.status !== "running" && (
        <div className="card">
          <div className="card-title">
            ④ 导入结果
            <span style={{ flex: 1 }} />
            <span className={`badge ${report.status === "done" ? "confirmed" : "draft"}`}>{report.status === "done" ? "完成" : "失败"}</span>
          </div>
          {report.error && <div className="notice error" style={{ whiteSpace: "pre-line" }}>{report.error}</div>}
          <div className="card-sub" style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
            <span>卷 {report.counts.volumes}</span>
            <span>章 {report.counts.chapters}</span>
            <span>角色 {report.counts.characters}</span>
            <span>故事线 {report.counts.storylines}</span>
            <span>卷总纲 {report.counts.synopsis}</span>
            <span>细纲 {report.counts.details}</span>
            <span>属性 {report.counts.attributes}</span>
          </div>
          {report.warnings.length > 0 && (
            <div className="notice warn" style={{ whiteSpace: "pre-line" }}>
              <b>提醒</b>
              {"\n" + report.warnings.join("\n")}
            </div>
          )}
          {report.gaps.length > 0 && (
            <div className="notice info" style={{ whiteSpace: "pre-line" }}>
              <b>导入后建议补的缺口</b>
              {"\n" + report.gaps.join("\n")}
            </div>
          )}
        </div>
      )}
      {exportOpen && (
        <ExportManuscriptDialog
          storyId={storyId}
          storyTitle={storyTitle || ""}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  );
}