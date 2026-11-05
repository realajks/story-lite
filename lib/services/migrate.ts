import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { config } from "../config.js";
import { dataRoot, storiesRoot, ensureDir, configFile } from "./storage.js";

const require = createRequire(import.meta.url);

/**
 * 启动迁移：若数据卷中存在旧版 SQLite（outliner.db）而尚无新目录结构，
 * 自动把数据导出为"一个项目一个文件夹"，旧库重命名备份。
 */
export function migrateLegacyDbIfNeeded(): void {
  const dbPath = path.join(dataRoot, "outliner.db");
  if (!fs.existsSync(dbPath)) return;
  if (fs.existsSync(configFile) || fs.existsSync(storiesRoot)) {
    // 已有新结构数据，不重复迁移
    return;
  }

  console.log("[migrate] 检测到旧版 SQLite 数据，开始迁移到文件夹结构…");
  let Database;
  try {
    Database = require("better-sqlite3");
  } catch (e) {
    console.log("[migrate] better-sqlite3 加载失败，跳过：", (e as Error).message);
    return;
  }

  try {
    const db = new Database(dbPath, { readonly: true });
    ensureDir(storiesRoot);

    // 1. settings → config.json
    const settingsRows = db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
    const aiSetting = settingsRows.find((r) => r.key === "ai");
    if (aiSetting) {
      try {
        const parsed = JSON.parse(aiSetting.value);
        fs.writeFileSync(configFile, JSON.stringify(parsed, null, 2), "utf-8");
        console.log("[migrate] settings → config.json ✓");
      } catch {
        console.log("[migrate] settings 解析失败，跳过");
      }
    }

    // 2. stories + volumes + chapters + plot_points + questions
    const stories = db.prepare("SELECT * FROM stories").all() as Record<string, unknown>[];
    let migrated = 0;
    for (const s of stories) {
      const id = String(s.id);
      const title = String(s.title ?? "") || "未命名故事";
      // 文件夹名：清洗标题；冲突加短 id
      let folder = sanitize(title);
      const target = path.join(storiesRoot, folder);
      if (fs.existsSync(target)) folder = `${folder}-${id.slice(-4)}`;
      const dir = path.join(storiesRoot, folder);
      ensureDir(dir);

      const storyOut = {
        title: s.title ?? "",
        genre: s.genre ?? "",
        style: s.style ?? "",
        core_idea: s.core_idea ?? "",
        characters: safeParse(s.characters, []),
        ending: s.ending ?? "",
        target_words: s.target_words ?? 0,
        length_type: s.length_type ?? "medium",
        volume_idea: s.volume_idea ?? "",
        story_notes: s.story_notes ?? "",
        status: s.status ?? "collecting",
        extra: safeParse(s.extra, {}),
        id,
        created_at: s.created_at ?? Date.now(),
        updated_at: s.updated_at ?? Date.now()
      };
      fs.writeFileSync(path.join(dir, "story.json"), JSON.stringify(storyOut, null, 2), "utf-8");

      // 卷 + 章
      const volumes = db.prepare("SELECT * FROM volumes WHERE story_id = ? ORDER BY vol_no").all(id) as Record<string, unknown>[];
      const outlineVolumes = volumes.map((v) => {
        const vId = String(v.id);
        const chapters = db.prepare("SELECT * FROM chapters WHERE volume_id = ? ORDER BY chapter_no").all(vId) as Record<string, unknown>[];
        return {
          id: vId,
          story_id: id,
          vol_no: v.vol_no ?? 0,
          title: v.title ?? "",
          chapter_from: v.chapter_from ?? 0,
          chapter_to: v.chapter_to ?? 0,
          theme: v.theme ?? "",
          summary: v.summary ?? "",
          status: v.status ?? "draft",
          created_at: v.created_at ?? Date.now(),
          chapters: chapters.map((c) => ({
            id: String(c.id),
            story_id: id,
            volume_id: vId,
            chapter_no: c.chapter_no ?? 0,
            title: c.title ?? "",
            attributes: safeParse(c.attributes, []),
            summary: c.summary ?? "",
            word_target: c.word_target ?? 3000,
            status: c.status ?? "draft",
            created_at: c.created_at ?? Date.now()
          }))
        };
      });
      fs.writeFileSync(path.join(dir, "outline.json"), JSON.stringify({ volumes: outlineVolumes }, null, 2), "utf-8");

      // 剧情点
      const details: Record<string, unknown[]> = {};
      for (const v of volumes) {
        const chapters = db.prepare("SELECT * FROM chapters WHERE volume_id = ?").all(String(v.id)) as Record<string, unknown>[];
        for (const c of chapters) {
          const cId = String(c.id);
          const pps = db.prepare("SELECT * FROM plot_points WHERE chapter_id = ? ORDER BY seq").all(cId) as Record<string, unknown>[];
          if (pps.length) {
            details[cId] = pps.map((p) => ({
              id: String(p.id),
              story_id: id,
              chapter_id: cId,
              seq: p.seq ?? 0,
              function: p.function ?? "",
              summary: p.summary ?? "",
              word_estimate: p.word_estimate ?? 300,
              crosses_chapter: p.crosses_chapter ?? 0,
              carried_from: p.carried_from ?? 0,
              status: p.status ?? "draft",
              created_at: p.created_at ?? Date.now()
            }));
          }
        }
      }
      if (Object.keys(details).length) {
        fs.writeFileSync(path.join(dir, "details.json"), JSON.stringify(details, null, 2), "utf-8");
      }

      // 引导提问
      const questions = db.prepare("SELECT * FROM story_questions WHERE story_id = ? ORDER BY created_at").all(id) as Record<string, unknown>[];
      if (questions.length) {
        fs.writeFileSync(
          path.join(dir, "questions.json"),
          JSON.stringify(questions.map((q) => ({
            id: String(q.id),
            story_id: id,
            question: q.question ?? "",
            answer: q.answer ?? "",
            answered: q.answered ?? 0,
            created_at: q.created_at ?? Date.now()
          })), null, 2),
          "utf-8"
        );
      }

      migrated += 1;
      console.log(`[migrate] 故事「${title}」→ stories/${folder}/ ✓`);
    }

    db.close();

    // 3. 旧库备份（不删除，保留可回滚）
    const backup = path.join(dataRoot, `outliner.db.migrated-${Date.now()}`);
    fs.renameSync(dbPath, backup);
    for (const suffix of ["-wal", "-shm"]) {
      const f = `${dbPath}${suffix}`;
      if (fs.existsSync(f)) fs.renameSync(f, `${backup}${suffix}`);
    }
    console.log(`[migrate] 迁移完成：${migrated} 个故事；旧库已备份为 ${path.basename(backup)}`);
  } catch (e) {
    console.error("[migrate] 迁移失败：", (e as Error).message);
  }
}

function sanitize(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^\.+$/, "_")
    .trim();
  return cleaned || "未命名故事";
}

function safeParse<T>(s: unknown, fallback: T): T {
  if (typeof s !== "string") return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

// ===== 卷/章子目录布局迁移（story-lite-storage-redesign.md §2）=====
// 老布局（故事根下聚合文件）→ 卷N/volume.json + 卷N/第M章/{chapter,detail,content,review}.json。
// 迁移只拷贝，老文件改名 *.legacy-<ts> 留档（不删除、可回滚）；幂等；纯 fs 不碰 story.json。

const LEGACY_FILES = ["outline.json", "details.json", "content.json", "reviews.json"] as const;

interface LegacyChapter {
  id?: string;
  chapter_no?: number;
  [k: string]: unknown;
}
interface LegacyVolume {
  id?: string;
  vol_no?: number;
  chapters?: LegacyChapter[];
  [k: string]: unknown;
}

/** 故事目录仍是老布局（根下存在 outline.json）？ */
export function isLegacyLayout(dir: string): boolean {
  return fs.existsSync(path.join(dir, "outline.json"));
}

/** 把一个老布局故事目录原地迁移为新布局（同步 fs 操作） */
export function migrateStoryLayout(dir: string, _storyId: string): void {
  const outlineFile = path.join(dir, "outline.json");
  if (!fs.existsSync(outlineFile)) return;

  const outline = readJSONFile<{ volumes?: LegacyVolume[] }>(outlineFile, {});
  const volumes = Array.isArray(outline.volumes) ? outline.volumes : [];

  const details = readJSONFile<Record<string, unknown>>(path.join(dir, "details.json"), {});
  const content = readJSONFile<Record<string, unknown>>(path.join(dir, "content.json"), {});
  const reviews = readJSONFile<Record<string, unknown>>(path.join(dir, "reviews.json"), {});

  const ts = Date.now();

  for (const vol of volumes) {
    if (!vol || typeof vol !== "object") continue;
    const volId = typeof vol.id === "string" ? vol.id : undefined;
    const volNo = typeof vol.vol_no === "number" ? vol.vol_no : Number(vol.vol_no);
    if (!volId || !Number.isFinite(volNo)) continue;

    const volDir = path.join(dir, `卷${volNo}`);
    fs.mkdirSync(volDir, { recursive: true });

    // volume.json 不含 chapters
    const { chapters: _chs, ...volMeta } = vol as Record<string, unknown>;
    fs.writeFileSync(path.join(volDir, "volume.json"), JSON.stringify(volMeta, null, 2), "utf-8");

    const chs = Array.isArray(vol.chapters) ? vol.chapters : [];
    for (const ch of chs) {
      if (!ch || typeof ch !== "object") continue;
      const chId = typeof ch.id === "string" ? ch.id : undefined;
      const chNo = typeof ch.chapter_no === "number" ? ch.chapter_no : Number(ch.chapter_no);
      if (!chId || !Number.isFinite(chNo)) continue;

      const chDir = path.join(volDir, `第${chNo}章`);
      fs.mkdirSync(chDir, { recursive: true });
      fs.writeFileSync(path.join(chDir, "chapter.json"), JSON.stringify(ch, null, 2), "utf-8");

      if (details && Object.prototype.hasOwnProperty.call(details, chId)) {
        fs.writeFileSync(path.join(chDir, "detail.json"), JSON.stringify(details[chId], null, 2), "utf-8");
      }
      if (content && Object.prototype.hasOwnProperty.call(content, chId)) {
        fs.writeFileSync(path.join(chDir, "content.json"), JSON.stringify(content[chId], null, 2), "utf-8");
      }
      if (reviews && Object.prototype.hasOwnProperty.call(reviews, chId)) {
        fs.writeFileSync(path.join(chDir, "review.json"), JSON.stringify(reviews[chId], null, 2), "utf-8");
      }
    }
  }

  // 老文件留档（迁移内容先落盘完成再改名，避免半途中断数据不可达）
  for (const f of LEGACY_FILES) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) {
      try {
        fs.renameSync(p, `${p}.legacy-${ts}`);
      } catch (e) {
        console.error(`[migrate] 留档失败 ${f}:`, (e as Error).message);
      }
    }
  }
}

function readJSONFile<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
  } catch {
    return fallback;
  }
}
