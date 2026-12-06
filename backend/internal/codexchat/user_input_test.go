package codexchat

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A local JSON-RPC child process, without login, models or production data.
func runUserInputHelper() {
	write := func(v any) { b, _ := json.Marshal(v); fmt.Println(string(b)) }
	emit := func(method string, params any) { write(map[string]any{"method": method, "params": params}) }
	scenario := ""
	scan := bufio.NewScanner(os.Stdin)
	for scan.Scan() {
		var m wireMessage
		if json.Unmarshal(scan.Bytes(), &m) != nil {
			continue
		}
		result := any(map[string]any{})
		switch m.Method {
		case "initialize", "thread/name/set", "turn/interrupt":
		case "initialized":
			continue
		case "thread/start", "thread/resume":
			result = map[string]any{"thread": map[string]string{"id": "input-thread"}}
		case "turn/start":
			var p struct {
				Input []struct {
					Text string `json:"text"`
				} `json:"input"`
			}
			_ = json.Unmarshal(m.Params, &p)
			scenario = p.Input[0].Text
			write(map[string]any{"id": m.ID, "result": map[string]any{"turn": map[string]string{"id": "input-turn"}}})
			emit("turn/started", map[string]any{"threadId": "input-thread", "turn": map[string]string{"id": "input-turn"}})
			q := UserInputQuestion{ID: "actor", Header: "人物形象", Question: "首次没有参考图，请确认这张候选", IsOther: true,
				Options: []UserInputOption{{Label: "确认", Description: "固定这张脸 ![候选A](resource:face-candidate)"}, {Label: "换一个", Description: "重新准备候选"}}}
			if scenario == "secret" {
				q = UserInputQuestion{ID: "actor", Header: "私密答复", Question: "请填写", IsSecret: true}
			}
			write(map[string]any{"id": 77, "method": userInputMethod, "params": UserInput{ThreadID: "input-thread", TurnID: "input-turn", ItemID: "input-item", IsBlocking: !strings.HasPrefix(scenario, "async"), Questions: []UserInputQuestion{q}}})
			if scenario == "async" {
				emit("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
			}
			if scenario == "resolved" {
				emit("serverRequest/resolved", map[string]any{"threadId": "input-thread", "requestId": 77})
				emit("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
			}
			continue
		case "":
			if string(m.ID) != "77" {
				continue
			}
			if scenario == "async-race" {
				emit("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
			}
			if strings.HasPrefix(scenario, "async") {
				time.Sleep(40 * time.Millisecond)
				emit("turn/started", map[string]any{"threadId": "input-thread", "turn": map[string]string{"id": "continuation"}})
			}
			text := string(m.Result)
			if scenario == "secret" {
				text = "私密答复已收到"
			}
			emit("item/agentMessage/delta", map[string]string{"delta": text})
			if scenario == "fail-after-answer" {
				emit("turn/completed", map[string]any{"turn": map[string]any{"status": "failed", "error": map[string]string{"message": "connection failed"}}})
				continue
			}
			emit("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
			continue
		default:
			continue
		}
		write(map[string]any{"id": m.ID, "result": result})
	}
}

func inputFixture(t *testing.T, scenario string) (*Service, Session) {
	t.Helper()
	t.Setenv("BEEFTV_INPUT_TEST_HELPER", "1")
	s := fixture(t)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: scenario, Access: "full"}); err != nil {
		t.Fatal(err)
	}
	return s, waitInput(t, s)
}

func waitInput(t *testing.T, s *Service) Session {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		state, err := s.Session("owner", "canvas")
		if err != nil {
			t.Fatal(err)
		}
		if len(state.UserInputs) > 0 {
			return state
		}
		if !state.Busy {
			t.Fatalf("input lost: %+v", state)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("missing user input")
	return Session{}
}

func replyFor(state Session, text string) UserInputReply {
	return UserInputReply{Scope: "canvas", ConversationID: state.ConversationID, ID: state.UserInputs[0].ID, Answers: map[string]UserInputAnswer{"actor": {Answers: []string{text}}}}
}

func TestUserInputFullAccessStillWaitsAndContinuesOriginalRPC(t *testing.T) {
	for _, scenario := range []string{"blocking", "async", "async-race"} {
		t.Run(scenario, func(t *testing.T) {
			s, state := inputFixture(t, scenario)
			time.Sleep(80 * time.Millisecond)
			state, _ = s.Session("owner", "canvas")
			if !state.Busy || len(state.UserInputs) != 1 || len(state.Approvals) != 0 {
				t.Fatal("full access auto-answered or async connection closed")
			}
			reply := replyFor(state, "确认")
			if _, err := s.AnswerUserInput("owner", reply); err != nil {
				t.Fatal(err)
			}
			if _, err := s.AnswerUserInput("owner", reply); err == nil {
				t.Fatal("duplicate reply accepted")
			}
			result := settled(t, s)
			if result.Error != "" || result.ThreadID != "input-thread" || len(result.UserInputs) != 0 {
				t.Fatalf("continuation: %+v", result)
			}
			last := result.Messages[len(result.Messages)-1].Text
			var native struct {
				Answers map[string]UserInputAnswer `json:"answers"`
			}
			if json.Unmarshal([]byte(last), &native) != nil || native.Answers["actor"].Answers[0] != "确认" {
				t.Fatalf("wrong native response: %s", last)
			}
			found := false
			for _, message := range result.Messages {
				found = found || message.Role == "user" && message.UserInput != nil && strings.Contains(message.Text, "选择：确认")
			}
			if !found {
				t.Fatal("answer missing from history")
			}
		})
	}
}

func TestUserInputRejectsWrongTargetIncompleteAndInvalidAnswers(t *testing.T) {
	s, state := inputFixture(t, "blocking")
	valid := replyFor(state, "确认")
	for _, test := range []struct {
		name, owner string
		edit        func(*UserInputReply)
	}{
		{"owner", "other", func(*UserInputReply) {}},
		{"scope", "owner", func(r *UserInputReply) { r.Scope = "other" }},
		{"conversation", "owner", func(r *UserInputReply) { r.ConversationID = "old-conversation" }},
		{"missing-conversation", "owner", func(r *UserInputReply) { r.ConversationID = "" }},
		{"request", "owner", func(r *UserInputReply) { r.ID = "78" }},
		{"missing", "owner", func(r *UserInputReply) { r.Answers = nil }},
		{"unknown-question", "owner", func(r *UserInputReply) {
			r.Answers = map[string]UserInputAnswer{"other": {Answers: []string{"确认"}}}
		}},
		{"empty", "owner", func(r *UserInputReply) { r.Answers = map[string]UserInputAnswer{"actor": {Answers: []string{" "}}} }},
	} {
		t.Run(test.name, func(t *testing.T) {
			r := valid
			test.edit(&r)
			if _, err := s.AnswerUserInput(test.owner, r); err == nil {
				t.Fatal("invalid reply accepted")
			}
		})
	}
	// Snapshot mutation must not change the real options.
	state.UserInputs[0].Questions[0].Options[0].Label = "changed"
	if _, err := s.AnswerUserInput("owner", valid); err != nil {
		t.Fatal(err)
	}
	settled(t, s)
	if err := validateUserInputAnswers(UserInput{Questions: []UserInputQuestion{{ID: "q", Options: []UserInputOption{{Label: "yes"}}}}}, map[string]UserInputAnswer{"q": {Answers: []string{"other"}}}); err == nil {
		t.Fatal("unoffered option accepted")
	}
}

func TestUserInputWaitDoesNotConsumeReplyBudgetAndStopInvalidates(t *testing.T) {
	t.Setenv("BEEFTV_INPUT_TEST_HELPER", "1")
	s := fixture(t)
	s.turnLimit = 500 * time.Millisecond
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "blocking"}); err != nil {
		t.Fatal(err)
	}
	state := waitInput(t, s)
	time.Sleep(650 * time.Millisecond)
	if current, _ := s.Session("owner", "canvas"); !current.Busy || len(current.UserInputs) != 1 {
		t.Fatal("human wait consumed model timeout")
	}
	if err := s.Stop("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AnswerUserInput("owner", replyFor(state, "确认")); err == nil {
		t.Fatal("stopped callback accepted")
	}
	result := settled(t, s)
	if len(result.UserInputs) != 0 || result.Error != "回复已停止" {
		t.Fatalf("stop: %+v", result)
	}
}

func TestUserInputPrivateAnswerAndPendingCallbacksAreNotPersisted(t *testing.T) {
	s, state := inputFixture(t, "secret")
	reloaded := New(filepath.Dir(s.root), nil)
	t.Cleanup(reloaded.Close)
	idle, err := reloaded.Session("owner", "canvas")
	if err != nil || idle.Busy || len(idle.UserInputs) > 0 {
		t.Fatal("restart restored a dead callback", err)
	}
	if _, err := s.AnswerUserInput("owner", replyFor(state, "private-answer-example")); err != nil {
		t.Fatal(err)
	}
	settled(t, s)
	key, _ := s.scopeKey("owner", "canvas")
	data, err := os.ReadFile(filepath.Join(s.root, key+".json"))
	if err != nil || strings.Contains(string(data), "private-answer-example") {
		t.Fatal("private answer leaked into history", err)
	}
}

func TestUserInputResolvedElsewhereDoesNotLeaveDeadPrompt(t *testing.T) {
	t.Setenv("BEEFTV_INPUT_TEST_HELPER", "1")
	s := fixture(t)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "resolved"}); err != nil {
		t.Fatal(err)
	}
	result := settled(t, s)
	if len(result.UserInputs) != 0 || !strings.Contains(result.Messages[len(result.Messages)-1].Text, "选择请求已结束") {
		t.Fatalf("resolved prompt: %+v", result)
	}
}

func TestUserInputContinuationFailureIsNotReportedAsSuccess(t *testing.T) {
	s, state := inputFixture(t, "fail-after-answer")
	if _, err := s.AnswerUserInput("owner", replyFor(state, "换一个")); err != nil {
		t.Fatal(err)
	}
	result := settled(t, s)
	if result.Error == "" || result.Messages[len(result.Messages)-1].Error == "" {
		t.Fatal("failed continuation lost its error")
	}
}
