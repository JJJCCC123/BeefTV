import { App, ConfigProvider, theme } from "antd";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { MemoryRouter } from "react-router";
import SkillMarketplace from "../../src/pages/skills/marketplace";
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
        <App><div className="app-user-workspace" style={{ height: "100dvh" }}>
            <MemoryRouter initialEntries={["/skills?tab=mine"]}><SkillMarketplace /></MemoryRouter>
        </div></App>
    </ConfigProvider>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
