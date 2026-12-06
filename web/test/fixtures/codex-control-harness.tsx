import { App, ConfigProvider, theme } from "antd";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { CodexChatWorkspace } from "../../src/pages/codex-chat/workspace";
import "../../src/styles/theme-tokens.css";
import "../../src/styles/globals/foundation/semantic-tokens.css";
import "../../src/styles/globals/workspace/workspace-launchpad-and-settings.css";
import "../../src/styles/workspace-product/02-workspace-shell.css";

window.__BEEFTV_HARNESS__ = { embedded: true, apiBase: "/beeftv/app/api" };

function Harness() {
    const [dark, setDark] = useState(false);
    useEffect(() => {
        const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
        return () => observer.disconnect();
    }, []);
    return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { motion: false } }}><App>
        <MemoryRouter><div className="app-user-workspace app-product-workspace" style={{ height: "100vh" }}><CodexChatWorkspace /></div></MemoryRouter>
    </App></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
