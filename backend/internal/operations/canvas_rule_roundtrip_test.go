package operations_test

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/operations"
)

func TestCanvasRulesSurviveGetCommitAndNodesGet(t *testing.T) {
	h := newHarness(t)
	sqlDB, err := h.service.Database().DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	rule := strings.Repeat("完整方法细则。", 7000) + "检查 C?/H? 和 token 计数。\n【输出合同】只输出完整 JSON。"
	doc := map[string]any{"id": h.canvasID, "title": "规则往返测试", "connections": []any{}, "nodes": []any{
		map[string]any{"id": "rule", "type": "text", "position": map[string]any{"x": 0, "y": 0}, "metadata": map[string]any{"prompt": rule, "composerContent": rule}},
	}}
	commit := func(document any, operationID string) {
		t.Helper()
		if _, err := h.execute(t, operations.ManualCaller(false), "canvas.document.commit", operationID, map[string]any{
			"canvasId": h.canvasID, "expectedRevision": h.revisionNow(t), "document": document,
		}); err != nil {
			t.Fatal(err)
		}
	}
	commit(doc, "long-rule-create")
	read, err := h.execute(t, operations.ExternalCaller(false), "canvas.get", "", map[string]any{"canvasId": h.canvasID})
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Canvas map[string]any `json:"canvas"`
	}
	encoded, err := json.Marshal(read.Result)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(encoded, &result); err != nil {
		t.Fatal(err)
	}
	commit(result.Canvas, "long-rule-readback-commit")
	batch, err := h.execute(t, operations.ExternalCaller(false), "canvas.nodes.get", "", map[string]any{"canvasId": h.canvasID, "nodeIds": []string{"rule"}})
	if err != nil {
		t.Fatal(err)
	}
	var nodes struct {
		Nodes []struct {
			Metadata map[string]any `json:"metadata"`
		} `json:"nodes"`
	}
	encoded, err = json.Marshal(batch.Result)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(encoded, &nodes); err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{"prompt", "composerContent"} {
		if nodes.Nodes[0].Metadata[field] != rule {
			t.Fatalf("%s lost content after read/write round trip", field)
		}
	}
}
