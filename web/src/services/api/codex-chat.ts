import { compactApiParams, http } from "./request";
export type CodexStatus = { ready: boolean; executable: string; defaultModel?:string; defaultReasoningEffort?:string; error?: string; models: {id:string;model:string;displayName:string;isDefault:boolean;defaultReasoningEffort?:string;supportedReasoningEfforts?:{reasoningEffort:string;description:string}[]}[] };
export type ChatImage = {id:string;name:string};
export type ChatAccess = "read-only" | "full";
export type CodexGoal = {threadId:string;objective:string;status:"active"|"paused"|"blocked"|"usageLimited"|"budgetLimited"|"complete";tokenBudget:number|null;tokensUsed:number;timeUsedSeconds:number;createdAt:number;updatedAt:number};
export type ChatUserInputOption = {label:string;description:string};
export type ChatUserInputQuestion = {id:string;header:string;question:string;options?:ChatUserInputOption[];isOther?:boolean;isSecret?:boolean};
export type ChatUserInput = {id:string;threadId:string;turnId:string;itemId:string;isBlocking:boolean;questions:ChatUserInputQuestion[]};
export type ChatUserInputAnswers = Record<string,{answers:string[]}>;
export type ChatUserInputRecord = {questions:ChatUserInputQuestion[];answers:ChatUserInputAnswers};
export type ChatMessage = {role:string;text:string;error?:string;images?:ChatImage[];dispatchId?:string;userInput?:ChatUserInputRecord};
export type ChatDispatchReceipt = {id:string;canvasId:string;canvasTitle:string;conversationId:string;sourceConversationId:string;action:"send"|"stop";text:string;messageIndex:number;state:"preparing"|"sent"|"failed"|"uncertain";error?:string;createdAt:string};
export type CodexSession = { conversationId?:string;dispatches?:ChatDispatchReceipt[];threadId?:string;model?:string;reasoningEffort?:string;access?:ChatAccess;canSteer?:boolean;models?:CodexStatus["models"];goal?:CodexGoal;messages:ChatMessage[];skills?:string[];busy:boolean;progress?:string;error?:string;userInputs?:ChatUserInput[];approvals:{id:string;method:string;details:Record<string,unknown>}[] };
export type CanvasChatSummary = {canvasId:string;title:string;conversationId:string;busy:boolean;progress?:string;error?:string;messageCount:number;folderId?:string;revision:number;updatedAt:string};
export type CanvasChatPage = {items:CanvasChatSummary[];total:number;page:number;pageSize:number};
export type ChatTaskSettings = {model:string;reasoningEffort?:string;access:ChatAccess;skills:string[]};
export type GoalAction = "set"|"pause"|"resume"|"clear";
export type ChatScheduleInput = ChatTaskSettings & {scope:string;name:string;prompt:string;mode:"message"|"goal";tokenBudget?:number;runAt:string;intervalMinutes:number};
export type ChatSchedule = Omit<ChatScheduleInput,"runAt"> & {id:string;provider:LocalChatProvider;enabled:boolean;nextRunAt:string|null;lastRunAt:string|null;lastStatus:string;lastError:string;createdAt:string;updatedAt:string};
export type LocalChatProvider = "codex" | "workbuddy";
export type ChatHistoryItem = {id:string;title:string;updatedAt:string;messageCount:number;current:boolean;unavailable?:boolean};
export type ChatHistoryPage = {items:ChatHistoryItem[];total:number;page:number;pageSize:number};
function createChatAPI(provider:LocalChatProvider) {
    const base=`/${provider}`;
    return {
        status:(signal?:AbortSignal)=>http.get<CodexStatus>(`${base}/status`,{signal,timeout:65_000}),
        session:(scope:string,signal?:AbortSignal)=>http.get<CodexSession>(`${base}/session?scope=${encodeURIComponent(scope)}`,{signal}),
        conversation:(scope:string,conversationId:string,signal?:AbortSignal)=>http.get<CodexSession>(`${base}/session`,{params:compactApiParams({scope,conversationId}),signal}),
        canvases:(q:string,page:number,signal?:AbortSignal,options:{folderId?:string;pageSize?:number}={})=>http.get<CanvasChatPage>(`${base}/canvases`,{params:compactApiParams({q,page,pageSize:options.pageSize??20,folderId:options.folderId}),signal}),
        history:(scope:string,page:number,signal?:AbortSignal)=>http.get<ChatHistoryPage>(`${base}/history`,{params:compactApiParams({scope,page,pageSize:20}),signal}),
        historySession:(scope:string,id:string,signal?:AbortSignal)=>http.get<CodexSession>(`${base}/history/${encodeURIComponent(id)}`,{params:compactApiParams({scope}),signal}),
        restoreHistory:(scope:string,id:string)=>http.post<CodexSession>(`${base}/history/${encodeURIComponent(id)}/restore`,{scope}),
        send:(scope:string,text:string,model:string,skills:string[],images?:string[],access?:ChatAccess,reasoningEffort?:string)=>http.post<CodexSession>(`${base}/message`,{scope,text,model,skills,...images?.length?{images}:{},...access?{access}:{},...reasoningEffort?{reasoningEffort}:{}}),
        steer:(scope:string,text:string,images:string[])=>http.post<CodexSession>(`${base}/steer`,{scope,text,images},{timeout:20_000}),
        upload: (scope:string,file:File,signal?:AbortSignal)=>{const form=new FormData();form.set("scope",scope);form.set("file",file);return http.post<ChatImage>(`${base}/image`,form,{signal,timeout:60_000});},
        readImage:async(scope:string,id:string,signal:AbortSignal)=>{const response=await http.raw({method:"GET",url:`${base}/image?scope=${encodeURIComponent(scope)}&id=${encodeURIComponent(id)}`,responseType:"blob",signal});return response.data as Blob;},
        stop:(scope:string)=>http.post(`${base}/stop`,{scope}),
        reset:(scope:string)=>http.post<CodexSession>(`${base}/new`,{scope}),
        approve:(scope:string,id:string,accept:boolean)=>http.post(`${base}/approval`,{scope,id,accept}),
        answerUserInput:(scope:string,conversationId:string,id:string,answers:ChatUserInputAnswers)=>http.post<CodexSession>(`${base}/user-input`,{scope,conversationId,id,answers}),
        goal:(scope:string,action:GoalAction,settings:ChatTaskSettings,objective?:string,tokenBudget?:number)=>http.post<CodexSession>(`${base}/goal`,{scope,action,...settings,objective,tokenBudget},{timeout:65_000}),
        schedules:(scope:string,signal?:AbortSignal)=>http.get<ChatSchedule[]>(`${base}/schedules`,{params:{scope},signal}),
        createSchedule:(input:ChatScheduleInput)=>http.post<ChatSchedule>(`${base}/schedules`,input),
        enableSchedule:(id:string,enabled:boolean)=>http.patch(`${base}/schedules/${encodeURIComponent(id)}`,{enabled}),
        deleteSchedule:(id:string)=>http.delete(`${base}/schedules/${encodeURIComponent(id)}`),
    };
}
const apis={codex:createChatAPI("codex"),workbuddy:createChatAPI("workbuddy")};
export const localChatAPI=(provider:LocalChatProvider)=>apis[provider];
