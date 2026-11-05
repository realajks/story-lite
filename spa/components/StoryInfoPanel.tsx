import { useEffect, useState } from "react";
import { storyApi } from "../api/client";
import type { Story, StoryDetail } from "../types";
import StorylineMini from "./StorylineMini";

export default function StoryInfoPanel({
  detail,
  onChanged
}: {
  detail: StoryDetail;
  onChanged: () => Promise<void>;
}) {
  const story = detail.story;
  const [form, setForm] = useState<Story>(story);
  const [charactersText, setCharactersText] = useState(
    story.characters.map((c) => `${c.name}|${c.role}|${c.note}`).join("\n")
  );
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [qMsg, setQMsg] = useState("");
  const [qBusy, setQBusy] = useState(false);
  const [genres, setGenres] = useState<string[]>([]);
  const [methods, setMethods] = useState<string[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});

  const save = async () => {
    setSaving(true);
    setMsg("");
    try {
      const characters = charactersText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const [name, role = "", note = ""] = l.split("|");
          return { name: name.trim(), role: role.trim(), note: note.trim() };
        });
      const input = {
        title: form.title,
        genre: form.genre,
        style: form.style,
        core_idea: form.core_idea,
        story_brief: form.story_brief ?? "",
        characters,
        ending: form.ending,
        volume_idea: form.volume_idea,
        story_notes: form.story_notes,
        story_template: form.story_template || "",
        detail_method: form.detail_method || "",
        architecture: form.architecture
      };
      await storyApi.update(story.id, input);
      setMsg("已保存 ✓");
      await onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    fetch("/api/genres").then((r) => r.json()).then((d) => setGenres(d.genres ?? [])).catch(() => { /* ignore */ });
    fetch("/api/detail-methods").then((r) => r.json()).then((d) => setMethods(d.methods ?? [])).catch(() => { /* ignore */ });
  }, []);

  const isSimple = story.mode === "simple";
  const toggleMode = async () => {
    try {
      await storyApi.update(story.id, { mode: isSimple ? "full" : "simple" });
      await onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const generateQuestions = async () => {
    setQBusy(true);
    setQMsg("");
    try {
      const r = await storyApi.generateQuestions(story.id);
      setQMsg(r.note ?? (r.ready ? "信息已足够，可以直接生成大纲了。" : ""));
      if (r.questions?.length) setQMsg(`AI 提出 ${r.questions.length} 个问题，请在下面补充。`);
      await onChanged();
    } catch (e) {
      setQMsg(`引导提问失败：${(e as Error).message}`);
    } finally {
      setQBusy(false);
    }
  };

  const submitAnswer = async (qid: string) => {
    const answer = (answers[qid] ?? "").trim();
    if (!answer) return;
    try {
      await storyApi.answerQuestion(story.id, qid, answer);
      await onChanged();
    } catch (e) {
      setQMsg((e as Error).message);
    }
  };

  const pending = (detail.questions ?? []).filter((q) => !q.answered);
  const answered = (detail.questions ?? []).filter((q) => q.answered);

  const f = (key: keyof Story) => ({
    value: String(form[key] ?? ""),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setForm({ ...form, [key]: e.target.value })
  });

  return (
    <div>
      {msg && <div className="notice success">{msg}</div>}
      {qMsg && <div className="notice info">{qMsg}</div>}

      <div className="card">
        <div className="card-title">
          基本信息
          <span style={{ flex: 1 }} />
          <span style={{ fontSize: 12, fontWeight: 400, color: "var(--text-dim)", marginRight: 8 }}>
            {isSimple ? "✨ 简易模式" : "📋 完整模式"}
          </span>
          <button className="btn sm" onClick={() => void toggleMode()}>
            {isSimple ? "⚙️ 更多设置（切完整模式）" : "✨ 简化界面（切简易模式）"}
          </button>
        </div>
        {isSimple && (
          <div className="card-sub" style={{ marginTop: 0, marginBottom: 10, fontSize: 12 }}>
            简易模式：只需填「暂定名 / 题材 / 核心创意」即可开始，AI 会替你补其余设定（草稿里标注假设）。
            想填架构/结局/分卷/故事线等，点右上「切完整模式」——切来切去不丢任何内容。
          </div>
        )}
        <label className="field">
          <span className="label">🏷️ 故事暂定名</span>
          <input type="text" {...f("title")} placeholder="例如：星际邮差" />
        </label>
        <div className="row">
          <label className="field">
            <span className="label">🎭 题材 / 类型</span>
            <input type="text" {...f("genre")} placeholder="例如：科幻 / 都市 / 玄幻…" />
          </label>
          {!isSimple && (
            <>
              <label className="field">
                <span className="label">🎨 风格基调</span>
                <input type="text" {...f("style")} placeholder="例如：轻松诙谐 / 严肃沉重 / 快节奏…" />
              </label>
              <label className="field">
                <span className="label">🗂️ 故事模板（大纲/细纲结构指导）</span>
                <select {...f("story_template")}>
                  <option value="">自动（按题材命中，兜底通用）</option>
                  {genres.map((g) => <option key={g} value={g}>{g === "通用" ? "通用" : g}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="label">📋 细纲方法论（生成章节细纲的规划风格）</span>
                <select {...f("detail_method")}>
                  <option value="">默认（细纲通用模版）</option>
                  {methods.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </label>
            </>
          )}
        </div>
        {!isSimple && (
          <>
            <div className="row">
              <label className="field">
                <span className="label">🧱 结构架构</span>
                <select value={form.architecture ?? "volumes"} onChange={f("architecture").onChange}>
                  <option value="volumes">卷/章架构（分卷，适合长篇）</option>
                  <option value="chapters">单一章节架构（只有章，无卷）</option>
                  <option value="flow">整篇架构（不分章，单文档，适合短篇）</option>
                </select>
              </label>
            </div>
            <div className="card-sub" style={{ fontSize: 12, marginTop: -6 }}>
              架构决定大纲/细纲怎么规划与界面怎么展示：卷/章=分卷分章；单一章节=平铺章节列表；整篇=一个连续文档（规划只给整体结构）。
              已生成内容后切换：整篇↔章节 可无损切换（整篇=一个隐藏章），↔卷/章 也可切换（章节即第 1 卷）。
              <br />
              全书字数不在故事层设定：进入各卷后按「本卷总目标字数 / 本卷每章默认字数 / 计划章数」规划篇幅即可。
            </div>
          </>
        )}
        <label className="field">
          <span className="label">⚡ 核心创意</span>
          <textarea {...f("core_idea")} placeholder="故事的⚡ 核心创意 / 金手指 / 最有趣的点" />
        </label>
        <label className="field">
          <span className="label">📖 总体剧情梗概（可选，AI 规划的重要参考）</span>
          <textarea
            {...f("story_brief")}
            placeholder={
              "按你脑子里构想的剧情走向写一段（几百字内），AI 生成大纲/卷章纲时会优先顺着它推演：\n" +
              "· 先发生什么、后发生什么（阶段/大事件顺序）\n" +
              "· 几条故事线大概怎么交织、哪条线先爆\n" +
              "· 人物关系怎么变化、关键场景/转折\n\n" +
              "没想全没关系，写你确定的部分；细节设定进下方「设定与红线」。"
            }
            style={{ minHeight: 130 }}
          />
        </label>
        {!isSimple && (
        <div style={{ marginTop: 12, padding: "10px 12px", border: "1px dashed var(--border)", borderRadius: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>🧵 贯穿全书的故事线（多线规划）</div>
          <div className="card-sub" style={{ marginTop: 0, marginBottom: 8 }}>
            筹划多线故事：在这里建**贯穿全书/跨卷**的故事线（可填起止卷范围：留空结束卷 = 延伸到最后一卷）。
            只在某一卷推进的短线，到该卷总纲页新建更顺手。生成章纲/细纲时按线推演，各线进度在侧栏「🧵 故事管理」全局面板跟踪统计。
          </div>
          <StorylineMini storyId={story.id} />
        </div>
        )}
        <label className="field">
          <span className="label">📝 设定与红线（可选，AI 每次规划严格遵守）</span>
          <textarea
            {...f("story_notes")}
            placeholder={
              "作者定下的规矩与重要事实，AI 每次生成大纲/细纲都会作为最高优先级参考、绝不违背：\n" +
              "· 红线（绝对不能出现的情节）：如 绝对没有第三者插足\n" +
              "· 一开始就锁死的事实与信息差：如 某角色已死，但 A 知道 B 不知道\n" +
              "· 世界观规则、金手指边界、人设死规定\n" +
              "· 还没想好但想说的碎片想法也可以写，AI 会尽量采纳融合，不会丢弃"
            }
            style={{ minHeight: 120 }}
          />
        </label>
        {!isSimple && (
          <label className="field">
            <span className="label">🏁 故事结局（预定方向，防止烂尾）</span>
            <textarea {...f("ending")} placeholder="例如：主角最终放下执念，与家人和解" />
          </label>
        )}
        <label className="field">
          <span className="label">👥 主要人物（每行一个：名字|身份/角色|备注）</span>
          <textarea
            value={charactersText}
            onChange={(e) => setCharactersText(e.target.value)}
            placeholder={"林晓|主角|普通上班族，意外获得能力\n老周|重要配角|主角的师父/领路人"}
            style={{ minHeight: 90 }}
          />
        </label>
        {!isSimple && (
          <label className="field">
            <span className="label">📚 分卷想法（可选）</span>
            <textarea {...f("volume_idea")} placeholder="例如：前三卷是学院篇，后两卷是战争篇" style={{ minHeight: 50 }} />
          </label>
        )}
        <div style={{ display: "flex", gap: 10 }}>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? "保存中…" : "保存信息"}
          </button>
          <button className="btn" onClick={generateQuestions} disabled={qBusy}>
            {qBusy ? "AI 思考中…" : "AI 引导提问（补齐缺漏）"}
          </button>
        </div>
        <div className="card-sub" style={{ marginTop: 10 }}>
          {isSimple
            ? "信息保存后即可去「大纲总览」生成大纲；引导提问会自动帮你补齐缺漏（题材/核心创意缺一不可）。"
            : "信息保存后，若「引导提问」判断信息不足会给出问题；补完即可去「大纲总览」生成大纲。"}
        </div>
      </div>

      {detail.questions.length > 0 && (
        <div className="card">
          <div className="card-title">引导提问记录</div>
          {pending.map((q) => (
            <div key={q.id} style={{ marginBottom: 12, border: "1px solid var(--border)", borderRadius: 6, padding: 10 }}>
              <div style={{ fontSize: 13, marginBottom: 6 }}>{q.question}</div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  type="text"
                  value={answers[q.id] ?? ""}
                  onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                  placeholder="你的回答…"
                />
                <button className="btn sm primary" onClick={() => void submitAnswer(q.id)}>提交</button>
              </div>
            </div>
          ))}
          {answered.length > 0 && (
            <div className="card-sub">
              <details>
                <summary style={{ cursor: "pointer" }}>已回答 {answered.length} 题</summary>
                {answered.map((q) => (
                  <div key={q.id} style={{ marginTop: 8 }}>
                    <div style={{ color: "var(--text)" }}>Q：{q.question}</div>
                    <div style={{ color: "var(--green)" }}>A：{q.answer}</div>
                  </div>
                ))}
              </details>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
