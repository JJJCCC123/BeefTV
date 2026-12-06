import { useEffect, useState } from "react";
import { localChatAPI, type CodexStatus, type LocalChatProvider } from "@/services/api/codex-chat";
import { getTransportFailureKind } from "@/services/api/request";

export function chatConnectionError(cause: unknown, subject: string) {
    const kind = getTransportFailureKind(cause);
    if (kind === "timeout") return `${subject}超时，正在自动重试…`;
    if (kind === "network") return `${subject}暂时失败，正在自动重试…`;
    return cause instanceof Error ? cause.message : `${subject}失败`;
}

export function useChatStatus(provider: LocalChatProvider, retry: number) {
    const [status, setStatus] = useState<CodexStatus>();
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        setStatus(undefined);
        setError("");
        const check = async () => {
            try {
                const data = await localChatAPI(provider).status(controller.signal);
                if (controller.signal.aborted) return;
                setStatus(data);
                setError("");
                if (data.ready && !data.error) return;
            } catch (cause) {
                if (controller.signal.aborted) return;
                setError(chatConnectionError(cause, `连接本机 ${provider === "codex" ? "Codex" : "WorkBuddy"}`));
            }
            timer = setTimeout(() => void check(), 5_000);
        };
        void check();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [provider, retry]);
    return { status, error };
}
