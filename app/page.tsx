"use client";

import { Component, useEffect, useState, type ReactNode } from "react";
import App from "@/spa/App";

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 40, fontFamily: "monospace", fontSize: 13 }}>
          <h2 style={{ color: "#d96c5f" }}>客户端渲染错误</h2>
          <pre style={{ whiteSpace: "pre-wrap", background: "#1a1d24", padding: 14, borderRadius: 8, color: "#e6e8ee" }}>
            {String(this.state.error.stack || this.state.error.message || this.state.error)}
          </pre>
          <button onClick={() => this.setState({ error: null })} style={{ marginTop: 12, padding: "6px 16px", cursor: "pointer" }}>
            重试
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function Home() {
  // SPA 依赖 window（hash 路由/主题），仅客户端挂载后渲染
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return (
    <Boundary>
      <App />
    </Boundary>
  );
}
