import { expect, test } from "bun:test";
import { createGenerationTaskSubscriptionService, type GenerationTask } from "@/services/api/task-center";

test("a late canvas subscription keeps following an already generated image until local delivery is ready", async () => {
    const initial: GenerationTask = {
        id: "existing-image", type: "canvas_image", status: "succeeded", stage: "正在取回结果",
        prompt: "test", attempts: 1, createdAt: new Date().toISOString(),
        outcome: { phase: "fetching", regenerate: "blocked", reason: "result_fetching" },
    };
    let waits = 0;
    let finish!: (task: GenerationTask) => void;
    const updates: GenerationTask[] = [];
    const service = createGenerationTaskSubscriptionService({
        queryTask: async () => initial,
        waitTask: async (_id, options) => {
            waits++;
            options?.onTaskUpdate?.({ ...initial, delivery: { outputs: [{ outputIndex: 0, downloadedBytes: 1024, totalBytes: 2048, bytesPerSecond: 512, state: "downloading" }] } });
            return new Promise<GenerationTask>(resolve => { finish = resolve; });
        },
        notifyTaskChanged: () => undefined,
    });
    const unsubscribe = service.subscribe([initial.id], task => updates.push(task));
    try {
        for (let i = 0; i < 8; i++) await Promise.resolve();
        expect(waits).toBe(1);
        expect(updates.at(-1)?.delivery?.outputs[0]?.downloadedBytes).toBe(1024);
        finish({ ...initial, outcome: { phase: "ready", regenerate: "allowed", reason: "result_ready" }, outputs: [{ outputIndex: 0, mediaType: "image", resourceId: "saved-image" }] });
        for (let i = 0; i < 8; i++) await Promise.resolve();
        expect(updates.at(-1)?.outputs?.[0]?.resourceId).toBe("saved-image");
        expect(waits).toBe(1);
    } finally { unsubscribe(); }
});
