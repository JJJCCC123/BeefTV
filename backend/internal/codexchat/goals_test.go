package codexchat

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// This subprocess models native automatic turns and rejects unexpected turn/start calls.
func runGoalHelper() {
	write := func(v any) { data, _ := json.Marshal(v); fmt.Println(string(data)) }
	emit := func(method string, p any) { write(map[string]any{"method": method, "params": p}) }
	var goal *Goal
	if b, err := os.ReadFile("fixture-goal.json"); err == nil {
		_ = json.Unmarshal(b, &goal)
	}
	var instructions string
	turnActive := false
	scan := bufio.NewScanner(os.Stdin)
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
		case "thread/start", "thread/resume":
			var p struct {
				Instructions string `json:"developerInstructions"`
			}
			_ = json.Unmarshal(m.Params, &p)
			instructions = p.Instructions
			result = map[string]any{"thread": map[string]string{"id": "goal-thread"}, "model": "fake", "reasoningEffort": "xhigh"}
		case "thread/name/set":
		case "turn/start":
			var p struct {
				Input []struct {
					Text string `json:"text"`
				} `json:"input"`
			}
			_ = json.Unmarshal(m.Params, &p)
			if len(p.Input) == 0 || p.Input[0].Text != "wait" {
				write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32601, "message": "unexpected manual turn"}})
				continue
			}
			turnActive = true
			result = map[string]any{"turn": map[string]string{"id": "waiting-turn"}}
		case "thread/goal/get":
			result = map[string]any{"goal": goal}
		case "thread/goal/clear":
			goal = nil
			emit("thread/goal/cleared", map[string]any{"threadId": "goal-thread"})
			data, _ := json.Marshal(goal)
			_ = os.WriteFile("fixture-goal.json", data, 0600)
		case "thread/goal/set":
			var p struct {
				Objective   *string `json:"objective"`
				Status      string  `json:"status"`
				Origin      string  `json:"origin"`
				TokenBudget *int64  `json:"tokenBudget"`
			}
			_ = json.Unmarshal(m.Params, &p)
			if p.Origin != "user" && p.Origin != "automatic" {
				write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32602, "message": "missing provenance"}})
				continue
			}
			if goal == nil {
				goal = &Goal{ThreadID: "goal-thread"}
			}
			if p.Objective != nil {
				goal.Objective = *p.Objective
				goal.TokenBudget = p.TokenBudget
			}
			goal.Status = p.Status
			emit("thread/goal/updated", map[string]any{"threadId": "goal-thread", "goal": goal})
			if p.Status == "active" {
				turnActive = true
				emit("turn/started", map[string]any{"threadId": "goal-thread", "turn": map[string]string{"id": "native-1"}})
				emit("item/agentMessage/delta", map[string]string{"delta": "第一轮原生执行"})
				if goal.Objective == "two rounds" {
					emit("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
					emit("turn/started", map[string]any{"threadId": "goal-thread", "turn": map[string]string{"id": "native-2"}})
					emit("item/agentMessage/delta", map[string]string{"delta": "第二轮原生执行"})
					goal.Status = "complete"
					goal.TokensUsed = 42
					emit("thread/goal/updated", map[string]any{"threadId": "goal-thread", "goal": goal})
					emit("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
					turnActive = false
				}
				if goal.Objective == "inspect" {
					emit("item/agentMessage/delta", map[string]string{"delta": instructions})
				}
			}
			data, _ := json.Marshal(goal)
			_ = os.WriteFile("fixture-goal.json", data, 0600)
			result = map[string]any{"goal": goal}
		case "turn/interrupt":
			if turnActive {
				emit("turn/completed", map[string]any{"turn": map[string]string{"status": "interrupted"}})
				turnActive = false
			}
		default:
			write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32601, "message": "unsupported method"}})
			continue
		}
		write(map[string]any{"id": m.ID, "result": result})
	}
}

func goalFixture(t *testing.T) *Service {
	s := fixture(t)
	t.Setenv("BEEFTV_GOAL_TEST_HELPER", "1")
	return s
}

func TestNativeGoalAutoTurnsCompleteWithoutManualTurnStart(t *testing.T) {
	s := goalFixture(t)
	budget := int64(1000)
	if _, err := s.ChangeGoal(context.Background(), "owner", GoalMutation{Scope: "canvas", Action: "set", Objective: "two rounds", TokenBudget: &budget, Skills: []string{"director"}, Model: "fake", Access: "full"}); err != nil {
		t.Fatal(err)
	}
	v := settled(t, s)
	if v.Error != "" || v.Goal == nil || v.Goal.Status != "complete" || v.Goal.TokensUsed != 42 || v.Goal.TokenBudget == nil || *v.Goal.TokenBudget != budget {
		t.Fatalf("goal: %+v", v)
	}
	if len(v.Messages) != 3 || v.Messages[1].Text != "第一轮原生执行" || v.Messages[2].Text != "第二轮原生执行" {
		t.Fatalf("automatic turns: %+v", v.Messages)
	}
}

func TestNativeGoalPauseResumeStopAndClear(t *testing.T) {
	s := goalFixture(t)
	if _, err := s.ChangeGoal(context.Background(), "owner", GoalMutation{Scope: "canvas", Action: "set", Objective: "inspect", Skills: []string{"director"}}); err != nil {
		t.Fatal(err)
	}
	v := waitForScope(t, s, "canvas", func(v Session) bool {
		return v.CanSteer && strings.Contains(v.Messages[len(v.Messages)-1].Text, "SKILL.md")
	})
	if v.Goal == nil || v.Goal.Status != "active" {
		t.Fatalf("active: %+v", v)
	}
	if _, err := s.ChangeGoal(context.Background(), "owner", GoalMutation{Scope: "canvas", Action: "pause"}); err != nil {
		t.Fatal(err)
	}
	v = settled(t, s)
	if v.Goal == nil || v.Goal.Status != "paused" {
		t.Fatalf("pause: %+v", v)
	}
	if _, err := s.ChangeGoal(context.Background(), "owner", GoalMutation{Scope: "canvas", Action: "resume"}); err != nil {
		t.Fatal(err)
	}
	waitForScope(t, s, "canvas", func(v Session) bool { return v.CanSteer })
	if err := s.Stop("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	v = settled(t, s)
	if v.Goal == nil || v.Goal.Status != "paused" || v.Error != "回复已停止" {
		t.Fatalf("stop: %+v", v)
	}
	if _, err := s.ChangeGoal(context.Background(), "owner", GoalMutation{Scope: "canvas", Action: "clear"}); err != nil {
		t.Fatal(err)
	}
	v = settled(t, s)
	if v.Goal != nil || v.Error != "" {
		t.Fatalf("clear: %+v", v)
	}
}

func TestGoalValidationAndProviderBoundary(t *testing.T) {
	s := goalFixture(t)
	for _, change := range []GoalMutation{{Scope: "canvas", Action: "set"}, {Scope: "canvas", Action: "resume"}, {Scope: "canvas", Action: "set", Objective: "valid", TokenBudget: new(int64)}} {
		if _, err := s.ChangeGoal(context.Background(), "owner", change); err == nil {
			t.Fatalf("accepted %+v", change)
		}
	}
	buddy := workBuddyFixture(t)
	if _, err := buddy.ChangeGoal(context.Background(), "owner", GoalMutation{Scope: "canvas", Action: "set", Objective: "test"}); err == nil {
		t.Fatal("WorkBuddy accepted native goal")
	}
}

func TestGoalAddedDuringReplyOutlivesNormalTurnLimit(t *testing.T) {
	s := goalFixture(t)
	s.turnLimit = 300 * time.Millisecond
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "wait"}); err != nil {
		t.Fatal(err)
	}
	waitForScope(t, s, "canvas", func(v Session) bool { return v.CanSteer })
	if _, err := s.ChangeGoal(context.Background(), "owner", GoalMutation{Scope: "canvas", Action: "set", Objective: "inspect"}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(400 * time.Millisecond)
	v, _ := s.Session("owner", "canvas")
	if !v.Busy || v.Goal == nil || v.Goal.Status != "active" {
		t.Fatalf("goal inherited short reply deadline: %+v", v)
	}
	if err := s.Stop("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	settled(t, s)
}

func TestNormalReplyStillHonorsTurnLimit(t *testing.T) {
	s := fixture(t)
	s.turnLimit = 200 * time.Millisecond
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "wait"}); err != nil {
		t.Fatal(err)
	}
	v := settled(t, s)
	if v.Error != "Codex 回复超时，可重试" {
		t.Fatalf("timeout: %+v", v)
	}
}
