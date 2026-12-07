import { App, ConfigProvider, theme as antdTheme } from "antd";
import { createRoot } from "react-dom/client";
import * as React from "react";
import { CanvasGenerationModelPicker } from "../../src/components/canvas/canvas-generation-model-picker";
import { AppModal } from "../../src/components/ui/product/app-modal";
import { contributeSlot } from "../../src/lib/plugins/slot-registry";
import { appH3Entry } from "../../src/lib/plugins/builtin/app-h3-entry";
import { subscribeRedrawVideoModel, subscribeRedrawVideoSettings } from "../../src/lib/plugins/builtin/redraw-video-settings-request";
import { createVideoSettingsView } from "../../../plugin-packages/beeftv-plugin-redraw-flow/video-settings-view.jsx";
import { createModelChannel, defaultConfig } from "../../src/stores/use-config-store";
import { useCanvasThemeStore } from "../../src/stores/canvas/use-canvas-theme-store";
import { useThemeStore } from "../../src/stores/use-theme-store";
import "../../../plugin-packages/beeftv-plugin-redraw-flow/style.css";
import "../../src/styles/theme-tokens.css";
import "../../src/styles/globals/foundation/semantic-tokens.css";
const params = new URLSearchParams(location.search), theme = params.get("theme") === "light" ? "light" : "dark";
const capability = params.get("mode") === "image" ? "image" : "video";
useThemeStore.setState({ theme }); useCanvasThemeStore.setState({ theme, active: true });
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.classList.add("app-user-overlays");
contributeSlot("redraw-settings", "canvas.promptActions", appH3Entry);
const cap = { ratios: ["16:9", "9:16"], defaultRatio: "16:9", resolutions: ["720p"], defaultResolution: "720p" };
const models = [
    { key: "api::h3", mode: "api", ...(params.has("polish") ? { protocol: "hi-run-h3" } : {}), label: "云端H3", channel: "API连接", capability: cap },
    { key: "comfy::h3", mode: "local", protocol: "local-h3-ref2va", label: "本地H3", channel: "ComfyUI连接", capability: cap },
    { key: "tela::h3Tela", mode: "local", protocol: "local-h3-tela", label: "Tela H3", channel: "Tela连接", capability: cap },
];
const config = { ...defaultConfig, channels: params.has("empty") ? [] : [createModelChannel({
    id: "api", name: "API连接", enabled: true, scope: "user", models: ["h3", "test-image"], modelProfiles: [
        { model: "h3", displayName: "云端H3", capability: "video" }, { model: "test-image", displayName: "图像模型", capability: "image" },
    ],
}), createModelChannel({ id: "comfy", name: "ComfyUI连接", enabled: true, scope: "user", models: ["h3"], modelProfiles: [{ model: "h3", displayName: "本地H3", capability: "video" }] })] };
const VideoSettings = createVideoSettingsView(React);
const node = (model: string) => ({ id: "template", type: "video", metadata: { model, size: "9:16", vquality: "720p", composerContent: "保留完整分镜规则" } });
const fixture = { nativeReads: 0, clientReads: 0, saves: [] as any[], saveDelay: 0, failSave: false, failClient: false,
    releases: [] as string[], releaseDelay: 0, releaseError: "" };
(window as any).__routes = fixture;
function Harness() {
    const [active, setActive] = React.useState("A"), [open, setOpen] = React.useState(false), [initialMode, setInitialMode] = React.useState<string>();
    const [canvases, setCanvases] = React.useState<Record<string, any>>({ A: node("api::h3"), B: node("comfy::h3"), C: node("app-h3::official") });
    (window as any).__routes.canvases = canvases;
    React.useEffect(() => subscribeRedrawVideoSettings(active, request => { setInitialMode(request.mode); setOpen(true); }), [active]);
    const change = (model: string) => setCanvases(old => ({ ...old, [active]: { ...old[active], metadata: { ...old[active].metadata, model } } }));
    React.useEffect(() => subscribeRedrawVideoModel(active, request => {
        if (params.has("ordinary")) return false;
        fixture.saves.push({ canvasId: active, value: { model: request.model } });
        change(request.model);
        return true;
    }), [active]);
    return <ConfigProvider theme={{ algorithm: theme === "dark" ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm, token: { motion: false } }}><App>
        <main className="app-user-workspace" style={{ padding: 24 }}>
            <nav>{["A", "B", "C"].map(id => <button key={id} aria-pressed={active === id} onClick={() => { setOpen(false); setActive(id); }}>画布{id}</button>)}</nav>
            <output aria-label="当前视频模型">{canvases[active].metadata.model}</output>
            <CanvasGenerationModelPicker config={config} value={capability === "video" ? canvases[active].metadata.model : "api::test-image"} onChange={change} capability={capability} variant="canvas" showConfiguredModelName
                actionContext={{ canvasId: active, nodeId: "template", nodeType: capability, prompt: "保留完整分镜规则", setPrompt: () => {}, aspectRatio: "9:16" }} />
            {open && <VideoSettings key={active} initialMode={initialMode} node={canvases[active]} Modal={AppModal} close={() => setOpen(false)} focus={() => {}} busy={false}
                releaseMemory={async (model: string) => {
                    fixture.releases.push(model);
                    if (fixture.releaseDelay) await new Promise(resolve => setTimeout(resolve, fixture.releaseDelay));
                    if (fixture.releaseError) throw new Error(fixture.releaseError);
                    return { result: { released: true } };
                }}
                videoOptions={async () => { fixture.nativeReads++; return {
                    models: params.has("empty") ? [] : [...models, ...(params.has('prism') ? [
                        { ...models[0], key: 'api::flex', label: 'H3 Video Flex' },
                        { ...models[0], key: 'api::prism', label: 'H3 Video Prism' },
                    ] : [])],
                    defaultModels: { api: params.has('prism') ? 'api::prism' : 'api::h3', local: 'comfy::h3' },
                }; }}
                h3Options={async () => {
                    fixture.clientReads++; if (fixture.failClient) throw new Error("客户端未连接，请重试");
                    const definitions = [{ name: "official", configurableItems: { duration: { min: 3 }, resolution: { choices: ["720P"] }, aspect_ratio: { choices: ["16:9", "9:16"] } } }];
                    return { defaultWorkflow: params.has('client-preset') ? 'full-raw' : undefined,
                        workflows: params.has('client-preset') && !params.has('missing-preset')
                            ? [...definitions, { ...definitions[0], name: 'full-raw' }] : definitions };
                }}
                save={async (value: any) => {
                    const target = active;
                    if (fixture.saveDelay) await new Promise(resolve => setTimeout(resolve, fixture.saveDelay));
                    if (fixture.failSave) throw new Error("配置保存失败，请重试");
                    fixture.saves.push({ canvasId: target, value });
                    setCanvases(old => ({ ...old, [target]: { ...old[target], metadata: { ...old[target].metadata, model: value.model || "app-h3::" + value.workflow,
                        ...(typeof value.secondPass === 'boolean' ? { providerOptions: { 'local-h3-ref2va': { secondPass: value.secondPass } } } : {}),
                        ...(typeof value.polish === 'boolean' ? { providerOptions: { 'hi-run-h3': { optimizePrompt: value.polish } } } : {}) } } }));
                    return true;
                }}/>}
        </main>
    </App></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
