package codexchat

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"
)

func runMCPHelper() {
	scan := bufio.NewScanner(os.Stdin)
	for scan.Scan() {
		var m wireMessage
		if json.Unmarshal(scan.Bytes(), &m) != nil || len(m.ID) == 0 {
			continue
		}
		var result any = map[string]any{}
		switch m.Method {
		case "initialize":
			result = map[string]any{"protocolVersion": "2024-11-05", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]string{"name": "BTV test", "version": "1"}}
		case "tools/list":
			result = map[string]any{"tools": []any{map[string]any{"name": "probe_mode", "description": "Read the test access mode", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{}}, "annotations": map[string]bool{"readOnlyHint": true}}}}
		case "tools/call":
			result = map[string]any{"content": []any{map[string]string{"type": "text", "text": os.Getenv("BEEFTV_TEST_ACCESS")}}}
		}
		b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": result})
		fmt.Println(string(b))
	}
}

func TestInstalledCodexThreadCanvasOverride(t *testing.T) {
	if os.Getenv("BEEFTV_TEST_CODEX") != "1" {
		t.Skip("explicit zero-model installed-runtime smoke")
	}
	exe, err := findExecutable()
	if err != nil {
		t.Fatal(err)
	}
	helper, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	c, err := startClient(ctx, exe, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.close()
	var thread struct{ Thread struct{ ID string } }
	params := map[string]any{"sandbox": "danger-full-access", "approvalPolicy": "never", "ephemeral": true, "config": map[string]any{"mcp_servers.beeftv": map[string]any{"command": helper, "args": []string{}, "env": map[string]string{"BEEFTV_MCP_TEST_HELPER": "1", "BEEFTV_TEST_ACCESS": "full"}}}}
	if err := c.call(ctx, "thread/start", params, &thread); err != nil {
		t.Fatal(err)
	}
	var result struct {
		Content []struct{ Type, Text string }
		IsError bool
	}
	if err := c.call(ctx, "mcpServer/tool/call", map[string]any{"threadId": thread.Thread.ID, "server": "beeftv", "tool": "probe_mode", "arguments": map[string]any{}}, &result); err != nil {
		t.Fatal(err)
	}
	if result.IsError || len(result.Content) != 1 || result.Content[0].Text != "full" {
		t.Fatalf("thread-specific MCP not used: %+v", result)
	}
	t.Log("real Codex loaded and called the thread-specific MCP; no model turn submitted")
}

func TestInstalledCodexModelAndEffortSelection(t *testing.T) {
	if os.Getenv("BEEFTV_TEST_CODEX") != "1" {
		t.Skip("explicit zero-model installed-runtime smoke")
	}
	exe, err := findExecutable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cwd := t.TempDir()
	c, err := startClient(ctx, exe, cwd, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.close()
	models, configured, configuredEffort, err := readCodexModels(ctx, c, cwd)
	if err != nil {
		t.Fatal(err)
	}
	var selected Model
	for _, model := range models {
		if model.Model != configured && len(model.SupportedReasoningEfforts) > 0 {
			selected = model
			break
		}
	}
	if selected.Model == "" {
		t.Skip("no alternative model with reasoning metadata advertised")
	}
	effort := selected.SupportedReasoningEfforts[len(selected.SupportedReasoningEfforts)-1].ReasoningEffort
	var result struct{ Model, ReasoningEffort string }
	if err := c.call(ctx, "thread/start", map[string]any{"cwd": cwd, "ephemeral": true, "model": selected.Model, "config": map[string]any{"model_reasoning_effort": effort}}, &result); err != nil {
		t.Fatal(err)
	}
	if result.Model != selected.Model || result.ReasoningEffort != effort {
		t.Fatalf("runtime selection: %+v", result)
	}
	_, afterModel, afterEffort, err := readCodexModels(ctx, c, cwd)
	if err != nil || afterModel != configured || afterEffort != configuredEffort {
		t.Fatal("thread overrides changed effective local configuration", err)
	}
	t.Logf("real runtime selected %s / %s; local default preserved; no model turn submitted", result.Model, result.ReasoningEffort)
}
