"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="zh-CN">
      <body style={{ padding: 40, fontFamily: "monospace", fontSize: 13, background: "#121418", color: "#e6e8ee" }}>
        <h2 style={{ color: "#d96c5f" }}>应用错误（全局）</h2>
        <pre style={{ whiteSpace: "pre-wrap", background: "#1a1d24", padding: 14, borderRadius: 8 }}>
          {String(error?.stack || error?.message || error)}
        </pre>
        <button onClick={reset} style={{ marginTop: 12, padding: "6px 16px", cursor: "pointer" }}>重试</button>
      </body>
    </html>
  );
}
