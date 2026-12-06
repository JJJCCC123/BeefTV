package app

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestRecoverRelativeImageReceiptDownloadsOriginalWithAuth(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	s, db, _, _ := creationTestService(t)
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	png, _ := base64.StdEncoding.DecodeString(strings.SplitN(tinyPNGDataURL, ",", 2)[1])
	gets := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/v1/assets/original/0" {
			t.Errorf("recovery made an unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if r.Header.Get("Authorization") != "Bearer download-fixture" {
			t.Error("original provider download lost authentication")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		gets++
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(png)
	}))
	defer srv.Close()
	unrecoverable := "unrecoverable"
	task := model.Task{
		ID: "relative-image-result", UserID: "user", Type: "canvas_image",
		Status: model.TaskStatusFailed, Error: "invalid result URL",
		RecoveryOutcome: &unrecoverable,
		InputJSON:       fmt.Sprintf(`{"mode":"image","config":{"interfaceType":"openai-image","apiFormat":"openai","baseUrl":%q,"apiKey":"download-fixture"}}`, srv.URL),
	}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	receipt := model.ApiCallLog{
		ID: "relative-original-receipt", UserID: task.UserID, TaskID: task.ID,
		Capability: "image", RequestKind: "create", Method: http.MethodPost,
		Path: "/v1/images/generations", UpstreamURL: srv.URL + "/v1/images/generations",
		APIFormat: "openai", Status: model.ApiCallStatusSucceeded, StatusCode: http.StatusOK,
		ResponseBody: `{"status":"completed","data":[{"url":"/v1/assets/original/0"}]}`,
	}
	if err := db.Create(&receipt).Error; err != nil {
		t.Fatal(err)
	}
	restored, err := s.RecoverTask(context.Background(), task.UserID, task.ID)
	if err != nil || restored.ID != task.ID || restored.Status != model.TaskStatusSucceeded {
		t.Fatalf("original receipt recovery failed: %+v err=%v", restored, err)
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.DeliverSucceededTask(*stored); err != nil {
		t.Fatal(err)
	}
	stored, err = s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	s.attachTaskDelivery(stored)
	if gets != 1 || len(stored.Outputs) != 1 || stored.Outputs[0].ResourceID == "" || stored.Outputs[0].MaterializedAssetID == "" {
		t.Fatalf("original image was not delivered: gets=%d outputs=%+v", gets, stored.Outputs)
	}
	var count int64
	if err := db.Model(&model.Task{}).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("recovery created another task: count=%d err=%v", count, err)
	}
}
