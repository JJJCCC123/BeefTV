import { Breadcrumb, Button, Checkbox, Input, Popover, type InputRef } from "antd";
import { ArrowUp, FileText } from "lucide-react";
import { useState, type Ref } from "react";
import type { ManagerCatalog, ManagerSkill } from "@/services/api/skills-manager";
import { managerDirectoryView, searchManagerSkills } from "./manager-directory-view";
import { ManagerFolderIcon } from "./manager-folder-icon";
import "./manager-directory.css";

export function ManagerDirectory({ catalog, selected, onChange, disabled = false, searchRef, selectable = true, scrollable = true }: { catalog: ManagerCatalog; selected: string[]; onChange: (slugs: string[]) => void; disabled?: boolean; searchRef?: Ref<InputRef>; selectable?: boolean; scrollable?: boolean }) {
    const [path, setPath] = useState<string[]>([]);
    const [query, setQuery] = useState("");
    const view = managerDirectoryView(catalog, path);
    const searching = Boolean(query.trim());
    const folders = searching ? new Map<string, Set<string>>() : view.folders;
    const rows = searching ? searchManagerSkills(catalog, query) : [...view.extras, ...view.rows].map(skill => ({ skill, paths: [] as string[][] }));
    const changePath = (next: string[]) => { setPath(next); setQuery(""); };
    const toggle = (item: ManagerSkill, checked: boolean) => onChange(checked ? [...new Set([...selected, item.slug])] : selected.filter(slug => slug !== item.slug));
    return <div className="manager-directory" data-scroll={scrollable ? "contained" : "page"}>
        <div className="manager-directory-toolbar">
            <nav className="manager-directory-location" aria-label="技能目录路径">
                <Button type="text" size="small" aria-label="返回上一级" title="返回上一级" disabled={disabled || path.length === 0} icon={<ArrowUp size={16} />} onClick={() => changePath(path.slice(0, -1))} />
                <Breadcrumb items={[
                    { title: path.length ? <Button type="link" size="small" disabled={disabled} onClick={() => changePath([])}>分类目录</Button> : <span aria-current="page">分类目录</span> },
                    ...path.map((part, i) => ({ title: i === path.length - 1 ? <span aria-current="page">{part}</span> : <Button type="link" size="small" disabled={disabled} onClick={() => changePath(path.slice(0, i + 1))}>{part}</Button> })),
                ]} />
            </nav>
            <Input.Search className="manager-directory-search" ref={searchRef} aria-label="搜索全部技能" placeholder="搜索全部技能、描述或目录" value={query} allowClear onChange={event => setQuery(event.target.value)} />
        </div>
        {searching ? <span role="status" className="manager-directory-status">全部技能 · {rows.length} 个结果</span> : null}
        <div className="manager-directory-content" role="region" aria-label="技能目录内容">
            <div className="manager-directory-grid">
                {[...folders].map(([name, slugs]) => <button key={name} type="button" disabled={disabled} className="manager-directory-tile manager-directory-folder" title={`${name} · ${slugs.size} 个技能`} onClick={() => changePath([...path, name])}>
                    <ManagerFolderIcon />
                    <span className="manager-directory-name">{name}</span>
                </button>)}
                {rows.map(({ skill: item, paths }) => <article key={item.slug} className="manager-directory-tile manager-directory-file" data-selected={selectable && selected.includes(item.slug)}>
                    {selectable ? <Checkbox className="manager-directory-checkbox" aria-label={`选择 ${item.name}`} disabled={disabled || !!item.error} checked={selected.includes(item.slug)} onChange={event => toggle(item, event.target.checked)} /> : null}
                    <Popover trigger="click" placement="bottom" title={item.name} content={<div className="manager-directory-details">
                        <p>{item.description || "暂无简介"}</p>
                        {paths.map(parts => <p className="manager-directory-status" key={parts.join("/")}>{parts.join(" / ")}</p>)}
                        {item.installed ? <p className="manager-directory-status">已接入</p> : null}
                        {item.error ? <p role="alert">{item.error}</p> : null}
                    </div>}>
                        <button type="button" className="manager-directory-file-button" disabled={disabled} title={item.name}>
                            <FileText className="manager-directory-file-icon" strokeWidth={1.25} aria-hidden="true" />
                            <span className="manager-directory-name">{item.name}</span>
                        </button>
                    </Popover>
                </article>)}
            </div>
            {folders.size === 0 && rows.length === 0 ? <p className="manager-directory-empty">{searching ? "没有找到匹配的技能" : "此目录暂无技能"}</p> : null}
        </div>
        {selectable && selected.length ? <div className="manager-directory-selection"><span>已选择 {selected.length} 个技能</span><Button size="small" disabled={disabled} onClick={() => onChange([])}>清空选择</Button></div> : null}
    </div>;
}
