import { describe,expect,it } from "bun:test";
import { managerDirectoryTree, managerDirectoryView, searchManagerSkills } from "../src/pages/skills/manager-directory-view";
import type { ManagerCatalog } from "../src/services/api/skills-manager";
describe("Manager directory navigation",()=>{
    const catalog:ManagerCatalog={root:"central",skills:["director","asset","orphan"].map(slug=>({slug,name:slug,description:"",installed:false})),directories:[
        {id:"root",path:["漫剧"],slugs:["director","asset"],order:0},
        {id:"dir",path:["漫剧","导演"],slugs:["director"],order:1},
        {id:"asset",path:["漫剧","资产"],slugs:["asset"],order:2},
    ]};
    it("shows immediate folders without mixing parent aggregate skill memberships",()=>{
        const root=managerDirectoryView(catalog,[]);
        expect([...root.folders.keys()]).toEqual(["漫剧","未分类"]);
        expect(root.rows).toEqual([]);
        const group=managerDirectoryView(catalog,["漫剧"]);
        expect([...group.folders.keys()]).toEqual(["导演","资产"]);
        expect(group.rows).toEqual([]);expect(group.extras).toEqual([]);
    });
    it("only exposes the selected leaf and retains uncategorized skills",()=>{
        expect(managerDirectoryView(catalog,["漫剧","导演"]).rows.map(item=>item.slug)).toEqual(["director"]);
        expect(managerDirectoryView(catalog,["未分类"]).rows.map(item=>item.slug)).toEqual(["orphan"]);
    });
    it("preserves directory IDs when parents arrive after children", () => {
        const tree = managerDirectoryTree([catalog.directories![1], catalog.directories![0], catalog.directories![2]]);
        expect(tree).toEqual([{ value: "root", title: "漫剧", selectable: true, children: [
            { value: "dir", title: "导演", selectable: true, children: [] },
            { value: "asset", title: "资产", selectable: true, children: [] },
        ] }]);
    });
    it("keeps missing intermediate directories navigable without inventing selectable IDs", () => {
        const tree = managerDirectoryTree([catalog.directories![1]]);
        expect(tree[0].selectable).toBe(false);
        expect(tree[0].children[0].value).toBe("dir");
    });
});

describe("Manager catalog search", () => {
    const catalog: ManagerCatalog = {
        root: "central",
        skills: [
            { slug: "storyboard", name: "分镜设计", description: "拆解镜头语言", installed: false },
            { slug: "casting", name: "角色设计", description: "统一人物形象", installed: true },
            { slug: "orphan", name: "独立技能", description: "", installed: false },
        ],
        directories: [
            { id: "root", path: ["漫剧"], slugs: ["storyboard", "casting"], order: 0 },
            { id: "shots", path: ["漫剧", "导演", "分镜"], slugs: ["storyboard"], order: 1 },
            { id: "assets", path: ["漫剧", "资产"], slugs: ["casting"], order: 2 },
            { id: "shared", path: ["经典转绘"], slugs: ["storyboard"], order: 3 },
        ],
    };

    it("finds deeply nested skills and matches name, description, slug and directory", () => {
        for (const query of ["分镜设计", "镜头语言", " STORYBOARD ", "导演"]) {
            expect(searchManagerSkills(catalog, query).map(item => item.skill.slug)).toEqual(["storyboard"]);
        }
        expect(searchManagerSkills(catalog, "漫剧").map(item => item.skill.slug)).toEqual(["storyboard", "casting"]);
        expect(searchManagerSkills(catalog, "漫剧 人物").map(item => item.skill.slug)).toEqual(["casting"]);
    });

    it("returns a shared skill once and shows its deepest independent directory paths", () => {
        expect(searchManagerSkills(catalog, "分镜")).toEqual([{
            skill: catalog.skills[0],
            paths: [["漫剧", "导演", "分镜"], ["经典转绘"]],
        }]);
    });

    it("keeps uncategorized skills discoverable and distinguishes an empty query from no matches", () => {
        expect(searchManagerSkills(catalog, "未分类")).toEqual([{ skill: catalog.skills[2], paths: [["未分类"]] }]);
        expect(searchManagerSkills(catalog, "不存在的技能")).toEqual([]);
        expect(searchManagerSkills(catalog, "  ")).toEqual([]);
        expect(searchManagerSkills({ root: "", skills: catalog.skills }, "独立")[0]?.paths).toEqual([["未分类"]]);
    });
});
