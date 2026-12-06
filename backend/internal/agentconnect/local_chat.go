package agentconnect

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"infinite-canvas/backend/internal/agentops"
)

func CanvasChatOrigin(provider, scope string) string {
	return fmt.Sprintf("local-canvas-chat:%s:%x", provider, sha256.Sum256([]byte(scope)))
}

// StartLocalChat grants the desktop-selected mode to this child process only.
// It reuses the external-client authority and never forwards owner credentials.
func StartLocalChat(registry *agentops.ClientRegistry, dataDir, cliPath, provider, access, scope string) (LaunchSpec, func(), error) {
	mode := agentops.ClientReadOnly
	if access == "full" {
		mode = agentops.ClientReadWrite
	} else if access != "read-only" {
		return LaunchSpec{}, nil, fmt.Errorf("访问权限无效")
	}
	origin := "local-chat:" + provider
	global := scope == "workspace" && provider == "codex"
	if scope != "" && scope != "workspace" {
		origin = CanvasChatOrigin(provider, scope)
	}
	if global {
		origin = "local-chat-control:" + provider
	}
	reg, token, err := registry.RegisterClientOrigin(provider, "BTV · "+provider+" 对话", origin, mode, agentops.ClientApprovalCaller)
	if err != nil {
		return LaunchSpec{}, nil, err
	}
	file := filepath.Join(dataDir, "agent-clients", "local-chat", reg.ID+".token")
	var once sync.Once
	cleanup := func() { once.Do(func() { _ = registry.Revoke(reg.ID); _ = os.Remove(file) }) }
	if err := writeTokenFile(file, token); err != nil {
		cleanup()
		return LaunchSpec{}, nil, err
	}
	spec := Launch(cliPath, dataDir, file, mode, reg.ID)
	if global {
		spec.Args = append(spec.Args, "--chat-control", provider)
	} else if provider == "codex" && scope != "" && scope != "workspace" {
		spec.Args = append(spec.Args, "--canvas-scope", scope)
	}
	return spec, cleanup, nil
}
