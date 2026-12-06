package operations

import (
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
)

func TestTaskWaitTextBindingUsesDeliveredBodyWithoutMediaResource(t *testing.T) {
	for _, tc := range []struct {
		name, kind, taskID, status, phase, content string
		want                                       bool
	}{
		{"文字正文已回填", "text", "task-1", "success", "ready", "完整情报", true},
		{"Markdown正文已回填", "markdown", "task-1", "success", "ready", "# 完整情报", true},
		{"空正文不能冒充交付", "text", "task-1", "success", "ready", "  ", false},
		{"旧正文仍在等待新任务", "text", "task-1", "loading", "running", "上一版正文", false},
		{"上游结果仍在保存", "text", "task-1", "success", "fetching", "正文", false},
		{"失败任务留下正文", "text", "task-1", "success", "failed", "正文", false},
		{"其他任务的正文", "text", "task-2", "success", "ready", "正文", false},
		{"媒体节点仍需要资源", "video", "task-1", "success", "ready", "描述", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			canvas, err := json.Marshal(map[string]any{"nodes": []any{map[string]any{
				"id": "node-1", "type": tc.kind, "metadata": map[string]any{
					"taskId": tc.taskID, "status": tc.status, "content": tc.content,
					"taskOutcome": map[string]any{"phase": tc.phase},
				},
			}}})
			if err != nil {
				t.Fatal(err)
			}
			task := model.Task{ID: "task-1", Type: "canvas_text", Status: model.TaskStatusSucceeded,
				ResultState: localtask.ResultStateReady, ResultJSON: `{"mode":"text","text":"完整情报"}`,
				Outcome: &model.TaskOutcome{Phase: "ready", Regenerate: "allowed", Reason: "result_ready"}}
			domain := &taskWaitDomain{canvas: canvas,
				sequences: map[string]*taskWaitSequence{"task-1": {tasks: []model.Task{task}}}}
			result, err := runTaskWaitOp(t, domain, `{"taskId":"task-1","canvasId":"canvas-1","nodeId":"node-1","timeoutMs":0}`)
			if err != nil {
				t.Fatal(err)
			}
			if !result.Completed || result.Bound == nil || *result.Bound != tc.want || result.BindingObservationFailed {
				t.Fatalf("文字回填观察不正确: %+v", result)
			}
		})
	}
}
