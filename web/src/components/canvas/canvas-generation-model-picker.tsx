import { ModelPicker, type ModelPickerProps } from "@/components/model-picker";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import type { PluginPromptActionProps } from "@/lib/plugins/plugin-types";

export function CanvasGenerationModelPicker({ actionContext, ...props }: ModelPickerProps & { actionContext: PluginPromptActionProps }) {
    const entries = usePluginSlot("canvas.promptActions");
    const applicable = entries.filter(({ payload }) => !payload.nodeTypes?.length || payload.nodeTypes.includes(actionContext.nodeType));
    const actions = applicable.filter(({ payload }) => payload.placement === "model-picker" && payload.onClick)
        .map(({ entryId, payload }) => ({
            id: entryId, label: payload.label, description: payload.description, disabled: actionContext.disabled,
            onSelect: () => { void payload.onClick?.(actionContext); },
        }));
    const providers = applicable.flatMap(({ entryId, payload }) => payload.modelProvider ? [{
        id: entryId, label: payload.modelProvider.label, selected: payload.modelProvider.matches(props.value || ""), disabled: actionContext.disabled,
        onSelect: () => payload.modelProvider!.onSelect(actionContext),
    }] : []);
    const pluginLabel = applicable.map(({ payload }) => payload.modelLabel?.(props.value || "")).find(Boolean);
    return <ModelPicker {...props} placeholder={pluginLabel || props.placeholder} actions={actions} providers={providers} onChange={model => {
        if (actionContext.disabled) return;
        const handled = entries.some(({ payload }) => (!payload.nodeTypes?.length || payload.nodeTypes.includes(actionContext.nodeType))
            && payload.onModelSelect?.(actionContext, model));
        if (!handled) props.onChange(model);
    }} />;
}
