import { createContext, useContext, useState, type ReactNode } from "react";

const CanvasToolbarPanelContext = createContext<{
    openPanel: string | null;
    setOpenPanel: (id: string | null) => void;
}>({ openPanel: null, setOpenPanel: () => {} });

export function CanvasToolbarPanelProvider({ children }: { children: ReactNode }) {
    const [openPanel, setOpenPanel] = useState<string | null>(null);
    return <CanvasToolbarPanelContext.Provider value={{ openPanel, setOpenPanel }}>{children}</CanvasToolbarPanelContext.Provider>;
}

export function useCanvasToolbarPanel() {
    return useContext(CanvasToolbarPanelContext);
}
