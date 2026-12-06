import { App, ConfigProvider, theme } from "antd";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { PageHeader, WorkspacePage } from "../../src/components/layout/workspace-page";
import { SkillsManagerPanel } from "../../src/pages/skills/skills-manager-panel";
import "../../src/styles/theme-tokens.css";
import "../../src/styles/globals/foundation/semantic-tokens.css";
import "../../src/styles/workspace-product/02-workspace-shell.css";
import "../../src/styles/workspace-product/03-changelog-and-surfaces.css";

function Harness() {
    const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
    useEffect(() => {
        const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
        return () => observer.disconnect();
    }, []);
    return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { motion: false } }}>
        <App><div className="app-user-workspace app-product-workspace" style={{ height: "100dvh" }}><WorkspacePage><PageHeader title="技能目录" /><SkillsManagerPanel onBusyChange={() => undefined} /></WorkspacePage></div></App>
    </ConfigProvider>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
