import { normalizeTaskOutcome } from "@/lib/task-outcome";
import type { GenerationTask } from "./task-center";

export function isActiveGenerationTask(task: Pick<GenerationTask, "status" | "outcome">) {
    const outcome = normalizeTaskOutcome(task.outcome);
    if (outcome) {
        return outcome.phase === "running" || outcome.phase === "fetching" || outcome.phase === "retrievable";
    }
    return task.status === "queued" || task.status === "running";
}

type GenerationTaskSubscriptionDependencies = {
    queryTask(id: string, options?: { signal?: AbortSignal }): Promise<GenerationTask>;
    waitTask(
        id: string,
        options?: { initialTask?: GenerationTask; onTaskUpdate?: (task: GenerationTask) => void; signal?: AbortSignal },
    ): Promise<GenerationTask>;
    notifyTaskChanged?: (task: GenerationTask) => void;
};

export function createGenerationTaskSubscriptionService(dependencies: GenerationTaskSubscriptionDependencies) {
    type Entry = {
        listeners: Set<(task: GenerationTask) => void>;
        latest?: GenerationTask;
        observation?: Promise<void>;
        controller?: AbortController;
    };
    const entries = new Map<string, Entry>();
    const publish = (entry: Entry, task: GenerationTask) => {
        entry.latest = task;
        for (const listener of entry.listeners) listener(task);
        // Auxiliary broadcast failures must never prevent direct subscribers
        // from receiving a durable task update.
        try {
            if (dependencies.notifyTaskChanged) dependencies.notifyTaskChanged(task);
            else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
                window.dispatchEvent(new CustomEvent("canvas:task-updated", { detail: { task } }));
            }
        } catch (error) {
            console.warn("生成任务的辅助通知失败，本地订阅者已正常更新", { taskId: task.id, error });
        }
    };
    const observe = (id: string, entry: Entry) => {
        if (entry.observation && !entry.controller?.signal.aborted) return entry.observation;
        const controller = new AbortController();
        entry.controller = controller;
        let observation!: Promise<void>;
        observation = (async () => {
            const initial = await dependencies.queryTask(id, { signal: controller.signal });
            if (controller.signal.aborted) return;
            publish(entry, initial);
            // text_replay 是前端自管的本地存档容器，后台没有 worker 推进；直接原样发布服务端状态与 outcome。
            if (!isActiveGenerationTask(initial) || initial.status === "text_replay") return;
            const terminal = await dependencies.waitTask(id, {
                initialTask: initial,
                onTaskUpdate: (task) => publish(entry, task),
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            publish(entry, terminal);
        })()
            .catch((error) => {
                if (controller.signal.aborted) return;
                console.warn("生成任务观察中断，后续订阅将重新建立连接", { taskId: id, error });
            })
            .finally(() => {
                // 观察结束或中断都不能永久占住 entry；仅清理当前轮次，避免覆盖新订阅者刚建立的观察。
                if (entry.observation === observation) {
                    entry.observation = undefined;
                    entry.controller = undefined;
                }
                if (entry.listeners.size === 0 && !entry.observation) {
                    entries.delete(id);
                }
            });
        entry.observation = observation;
        return observation;
    };
    return {
        subscribe(ids: readonly string[], listener: (task: GenerationTask) => void) {
            const uniqueIds = [...new Set(ids)];
            for (const id of uniqueIds) {
                const entry = entries.get(id) ?? { listeners: new Set<(task: GenerationTask) => void>() };
                entries.set(id, entry);
                entry.listeners.add(listener);
                if (entry.latest) listener(entry.latest);
                const activeObservation = observe(id, entry);
                // A subscriber can arrive after an observation has rejected but
                // before its finally handler clears the shared promise. Hand off
                // once that promise settles so this live subscriber cannot be
                // stranded in that narrow cleanup window.
                void activeObservation?.then(() => {
                    if (entry.listeners.has(listener) && !entry.observation && (!entry.latest || isActiveGenerationTask(entry.latest)) && entry.latest?.status !== "text_replay") {
                        entries.set(id, entry);
                        observe(id, entry);
                    }
                });
            }
            return () => {
                for (const id of uniqueIds) {
                    const entry = entries.get(id);
                    if (!entry) continue;
                    entry.listeners.delete(listener);
                    if (entry.listeners.size === 0) {
                        // 留出一个微任务窗口，让同一轮页面切换/刷新的无缝重连复用在途观察；真卸载时立即中止后台轮询。
                        queueMicrotask(() => {
                            if (entry.listeners.size > 0) return;
                            entry.controller?.abort();
                            if (!entry.observation) entries.delete(id);
                        });
                    }
                }
            };
        },
    };
}

