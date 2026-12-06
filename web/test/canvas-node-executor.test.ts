import { describe, expect, test } from "bun:test";
import { executeBoundCanvasNode } from "../src/lib/plugins/node-executor";
import type { CanvasNodeExecutionContext } from "../src/lib/plugins/node-executor-types";

const context = (): CanvasNodeExecutionContext => ({
    canvasId: "canvas", mode: "text", prompt: "用户编辑后的规则", model: "provider::model",
    node: { id: "original", type: "text", title: "拉片", position: { x: 0, y: 0 }, metadata: { generationExecutor: { pluginId: "shot-plugin", id: "analyze" } } },
    nodes: [], connections: [], signal: new AbortController().signal,
});

describe("原生节点绑定的插件执行", () => {
    test("将当前规则和原节点交给明确绑定的执行器，仅执行一次", async () => {
        const calls: CanvasNodeExecutionContext[] = [];
        const input = context();
        const handled = await executeBoundCanvasNode(input, [
            { pluginId: "other-plugin", payload: { id: "analyze", execute: async () => { throw new Error("错误插件"); } } },
            { pluginId: "shot-plugin", payload: { id: "analyze", execute: async (value) => { calls.push(value); } } },
        ]);
        expect(handled).toBe(true);
        expect(calls).toEqual([input]);
        expect(calls[0].prompt).toBe("用户编辑后的规则");
    });
    test("插件缺失或失败时停止，不回落到普通文本生成", async () => {
        await expect(executeBoundCanvasNode(context(), [])).rejects.toThrow("执行插件未连接");
        await expect(executeBoundCanvasNode(context(), [{ pluginId: "shot-plugin", payload: { id: "analyze", execute: async () => { throw new Error("本地服务离线"); } } }])).rejects.toThrow("本地服务离线");
    });
    test("普通文本节点继续原流程，取消后的请求不会启动插件", async () => {
        const input = context();
        input.node.metadata = {};
        expect(await executeBoundCanvasNode(input, [])).toBe(false);
        const aborted = context();
        const controller = new AbortController(); controller.abort(); aborted.signal = controller.signal;
        let calls = 0;
        await expect(executeBoundCanvasNode(aborted, [{ pluginId: "shot-plugin", payload: { id: "analyze", execute: async () => { calls++; } } }])).rejects.toThrow();
        expect(calls).toBe(0);
    });
});
