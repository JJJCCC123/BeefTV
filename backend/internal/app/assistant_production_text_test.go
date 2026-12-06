package app

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func TestExternalTextGenerationUsesNodeModelAndBindsFullResult(t *testing.T) {
	svc, canvasID, _ := newAssistantTurnService(t)
	sqlDB, _ := svc.Database().DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	sqlDB.SetMaxOpenConns(1)
	if err := svc.SaveLocalModelConfig([]byte(`{"textModel":"custom::default","channels":[{"id":"custom","enabled":true,"baseUrl":"https://example.invalid/v1","apiKey":"test-only","models":["default","google","gpt"],"modelProfiles":[{"model":"default","capability":"text","protocol":"chat-completion"},{"model":"google","capability":"text","protocol":"chat-completion"},{"model":"gpt","capability":"text","protocol":"chat-completion"}]}]}`)); err != nil {
		t.Fatal(err)
	}
	doc := map[string]any{"id": canvasID, "revision": canvasRevisionOf(t, svc, canvasID), "nodes": []any{
		map[string]any{"id": "source", "type": "text", "title": "原片正文", "metadata": map[string]any{"content": "上游真实结果"}},
		map[string]any{"id": "step", "type": "text", "title": "整理", "metadata": map[string]any{"model": "custom::google", "composerContent": "按本节点规则整理"}},
	}, "connections": []any{map[string]any{"id": "edge", "fromNodeId": "source", "toNodeId": "step"}}}
	raw, _ := json.Marshal(doc)
	if _, err := svc.UpsertUserCanvasProject("local", raw); err != nil {
		t.Fatal(err)
	}
	registry := operations.NewRegistry(svc, operations.NewStore(svc.Database()))
	operations.RegisterDefaultOps(registry)
	proposalArgs, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{"step"}, "kind": "text"})
	proposal, err := registry.Execute(operations.Request{Op: "canvas.generation.propose", UserID: "local", Caller: operations.ExternalCaller(false), Params: proposalArgs})
	if err != nil {
		t.Fatal(err)
	}
	proposalJSON, _ := json.Marshal(proposal.Result)
	var order struct {
		ProposalID string `json:"proposalId"`
		Source     struct {
			Revision      int64 `json:"canvasRevision"`
			ModelRevision int64 `json:"modelConfigRevision"`
		} `json:"source"`
	}
	_ = json.Unmarshal(proposalJSON, &order)
	args, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeIds": []string{"step"}, "kind": "text", "proposalId": order.ProposalID, "expectedRevision": order.Source.Revision, "expectedModelConfigRevision": order.Source.ModelRevision})
	req := operations.Request{Op: "canvas.generation.submit", OpID: "text-step", UserID: "local", Caller: operations.ExternalCaller(false), Params: args}
	if _, err := registry.Execute(req); err != nil {
		t.Fatal(err)
	}
	if result, err := registry.Execute(req); err != nil || !result.Replayed {
		t.Fatal("submission did not replay", err)
	}
	var tasks []model.Task
	if err := svc.Database().Find(&tasks).Error; err != nil || len(tasks) != 1 {
		t.Fatal("wrong task count", len(tasks), err)
	}
	task := tasks[0]
	var input struct {
		Mode   string `json:"mode"`
		Config struct {
			Model    string `json:"model"`
			Protocol string `json:"interfaceType"`
		} `json:"config"`
	}
	_ = json.Unmarshal([]byte(task.InputJSON), &input)
	if task.Type != "canvas_text" || input.Mode != "text" || input.Config.Model != "google" || input.Config.Protocol != "chat-completion" || !strings.Contains(task.Prompt, "上游真实结果") {
		t.Fatal("node configuration lost before task admission", input)
	}
	body := strings.Repeat("完整分镜正文。", 12000)
	resultJSON, _ := json.Marshal(map[string]any{"text": body})
	if err := svc.Database().Model(&model.Task{}).Where("id = ?", task.ID).Updates(map[string]any{"status": "succeeded", "result_json": string(resultJSON)}).Error; err != nil {
		t.Fatal(err)
	}
	bindArgs, _ := json.Marshal(map[string]any{"canvasId": canvasID, "nodeId": "step", "taskId": task.ID})
	if _, err := registry.Execute(operations.Request{Op: "canvas.task.bind", OpID: "attach-node:" + task.ID + ":step:0", UserID: "local", Caller: operations.ExternalCaller(false), Params: bindArgs}); err != nil {
		t.Fatal(err)
	}
	stored, _ := svc.UserCanvasProject("local", canvasID)
	var result struct {
		Nodes []struct {
			ID       string         `json:"id"`
			Metadata map[string]any `json:"metadata"`
		} `json:"nodes"`
	}
	_ = json.Unmarshal(stored, &result)
	for _, node := range result.Nodes {
		if node.ID == "step" && (node.Metadata["content"] != body || node.Metadata["model"] != "custom::google" || node.Metadata["composerContent"] != "按本节点规则整理") {
			t.Fatal("text output or rules changed during binding")
		}
	}
}
