package taskdelivery

import (
	"testing"

	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
)

func TestSucceededRemoteImageShowsFetchingUntilLocalOutputIsReady(t *testing.T) {
	task := model.Task{ID: "image-download", Type: "canvas_image", Status: model.TaskStatusSucceeded,
		Stage: "任务完成", ResultJSON: `{"images":[{"url":"https://example.com/image.png"}]}`}
	projected := Project(task, nil, nil, false)
	if projected.Outcome.Phase != "fetching" || projected.Stage != model.TaskStageFetchingResult {
		t.Fatalf("remote image reported finished before download: %+v", projected)
	}
	task.Stage = model.TaskStageFetchingResult
	projected = Project(task, []localtask.CanonicalOutput{{OutputIndex: 0, MediaType: "image", ResourceID: "local-image", MaterializedAssetID: "local-asset"}}, nil, false)
	if projected.Outcome.Phase != "ready" || projected.Stage != "生成完成" {
		t.Fatalf("local image did not finish: %+v", projected)
	}
}
