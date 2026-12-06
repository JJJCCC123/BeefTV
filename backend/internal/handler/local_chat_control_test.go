package handler

import (
	"bytes"
	"encoding/json"
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"net/http"
	"net/http/httptest"
	"testing"
)

type controlCatalog struct{ id string }

func (c controlCatalog) LocalChatCanvases(owner, query, folderID string, offset, limit int) ([]model.CanvasProject, int64, error) {
	return []model.CanvasProject{{ID: c.id, Title: "测试画布"}}, 1, nil
}
func (c controlCatalog) CanvasProjectMetadata(owner, id string) (*model.CanvasProject, error) {
	if id != c.id {
		return nil, kernel.NotFound("画布不存在")
	}
	return &model.CanvasProject{ID: id, Title: "测试画布"}, nil
}

func TestLocalChatControlHTTPAuthorityAndRevocation(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	sqlDB, err := env.service.Database().DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	domain := codexchat.New(t.TempDir(), nil)
	t.Cleanup(domain.Close)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	catalog := controlCatalog{env.canvasID}
	domain.ConfigureCanvasControl(catalog, func(user, scope string) error {
		if user != owner.ID {
			return kernel.Forbidden("工作区无效")
		}
		if scope == "workspace" {
			return nil
		}
		_, err := catalog.CanvasProjectMetadata(user, scope)
		return err
	})
	registerLocalChatRoutes(env.router.Group("/api"), env.service, domain, func(*http.Request) bool { return false }, "/codex")
	call := func(action, id, token string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]any{"action": action, "canvasId": env.canvasID, "operationId": "stop-1", "text": "不得误发"})
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18090/api/ops/codex-chat-control", bytes.NewReader(body))
		req.RemoteAddr = "127.0.0.1:12345"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Beeftv-Client", id)
		req.Header.Set("Authorization", "Bearer "+token)
		out := httptest.NewRecorder()
		env.router.ServeHTTP(out, req)
		return out
	}
	if out := call("send", "", ""); out.Code != 403 {
		t.Fatal("anonymous control", out.Code, out.Body.String())
	}
	for _, origin := range []string{"manual", "local-chat:codex", "local-chat:workbuddy"} {
		reg, token, err := env.clients.RegisterClientOrigin("codex", "test", origin, agentops.ClientReadWrite, agentops.ClientApprovalCaller)
		if err != nil {
			t.Fatal(err)
		}
		if out := call("send", reg.ID, token); out.Code != 403 {
			t.Fatal("ordinary credential escalated", origin, out.Body.String())
		}
	}
	for _, mode := range []agentops.ClientMode{agentops.ClientReadOnly, agentops.ClientReadWrite} {
		reg, token, err := env.clients.RegisterClientOrigin("codex", "test", "local-chat-control:codex", mode, agentops.ClientApprovalCaller)
		if err != nil {
			t.Fatal(err)
		}
		if out := call("list", reg.ID, token); out.Code != 200 {
			t.Fatal("list", out.Code, out.Body.String())
		}
		if out := call("read", reg.ID, token); out.Code != 200 {
			t.Fatal("read", out.Code, out.Body.String())
		}
		want := 200
		if mode == agentops.ClientReadOnly {
			want = 403
		}
		if out := call("stop", reg.ID, token); out.Code != want {
			t.Fatal("write authority", out.Code, out.Body.String())
		}
		if err := env.clients.Revoke(reg.ID); err != nil {
			t.Fatal(err)
		}
		if out := call("list", reg.ID, token); out.Code != 403 {
			t.Fatal("revoked credential remained usable")
		}
	}
	// Ordinary chat endpoints still require the desktop UI transport.
	out := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "http://127.0.0.1:18090/api/codex/session?scope=workspace", nil)
	req.RemoteAddr = "127.0.0.1:12345"
	env.router.ServeHTTP(out, req)
	if out.Code != 403 {
		t.Fatal("untrusted desktop endpoint", out.Code, out.Body.String())
	}
	session, err := domain.Session(owner.ID, env.canvasID)
	if err != nil || len(session.Messages) != 0 {
		t.Fatal("auth test started a model", err)
	}
}
