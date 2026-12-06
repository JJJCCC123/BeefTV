package main

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"slices"
	"testing"
	"time"
)

func TestMCPChatControlUsesDedicatedHTTPAndPreservesOperationID(t *testing.T) {
	server, _ := businessFixture(t)
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	session := connectFixtureMCP(t, ctx, server.URL, "--chat-control", "codex")
	names := toolNames(t, ctx, session)
	for _, name := range []string{"canvas_chat_list", "canvas_chat_read", "canvas_chat_send", "canvas_chat_stop"} {
		if !slices.Contains(names, name) {
			t.Fatal("tool missing", name)
		}
	}
	for _, tc := range []struct {
		name, action string
		args         map[string]any
	}{
		{"canvas_chat_list", "list", map[string]any{"q": "案件", "page": 2}},
		{"canvas_chat_read", "read", map[string]any{"canvasId": "a", "conversationId": "original", "offset": 30}},
		{"canvas_chat_send", "send", map[string]any{"canvasId": "a", "text": "补充要求", "operationId": "stable-operation"}},
		{"canvas_chat_stop", "stop", map[string]any{"canvasId": "a", "operationId": "stable-stop"}},
	} {
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: tc.name, Arguments: tc.args})
		if err != nil || result.IsError {
			t.Fatalf("tool failed: %s %+v %v", tc.name, result, err)
		}
		stored, ok := fixtureRequests.Load("POST /ops/codex-chat-control")
		if !ok {
			t.Fatal("dedicated route not called")
		}
		var body map[string]any
		if err := json.Unmarshal([]byte(stored.(fixtureRequest).body), &body); err != nil {
			t.Fatal(err)
		}
		if body["action"] != tc.action {
			t.Fatal("wrong action", body)
		}
		delete(body, "action")
		got, _ := json.Marshal(body)
		want, _ := json.Marshal(tc.args)
		if !bytes.Equal(got, want) {
			t.Fatalf("arguments changed: %s, want %s", got, want)
		}
	}
}

func TestMCPReadOnlyChatControlOmitsDispatchTools(t *testing.T) {
	server, _ := businessFixture(t)
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	session := connectFixtureMCP(t, ctx, server.URL, "--chat-control", "codex", "--read-only")
	names := toolNames(t, ctx, session)
	if !slices.Contains(names, "canvas_chat_list") || !slices.Contains(names, "canvas_chat_read") || slices.Contains(names, "canvas_chat_send") || slices.Contains(names, "canvas_chat_stop") {
		t.Fatal("wrong read-only catalog", names)
	}
}
