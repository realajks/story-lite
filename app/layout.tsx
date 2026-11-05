import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Story-Lite · AI 辅助写作",
  description: "规划 / 成文 / 文风审查 / 润色",
  icons: { icon: "/story-lite-icon.svg" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
