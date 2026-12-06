export type ChatTaskCommand = {kind:"goal"|"schedule";text:string};

export function parseChatTaskCommand(text:string):ChatTaskCommand|undefined {
    const match=text.trim().match(/^\/(goal|目标|schedule|定时)(?:\s+([\s\S]*))?$/i);
    if(!match)return undefined;
    return {kind:/^(goal|目标)$/i.test(match[1])?"goal":"schedule",text:match[2]?.trim()??""};
}
