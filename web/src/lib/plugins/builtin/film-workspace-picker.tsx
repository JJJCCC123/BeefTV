import { useEffect, useState } from "react";
import { Alert, Button, Select } from "antd";
import { listEditingCanvases, type EditingCanvasPage } from "@/services/api/film-workbench";

/** Canvas selection changes the source, while the editing surface stays in place. */
export function FilmCanvasPicker({ value, title, onChange }: {
    value: string; title?: string; onChange: (id: string) => Promise<void>;
}) {
    const [query, setQuery] = useState("");
    const [page, setPage] = useState(1);
    const [result, setResult] = useState<EditingCanvasPage | null>(null);
    const [loading, setLoading] = useState(false);
    const [switching, setSwitching] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        const timer = setTimeout(() => {
            void listEditingCanvases(query, page, controller.signal).then(next => {
                if (!controller.signal.aborted) { setResult(next); setError(""); setLoading(false); }
            }).catch(cause => { if (!controller.signal.aborted) { setError(cause.message); setLoading(false); } });
        }, 180);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [query, page]);
    useEffect(() => {
        if (!value && result?.projects[0]) void onChange(result.projects[0].id).catch(cause => setError(cause.message));
    }, [value, result, onChange]);
    const options = result?.projects.map(item => ({ value: item.id, label: item.canvasTitle || item.title })) || [];
    if (value && !options.some(item => item.value === value)) options.unshift({ value, label: title || "当前画布" });
    return <div className="film-canvas-selector">
        <Select aria-label="切换剪辑画布" className="film-canvas-select" value={value || undefined}
            placeholder={loading ? "正在读取画布…" : "选择画布"} loading={loading || switching} disabled={switching}
            options={options} showSearch={{ filterOption: false, onSearch: text => { setQuery(text); setPage(1); } }}
            notFoundContent={error || (loading ? "正在读取…" : query ? "没有匹配的画布" : "暂无画布")}
            onChange={id => { setSwitching(true); void onChange(id).catch(cause => setError(cause.message)).finally(() => setSwitching(false)); }}
            popupRender={menu => <>{menu}{result && result.total > 12 ? <div className="film-picker-pages">
                <Button size="small" disabled={page <= 1 || loading} onClick={() => setPage(current => current - 1)}>上一页</Button>
                <span>{page} / {Math.ceil(result.total / 12)}</span>
                <Button size="small" disabled={!result.hasMore || loading} onClick={() => setPage(current => current + 1)}>下一页</Button>
            </div> : null}</>} />
        {error ? <Alert type="error" title={error} /> : null}
    </div>;
}
