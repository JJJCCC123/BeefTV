package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/pluginruntime"
)

type redrawTestService struct {
	CanvasAPIService
	dir string
}

func (s redrawTestService) DataDir() string { return s.dir }
func (redrawTestService) LocalWorkspaceOwner() (*model.User, error) {
	return &model.User{ID: "owner"}, nil
}

type redrawTestDocuments struct{}

func (redrawTestDocuments) UserCanvasProject(user, canvas string) (json.RawMessage, error) {
	if user != "owner" || canvas != "owned" {
		return nil, kernel.NotFound("画布不存在")
	}
	return json.RawMessage(`{"nodes":[],"connections":[]}`), nil
}

func TestRedrawRoutesRequireDesktopTrustAndCanvasOwnership(t *testing.T) {
	t.Setenv("BEEFTV_UI_BOOTSTRAP", "")
	dir := t.TempDir()
	host := pluginruntime.New(redrawTestDocuments{}, nil, dir, "", "")
	t.Cleanup(host.Close)
	router := gin.New()
	registerRedrawFlowRoutes(router.Group("/api"), redrawTestService{dir: dir}, host, func(r *http.Request) bool {
		return r.Header.Get("X-Test-Desktop") == "yes"
	})
	for _, item := range []struct {
		method, path, body string
		trusted, external  bool
		want               int
	}{
		{http.MethodGet, "/api/plugins/redraw-flow", "", false, false, 403},
		{http.MethodGet, "/api/plugins/redraw-flow", "", true, true, 403},
		{http.MethodGet, "/api/plugins/redraw-flow", "", true, false, 200},
		{http.MethodGet, "/api/plugins/redraw-flow/owned", "", true, false, 200},
		{http.MethodGet, "/api/plugins/redraw-flow/other", "", true, false, 404},
		{http.MethodPost, "/api/plugins/redraw-flow/other/stop", "{}", true, false, 404},
		{http.MethodPost, "/api/plugins/redraw-flow/other", `{"action":"run","operationId":"one"}`, true, false, 404},
		{http.MethodPost, "/api/plugins/redraw-flow/owned", `{"action":"invalid","operationId":"two"}`, true, false, 400},
	} {
		req := httptest.NewRequest(item.method, "http://127.0.0.1"+item.path, strings.NewReader(item.body))
		req.RemoteAddr = "127.0.0.1:12345"
		req.Header.Set("Content-Type", "application/json")
		if item.trusted {
			req.Header.Set("X-Test-Desktop", "yes")
		}
		if item.external {
			req.Header.Set("X-Beeftv-Client", "external-client")
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		if response.Code != item.want {
			t.Fatalf("%s %s = %d, want %d: %s", item.method, item.path, response.Code, item.want, response.Body)
		}
		var envelope struct {
			Code int `json:"code"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil || (response.Code >= 400 && envelope.Code == 0) {
			t.Fatalf("invalid API envelope: %s", response.Body)
		}
	}
}
