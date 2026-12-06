package codexchat

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func runWorkBuddyHelper() {
	scan := bufio.NewScanner(os.Stdin)
	write := func(v any) { b, _ := json.Marshal(v); fmt.Println(string(b)) }
	chunk := func(text string) {
		write(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{"sessionId": "wb-thread", "update": map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": text}}}})
	}
	var admission, mode, model string
	var canvas any
	var promptID json.RawMessage
	for scan.Scan() {
		var m wireMessage
		if json.Unmarshal(scan.Bytes(), &m) != nil {
			continue
		}
		result := any(map[string]any{})
		switch m.Method {
		case "initialize":
			result = map[string]int{"protocolVersion": 1}
		case "session/new", "session/load":
			admission = m.Method
			var settings struct {
				Servers []any `json:"mcpServers"`
			}
			_ = json.Unmarshal(m.Params, &settings)
			canvas = settings.Servers
			if m.Method == "session/load" {
				var p struct {
					ID string `json:"sessionId"`
				}
				_ = json.Unmarshal(m.Params, &p)
				if p.ID != "wb-thread" {
					os.Exit(2)
				}
				chunk("历史回放不能重复加入")
			}
			result = map[string]any{"sessionId": "wb-thread", "models": map[string]any{"currentModelId": "auto", "availableModels": []any{map[string]string{"modelId": "auto", "name": "Auto"}}}}
		case "session/set_mode":
			var p struct {
				Mode string `json:"modeId"`
			}
			_ = json.Unmarshal(m.Params, &p)
			mode = p.Mode
		case "session/set_model":
			var p struct {
				Model string `json:"modelId"`
			}
			_ = json.Unmarshal(m.Params, &p)
			model = p.Model
		case "session/prompt":
			var p struct {
				Prompt []map[string]any `json:"prompt"`
			}
			_ = json.Unmarshal(m.Params, &p)
			promptID = m.ID
			if len(p.Prompt) > 0 && strings.Contains(fmt.Sprint(p.Prompt[0]["text"]), "wait") {
				continue
			}
			if len(p.Prompt) > 0 && strings.Contains(fmt.Sprint(p.Prompt[0]["text"]), "approve") {
				write(map[string]any{"id": "permission", "method": "session/request_permission", "params": map[string]any{"sessionId": "wb-thread", "toolCall": map[string]string{"title": "Edit test file", "kind": "edit"}, "options": []any{map[string]string{"kind": "allow_once", "optionId": "once"}, map[string]string{"kind": "reject_once", "optionId": "deny"}, map[string]string{"kind": "allow_always", "optionId": "always"}}}})
				continue
			}
			payload, _ := json.Marshal(map[string]any{"admission": admission, "mode": mode, "model": model, "prompt": p.Prompt, "canvas": canvas})
			chunk(string(payload))
			result = map[string]string{"stopReason": "end_turn"}
		case "session/cancel":
			write(map[string]any{"id": promptID, "result": map[string]string{"stopReason": "cancelled"}})
			continue
		case "":
			if string(m.ID) != `"permission"` {
				continue
			}
			var p struct {
				Outcome struct {
					Option string `json:"optionId"`
				} `json:"outcome"`
			}
			_ = json.Unmarshal(m.Result, &p)
			chunk("decision:" + p.Outcome.Option)
			write(map[string]any{"id": promptID, "result": map[string]string{"stopReason": "end_turn"}})
			continue
		default:
			write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32601, "message": "unknown"}})
			continue
		}
		write(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": result})
	}
}
func workBuddyFixture(t *testing.T) *Service {
	t.Helper()
	s := fixture(t)
	t.Setenv("BEEFTV_WORKBUDDY_TEST_HELPER", "1")
	s.workbuddy = func(cwd string) (*exec.Cmd, error) {
		exe, err := os.Executable()
		if err != nil {
			return nil, err
		}
		cmd := exec.Command(exe)
		cmd.Dir = cwd
		return cmd, nil
	}
	return s
}
func TestWorkBuddyACPResumePermissionsAndSkills(t *testing.T) {
	s := workBuddyFixture(t)
	status, err := s.Status(context.Background())
	if err != nil || !status.Ready || len(status.Models) != 1 {
		t.Fatalf("status %+v %v", status, err)
	}
	for i, access := range []string{"read-only", "full"} {
		if _, err := s.Send("owner", Request{Scope: "canvas", Text: "hello", Access: access, Model: "custom", Skills: []string{"director"}}); err != nil {
			t.Fatal(err)
		}
		v := settled(t, s)
		if v.Error != "" {
			t.Fatal(v.Error)
		}
		var p struct {
			Admission, Mode, Model string
			Prompt                 []struct {
				Type     string
				Resource struct{ URI, Text string }
			}
		}
		if err := json.Unmarshal([]byte(v.Messages[len(v.Messages)-1].Text), &p); err != nil {
			t.Fatal(err)
		}
		wantAdmission, wantMode := "session/new", "plan"
		if i == 1 {
			wantAdmission, wantMode = "session/load", "fullAccess"
		}
		if p.Admission != wantAdmission || p.Mode != wantMode || p.Model != "custom" || len(p.Prompt) != 2 || p.Prompt[1].Type != "resource" || !strings.HasPrefix(p.Prompt[1].Resource.URI, "file:") || !strings.Contains(p.Prompt[1].Resource.Text, "技能规则") {
			t.Fatalf("protocol mismatch: %+v", p)
		}
		if v.ThreadID != "wb-thread" || len(v.Messages) != (i+1)*2 {
			t.Fatal("context history mismatch")
		}
	}
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "approve", Access: "read-only"}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	var id string
	for time.Now().Before(deadline) {
		v, _ := s.Session("owner", "canvas")
		if len(v.Approvals) > 0 {
			id = v.Approvals[0].ID
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if id == "" {
		t.Fatal("missing permission")
	}
	if err := s.Decide("other", "canvas", id, true); err == nil {
		t.Fatal("cross-owner permission")
	}
	if err := s.Decide("owner", "canvas", id, true); err != nil {
		t.Fatal(err)
	}
	v := settled(t, s)
	if v.Messages[len(v.Messages)-1].Text != "decision:once" {
		t.Fatal("did not choose single-use permission")
	}
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "wait"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Stop("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	if v := settled(t, s); v.Error != "回复已停止" {
		t.Fatalf("stop: %+v", v)
	}
}
func TestInstalledWorkBuddyHandshake(t *testing.T) {
	if os.Getenv("BEEFTV_TEST_WORKBUDDY") != "1" {
		t.Skip("explicit installed-runtime smoke test")
	}
	s := NewWorkBuddy(t.TempDir(), nil)
	defer s.Close()
	status, err := s.Status(context.Background())
	if err != nil || !status.Ready || len(status.Models) == 0 {
		t.Fatalf("installed WorkBuddy not ready: %v ready=%v error=%s", err, status.Ready, status.Error)
	}
	t.Logf("ACP authenticated session and %d models verified; no model prompt submitted", len(status.Models))
}
