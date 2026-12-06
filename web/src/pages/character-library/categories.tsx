import { Button } from "antd";
import type { CharacterPage, LibraryCount } from "@/services/api/character-library";

export const libraryGroupNames: Record<string,string> = { prompts:"全部素材",visualPrompts:"画风生图前缀",colorcards:"色卡参考",methods:"原文方案",templates:"快捷调用",directors:"画风设计参考" };
export function LibraryCategories({ data, group, style, secondary, onGroup, onStyle, onSecondary }: { data?: CharacterPage; group: string; style?: string; secondary?: string; onGroup:(value:string)=>void; onStyle:(value?:string)=>void; onSecondary:(value?:string)=>void }) {
    const rows = (items: LibraryCount[], value: string|undefined, change:(value:string)=>void, labels:Record<string,string> = {}) => items.map(item => <button key={item.value} type="button" aria-pressed={item.value === value} className={`flex w-full items-center justify-between gap-2 rounded-[var(--r-sm)] px-3 py-2 text-left text-sm ${item.value === value ? "bg-[var(--surface-hover)] text-[var(--user-ink)]" : "text-[var(--user-ink-muted)] hover:bg-[var(--surface-hover)]"}`} onClick={()=>change(item.value)}><span className="min-w-0 break-words">{labels[item.value] || item.value}</span><span className="shrink-0 text-xs tabular-nums">{item.count}</span></button>);
    return <aside className="w-full shrink-0 rounded-[var(--r-md)] border border-[var(--border)] p-3 lg:w-52" aria-label="角色库分类">
        <h2 className="mb-2 text-sm font-medium">资料类型</h2>{rows(data?.facets.groups ?? [],group,onGroup,libraryGroupNames)}
        <h2 className="mb-2 mt-5 text-sm font-medium">表现画风</h2><Button type="text" size="small" onClick={()=>onStyle(undefined)}>全部画风</Button>{rows(data?.facets.styles ?? [],style,onStyle,{"3D":"3D · CG","2D":"2D · 插画","真人":"真人 · 写实"})}
        <h2 className="mb-2 mt-5 text-sm font-medium">画风细分</h2><Button type="text" size="small" onClick={()=>onSecondary(undefined)}>全部细分</Button>{rows(data?.facets.secondary ?? [],secondary,onSecondary)}
    </aside>;
}
