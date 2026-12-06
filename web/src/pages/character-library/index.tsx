import { Alert, App, Button, Input, Segmented, Select, Spin } from "antd";
import { RefreshCw, Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { CollectionGrid, PageHeader, PaginationBar, WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { characterEntry, characterLibraryConfig, configureCharacterLibrary, listCharacterEntries, type CharacterEntry, type CharacterPage } from "@/services/api/character-library";
import { LibraryImage } from "./library-image";
import { LibraryCategories } from "./categories";

export default function CharacterLibraryPage() {
    const { message } = App.useApp();
    const [section, setSection] = useState("entries");
    const [query, setQuery] = useState("");
    const [search, setSearch] = useState("");
    const [topic, setTopic] = useState<string>();
    const [style, setStyle] = useState<string>();
    const [group,setGroup] = useState("prompts");
    const [secondary,setSecondary] = useState<string>();
    const [theme,setTheme] = useState<string>();
    const [source,setSource] = useState<string>();
    const [page, setPage] = useState(1);
    const [revision, setRevision] = useState(0);
    const [data, setData] = useState<CharacterPage>();
    const [catalogPath, setCatalogPath] = useState("");
    const [pathInput, setPathInput] = useState("");
    const [configLoaded, setConfigLoaded] = useState(false);
    const [settings, setSettings] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [configError, setConfigError] = useState("");
    const [loading, setLoading] = useState(false);
    const [detail, setDetail] = useState<CharacterEntry>();
    const detailRequest = useRef<AbortController | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    useEffect(() => {
        const timer = setTimeout(() => { setSearch(query); setPage(1); }, 250);
        return () => clearTimeout(timer);
    }, [query]);
    useEffect(() => {
        const controller = new AbortController();
        void characterLibraryConfig(controller.signal).then(config => {
            if (!controller.signal.aborted) { setCatalogPath(config.catalogPath); setPathInput(config.catalogPath); setConfigLoaded(true); }
        }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取角色库配置失败"); });
        return () => controller.abort();
    }, [revision]);
    useEffect(() => {
        if (!catalogPath) return;
        const controller = new AbortController();
        setLoading(true); setError("");
        void listCharacterEntries({ section, page, pageSize: 24, q: search, topic, style, group, secondary, theme, source }, controller.signal).then(result => {
            if (!controller.signal.aborted) setData(result);
        }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取角色库失败"); })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [catalogPath, page, revision, search, section, style, topic, group, secondary, theme, source]);
    useEffect(() => () => detailRequest.current?.abort(), []);
    const openEntry = async (entry: CharacterEntry) => {
        detailRequest.current?.abort();
        const request = new AbortController(); detailRequest.current = request;
        setDetail(entry); setDetailLoading(true);
        try { const next = await characterEntry(section, entry.id, request.signal); if (!request.signal.aborted) setDetail(next); }
        catch (cause) { if (!request.signal.aborted) { message.error(cause instanceof Error ? cause.message : "读取详情失败"); setDetail(undefined); } }
        finally { if (!request.signal.aborted) setDetailLoading(false); }
    };
    const connect = async () => {
        if (saving) return;
        setSaving(true); setConfigError("");
        try { await configureCharacterLibrary(pathInput); setSettings(false); setPage(1); setRevision(value => value + 1); }
        catch (cause) { setConfigError(cause instanceof Error ? cause.message : "连接角色库失败"); }
        finally { setSaving(false); }
    };
    const copy = async (value: string) => {
        try { await navigator.clipboard.writeText(value); message.success("已复制"); }
        catch { message.error("复制失败，请选中文字后手动复制"); }
    };
    return <WorkspacePage>
        <PageHeader title="角色库" actions={<><Button icon={<RefreshCw className="size-4" />} onClick={() => setRevision(value => value + 1)}>刷新</Button><Button icon={<Settings2 className="size-4" />} onClick={() => { setPathInput(catalogPath); setConfigError(""); setSettings(true); }}>连接目录</Button></>} />
        <div className="my-3 flex flex-wrap gap-3">
            <Segmented value={section} options={[{ label: "素材与提示词", value: "entries" }, { label: "提示词方案", value: "schemes" }]} onChange={value => { setSection(value); setGroup(value === "entries" ? "prompts" : "methods"); setPage(1); setTopic(undefined); setStyle(undefined); setSecondary(undefined); setTheme(undefined); setSource(undefined); }} />
            <Input.Search className="min-w-40 flex-1" aria-label="搜索角色库" placeholder="搜索名称或提示词" value={query} onChange={event => setQuery(event.target.value)} />
            <Select aria-label="主题" placeholder="全部主题" allowClear value={topic} className="min-w-32" options={data?.topics.map(value => ({ value, label: value }))} onChange={value => { setTopic(value); setPage(1); }} />
            <Select aria-label="题材" placeholder="全部题材" allowClear value={theme} className="min-w-32" options={data?.facets.themes.map(item => ({value:item.value,label:item.value}))} onChange={value=>{setTheme(value);setPage(1);}} />
            <Select aria-label="来源" placeholder="全部来源" allowClear value={source} className="min-w-32" options={data?.facets.sources.map(item => ({value:item.value,label:item.value}))} onChange={value=>{setSource(value);setPage(1);}} />
        </div>
        {error ? <Alert type="error" showIcon title={error} /> : null}
        {!configLoaded && !error ? <Spin /> : null}
        {configLoaded && !catalogPath ? <WorkspaceState title="连接现有角色库后即可浏览" action={<Button onClick={() => setSettings(true)}>连接角色库</Button>} /> : null}
        {catalogPath ? <div className="flex flex-col items-start gap-4 lg:flex-row"><LibraryCategories data={data} group={group} style={style} secondary={secondary} onGroup={value=>{setGroup(value);setStyle(undefined);setSecondary(undefined);setTopic(undefined);setTheme(undefined);setSource(undefined);setPage(1);}} onStyle={value=>{setStyle(value);setSecondary(undefined);setPage(1);}} onSecondary={value=>{setSecondary(value);setPage(1);}} /><div className="min-w-0 flex-1"><Spin spinning={loading}><CollectionGrid>{!error && data?.items.map(entry => <article key={entry.id} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
            <button type="button" className="w-full text-left" onClick={() => void openEntry(entry)}><LibraryImage id={entry.cover || entry.preview || entry.images[0]} title={entry.title} portrait={entry.topics.includes("人物")} /><h2 className="mt-3 text-sm font-medium">{entry.title}</h2></button>
            <p className="mt-2 text-xs text-[var(--user-ink-muted)]">{[entry.secondary,...entry.topics,...entry.styles].filter(Boolean).join(" · ")}</p>
        </article>)}</CollectionGrid>{!loading && !error && data?.total === 0 ? <WorkspaceState compact title="没有匹配条目" /> : null}</Spin></div></div> : null}
        {data && !error ? <PaginationBar current={page} pageSize={24} total={data.total} pageSizeOptions={[24]} onChange={next => setPage(next)} /> : null}
        <AppModal open={settings} title="连接角色库" onCancel={() => { if (!saving) setSettings(false); }} onOk={() => void connect()} confirmLoading={saving} okText="连接" destroyOnHidden>
            <p className="mb-3 text-sm text-[var(--user-ink-muted)]">选择现有角色库的 catalog.json，图片继续从原目录读取。</p>
            <Input aria-label="角色库目录文件" value={pathInput} disabled={saving} onChange={event => setPathInput(event.target.value)} placeholder="catalog.json 完整路径" />
            {configError ? <Alert className="mt-3" type="error" title={configError} /> : null}
        </AppModal>
        <AppModal open={Boolean(detail)} title={detail?.title} width={900} scrollBody footer={null} onCancel={() => { detailRequest.current?.abort(); setDetail(undefined); }} destroyOnHidden>
            <Spin spinning={detailLoading}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{detail?.images.map(id => <LibraryImage key={id} id={id} title={detail.title} preview />)}</div>
                {[{ label: "提示词", value: detail?.body }, { label: "负面提示词", value: detail?.negative }, { label: "用途", value: detail?.use }, { label: "输入", value: detail?.input }, { label: "输出", value: detail?.output }, { label: "备注", value: detail?.note }].map(field => field.value ? <section className="mt-5" key={field.label}>
                    <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-medium">{field.label}</h3><Button size="small" onClick={() => void copy(field.value!)}>复制</Button></div>
                    <p className="whitespace-pre-wrap break-words text-sm leading-6">{field.value}</p>
                </section> : null)}
                {detail?.source ? <p className="mt-5 text-sm">来源：{detail.source}</p> : null}
                {detail?.links.map((link,index)=><p key={index} className="mt-2 break-words text-sm">{link.label}：{link.path}</p>)}
            </Spin>
        </AppModal>
    </WorkspacePage>;
}
