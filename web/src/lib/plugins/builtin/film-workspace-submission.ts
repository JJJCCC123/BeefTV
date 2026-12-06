import localforage from "localforage";
import { scopedStorageKey } from "@/lib/user-scope";

// Persist only the submission identity; task status and outputs stay on the backend.
const intents = localforage.createInstance({ name: "beeftv-film-workspace", storeName: "render-intents" });
const key = (canvasId: string) => scopedStorageKey(`render:${canvasId}`);
type AutoExportPreference = { enabled: boolean; autoFill?: boolean; excludedNodeIds?: string[]; lastAttempt?: string };
const autoKey = (canvasId: string) => scopedStorageKey(`auto-export:${canvasId}`);
export type FilmPublication = { title: string; coverDescription: string; topics: string[]; sourceKey: string;
    requestKey: string; taskId: string; model: string; topicScope: string };
export type FilmPreference = { fileName?: string; coverModel?: string; automaticCover?: boolean;
    publicationModel?: string; topicScope?: string; manualTopics?: string; publication?: FilmPublication };
type CoverIntent = { sourceKey: string; operationId: string; coverKey?: string };
type RenderDelivery = { fileName: string; title?: string; topics?: string[]; coverDescription?: string; coverTaskId?: string; sourceKey?: string };
const preferenceKey = (canvasId: string) => scopedStorageKey(`settings:${canvasId}`);
const coverKey = (canvasId: string) => scopedStorageKey(`cover:${canvasId}`);
const deliveryKey = (canvasId: string, operationId: string) => scopedStorageKey(`delivery:${canvasId}:${operationId}`);

export const filmWorkspaceSubmissionHost = {
    loadFilmPreference: async (canvasId: string) => await intents.getItem<FilmPreference>(preferenceKey(canvasId)) || {},
    saveFilmPreference: (canvasId: string, value: FilmPreference) => intents.setItem(preferenceKey(canvasId), value),
    loadCoverIntent: (canvasId: string) => intents.getItem<CoverIntent>(coverKey(canvasId)),
    saveCoverIntent: async (canvasId: string, value: CoverIntent | null) => {
        if (value) await intents.setItem(coverKey(canvasId), value);
        else await intents.removeItem(coverKey(canvasId));
    },
    loadRenderDelivery: (canvasId: string, operationId: string) => intents.getItem<RenderDelivery>(deliveryKey(canvasId, operationId)),
    saveRenderDelivery: (canvasId: string, operationId: string, value: RenderDelivery) => intents.setItem(deliveryKey(canvasId, operationId), value),
    loadAutoExport: async (canvasId: string) => ({ autoFill: true, enabled: false, ...await intents.getItem<AutoExportPreference>(autoKey(canvasId)) }),
    saveAutoExport: (canvasId: string, value: AutoExportPreference) => intents.setItem(autoKey(canvasId), value),
    loadRenderIntent: (canvasId: string) => intents.getItem<string>(key(canvasId)),
    saveRenderIntent: async (canvasId: string, operationId: string | null) => {
        if (operationId) await intents.setItem(key(canvasId), operationId);
        else await intents.removeItem(key(canvasId));
    },
};
