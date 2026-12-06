import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import type { ManagerCatalog } from "../src/services/api/skills-manager";

let browser: Browser;
let script: string;
let css: string;
const catalog: ManagerCatalog = {
    root: "central",
    skills: [
        { slug: "storyboard", name: "分镜设计", description: "拆解镜头语言，规划画面与节奏。", installed: true },
        { slug: "direct", name: "创作统筹", description: "统筹当前创作流程。", installed: true },
        { slug: "orphan", name: "独立技能", description: "尚未分类的技能。", installed: true },
    ],
    directories: [
        { id: "default", path: ["Default"], slugs: [], order: 0 },
        { id: "creation", path: ["创作节点"], slugs: ["storyboard", "direct"], order: 1 },
        { id: "redraw", path: ["创作节点", "经典转绘"], slugs: ["storyboard"], order: 2 },
        { id: "storyboard", path: ["创作节点", "经典转绘", "分镜"], slugs: ["storyboard"], order: 3 },
        ...["AI管理", "能力库", "大橘视觉", "丹引", "老李"].map((name, i) => ({ id: `group-${i}`, path: [name], slugs: [], order: i + 4 })),
    ],
};

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/manager-folders-harness.tsx"],
        target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    css = (await Promise.all(build.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text()))).join("\n");
    if (process.env.BEEFTV_UI_CSS) css = await Bun.file(process.env.BEEFTV_UI_CSS).text() + "\n" + css;
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
}, 30_000);
afterAll(async () => { await browser?.close(); });

async function openDirectory(page: Page) {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(5_000);
    await page.route("https://manager-folders.test/**", async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/harness.js") return route.fulfill({ contentType: "application/javascript", body: script });
        if (path === "/harness.css") return route.fulfill({ contentType: "text/css", body: css });
        if (path === "/api/skills/manager") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data: catalog }) });
        if (path.startsWith("/api/")) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data: { token: "test-ui-session" } }) });
        return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;height:100%;font-family:system-ui}*{box-sizing:border-box}body{background:var(--bg);color:var(--fg)}</style><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>' });
    });
    await page.goto("https://manager-folders.test/");
    await page.getByRole("button", { name: "创作节点", exact: true }).waitFor();
    return errors;
}

test("folders flow horizontally and open one level at a time, including files beside subfolders", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
        const errors = await openDirectory(page);
        const folders = page.locator(".manager-directory-folder");
        expect(await folders.count()).toBe(8);
        const first = (await folders.nth(0).boundingBox())!;
        const second = (await folders.nth(1).boundingBox())!;
        expect(second.x).toBeGreaterThan(first.x + first.width);
        expect(second.y).toBe(first.y);
        expect(await page.getByRole("button", { name: "返回上一级", exact: true }).isDisabled()).toBe(true);

        await page.getByRole("button", { name: "创作节点", exact: true }).click();
        await page.getByRole("button", { name: "经典转绘", exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "创作统筹", exact: true }).isVisible()).toBe(true);
        expect(await page.getByRole("button", { name: "分镜设计", exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: "经典转绘", exact: true }).click();
        await page.getByRole("button", { name: "分镜", exact: true }).click();
        await page.getByRole("button", { name: "分镜设计", exact: true }).click();
        await page.getByText("拆解镜头语言，规划画面与节奏。", { exact: true }).waitFor();
        await page.getByRole("button", { name: "返回上一级", exact: true }).click();
        await page.getByRole("button", { name: "分镜", exact: true }).waitFor();
        await page.getByRole("button", { name: "分类目录", exact: true }).click();
        await page.getByRole("button", { name: "未分类", exact: true }).click();
        await page.getByRole("button", { name: "独立技能", exact: true }).waitFor();
        await page.getByRole("button", { name: "返回上一级", exact: true }).click();
        await page.getByRole("button", { name: "Default", exact: true }).click();
        await page.getByText("此目录暂无技能", { exact: true }).waitFor();
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 15_000);

test("folder icons wrap in narrow windows and keep readable names and keyboard focus in both themes", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
        const errors = await openDirectory(page);
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            const folders = page.locator(".manager-directory-folder");
            const first = (await folders.first().boundingBox())!;
            const last = (await folders.last().boundingBox())!;
            expect(last.y).toBeGreaterThan(first.y);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            const contrast = await folders.first().evaluate(element => {
                const context = document.createElement("canvas").getContext("2d")!;
                const luminance = (color: string) => {
                    context.fillStyle = color;
                    context.fillRect(0, 0, 1, 1);
                    const channels = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
                        const channel = value / 255;
                        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
                    });
                    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
                };
                const text = luminance(getComputedStyle(element).color);
                const background = luminance(getComputedStyle(document.body).backgroundColor);
                return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
            });
            expect(contrast).toBeGreaterThanOrEqual(4.5);
            if (process.env.BEEFTV_UI_SCREENSHOTS) await page.screenshot({ path: `${process.env.BEEFTV_UI_SCREENSHOTS}/folders-${dark ? "dark" : "light"}-narrow.png`, fullPage: true });
        }
        await page.setViewportSize({ width: 1280, height: 900 });
        if (process.env.BEEFTV_UI_SCREENSHOTS) await page.screenshot({ path: `${process.env.BEEFTV_UI_SCREENSHOTS}/folders-dark-desktop.png`, fullPage: true });
        const creation = page.getByRole("button", { name: "创作节点", exact: true });
        await creation.focus();
        expect(await creation.evaluate(element => getComputedStyle(element).outlineStyle)).toBe("solid");
        await page.keyboard.press("Enter");
        await page.getByRole("button", { name: "经典转绘", exact: true }).waitFor();
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 15_000);
