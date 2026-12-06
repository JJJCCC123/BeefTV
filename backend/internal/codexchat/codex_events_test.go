package codexchat

import (
	"encoding/json"
	"testing"
)

func TestCodexProgressFollowsNativeItems(t *testing.T) {
	s := New(t.TempDir(), nil)
	t.Cleanup(s.Close)
	key, err := s.scopeKey("owner", "canvas")
	if err != nil {
		t.Fatal(err)
	}
	st, err := s.load(key)
	if err != nil {
		t.Fatal(err)
	}
	st.session.ThreadID = "thread"
	st.session.Busy = true
	st.session.Messages = []Message{{Role: "assistant", Text: "已找到原视频。"}}
	st.turnID = "turn"
	run := &codexExecution{completed: make(chan error, 1)}
	for _, step := range []struct {
		method, id, kind, thread, turn, want string
	}{
		{"item/started", "reply", "agentMessage", "thread", "turn", "正在回复"},
		{"item/completed", "reply", "agentMessage", "thread", "turn", "正在思考"},
		{"item/started", "read", "dynamicToolCall", "thread", "turn", "正在执行工具"},
		{"item/started", "reason", "reasoning", "other", "turn", "正在执行工具"},
		{"item/completed", "read", "dynamicToolCall", "thread", "old-turn", "正在执行工具"},
		{"item/completed", "read", "dynamicToolCall", "thread", "turn", "正在思考"},
		{"item/started", "canvas", "mcpToolCall", "thread", "turn", "正在调用画布工具"},
		{"item/started", "reason", "reasoning", "thread", "turn", "正在调用画布工具"},
		{"item/completed", "canvas", "mcpToolCall", "thread", "turn", "正在思考"},
		{"item/started", "first", "commandExecution", "thread", "turn", "正在执行已授权命令"},
		{"item/started", "second", "commandExecution", "thread", "turn", "正在执行已授权命令"},
		{"item/completed", "first", "commandExecution", "thread", "turn", "正在执行已授权命令"},
		{"item/completed", "second", "commandExecution", "thread", "turn", "正在思考"},
	} {
		params, err := json.Marshal(map[string]any{
			"threadId": step.thread, "turnId": step.turn,
			"item": map[string]string{"id": step.id, "type": step.kind},
		})
		if err != nil {
			t.Fatal(err)
		}
		s.mu.Lock()
		s.codexEvent(st, wireMessage{Method: step.method, Params: params}, run)
		s.mu.Unlock()
		v, err := s.Session("owner", "canvas")
		if err != nil || v.Progress != step.want || !v.Busy || len(v.Messages) != 1 || v.Messages[0].Text != "已找到原视频。" {
			t.Fatalf("%s %s: progress=%q, want=%q, err=%v", step.method, step.id, v.Progress, step.want, err)
		}
	}
	params := json.RawMessage(`{"threadId":"thread","turn":{"status":"completed"}}`)
	s.codexEvent(st, wireMessage{Method: "turn/completed", Params: params}, run)
	s.codexEvent(st, wireMessage{Method: "item/started", Params: json.RawMessage(`{"item":{"id":"late","type":"commandExecution"}}`)}, run)
	if st.session.Progress != "正在思考" {
		t.Fatal("late item changed the finished turn's progress")
	}
}
