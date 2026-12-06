export type VideoSettingsRequest = { canvasId: string; nodeId: string; id: string; mode?: "client" };
const eventName = "redraw-video-settings";
const modelEventName = "redraw-video-model";
type VideoModelRequest = { canvasId: string; nodeId: string; model: string; handled: boolean };

export function requestRedrawVideoModel(canvasId: string, nodeId: string, model: string) {
    const request: VideoModelRequest = { canvasId, nodeId, model, handled: false };
    window.dispatchEvent(new CustomEvent<VideoModelRequest>(modelEventName, { detail: request }));
    return request.handled;
}

export function subscribeRedrawVideoModel(canvasId: string, receive: (request: VideoModelRequest) => boolean) {
    const handler = (event: Event) => {
        const request = (event as CustomEvent<VideoModelRequest>).detail;
        if (request.canvasId === canvasId && !request.handled) request.handled = receive(request);
    };
    window.addEventListener(modelEventName, handler);
    return () => window.removeEventListener(modelEventName, handler);
}

export function requestRedrawVideoSettings(canvasId: string, nodeId: string, mode?: "client") {
    window.dispatchEvent(new CustomEvent<VideoSettingsRequest>(eventName, { detail: { canvasId, nodeId, mode, id: crypto.randomUUID() } }));
}

export function subscribeRedrawVideoSettings(canvasId: string, receive: (request: VideoSettingsRequest) => void) {
    const handler = (event: Event) => {
        const request = (event as CustomEvent<VideoSettingsRequest>).detail;
        if (request.canvasId === canvasId) receive(request);
    };
    window.addEventListener(eventName, handler);
    return () => window.removeEventListener(eventName, handler);
}
