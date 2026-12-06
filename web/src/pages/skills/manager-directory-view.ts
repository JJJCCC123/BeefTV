import type { ManagerCatalog, ManagerDirectory } from "@/services/api/skills-manager";

type DirectoryTreeNode = { value: string; title: string; selectable: boolean; children: DirectoryTreeNode[] };

export function managerDirectoryTree(directories: ManagerDirectory[]) {
    const roots: DirectoryTreeNode[] = [];
    const nodes = new Map<string, DirectoryTreeNode>();
    for (const directory of directories) {
        let siblings = roots;
        directory.path.forEach((part, index) => {
            const key = JSON.stringify(directory.path.slice(0, index + 1));
            let node = nodes.get(key);
            if (!node) {
                node = { value: `path:${key}`, title: part, selectable: false, children: [] };
                nodes.set(key, node);
                siblings.push(node);
            }
            if (index === directory.path.length - 1) {
                node.value = directory.id;
                node.selectable = true;
            }
            siblings = node.children;
        });
    }
    return roots;
}

export function managerDirectoryView(catalog:ManagerCatalog,path:string[]) {
    const matches=(parts:string[])=>path.every((part,i)=>parts[i]===part);
    const directories=catalog.directories??[];
    const folders=new Map<string,Set<string>>();
    for(const directory of directories) {
        if(!matches(directory.path)||directory.path.length<=path.length)continue;
        const name=directory.path[path.length];
        const set=folders.get(name)??new Set<string>();
        for(const slug of directory.slugs)set.add(slug);
        folders.set(name,set);
    }
    const assigned=new Set(directories.flatMap(item=>item.slugs));
    const unclassified=catalog.skills.filter(item=>!assigned.has(item.slug));
    if(path.length===0&&unclassified.length)folders.set("未分类",new Set(unclassified.map(item=>item.slug)));
    const direct=new Set(directories.filter(item=>matches(item.path)&&item.path.length===path.length).flatMap(item=>item.slugs));
    const descendant=new Set([...folders.values()].flatMap(set=>[...set]));
    const extras=catalog.skills.filter(item=>direct.has(item.slug)&&!descendant.has(item.slug));
    const allRows=path[0]==="未分类"?unclassified:catalog.skills.filter(item=>direct.has(item.slug));
    return {folders,rows:folders.size?[]:allRows,extras:folders.size?extras:[]};
}

export function searchManagerSkills(catalog: ManagerCatalog, query: string) {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const locations = new Map<string, string[][]>();
    for (const directory of catalog.directories ?? []) {
        for (const slug of directory.slugs) {
            const paths = locations.get(slug) ?? [];
            if (!paths.some(path => path.length === directory.path.length && path.every((part, i) => part === directory.path[i]))) paths.push(directory.path);
            locations.set(slug, paths);
        }
    }
    return catalog.skills.flatMap(skill => {
        const assigned = locations.get(skill.slug) ?? [];
        const paths = assigned.length ? assigned.filter(path => !assigned.some(other => other.length > path.length && path.every((part, i) => part === other[i]))) : [["未分类"]];
        const fields = [skill.name, skill.slug, skill.description, ...paths.map(path => path.join(" / "))].map(value => value.toLocaleLowerCase());
        return terms.every(term => fields.some(value => value.includes(term))) ? [{ skill, paths }] : [];
    });
}
