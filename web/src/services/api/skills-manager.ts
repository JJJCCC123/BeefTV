import { http } from "./request";
import { invalidateAddedSkillsCache, type Skill } from "./skills";

export type ManagerSkill = { slug: string; name: string; description: string; skillId?: string; installed: boolean; error?: string };
export type ManagerDirectory = { id: string; path: string[]; description?: string; slugs: string[]; order: number };
export type ManagerSyncStatus = { running: boolean; total: number; completed: number; updated: number; removed: number; errors: string[]; lastSyncedAt?: string; error?: string };
export type ManagerCatalog = { root: string; skills: ManagerSkill[]; directories?: ManagerDirectory[]; sync?: ManagerSyncStatus };
export function getSkillsManager(signal?: AbortSignal) {
    return http.get<ManagerCatalog>("/skills/manager", { signal, timeout: 30_000 });
}
export function connectSkillsManager(root: string, signal?: AbortSignal) {
    return http.post<ManagerCatalog>("/skills/manager", { root }, { signal, timeout: 30_000 });
}
export function importManagerSkill(slug: string) {
    return http.post<{ skill: Skill }>("/skills/manager/import", { slug }, { timeout: 120_000 }).finally(invalidateAddedSkillsCache);
}
export function syncSkillsManager(signal?: AbortSignal) {
    return http.post<ManagerSyncStatus>("/skills/manager/sync", {}, { signal, timeout: 120_000 }).finally(invalidateAddedSkillsCache);
}
