import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";

let browser: Browser;
let script: string;
let css: string;
beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/skills-directory-harness.tsx"],
        target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    css = (await Promise.all(build.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text()))).join("\n");
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
}, 30_000);
afterAll(async () => { await browser?.close(); });

async function openSkills(page: Page) {
    const requests: URLSearchParams[] = [];
    const errors: string[] = [];
    let managerFailure = false;
    page.setDefaultTimeout(5_000);
    page.on("pageerror", error => errors.push(error.message));
    const ok = (data: unknown) => ({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
    await page.route("https://skills-directory.test/**", async route => {
        const url = new URL(route.request().url());
        if (url.pathname === "/harness.js") return route.fulfill({ contentType: "application/javascript", body: script });
        if (url.pathname === "/harness.css") return route.fulfill({ contentType: "text/css", body: css });
        if (url.pathname === "/api/skills/manager") {
            if (managerFailure) return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: 400, msg: "中央库暂时不可读取" }) });
            return route.fulfill(ok({ root: "central", skills: [], directories: [
                { id: "film", path: ["影视"], slugs: [], order: 0 },
                { id: "shots", path: ["影视", "分镜"], slugs: [], order: 1 },
                { id: "music", path: ["音乐"], slugs: [], order: 2 },
            ] }));
        }
        if (url.pathname === "/api/skills") {
            requests.push(url.searchParams);
            const directory = url.searchParams.get("directory") || "";
            const pageNumber = Number(url.searchParams.get("page") || "1");
            const total = directory === "shots" ? 24 : directory === "unclassified" ? 3 : 45;
            const skills = Array.from({ length: Math.min(20, Math.max(0, total - (pageNumber - 1) * 20)) }, (_, i) => ({
                skillId: `${directory}-${pageNumber}-${i}`, skillName: `${directory === "shots" ? "分镜" : "创作"}技能 ${(pageNumber - 1) * 20 + i + 1}`,
                sourceType: "manager", isAdded: true, isOwner: true, description: "只在详情中展示的完整说明",
            }));
            return route.fulfill(ok({ skills, totalCount: total, page: pageNumber, pageSize: 20, hasMore: pageNumber * 20 < total, categories: [] }));
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill(ok({ token: "test-ui-session", skillScriptAutoRun: false }));
        return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body,#root{margin:0;height:100%;font-family:system-ui}*{box-sizing:border-box}</style><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>' });
    });
    await page.goto("https://skills-directory.test/");
    await page.getByRole("button", { name: "创作技能 1", exact: true }).waitFor();
    await page.getByRole("combobox", { name: "技能分类目录" }).waitFor({ state: "visible" });
    return { requests, errors, failManager: () => { managerFailure = true; } };
}

test("category selection filters on the server, resets pagination and preserves search", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
        const state = await openSkills(page);
        await page.getByRole("button", { name: "下一页", exact: true }).click();
        await page.getByRole("button", { name: "创作技能 21", exact: true }).waitFor();
        await page.getByRole("button", { name: "搜索技能", exact: true }).click();
        await page.getByRole("textbox", { name: "搜索技能", exact: true }).fill("镜头");
        await page.waitForFunction(() => document.querySelector(".admin-pagination-total")?.textContent?.startsWith("1-20"));
        await page.getByRole("combobox", { name: "技能分类目录" }).click();
        await page.getByRole("combobox", { name: "技能分类目录" }).fill("分镜");
        await page.getByText("分镜", { exact: true }).click();
        await page.getByRole("button", { name: "分镜技能 1", exact: true }).waitFor();
        const selected = state.requests.at(-1)!;
        expect(selected.get("directory")).toBe("shots");
        expect(selected.get("page")).toBe("1");
        expect(selected.get("search")).toBe("镜头");
        expect(await page.locator(".workspace-list-copy").first().innerText()).toBe("分镜技能 1");
        await page.getByRole("button", { name: "下一页", exact: true }).click();
        await page.getByRole("button", { name: "分镜技能 21", exact: true }).waitFor();
        expect(state.requests.at(-1)!.get("directory")).toBe("shots");
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

test("category controls fit narrow windows in both themes and remain clearable after a read failure", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
        const state = await openSkills(page);
        await page.getByRole("combobox", { name: "技能分类目录" }).click();
        await page.getByText("未分类及其他来源", { exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll(".workspace-list-row").length === 3);
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            const box = await page.locator(".skill-directory-select").boundingBox();
            expect(box!.width).toBeGreaterThan(150);
            expect(box!.x + box!.width).toBeLessThanOrEqual(391);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        state.failManager();
        await page.getByRole("button", { name: "刷新技能", exact: true }).click();
        await page.getByText("分类读取失败：中央库暂时不可读取", { exact: true }).waitFor();
        await page.locator(".skill-directory-select .ant-select-clear").click({ force: true });
        await page.getByRole("button", { name: "创作技能 20", exact: true }).waitFor();
        expect(state.requests.at(-1)!.get("directory")).toBeNull();
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});
