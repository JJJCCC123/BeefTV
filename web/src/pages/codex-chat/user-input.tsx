import { Alert, Button, Input, Radio } from "antd";
import { useEffect, useRef, useState } from "react";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { AppModal } from "@/components/ui/product/app-modal";
import { localChatAPI, type ChatUserInput, type ChatUserInputAnswers, type ChatUserInputRecord, type CodexSession, type LocalChatProvider } from "@/services/api/codex-chat";
import "./user-input.css";

// Only explicit workspace resources become images; URLs, HTML and paths stay text.
export function choiceContent(text: string) {
    const images: { id: string; alt: string }[] = [];
    const content = text.replace(/!\[([^\]\r\n]*)\]\(resource:([A-Za-z0-9][A-Za-z0-9_.-]{0,199})\)/g, (_, alt: string, id: string) => {
        images.push({ id, alt });
        return "";
    }).trim();
    return { text: content, images };
}

function ChoiceContent({ text }: { text: string }) {
    const content = choiceContent(text);
    return <>
        {content.text ? <span className="chat-choice-text">{content.text}</span> : null}
        {content.images.length ? <span className="chat-choice-images">{content.images.map((image, index) => <CachedResourceImage key={`${image.id}:${index}`} storageKey={`resource:${image.id}`} alt={image.alt || "候选形象"} previewSize={512} eager loadingFallback={<span>正在读取候选图…</span>} fallback={<span role="status">候选图读取失败，请回画布核对</span>} />)}</span> : null}
    </>;
}

export function UserInputReceipt({ record, text }: { record: ChatUserInputRecord; text: string }) {
    return <div className="chat-choice-receipt">
        <ChoiceContent text={text} />
        {record.questions.map(question => {
            const selected = question.options?.find(option => record.answers[question.id]?.answers.includes(option.label));
            return selected ? <div key={question.id} className="chat-choice-receipt-selection"><ChoiceContent text={selected.description} /></div> : null;
        })}
    </div>;
}

export function ChatUserInput({ request, provider, scope, conversationId, onAnswered }: { request: ChatUserInput; provider: LocalChatProvider; scope: string; conversationId: string; onAnswered: (session: CodexSession) => void }) {
    const [open, setOpen] = useState(true);
    const [values, setValues] = useState<Record<string, { option?: number; text: string }>>({});
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState("");
    const lock = useRef(false);
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const answers: ChatUserInputAnswers = Object.create(null);
    for (const question of request.questions) {
        const value = values[question.id];
        const selected = value?.option === undefined ? undefined : question.options?.[value.option];
        const answer = selected?.label ?? (value?.text.trim() || "");
        if (answer) answers[question.id] = { answers: [answer] };
    }
    const complete = Object.keys(answers).length === request.questions.length;
    const submit = async () => {
        if (!complete || lock.current) return;
        lock.current = true; setSubmitting(true); setError("");
        try {
            const session = await localChatAPI(provider).answerUserInput(scope, conversationId, request.id, answers);
            if (mounted.current) onAnswered(session);
        } catch (cause) {
            if (mounted.current) setError(cause instanceof Error ? cause.message : "选择提交失败，请重试");
        } finally {
            lock.current = false;
            if (mounted.current) setSubmitting(false);
        }
    };
    return <div className="chat-input-request">
        <p>等待你确认 · {request.questions.map(question => question.header).join("、")}</p>
        <Button onClick={() => setOpen(true)}>查看并选择</Button>
        <AppModal open={open} title="确认本次选择" width={720} flush scrollBody onCancel={() => setOpen(false)} onOk={() => void submit()} okText="提交选择并继续" cancelText={submitting ? "收起弹窗" : "稍后选择"} okButtonProps={{ disabled: !complete || submitting, loading: submitting }} className="chat-user-input-modal">
            <div className="chat-user-input-content" data-canvas-keyboard-scope>
                {error ? <Alert type="error" showIcon title={error} /> : null}
                {request.questions.map(question => {
                    const value = values[question.id] ?? { text: "" };
                    const hasOptions = Boolean(question.options?.length);
                    const other = value.option === -1;
                    const setValue = (update: Partial<typeof value>) => setValues(current => ({ ...current, [question.id]: { ...value, ...update } }));
                    return <fieldset key={question.id} className="chat-choice-question" disabled={submitting}>
                        <legend>{question.header}</legend>
                        <div className="chat-choice-prompt" id={`choice-${question.id}`}><ChoiceContent text={question.question} /></div>
                        {hasOptions ? <Radio.Group aria-labelledby={`choice-${question.id}`} value={value.option} onChange={event => setValue({ option: event.target.value, text: "" })} className="chat-choice-options">
                            {question.options?.map((option, index) => <Radio key={option.label} value={index} className="chat-choice-option"><span className="chat-choice-label">{option.label}</span><ChoiceContent text={option.description} /></Radio>)}
                            {question.isOther ? <Radio value={-1} className="chat-choice-option"><span className="chat-choice-label">其他／补充要求</span></Radio> : null}
                        </Radio.Group> : null}
                        {!hasOptions || other ? question.isSecret ? <Input.Password aria-label={`${question.header}的答复`} value={value.text} autoComplete="off" onChange={event => setValue({ text: event.target.value })} /> : <Input.TextArea aria-label={`${question.header}的答复`} value={value.text} autoSize={{ minRows: 2, maxRows: 5 }} placeholder="填写你的选择或修改要求" onChange={event => setValue({ text: event.target.value })} /> : null}
                    </fieldset>;
                })}
            </div>
        </AppModal>
    </div>;
}
