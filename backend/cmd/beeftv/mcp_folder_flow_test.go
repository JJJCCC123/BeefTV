package main

import (
	"context"
	"encoding/json"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"slices"
	"testing"
	"time"
)

func TestMCPFolderFlowToolsAndCanvasCheckpointScope(t *testing.T) {
	server, _ := businessFixture(t)
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	global := connectFixtureMCP(t, ctx, server.URL, "--chat-control", "codex")
	for _, name := range []string{"folder_workflow_list", "folder_workflow_read", "folder_workflow_plan", "folder_workflow_control"} {
		if !slices.Contains(toolNames(t, ctx, global), name) {
			t.Fatal("missing global tool", name)
		}
	}
	canvas := connectFixtureMCP(t, ctx, server.URL, "--canvas-scope", "original-canvas")
	if slices.Contains(toolNames(t, ctx, canvas), "folder_workflow_control") {
		t.Fatal("canvas can recursively start workflows")
	}
	result, err := canvas.CallTool(ctx, &mcp.CallToolParams{Name: "folder_workflow_checkpoint", Arguments: map[string]any{"flowId": "f", "itemId": "i", "stage": "取回视频", "taskIds": []string{"original-task"}}})
	if err != nil || result.IsError {
		t.Fatal(result, err)
	}
	stored, ok := fixtureRequests.Load("POST /ops/codex-folder-flow")
	if !ok {
		t.Fatal("checkpoint not delivered")
	}
	var body struct {
		Action, CanvasID string
		Report           struct {
			FlowID, ItemID, Stage string
			TaskIDs               []string
		}
	}
	if err := json.Unmarshal([]byte(stored.(fixtureRequest).body), &body); err != nil {
		t.Fatal(err)
	}
	if body.Action != "checkpoint" || body.CanvasID != "original-canvas" || body.Report.TaskIDs[0] != "original-task" {
		t.Fatal("checkpoint rewritten", body)
	}
	readonly := connectFixtureMCP(t, ctx, server.URL, "--chat-control", "codex", "--read-only")
	names := toolNames(t, ctx, readonly)
	if !slices.Contains(names, "folder_workflow_list") || slices.Contains(names, "folder_workflow_control") || slices.Contains(names, "folder_workflow_plan") {
		t.Fatal("readonly catalog", names)
	}
}
