export type CodexChatHandoff = { skillSlugs: string[]; draft: string };

export function readCodexChatHandoff(data: unknown): CodexChatHandoff | undefined {
    if (!data || typeof data !== "object") return;
    const value = data as Partial<CodexChatHandoff>;
    if (typeof value.draft !== "string" || !Array.isArray(value.skillSlugs) || !value.skillSlugs.every(slug => typeof slug === "string")) return;
    return { skillSlugs: value.skillSlugs, draft: value.draft };
}
