import { create } from "zustand";
import { createClientId } from "@/lib/client-id";
import { useEffect, useRef } from "react";

type PanelRequest = { id: string; canvasId: string; panelId: string; data: unknown };
export const useCanvasSidePanelRequest = create<{ request: PanelRequest | null }>(() => ({ request: null }));

export function requestCanvasSidePanel(canvasId: string, panelId: string, data: unknown) {
    useCanvasSidePanelRequest.setState({ request: { id: createClientId(), canvasId, panelId, data } });
}

export function consumeCanvasSidePanelRequest(id: string) {
    if (useCanvasSidePanelRequest.getState().request?.id === id) useCanvasSidePanelRequest.setState({ request: null });
}

export function useOpenRequestedCanvasPanel(canvasId: string | undefined, open: () => void) {
    const request = useCanvasSidePanelRequest(state => state.request);
    const openedRequest = useRef("");
    useEffect(() => {
        if (request && request.canvasId === canvasId && openedRequest.current !== request.id) {
            openedRequest.current = request.id;
            open();
        }
    }, [request, canvasId, open]);
}
