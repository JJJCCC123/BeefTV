import { http, serializeApiParams } from "./request";

export type CharacterEntry = {
    id: string; title: string; topics: string[]; styles: string[]; group: string;
    body?: string; negative?: string; use?: string; input?: string; output?: string; note?: string;
    preview?: string; cover?: string; images: string[];
    secondary?: string; themes: string[]; source?: string; kind?: string; status?: string; links: { label: string; path: string }[];
};
export type LibraryCount = { value: string; count: number };
export type CharacterPage = { items: CharacterEntry[]; total: number; page: number; pageSize: number; topics: string[]; styles: string[]; facets: { groups: LibraryCount[]; styles: LibraryCount[]; secondary: LibraryCount[]; themes: LibraryCount[]; sources: LibraryCount[] } };
export function characterLibraryConfig(signal?: AbortSignal) { return http.get<{ catalogPath: string }>("/character-library/config", { signal }); }
export function configureCharacterLibrary(catalogPath: string) { return http.post("/character-library/config", { catalogPath }, { timeout: 30_000 }); }
export function listCharacterEntries(input: { section: string; page: number; pageSize: number; q?: string; topic?: string; style?: string; group?: string; secondary?: string; theme?: string; source?: string }, signal?: AbortSignal) {
    return http.get<CharacterPage>(`/character-library/items?${serializeApiParams(input)}`, { signal, timeout: 30_000 });
}
export function characterEntry(section: string, id: string, signal?: AbortSignal) {
    return http.get<CharacterEntry>(`/character-library/items/${encodeURIComponent(id)}?section=${encodeURIComponent(section)}`, { signal });
}
export async function characterImage(id: string, signal?: AbortSignal) {
    return (await http.raw<Blob>({ method: "get", url: `/character-library/media/${encodeURIComponent(id)}`, responseType: "blob", signal, timeout: 30_000 })).data;
}
