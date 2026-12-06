import { lazy, Suspense } from "react";
import { UsersRound } from "lucide-react";
import { contributeSlot } from "../slot-registry";

const id = "local-character-library";
const Page = lazy(() => import("@/pages/character-library"));
// Shipped workspace UI owns these slots; it is independent of optional installed packages.
contributeSlot(id, "app.sidebar", { id, label: "角色库", path: `/p/${id}`, icon: <UsersRound />, order: 9 });
contributeSlot(id, "app.page", { title: "角色库", component: () => <Suspense fallback={<p>正在读取角色库…</p>}><Page /></Suspense> });
