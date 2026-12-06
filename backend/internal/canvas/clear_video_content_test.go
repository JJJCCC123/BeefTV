package canvas

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

func TestClearedVideoSurvivesReloadAndRejectsOldRender(t *testing.T) {
	svc := newCanvasHistoryTestService(t)
	now := time.Now().UTC()
	project := model.CanvasProject{
		ID: "clear-video-canvas", UserID: "owner", Title: "Canvas", Revision: 0,
		PayloadJSON: `{"id":"clear-video-canvas","nodes":[{"id":"video","type":"video","title":"Keep","position":{"x":12,"y":24},"metadata":{"taskId":"old-render","status":"success","content":"old-video","prompt":"Keep prompt","model":"video-model"}}],"connections":[{"id":"edge","fromNodeId":"ref","toNodeId":"video"}]}`,
		CreatedAt:   now, UpdatedAt: now,
	}
	if err := SaveDocumentWithHistory(svc.repo, nil, &project, "automatic"); err != nil {
		t.Fatal(err)
	}
	_, err := svc.PatchUserCanvasDocument("owner", project.ID, DocumentPatch{
		BaseRevision: project.Revision,
		UpsertNodes: []map[string]any{{
			"id": "video", "type": "video", "title": "Keep", "position": map[string]any{"x": 12, "y": 24},
			"metadata": map[string]any{"status": "idle", "generationDetached": true, "prompt": "Keep prompt", "model": "video-model"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Re-read SQLite, then simulate a late local-render delivery and pending-video recovery.
	for _, patch := range []TaskOutputBind{
		{AllowEmptyVideo: true},
		{PendingClientOperationID: "old-operation"},
	} {
		patch.CanvasID, patch.NodeID, patch.TaskID, patch.MediaType = project.ID, "video", "old-render", "video"
		patch.Content = "old-video"
		_, err := svc.BindTaskOutputToExistingNode("owner", patch)
		var failure *kernel.AppError
		if !errors.As(err, &failure) || string(failure.Reason) != "node_task_mismatch" {
			t.Fatalf("discarded video accepted a stale result: %v", err)
		}
	}
	saved, err := svc.repo.CanvasProjectForUser("owner", project.ID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal([]byte(saved.PayloadJSON), &doc); err != nil {
		t.Fatal(err)
	}
	node := findCanvasNode(doc, "video")
	meta := nodeMetadata(node)
	if NodeHasMedia(node) || nodeString(meta, "taskId") != "" || nodeString(meta, "prompt") != "Keep prompt" || nodeString(meta, "model") != "video-model" || len(doc["connections"].([]any)) != 1 {
		t.Fatalf("clear did not preserve the empty configured node and edge: %#v", doc)
	}
}

func TestNewGenerationReleasesDetachedVideo(t *testing.T) {
	meta := map[string]any{"generationDetached": true, "prompt": "keep", "model": "video-model"}
	ClearGenerationAttemptMetadata(meta)
	if _, exists := meta["generationDetached"]; exists {
		t.Fatal("a new attempt must release the explicit clear marker")
	}
	if meta["prompt"] != "keep" || meta["model"] != "video-model" {
		t.Fatal("starting again lost generation inputs")
	}
}
