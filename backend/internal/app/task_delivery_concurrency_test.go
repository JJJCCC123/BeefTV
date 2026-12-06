package app

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/model"
)

func TestAutomaticDeliveryBindsOtherImagesWhileOneDownloadStalls(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	var gets, posts atomic.Int32
	stalled := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	png, _ := base64.StdEncoding.DecodeString(strings.SplitN(tinyPNGDataURL, ",", 2)[1])
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			posts.Add(1)
			w.WriteHeader(500)
			return
		}
		gets.Add(1)
		if r.URL.Path == "/slow.png" {
			close(stalled)
			<-release
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(png)
	}))
	defer server.Close()
	defer unblock()
	s, canvasID, revision := newAssistantTurnService(t)
	db := s.repo.DB()
	defer closeDB(t, db)
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	var nodes []any
	for i, name := range []string{"slow", "fast"} {
		taskID, nodeID := fmt.Sprintf("delivery-%d", i), name+"-node"
		task := model.Task{ID: taskID, UserID: "local", ProjectID: canvasID, Type: "canvas_image", Status: model.TaskStatusSucceeded,
			RouteRun: 2, CreatedAt: time.Now(), UpdatedAt: time.Now(),
			InputJSON:  fmt.Sprintf(`{"metadata":{"source":"canvas","nodeId":%q}}`, nodeID),
			ResultJSON: fmt.Sprintf(`{"images":[{"url":%q}]}`, server.URL+"/"+name+".png")}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
		nodes = append(nodes, map[string]any{"id": nodeID, "type": "image", "position": map[string]any{"x": i * 400, "y": 0}, "metadata": map[string]any{"taskId": taskID, "status": "error"}})
	}
	canvas, _ := json.Marshal(map[string]any{"id": canvasID, "title": "自动取回", "revision": revision, "nodes": nodes, "connections": []any{}})
	if _, err := s.UpsertUserCanvasProject("local", canvas); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- s.RecoverIncompleteGenerationDeliveries(64) }()
	select {
	case <-stalled:
	case <-time.After(3 * time.Second):
		t.Fatal("slow image did not start")
	}
	bound := false
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		raw, err := s.UserCanvasProject("local", canvasID)
		var document struct {
			Nodes []struct {
				ID       string         `json:"id"`
				Metadata map[string]any `json:"metadata"`
			} `json:"nodes"`
		}
		if err == nil && json.Unmarshal(raw, &document) == nil {
			for _, node := range document.Nodes {
				if node.ID == "fast-node" && node.Metadata["status"] == "success" && node.Metadata["content"] != nil {
					bound = true
				}
			}
		}
		if bound {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	unblock()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("delivery did not finish")
	}
	if !bound {
		t.Fatal("fast image waited for stalled image before canvas binding")
	}
	for _, id := range []string{"delivery-0", "delivery-1"} {
		got, err := s.Task("local", id)
		if err != nil || got.Outcome == nil || got.Outcome.Phase != "ready" || got.RouteRun != 2 || len(got.Outputs) != 1 || got.Outputs[0].ResourceID == "" {
			t.Fatalf("original task not delivered: %+v %v", got, err)
		}
	}
	var taskCount int64
	db.Model(&model.Task{}).Count(&taskCount)
	if taskCount != 2 || gets.Load() != 2 || posts.Load() != 0 {
		t.Fatalf("tasks=%d GET=%d POST=%d", taskCount, gets.Load(), posts.Load())
	}
}
