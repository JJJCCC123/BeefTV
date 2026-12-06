import * as React from "react";
import { Clapperboard } from "lucide-react";
import { AppModal } from "@/components/ui/product/app-modal";
import { contributeSlot } from "../slot-registry";
import { createFilmWorkbench } from "../../../../../plugin-packages/beeftv-plugin-film-workbench/workbench.js";
import { filmWorkbenchHost } from "./film-workbench-host";
import "../../../../../plugin-packages/beeftv-plugin-film-workbench/workbench.css";

const FilmWorkspacePage = React.lazy(() => import("./film-workspace-host").then(module => ({ default: module.FilmWorkspacePage })));
contributeSlot("local-film-workbench", "app.sidebar", { id: "local-film-workbench", label: "剪辑导出", path: "/p/local-film-workbench", icon: <Clapperboard />, order: 12 });
contributeSlot("local-film-workbench", "app.page", { title: "剪辑导出", component: () => <React.Suspense fallback={<p>正在读取剪辑台…</p>}><FilmWorkspacePage /></React.Suspense> });

contributeSlot("local-film-workbench", "canvas.node", {
    ...createFilmWorkbench({ React, Modal: AppModal, ...filmWorkbenchHost }),
    acceptsInputKind: "video",
    icon: <Clapperboard aria-hidden="true" />,
});
