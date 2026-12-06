package agentconnect

import (
	"os"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/securefile"
)

func TestLocalChatModeAndCredentialLifecycle(t *testing.T) {
	dir := t.TempDir()
	registry := agentops.NewClientRegistry(dir)
	for _, access := range []string{"read-only", "full"} {
		spec, release, err := StartLocalChat(registry, dir, "/bundled/cli", "workbuddy", access, "canvas")
		if err != nil {
			t.Fatal(err)
		}
		env := spec.EnvMap()
		token, err := os.ReadFile(env["BEEFTV_CLIENT_TOKEN_FILE"])
		if err != nil {
			t.Fatal(err)
		}
		if err := securefile.Verify(env["BEEFTV_CLIENT_TOKEN_FILE"]); err != nil {
			t.Fatal(err)
		}
		reg, ok := registry.Lookup(env["BEEFTV_CLIENT_ID"], string(token))
		want := agentops.ClientReadOnly
		if access == "full" {
			want = agentops.ClientReadWrite
		}
		if !ok || reg.Mode != want || reg.ApprovalMode != agentops.ClientApprovalCaller || env["BEEFTV_OWNER_TOKEN"] != "" {
			t.Fatal("wrong canvas authority")
		}
		if (len(spec.Args) == 3) != (access == "read-only") {
			t.Fatal("readonly MCP flag mismatch")
		}
		release()
		release()
		if _, ok := registry.Lookup(reg.ID, string(token)); ok {
			t.Fatal("credential remained live")
		}
		if _, err := os.Stat(env["BEEFTV_CLIENT_TOKEN_FILE"]); !os.IsNotExist(err) {
			t.Fatal("credential file remained")
		}
	}
	if _, _, err := StartLocalChat(registry, dir, "/bundled/cli", "codex", "unknown", "canvas"); err == nil {
		t.Fatal("unknown access accepted")
	}
}

func TestOnlyGlobalCodexLaunchReceivesChatControl(t *testing.T) {
	dir := t.TempDir()
	registry := agentops.NewClientRegistry(dir)
	for _, tc := range []struct {
		provider string
		global   bool
		access   string
		want     bool
	}{
		{"codex", true, "full", true}, {"codex", true, "read-only", true}, {"codex", false, "full", false}, {"workbuddy", true, "full", false},
	} {
		scope := "canvas"
		if tc.global {
			scope = "workspace"
		}
		spec, release, err := StartLocalChat(registry, dir, "/bundled/cli", tc.provider, tc.access, scope)
		if err != nil {
			t.Fatal(err)
		}
		env := spec.EnvMap()
		token, err := os.ReadFile(env["BEEFTV_CLIENT_TOKEN_FILE"])
		if err != nil {
			t.Fatal(err)
		}
		reg, valid := registry.Lookup(env["BEEFTV_CLIENT_ID"], string(token))
		if !valid || (reg.Origin == "local-chat-control:codex") != tc.want || strings.Contains(strings.Join(spec.Args, " "), "--chat-control codex") != tc.want {
			t.Fatalf("wrong launch: %+v %+v", reg, spec.Args)
		}
		if scope != "workspace" && (reg.Origin != CanvasChatOrigin(tc.provider, scope) || !strings.Contains(strings.Join(spec.Args, " "), "--canvas-scope canvas")) {
			t.Fatal("canvas credential lost its scope", reg, spec.Args)
		}
		release()
		if _, valid := registry.Lookup(reg.ID, string(token)); valid {
			t.Fatal("control credential not revoked")
		}
	}
}
