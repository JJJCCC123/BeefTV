// 文件管理器式目录图标；颜色由目录组件的主题 token 提供。
export function ManagerFolderIcon() {
    return <svg className="manager-directory-folder-icon" viewBox="0 0 80 64" fill="none" aria-hidden="true">
        <path d="M7 14a5 5 0 0 1 5-5h17a6 6 0 0 1 4 2l5 5h29a5 5 0 0 1 5 5v32a5 5 0 0 1-5 5H12a5 5 0 0 1-5-5Z" fill="var(--manager-folder-back)" />
        <path d="M16 20h47v32H16z" fill="var(--manager-folder-paper)" />
        <path d="M20 18h46v34H20z" fill="var(--manager-folder-paper)" />
        <path d="M6 29a5 5 0 0 1 5-5h59a4 4 0 0 1 4 5l-5 25a5 5 0 0 1-5 4H12a5 5 0 0 1-5-4Z" fill="var(--manager-folder-front)" />
        <path d="M11 24h59a4 4 0 0 1 4 4H6a5 5 0 0 1 5-4Z" fill="var(--manager-folder-highlight)" />
    </svg>;
}
