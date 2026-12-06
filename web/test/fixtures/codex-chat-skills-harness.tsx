import { App, ConfigProvider, theme } from "antd";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { CodexChatPanel } from "../../src/pages/codex-chat/panel";
import "../../src/styles/theme-tokens.css";
import "../../src/styles/globals/foundation/semantic-tokens.css";
import "../../src/styles/globals/workspace/workspace-launchpad-and-settings.css";

function Harness() {
    const [provider,setProvider]=useState<"codex"|"workbuddy">("codex");
    const [scope,setScope]=useState("workspace");
    return <div className="app-user-workspace"><button onClick={()=>setProvider(value=>value==="codex"?"workbuddy":"codex")}>切换提供方</button><button onClick={()=>setScope(value=>value==="workspace"?"canvas-b":"workspace")}>切换范围</button><CodexChatPanel provider={provider} scope={scope}/></div>;
}

function TestProviders() {
    const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
    useEffect(() => {
        const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
        return () => observer.disconnect();
    }, []);
    return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { motion: false } }}><App><Harness /></App></ConfigProvider>;
}

createRoot(document.getElementById("root")!).render(<TestProviders />);
