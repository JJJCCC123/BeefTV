package codexchat

import (
	"context"
	"encoding/json"
	"errors"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

type chatCatalog struct{ rows []model.CanvasProject }

func (c chatCatalog) LocalChatCanvases(owner, query, folderID string, offset, limit int) ([]model.CanvasProject, int64, error) {
	return c.rows, int64(len(c.rows)), nil
}
func (c chatCatalog) CanvasProjectMetadata(owner, id string) (*model.CanvasProject, error) {
	for _, row := range c.rows {
		if row.ID == id {
			return &row, nil
		}
	}
	return nil, kernel.NotFound("画布不存在")
}
func controlFixture(t *testing.T) *Service {
	s := fixture(t)
	catalog := chatCatalog{[]model.CanvasProject{{ID: "canvas", Title: "原画布"}, {ID: "other-canvas", Title: "另一画布"}}}
	s.ConfigureCanvasControl(catalog, func(owner, scope string) error {
		if owner != "owner" {
			return kernel.Forbidden("工作区无效")
		}
		if scope == "workspace" {
			return nil
		}
		_, err := catalog.CanvasProjectMetadata(owner, scope)
		return err
	})
	return s
}
func dispatch(t *testing.T, s *Service, id, text string) DispatchReceipt {
	t.Helper()
	v, err := s.Dispatch(context.Background(), "owner", DispatchInput{OperationID: id, CanvasID: "canvas", Action: "send", Text: text})
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestCanvasDispatchResumesOriginalSettingsDeduplicatesAndTracksArchive(t *testing.T) {
	s := controlFixture(t)
	_, err := s.Send("owner", Request{Scope: "canvas", Text: "hello", Model: "chosen", ReasoningEffort: "medium", Access: "read-only", Skills: []string{"director"}})
	if err != nil {
		t.Fatal(err)
	}
	original := settled(t, s)
	receipt := dispatch(t, s, "op-1", "inspect-settings")
	if receipt.State != "sent" || receipt.CanvasTitle != "原画布" || receipt.ConversationID != original.ConversationID {
		t.Fatalf("receipt: %+v", receipt)
	}
	result := settled(t, s)
	var response struct{ ThreadMethod, ResumedThread, Model, Effort, Sandbox string }
	if err := json.Unmarshal([]byte(result.Messages[3].Text), &response); err != nil {
		t.Fatal(err)
	}
	if response.ThreadMethod != "thread/resume" || response.ResumedThread != original.ThreadID || response.Model != "chosen" || response.Effort != "medium" || response.Sandbox != "read-only" || !reflect.DeepEqual(result.Skills, []string{"director"}) {
		t.Fatalf("original configuration lost: %+v, %+v", response, result)
	}
	if result.Messages[2].DispatchID != receipt.SourceConversationID+"/op-1" {
		t.Fatal("missing source marker")
	}
	// Reload persisted state and retry the same operation: no second submission.
	s.mu.Lock()
	s.states = map[string]*runState{}
	s.mu.Unlock()
	if retry := dispatch(t, s, "op-1", "inspect-settings"); retry != receipt {
		t.Fatalf("receipt changed: %+v", retry)
	}
	current, _ := s.Session("owner", "canvas")
	if len(current.Messages) != 4 {
		t.Fatal("duplicate submission")
	}
	if _, err := s.Dispatch(context.Background(), "owner", DispatchInput{OperationID: "op-1", CanvasID: "canvas", Action: "send", Text: "different"}); err == nil {
		t.Fatal("operation ID reused for different text")
	}
	if _, err := s.Reset("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	archived, err := s.ConversationSession("owner", "canvas", receipt.ConversationID)
	if err != nil || len(archived.Messages) != 4 || archived.Busy {
		t.Fatalf("lost original return: %+v %v", archived, err)
	}
	if _, err := s.ConversationSession("owner", "other-canvas", receipt.ConversationID); err == nil {
		t.Fatal("cross canvas archive")
	}
	if _, err := s.ConversationSession("foreign", "canvas", receipt.ConversationID); err == nil {
		t.Fatal("cross owner archive")
	}
}

func TestCanvasDispatchSteersBusyTargetWithSkills(t *testing.T) {
	s := controlFixture(t)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "steer-ready", Skills: []string{"director"}}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		v, _ := s.Session("owner", "canvas")
		if v.CanSteer && v.Messages[1].Text == "原回复" {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if receipt := dispatch(t, s, "steer-1", "补充要求"); receipt.State != "sent" {
		t.Fatalf("steer failed: %+v", receipt)
	}
	v := settled(t, s)
	if len(v.Messages) != 4 || v.Messages[2].Text != "补充要求" || v.Messages[3].Text != "收到补充：补充要求" {
		t.Fatalf("wrong steer: %+v", v)
	}
}

func TestCanvasDispatchRefusalAndUncertainIntentNeverReplay(t *testing.T) {
	s := controlFixture(t)
	key, _ := s.scopeKey("owner", "canvas")
	s.mu.Lock()
	target, _ := s.load(key)
	target.session.Busy = true
	s.mu.Unlock()
	failed := dispatch(t, s, "busy-1", "保留原文")
	if failed.State != "failed" {
		t.Fatalf("busy must fail explicitly: %+v", failed)
	}
	s.mu.Lock()
	target.session.Busy = false
	s.mu.Unlock()
	if retry := dispatch(t, s, "busy-1", "保留原文"); retry.State != "failed" {
		t.Fatal("failed operation replayed")
	}
	parent, _ := s.Session("owner", "workspace")
	parentKey, _ := s.scopeKey("owner", "workspace")
	intent := DispatchReceipt{ID: "interrupted", CanvasID: "canvas", Action: "send", Text: "未确认的内容", State: "preparing", SourceConversationID: parent.ConversationID, ConversationID: target.session.ConversationID}
	if err := s.saveReceipt(parentKey, intent); err != nil {
		t.Fatal(err)
	}
	if v := dispatch(t, s, "interrupted", "未确认的内容"); v.State != "uncertain" {
		t.Fatalf("unexpected reconciliation: %+v", v)
	}
	v, _ := s.Session("owner", "canvas")
	if len(v.Messages) != 0 {
		t.Fatal("uncertain intent was delivered again")
	}
	// A durable target marker proves that a lost final receipt was received.
	s.mu.Lock()
	target.session.Messages = []Message{{Role: "user", Text: "已接收", DispatchID: parent.ConversationID + "/received"}}
	s.mu.Unlock()
	intent.ID, intent.Text = "received", "已接收"
	if err := s.saveReceipt(parentKey, intent); err != nil {
		t.Fatal(err)
	}
	if v := dispatch(t, s, "received", "已接收"); v.State != "sent" {
		t.Fatalf("could not reconcile: %+v", v)
	}
	s.mu.Lock()
	global, _ := s.load(parentKey)
	global.session.Access = "read-only"
	s.mu.Unlock()
	if _, err := s.Dispatch(context.Background(), "owner", DispatchInput{OperationID: "denied", CanvasID: "canvas", Action: "stop"}); err == nil {
		t.Fatal("read-only global stopped target")
	}
}

func TestCanvasControlCatalogIsolatesBrokenConversation(t *testing.T) {
	s := controlFixture(t)
	key, _ := s.scopeKey("owner", "canvas")
	if err := os.MkdirAll(s.root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(s.root, key+".json"), []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	page, err := s.CanvasConversations("owner", "", "", 1, 20)
	if err != nil || len(page.Items) != 2 || page.Items[0].Error == "" || page.Items[1].Error != "" {
		t.Fatalf("one broken record hid others: %+v %v", page, err)
	}
	if _, err := s.CanvasConversations("owner", "", "", 0, 20); err == nil {
		t.Fatal("invalid page")
	}
}

func TestSendPersistenceFailureLeavesNoAcceptedDispatchMarker(t *testing.T) {
	s := controlFixture(t)
	before, _ := s.Session("owner", "canvas")
	key, _ := s.scopeKey("owner", "canvas")
	if err := os.MkdirAll(filepath.Join(s.root, key+".tmp"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "must not appear", dispatchID: "source/op"}); err == nil {
		t.Fatal("expected persistence error")
	}
	after, _ := s.Session("owner", "canvas")
	if after.Busy || !reflect.DeepEqual(before, after) {
		t.Fatalf("failed write changed memory: %+v", after)
	}
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "must not send", expectedConversationID: "changed"}); err == nil || !strings.Contains(err.Error(), "切换对话") {
		t.Fatal("stale conversation was accepted", err)
	}
}

func TestDispatchedReplyFailureStaysWithOriginalMessageAfterNextTurn(t *testing.T) {
	s := controlFixture(t)
	s.executable = func() (string, error) { return "", errors.New("connection unavailable") }
	receipt := dispatch(t, s, "failed-reply", "先处理")
	first := settled(t, s)
	if receipt.State != "sent" || first.Error == "" || first.Messages[1].Error != first.Error {
		t.Fatalf("missing original failure: %+v", first)
	}
	s.executable = os.Executable
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "下一轮"}); err != nil {
		t.Fatal(err)
	}
	current := settled(t, s)
	if current.Error != "" || current.Messages[1].Error != first.Error {
		t.Fatal("new turn erased old failure")
	}
	original, err := s.ConversationSession("owner", "canvas", receipt.ConversationID)
	if err != nil || original.Messages[1].Error != first.Error {
		t.Fatal("receipt lost original failure", err)
	}
}
