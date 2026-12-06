import { Button } from "antd";
import { Link } from "react-router";
export function CodexConnectionCard() {
    return <section className="my-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-4"><div><h2 className="text-sm font-medium">Codex · 本机连接</h2><p className="mt-1 text-sm text-[var(--user-ink-muted)]">使用本机 Codex 的模型和连接配置。左侧“Codex 对话”可直接聊天，画布右侧也可切换。</p></div><Link to="/p/local-codex-chat"><Button>打开 Codex 对话</Button></Link></section>;
}
