package handler

import (
	"bytes"
	"encoding/json"
	"infinite-canvas/backend/internal/agentconnect"
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/repository"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFolderFlowHTTPAuthorityIsScopedAndRevocable(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	conn, _ := env.service.Database().DB()
	t.Cleanup(func() { conn.Close() })
	domain := codexchat.New(t.TempDir(), nil)
	t.Cleanup(domain.Close)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	domain.ConfigureFolderFlows(repository.New(env.service.Database()), owner.ID, nil)
	registerLocalChatRoutes(env.router.Group("/api"), env.service, domain, func(*http.Request) bool { return true }, "/codex")
	for _, path := range []string{"/api/codex/folder-flows/dashboard", "/api/codex/folder-flows/dashboard?kind=errors&limit=1&onlyErrors=true"} {
		out := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18090"+path, nil)
		req.RemoteAddr = "127.0.0.1:3456"
		env.router.ServeHTTP(out, req)
		if out.Code != 200 {
			t.Fatal("dashboard read", out.Code, out.Body.String())
		}
		var body struct {
			Data struct {
				RowTotal int `json:"rowTotal"`
			} `json:"data"`
		}
		if err := json.Unmarshal(out.Body.Bytes(), &body); err != nil || body.Data.RowTotal != 0 {
			t.Fatal("dashboard response", out.Body.String(), err)
		}
	}
	for _, query := range []string{"offset=no", "limit=0", "onlyErrors=no", "kind=unknown", "entryOffset=-1"} {
		out := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18090/api/codex/folder-flows/dashboard?"+query, nil)
		req.RemoteAddr = "127.0.0.1:3456"
		env.router.ServeHTTP(out, req)
		if out.Code != 400 {
			t.Fatal("invalid dashboard query", query, out.Code, out.Body.String())
		}
	}
	call := func(action, origin, canvas string, mode agentops.ClientMode) *httptest.ResponseRecorder {
		reg, token, err := env.clients.RegisterClientOrigin("codex", "test", origin, mode, agentops.ClientApprovalCaller)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(map[string]any{"action": action, "canvasId": canvas, "report": map[string]any{"flowId": "missing", "itemId": "missing", "stage": "分析"}})
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18090/api/ops/codex-folder-flow", bytes.NewReader(body))
		req.RemoteAddr = "127.0.0.1:3456"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Beeftv-Client", reg.ID)
		req.Header.Set("Authorization", "Bearer "+token)
		out := httptest.NewRecorder()
		env.router.ServeHTTP(out, req)
		return out
	}
	for _, origin := range []string{"manual", "local-chat:codex", agentconnect.CanvasChatOrigin("codex", env.canvasID)} {
		if out := call("list", origin, "", agentops.ClientReadWrite); out.Code != 403 {
			t.Fatal("non-global authority", origin, out.Body.String())
		}
	}
	if out := call("list", "local-chat-control:codex", "", agentops.ClientReadOnly); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	if out := call("start", "local-chat-control:codex", "", agentops.ClientReadOnly); out.Code != 403 {
		t.Fatal("readonly start", out.Body.String())
	}
	if out := call("checkpoint", agentconnect.CanvasChatOrigin("codex", "another"), env.canvasID, agentops.ClientReadWrite); out.Code != 403 {
		t.Fatal("foreign canvas checkpoint", out.Body.String())
	}
	if out := call("checkpoint", agentconnect.CanvasChatOrigin("codex", env.canvasID), env.canvasID, agentops.ClientReadWrite); out.Code != 404 {
		t.Fatal("valid own-canvas credential did not reach domain", out.Code, out.Body.String())
	}
}
