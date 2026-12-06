import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Popover } from "antd";
import { Check, ChevronRight } from "lucide-react";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { DisplayModelGroup } from "@/lib/model-selection";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import type { ModelCapability } from "@/stores/use-config-store";

const modelLabels = { text: "文本模型", image: "图片模型", video: "视频模型", audio: "音频模型" };

export type ModelProviderGroup = { key: string; label: string; models: DisplayModelGroup[] };
export type ModelProviderAction = { id: string; label: string; selected: boolean; disabled?: boolean; onSelect: () => void };

export function modelMenuSurface(theme: CanvasTheme): CSSProperties {
    return {
        background: theme.canvas.background,
        color: theme.node.text,
        border: `1px solid ${theme.toolbar.border}`,
        borderRadius: 10,
        boxShadow: `0 24px 72px ${theme.spatial.shadow}`,
        padding: 6,
    };
}

export function ModelProviderMenu({ groups, providers = [], current, capability, preferenceKey = capability, searchable, theme, renderOption, footer }: {
    groups: ModelProviderGroup[];
    providers?: ModelProviderAction[];
    capability: ModelCapability;
    preferenceKey?: ModelCapability | "transcription";
    searchable?: boolean;
    current: string;
    theme: CanvasTheme;
    renderOption: (model: DisplayModelGroup) => ReactNode;
    footer?: ReactNode;
}) {
    const preferred = useCreationPreferencesStore(state => state.preferences.providers?.[preferenceKey]);
    const [browsedProvider, setBrowsedProvider] = useState<string>();
    const external = !browsedProvider ? providers.find(provider => provider.selected) : undefined;
    const provider = groups.find(group => group.key === browsedProvider)
        ?? groups.find(group => group.key === preferred)
        ?? groups.find(group => group.models.some(model => model.models.includes(current)))
        ?? groups[0];
    const providerLabel = external?.label || provider?.label || providers[0]?.label || "选择供应商";
    const [query, setQuery] = useState("");
    const filteredModels = provider?.models.filter(model => !query || model.label.toLowerCase().includes(query.trim().toLowerCase())) || [];
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const providerListId = useId();
    const closeProviders = () => {
        setOpen(false);
        trigger.current?.focus();
    };
    return (
        <div role="dialog" aria-label={`选择${modelLabels[capability]}`} data-canvas-settings-popover className="provider-model-menu"
            style={{ color: theme.node.text, "--provider-model-active": theme.toolbar.activeBg, "--provider-model-border": theme.toolbar.border, "--provider-model-description": theme.node.muted } as CSSProperties}>
            <Popover trigger="click" open={open} onOpenChange={setOpen} arrow={false} destroyOnHidden
                placement={window.innerWidth < 520 ? "bottomRight" : "rightTop"}
                getPopupContainer={element => element.parentElement!}
                styles={{ container: modelMenuSurface(theme) }}
                afterOpenChange={visible => { if (visible) menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus(); }}
                content={
                    <div role="menu" aria-label="供应商" id={providerListId} ref={menu} className="model-provider-options"
                        style={{ color: theme.node.text }}
                        onKeyDown={event => {
                            event.stopPropagation();
                            if (event.key === "Escape" || event.key === "ArrowLeft") {
                                event.preventDefault();
                                closeProviders();
                            } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                                event.preventDefault();
                                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
                                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                                const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
                                buttons[next]?.focus();
                            }
                        }}>
                        {groups.map(group => (
                            <button type="button" key={group.key} role="menuitemradio" aria-checked={!external && group.key === provider?.key}
                                className="provider-model-menu-row" onClick={() => {
                                    setBrowsedProvider(group.key);
                                    useCreationPreferencesStore.getState().rememberModelProvider(preferenceKey, group.key);
                                    setQuery("");
                                    closeProviders();
                                }}>
                                <span className="truncate">{group.label}</span>
                                {!external && group.key === provider?.key && <Check aria-hidden="true" />}
                            </button>
                        ))}
                        {providers.map(item => <button type="button" key={item.id} role="menuitemradio" aria-checked={external?.id === item.id}
                            disabled={item.disabled} className="provider-model-menu-row" onClick={() => { closeProviders(); item.onSelect(); }}>
                            <span className="truncate">{item.label}</span>{external?.id === item.id && <Check aria-hidden="true" />}
                        </button>)}
                    </div>
                }>
                <button type="button" ref={trigger} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? providerListId : undefined}
                    className="provider-model-menu-row model-provider-trigger" onKeyDown={event => {
                        if (event.key === "ArrowRight") { event.preventDefault(); setOpen(true); }
                    }}>
                    <span className="shrink-0" style={{ color: theme.node.muted }}>默认供应商</span>
                    <span className="ml-auto truncate">{providerLabel}</span><ChevronRight aria-hidden="true" />
                </button>
            </Popover>
            {searchable && !external && <input type="search" aria-label="搜索模型" placeholder="搜索模型" className="mt-1 w-full px-2 py-1" value={query} onChange={event => setQuery(event.target.value)} />}
            {external ? <button type="button" data-model-picker-action className="provider-model-menu-row" disabled={external.disabled} onClick={external.onSelect}>选择工作流<ChevronRight aria-hidden="true" /></button> : <div key={provider?.key} role="listbox" aria-label={`${providerLabel} ${modelLabels[capability]}`} className="provider-model-options">
                {filteredModels.map(renderOption)}
                {!filteredModels.length && <span role="status" className="px-2 py-1" style={{ color: theme.node.muted }}>没有匹配的模型</span>}
            </div>}
            {footer}
        </div>
    );
}
