import { useEffect, useState } from "react";

export type ThemeMode = "light" | "dark" | "auto";

const STORAGE_KEY = "story-outliner-theme";

function getStored(): ThemeMode {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "auto") return v;
  } catch { /* ignore */ }
  return "auto";
}

function apply(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === "auto") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", mode);
  }
}

/** 主题模式 hook：auto=跟随系统，light/dark=手动指定；选择持久化到 localStorage */
export function useTheme(): { mode: ThemeMode; toggle: () => void; setMode: (m: ThemeMode) => void } {
  const [mode, setModeState] = useState<ThemeMode>(() => getStored());

  useEffect(() => {
    apply(mode);
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch { /* ignore */ }
  }, [mode]);

  // 跟随系统的实时变化（仅 auto 模式生效，靠 CSS media query，无需 JS 监听）
  const toggle = () => {
    setModeState((cur) => (cur === "dark" ? "light" : "dark"));
  };

  const setMode = (m: ThemeMode) => setModeState(m);

  return { mode, toggle, setMode };
}
