package codexchat

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	if os.Getenv("BEEFTV_INPUT_TEST_HELPER") == "1" {
		runUserInputHelper()
		os.Exit(0)
	}
	if os.Getenv("BEEFTV_GOAL_TEST_HELPER") == "1" {
		runGoalHelper()
		os.Exit(0)
	}
	if os.Getenv("BEEFTV_MCP_TEST_HELPER") == "1" {
		runMCPHelper()
		os.Exit(0)
	}
	if os.Getenv("BEEFTV_WORKBUDDY_TEST_HELPER") == "1" {
		runWorkBuddyHelper()
		os.Exit(0)
	}
	if os.Getenv("BEEFTV_CODEXCHAT_TEST_HELPER") == "1" {
		runHelper()
		os.Exit(0)
	}
	os.Exit(m.Run())
}
func runHelper() {
	scan := bufio.NewScanner(os.Stdin)
	write := func(v any) { b, _ := json.Marshal(v); fmt.Println(string(b)) }
	emit := func(method string, p any) { write(map[string]any{"method": method, "params": p}) }
	var instructions string
	var canvas any
	var sandbox, approval, name, model, effort string
	var threadMethod, resumedThread string
	configuredModel := "configured"
	if value, ok := os.LookupEnv("BEEFTV_TEST_CONFIG_MODEL"); ok {
		configuredModel = value
	}
	for scan.Scan() {
		var m wireMessage
		if json.Unmarshal(scan.Bytes(), &m) != nil {
			continue
		}
		var result any = map[string]any{}
		switch m.Method {
		case "initialize":
		case "initialized":
			continue
		case "account/read":
			result = map[string]any{"account": nil, "requiresOpenaiAuth": false}
		case "config/read":
			result = map[string]any{"config": map[string]any{"model": configuredModel, "model_reasoning_effort": "xhigh"}}
		case "model/list":
			result = map[string]any{"data": []any{map[string]any{"id": "fake", "model": "fake", "displayName": "Fake", "isDefault": true}}}
			if os.Getenv("BEEFTV_TEST_MODEL_PAGES") == "1" {
				var p struct{ Cursor string }
				_ = json.Unmarshal(m.Params, &p)
				if p.Cursor == "page-2" {
					result = map[string]any{"data": []any{map[string]any{"id": "later", "model": "later", "displayName": "Later", "isDefault": false}}}
				} else {
					result.(map[string]any)["nextCursor"] = "page-2"
				}
			}
		case "thread/start", "thread/resume":
			threadMethod = m.Method
			var p struct {
				ThreadID     string         `json:"threadId"`
				Instructions string         `json:"developerInstructions"`
				Sandbox      string         `json:"sandbox"`
				Approval     string         `json:"approvalPolicy"`
				Config       map[string]any `json:"config"`
				Model        string         `json:"model"`
			}
			_ = json.Unmarshal(m.Params, &p)
			resumedThread = p.ThreadID
			instructions = p.Instructions
			sandbox, approval = p.Sandbox, p.Approval
			canvas = p.Config["mcp_servers.beeftv"]
			effort, _ = p.Config["model_reasoning_effort"].(string)
			if effort == "" {
				effort = "xhigh"
			}
			model = p.Model
			if model == "" {
				model = configuredModel
			}
			result = map[string]any{"thread": map[string]any{"id": "test-thread"}, "model": model, "reasoningEffort": effort}
		case "thread/name/set":
			var p struct {
				Name string `json:"name"`
			}
			_ = json.Unmarshal(m.Params, &p)
			name = p.Name
		case "turn/start":
			var p struct {
				Model  string `json:"model"`
				Effort string `json:"effort"`
				Input  []struct {
					Text string `json:"text"`
					Type string `json:"type"`
					Name string `json:"name"`
					Path string `json:"path"`
				} `json:"input"`
			}
			_ = json.Unmarshal(m.Params, &p)
			write(map[string]any{"id": m.ID, "result": map[string]any{"turn": map[string]any{"id": "turn"}}})
			if len(p.Input) > 0 && p.Input[0].Text == "wait" {
				continue
			}
			if len(p.Input) > 0 && p.Input[0].Text == "steer-ready" {
				emit("item/agentMessage/delta", map[string]any{"delta": "原回复"})
				continue
			}
			if len(p.Input) > 0 && p.Input[0].Text == "approve" {
				emitParams := map[string]any{"command": "test command"}
				write(map[string]any{"id": "approval", "method": "item/commandExecution/requestApproval", "params": emitParams})
				continue
			}
			if len(p.Input) > 0 && strings.HasPrefix(p.Input[0].Text, "mcp-consent") {
				schema := map[string]any{"type": "object", "properties": map[string]any{}}
				if p.Input[0].Text == "mcp-consent-input" {
					schema["properties"] = map[string]any{"password": map[string]string{"type": "string"}}
				}
				write(map[string]any{"id": "mcp-consent", "method": mcpApprovalMethod, "params": map[string]any{"threadId": "test-thread", "mode": "form", "serverName": "beeftv", "message": "Allow canvas node creation?", "requestedSchema": schema, "_meta": map[string]any{"codex_approval_kind": "mcp_tool_call", "tool_name": "canvas.nodes.create"}}})
				continue
			}
			if len(p.Input) > 0 && p.Input[0].Text == "reroute" {
				emit("model/rerouted", map[string]any{"threadId": "other-thread", "toModel": "foreign-model"})
				emit("model/rerouted", map[string]any{"threadId": "test-thread", "toModel": "rerouted-model"})
			}
			if len(p.Input) > 0 && (p.Input[0].Text == "inspect-skill-input" || p.Input[0].Text == "inspect-settings") {
				payload, _ := json.Marshal(map[string]any{"input": p.Input, "instructions": instructions, "sandbox": sandbox, "approval": approval, "name": name, "canvas": canvas, "model": model, "turnModel": p.Model, "effort": effort, "turnEffort": p.Effort, "threadMethod": threadMethod, "resumedThread": resumedThread})
				emit("item/agentMessage/delta", map[string]any{"delta": string(payload)})
			} else {
				emit("item/agentMessage/delta", map[string]any{"delta": "连接"})
				emit("item/agentMessage/delta", map[string]any{"delta": "成功"})
			}
			emit("turn/completed", map[string]any{"turn": map[string]any{"status": "completed"}})
			continue
		case "turn/steer":
			var p struct {
				Thread string `json:"threadId"`
				Turn   string `json:"expectedTurnId"`
				Input  []struct {
					Text string `json:"text"`
				} `json:"input"`
			}
			_ = json.Unmarshal(m.Params, &p)
			if p.Thread != "test-thread" || p.Turn != "turn" || len(p.Input) == 0 {
				write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32602, "message": "invalid target"}})
				continue
			}
			write(map[string]any{"id": m.ID, "result": map[string]string{"turnId": "turn"}})
			emit("item/agentMessage/delta", map[string]any{"delta": "收到补充：" + p.Input[0].Text})
			emit("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
			continue
		case "turn/interrupt":
		case "":
			if string(m.ID) == `"mcp-consent"` {
				payload, _ := json.Marshal(map[string]any{"result": m.Result, "unsupported": m.Error != nil})
				emit("item/agentMessage/delta", map[string]any{"delta": string(payload)})
				emit("turn/completed", map[string]any{"turn": map[string]any{"status": "completed"}})
			}
			if string(m.ID) == `"approval"` {
				emit("turn/completed", map[string]any{"turn": map[string]any{"status": "completed"}})
			}
			continue
		default:
			write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32601, "message": "unknown"}})
			continue
		}
		write(map[string]any{"id": m.ID, "result": result})
	}
}
func fixture(t *testing.T) *Service {
	t.Helper()
	t.Setenv("BEEFTV_CODEXCHAT_TEST_HELPER", "1")
	skillRoot := t.TempDir()
	s := New(t.TempDir(), func(owner, slug string) (string, error) {
		file := filepath.Join(skillRoot, slug, "SKILL.md")
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			return "", err
		}
		return file, os.WriteFile(file, []byte("---\nname: "+slug+"\n---\n# 技能规则"), 0600)
	})
	s.executable = os.Executable
	t.Cleanup(s.Close)
	return s
}
func settled(t *testing.T, s *Service) Session {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		state, err := s.Session("owner", "canvas")
		if err != nil {
			t.Fatal(err)
		}
		if !state.Busy {
			return state
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("turn did not settle")
	return Session{}
}
func TestProtocolStreamResumeAndPersistence(t *testing.T) {
	s := fixture(t)
	status, err := s.Status(context.Background())
	if err != nil || !status.Ready || len(status.Models) != 1 {
		t.Fatalf("status: %+v %v", status, err)
	}
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "hello", Skills: []string{"director"}}); err != nil {
		t.Fatal(err)
	}
	result := settled(t, s)
	if result.Error != "" || result.ThreadID != "test-thread" || len(result.Messages) != 2 || result.Messages[1].Text != "连接成功" {
		t.Fatalf("result: %+v", result)
	}
	other, err := s.Session("other", "canvas")
	if err != nil || len(other.Messages) != 0 {
		t.Fatal("cross owner session access", err)
	}
	s.mu.Lock()
	s.states = map[string]*runState{}
	s.mu.Unlock()
	reloaded, err := s.Session("owner", "canvas")
	if err != nil || reloaded.ThreadID != result.ThreadID || len(reloaded.Skills) != 1 {
		t.Fatal("persistence", err)
	}
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "continue"}); err != nil {
		t.Fatal(err)
	}
	result = settled(t, s)
	if len(result.Messages) != 4 || result.Error != "" {
		t.Fatalf("resume: %+v", result)
	}
}
func TestApprovalIsExplicitAndStopSettles(t *testing.T) {
	s := fixture(t)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "approve", Access: "read-only"}); err != nil {
		t.Fatal(err)
	}
	var approval string
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		state, _ := s.Session("owner", "canvas")
		if len(state.Approvals) > 0 {
			approval = state.Approvals[0].ID
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if approval == "" {
		t.Fatal("missing approval")
	}
	if err := s.Decide("other", "canvas", approval, true); err == nil {
		t.Fatal("cross owner approval allowed")
	}
	if err := s.Decide("owner", "canvas", approval, false); err != nil {
		t.Fatal(err)
	}
	settled(t, s)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "wait"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "duplicate"}); err == nil {
		t.Fatal("duplicate running turn allowed")
	}
	if err := s.Stop("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	if result := settled(t, s); result.Error != "回复已停止" {
		t.Fatalf("stop: %+v", result)
	}
}

func TestSelectedSkillUsesCanonicalNameAndKeepsContextOnStartAndResume(t *testing.T) {
	s := fixture(t)
	file := filepath.Join(t.TempDir(), "SKILL.md")
	content := "---\nname: app-h3-submit\ndescription: App workflow\n---\n# APP H3 视频提交\n\nRead [rules](references/rules.md)."
	if err := os.WriteFile(file, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	s.resolveSkill = func(owner, slug string) (string, error) {
		if owner != "owner" || slug != "daju-video" {
			t.Fatal("selection identity changed")
		}
		return file, nil
	}
	for range 2 {
		if _, err := s.Send("owner", Request{Scope: "canvas", Text: "inspect-skill-input", Skills: []string{"daju-video"}}); err != nil {
			t.Fatal(err)
		}
		result := settled(t, s)
		if result.Error != "" {
			t.Fatal(result.Error)
		}
		var payload struct {
			Input        []struct{ Type, Name, Path string }
			Instructions string
		}
		if err := json.Unmarshal([]byte(result.Messages[len(result.Messages)-1].Text), &payload); err != nil {
			t.Fatal(err)
		}
		if len(payload.Input) != 2 || payload.Input[1].Type != "skill" || payload.Input[1].Name != "app-h3-submit" || payload.Input[1].Path != file {
			t.Fatalf("wrong skill input: %+v", payload.Input)
		}
		if !strings.Contains(payload.Instructions, "skill.catalog") || !strings.Contains(payload.Instructions, "skill.file") || !strings.Contains(payload.Instructions, "canvas") {
			t.Fatal("skill discovery or canvas context missing")
		}
		if len(result.Skills) != 1 || result.Skills[0] != "daju-video" {
			t.Fatal("stored selection no longer uses directory identity")
		}
	}
	if after, err := os.ReadFile(file); err != nil || string(after) != content {
		t.Fatal("source skill changed", err)
	}
}

func TestUnreadableSelectedSkillDoesNotStartTurn(t *testing.T) {
	s := fixture(t)
	s.resolveSkill = func(string, string) (string, error) { return filepath.Join(t.TempDir(), "missing.md"), nil }
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "hello", Skills: []string{"missing"}}); err == nil {
		t.Fatal("unreadable skill accepted")
	}
	state, err := s.Session("owner", "canvas")
	if err != nil || state.Busy || len(state.Messages) != 0 {
		t.Fatal("failed selection started a turn", err)
	}
}
