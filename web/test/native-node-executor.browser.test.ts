import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async()=>{
 const build=await Bun.build({entrypoints:[import.meta.dir+"/fixtures/native-node-executor-harness.tsx"],target:"browser",define:{"process.env.NODE_ENV":'"production"',"import.meta.env":"{}"},plugins:[{name:"alias",setup(builder){
  builder.onResolve({filter:/^@\/components\/model-logo$/},()=>({path:"model-logo",namespace:"test-icons"}));
  builder.onLoad({filter:/.*/,namespace:"test-icons"},()=>({contents:"export function ModelLogo() { return null; }",loader:"js"}));
  builder.onResolve({filter:/^@\//},args=>({path:Bun.resolveSync("../src/"+args.path.slice(2),import.meta.dir)}));
 }}]});
 if(!build.success)throw new Error(build.logs.join("\n"));
 const js=await build.outputs.find(output=>output.path.endsWith(".js"))!.text();
 server=Bun.serve({port:0,fetch(req){return new URL(req.url).pathname==="/harness.js"?new Response(js,{headers:{"Content-Type":"application/javascript"}}):new Response('<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/harness.js"></script>',{headers:{"Content-Type":"text/html;charset=utf-8"}});}});
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
},60000);
afterAll(async()=>{await browser?.close();server?.stop(true);});

test("点击原生生成箭头执行绑定任务，当前规则传入插件且不会发起普通生成",async()=>{
 const page=await browser.newPage({viewport:{width:900,height:900}});
 const errors:string[]=[],generationRequests:string[]=[];
 page.on("pageerror",error=>errors.push(error.message));
 await page.route("**/api/**",route=>{
  const url=route.request().url();
  if(/\/generate|\/chat\/completions|\/image\/ai|\/text\/ai/.test(url))generationRequests.push(url);
  return route.fulfill({json:{code:0,data:[],msg:""}});
 });
 try{
  await page.goto(server.url.href);
  const arrow=page.getByRole("button",{name:"执行任务",exact:true});
  await arrow.waitFor();expect(await arrow.isEnabled()).toBe(true);
  await arrow.click();
  await page.waitForFunction(()=>Boolean(document.querySelector("output")?.textContent));
  const result=JSON.parse(await page.locator("output").first().textContent()||"{}");
  expect(result).toEqual({calls:1,prompt:"逐镜识别规则",nodeId:"original",model:"test-channel::test-model"});
  expect(await page.getByRole("button",{name:"执行中",exact:true}).isDisabled()).toBe(true);
  await page.getByRole("button",{name:"完成模拟任务",exact:true}).click();
  await arrow.waitFor();expect(await arrow.isEnabled()).toBe(true);
  expect(generationRequests).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();}
},60000);
