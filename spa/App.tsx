import { useCallback, useEffect, useState } from "react";
import StoryListPage from "./pages/StoryListPage";
import StoryWorkspacePage from "./pages/StoryWorkspacePage";
import SettingsPage from "./pages/SettingsPage";
import WritingSettingsPage from "./pages/WritingSettingsPage";
import { useTheme } from "./hooks/useTheme";
import JobsIndicator from "./components/JobsIndicator";

function useHashRoute(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash.replace(/^#/, "");
}

const THEME_ICON: Record<string, string> = {
  light: "☀️",
  dark: "🌙",
  auto: "🌗"
};

const THEME_LABEL: Record<string, string> = {
  light: "明亮",
  dark: "深色",
  auto: "跟随系统"
};

/** 顶部指示灯：⚡ 破除限制 开关状态（全局只读 /api/settings） */
function ModeIndicator() {
  const [on, setOn] = useState<boolean | null>(null);
  const refresh = useCallback(() => {
    fetch("/api/settings")
      .then((r) => r.json())
      .then((d) => setOn(d?.globalSkill?.enabled === true))
      .catch(() => { /* 保持上次状态 */ });
  }, []);
  useEffect(() => {
    refresh();
    const h = () => refresh();
    const f = () => refresh();
    window.addEventListener("hashchange", h);
    window.addEventListener("focus", f);
    return () => {
      window.removeEventListener("hashchange", h);
      window.removeEventListener("focus", f);
    };
  }, [refresh]);
  if (on === null) return null; // 首次读取完成前不闪烁
  return (
    <a
      className={`mode-chip ${on ? "on" : "off"}`}
      href="#/settings"
      title={on ? "⚡ 破限模式：全局注入 Skill 已开启（每次 AI 调用最先生效）——点击进入 AI 设置" : "正常模式：AI 按默认逻辑运行——点击进入 AI 设置开启/关闭 ⚡ 破除限制"}
    >
      <span className="mdot" />
      {on ? "破限模式" : "正常模式"}
    </a>
  );
}

export default function App() {
  const route = useHashRoute();
  const { mode, toggle } = useTheme();

  let page: React.ReactNode;
  if (route.startsWith("/story/")) {
    const id = route.split("/")[2] ?? "";
    page = <StoryWorkspacePage key={id} storyId={id} />;
  } else if (route.startsWith("/settings")) {
    page = <SettingsPage />;
  } else if (route.startsWith("/writing")) {
    page = <WritingSettingsPage />;
  } else {
    page = <StoryListPage />;
  }

  const nav = (href: string, label: string) => (
    <a href={href} className={route === href ? "navlink active" : "navlink"}>
      {label}
    </a>
  );

  return (
    <div className="app">
      <header className="topbar">
        <a className="logo" href="#/" title="返回首页">
          <img className="logo-icon" src="/story-lite-icon.svg" alt="story-lite 图标" />
          <span className="logo-text">story-lite<small>AI 辅助写作（规划/成文/润色）</small></span>
        </a>
        <div className="spacer" />
        <JobsIndicator />
        <ModeIndicator />
        <button
          className="navlink"
          onClick={toggle}
          title={`当前：${THEME_LABEL[mode] ?? mode}。点击切换明亮/深色`}
        >
          {THEME_ICON[mode] ?? "🌗"} {THEME_LABEL[mode] ?? "跟随系统"}
        </button>
        {nav("#/", "📚 我的故事")}
        {nav("#/writing", "✍️ 写作设置")}
        {nav("#/settings", "⚙️ AI 设置")}
      </header>
      <div className="main">{page}</div>
    </div>
  );
}
