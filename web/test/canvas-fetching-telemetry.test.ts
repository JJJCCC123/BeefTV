import { beforeEach, expect, test } from "bun:test";
import { generationTaskFetchingResult } from "@/lib/generation-delivery-progress";
import { isTerminalGenerationTaskTelemetry } from "@/lib/canvas/canvas-node-metadata-contract";
import { publishGenerationTaskTelemetry, readGenerationTaskTelemetry, resetGenerationTaskTelemetryStore } from "@/stores/use-generation-task-telemetry";

beforeEach(resetGenerationTaskTelemetryStore);

test("keeps completed provider image telemetry while its local result is fetching", () => {
    publishGenerationTaskTelemetry({ id: "image-download", status: "running", progress: 75 });
    publishGenerationTaskTelemetry({
        id: "image-download", status: "succeeded", stage: "正在取回结果", progress: 100,
        outcome: { phase: "fetching", regenerate: "blocked", reason: "result_fetching" },
    });
    const live = readGenerationTaskTelemetry("image-download");
    expect(live?.status).toBe("succeeded");
    expect(live?.stage).toBe("正在取回结果");
    expect(generationTaskFetchingResult(live!, false)).toBe(true);

    publishGenerationTaskTelemetry({
        id: "image-download", status: "succeeded",
        outcome: { phase: "ready", regenerate: "allowed", reason: "result_ready" },
    });
    expect(readGenerationTaskTelemetry("image-download")).toBeUndefined();
});

test("uses backend outcome to distinguish active retrieval from a settled task", () => {
    expect(isTerminalGenerationTaskTelemetry({ status: "succeeded", outcome: { phase: "fetching" } })).toBe(false);
    expect(isTerminalGenerationTaskTelemetry({ status: "failed", outcome: { phase: "running" } })).toBe(false);
    for (const phase of ["ready", "failed", "retrievable"]) {
        expect(isTerminalGenerationTaskTelemetry({ status: "succeeded", outcome: { phase } })).toBe(true);
    }
    expect(isTerminalGenerationTaskTelemetry({ status: "succeeded" })).toBe(true);
});
