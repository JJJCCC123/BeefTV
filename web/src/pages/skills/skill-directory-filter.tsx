import { Alert, Button, TreeSelect } from "antd";
import { useEffect, useState } from "react";
import { getSkillsManager, type ManagerDirectory } from "@/services/api/skills-manager";
import { managerDirectoryTree } from "./manager-directory-view";

export function SkillDirectoryFilter({ value, onChange, revision }: {
    value: string;
    onChange: (value: string) => void;
    revision: number;
}) {
    const [directories, setDirectories] = useState<ManagerDirectory[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError("");
        void getSkillsManager(controller.signal).then(catalog => {
            if (!controller.signal.aborted) setDirectories(catalog.directories ?? []);
        }).catch(cause => {
            if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取技能分类");
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false);
        });
        return () => controller.abort();
    }, [revision, retry]);
    return <div className="skill-directory-filter">
        <TreeSelect
            aria-label="技能分类目录"
            placeholder="全部技能"
            className="skill-directory-select"
            value={value || undefined}
            onChange={next => onChange(next ?? "")}
            treeData={[
                ...managerDirectoryTree(directories),
                { value: "unclassified", title: "未分类及其他来源" },
            ]}
            loading={loading}
            disabled={loading}
            allowClear
            showSearch
            treeNodeFilterProp="title"
        />
        {error ? <Alert type="warning" showIcon title={`分类读取失败：${error}`} action={<Button size="small" onClick={() => setRetry(n => n + 1)}>重试</Button>} /> : null}
    </div>;
}
