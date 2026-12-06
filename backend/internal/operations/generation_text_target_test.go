package operations

import (
	"encoding/json"
	"strings"
	"testing"
)

func textTargetProbe(t *testing.T, model, prompt, body string) (*mixedGenerationProbe, map[string]any) {
	t.Helper()
	node := imageNode("step", model)
	node["type"] = "text"
	node["metadata"].(map[string]any)["composerContent"] = prompt
	source := map[string]any{"id": "source", "type": "text", "title": "上游结果", "metadata": map[string]any{"content": body}}
	var doc map[string]any
	_ = json.Unmarshal(proposeCanvas(t, []map[string]any{source, node}), &doc)
	doc["connections"] = []any{map[string]any{"fromNodeId": "source", "toNodeId": "step"}}
	probe := &mixedGenerationProbe{}
	probe.resolve = func(kind, selected string) (AssistantGenerationModel, error) {
		if kind != "text" {
			t.Fatalf("wrong kind: %s", kind)
		}
		return AssistantGenerationModel{Display: selected, ModelKey: selected, Revision: 1}, nil
	}
	return probe, doc
}

func TestTextGenerationReadsFreshNodeAndCompleteUpstream(t *testing.T) {
	body := strings.Repeat("完整上游正文。", 16000)
	p, doc := textTargetProbe(t, "channel-a::google", "按新规则整理 @[node:source]", body)
	first, err := GenerationTargets(p, doc, []string{"step"})
	if err != nil {
		t.Fatal(err)
	}
	if first[0].Kind != "text" || first[0].ModelKey != "channel-a::google" || !strings.Contains(first[0].Prompt, body) || len(first[0].ReferenceNodeIDs) != 0 {
		t.Fatalf("wrong frozen text target: %+v", first[0])
	}
	node := canvasNodes(doc)[1].(map[string]any)
	meta := dependencyMetadata(node)
	meta["model"], meta["composerContent"] = "channel-b::gpt", "新的合并规则"
	second, err := GenerationTargets(p, doc, []string{"step"})
	if err != nil {
		t.Fatal(err)
	}
	if second[0].ModelKey != "channel-b::gpt" || !strings.HasPrefix(second[0].Prompt, "新的合并规则") || GenerationTargetsEqual(first, second) {
		t.Fatal("node edits did not change next execution")
	}
	dependencyMetadata(canvasNodes(doc)[0].(map[string]any))["content"] = "新原片结果"
	third, err := GenerationTargets(p, doc, []string{"step"})
	if err != nil || GenerationTargetsEqual(second, third) || !strings.Contains(first[0].Prompt, body) {
		t.Fatal("upstream changes were not frozen independently", err)
	}
}

func TestTextGenerationKeepsExecutionIntentSeparateFromAuthoredTemplate(t *testing.T) {
	template := "第一集\n片段 1\n场：示例地点·日·外\n人：示例人物\n△ 示例动作。"
	p, doc := textTargetProbe(t, "chosen::text", template, "本次故事：林中男子在搭建庇护所。")
	meta := dependencyMetadata(canvasNodes(doc)[1].(map[string]any))
	meta["generationInstruction"] = "按模板格式整理上游故事，样例剧情不属于本片。"
	before, err := GenerationTargets(p, doc, []string{"step"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(before[0].Prompt, "【本次执行任务】\n按模板格式整理") || !strings.Contains(before[0].Prompt, "【节点原文】\n"+template) || !strings.Contains(before[0].Prompt, "本次故事：林中男子在搭建庇护所。") {
		t.Fatal("execution intent, original template or upstream story was lost")
	}
	if meta["composerContent"] != template {
		t.Fatal("authored template was modified")
	}
	meta["generationInstruction"] = "另一项已明确的执行要求"
	after, err := GenerationTargets(p, doc, []string{"step"})
	if err != nil || GenerationTargetsEqual(before, after) {
		t.Fatal("execution intent changes must invalidate the old proposal", err)
	}
}

func TestTextGenerationRejectsMissingModelEmptyPromptAndUnreadySources(t *testing.T) {
	for _, tc := range []struct {
		name, field string
		value       any
		reason      string
	}{
		{"empty-model", "model", "", "generation_model_not_configured"},
		{"cleared-prompt", "composerContent", "", "missing_prompt"},
		{"multiple-outputs", "textCount", 2, "production_text_count"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, doc := textTargetProbe(t, "channel::text", "真实规则", "真实正文")
			dependencyMetadata(canvasNodes(doc)[1].(map[string]any))[tc.field] = tc.value
			_, err := GenerationTargets(p, doc, []string{"step"})
			if err == nil || AsError(err).Reason != tc.reason {
				t.Fatalf("want %s, got %v", tc.reason, err)
			}
		})
	}
	for _, state := range []string{"empty", "running", "failed", "cancelled"} {
		t.Run(state, func(t *testing.T) {
			p, doc := textTargetProbe(t, "channel::text", "真实规则", "上一版本正文")
			meta := dependencyMetadata(canvasNodes(doc)[0].(map[string]any))
			if state == "empty" {
				meta["content"], meta["prompt"] = "", "不能当成输出的提示词"
			} else {
				meta["taskStatus"] = state
			}
			_, err := GenerationTargets(p, doc, []string{"step"})
			if err == nil || AsError(err).Reason != "generation_dependencies_not_ready" {
				t.Fatal("unready upstream accepted", err)
			}
		})
	}
}

func TestTextGenerationProposalAndAdmissionUseSelectedModel(t *testing.T) {
	p, doc := textTargetProbe(t, "chosen::text", "处理 @文本1", "原片正文")
	p.doc, _ = json.Marshal(doc)
	args := json.RawMessage(`{"canvasId":"c1","nodeIds":["step"],"kind":"text"}`)
	proposal, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: p}, args)
	if err != nil {
		t.Fatal(err)
	}
	if proposal.(map[string]any)["modelKey"] != "chosen::text" {
		t.Fatal("wrong proposal model")
	}
	_, err = opGenerationSubmit(&Context{UserID: "owner", TurnID: "turn", Domain: p}, args)
	if err != nil || len(p.admitted) != 1 || p.admitted[0].ModelKey != "chosen::text" || !strings.Contains(p.admitted[0].Prompt, "原片正文") {
		t.Fatal("text did not reach shared admission", err)
	}
}

func TestTextEstimateDoesNotReportFreeGeneration(t *testing.T) {
	result := EstimateGenerationCost(&proposeProbe{}, []EstimateTarget{{Kind: "text", ModelKey: "channel::text"}})
	if len(result.Items) != 1 || result.Items[0].Amount != nil || result.Summary.Unknown != 1 {
		t.Fatal("text cost was represented as known/free", result)
	}
}
