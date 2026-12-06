package codexchat

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func sameStoredSession(a, b Session) bool {
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return string(left) == string(right)
}

func seedCurrent(t *testing.T, s *Service, owner, scope string, session Session) string {
	t.Helper()
	key, err := sessionKey(owner, scope)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load(key)
	if err != nil {
		t.Fatal(err)
	}
	st.session = session
	if err := s.save(key, st); err != nil {
		t.Fatal(err)
	}
	return key
}

func TestHistoryRestorePreservesContextAndCurrentConversation(t *testing.T) {
	s := fixture(t)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "最早的创作要求", Model: "fake", ReasoningEffort: "xhigh", Skills: []string{"director"}, Access: "read-only"}); err != nil {
		t.Fatal(err)
	}
	original := settled(t, s)
	if _, err := s.Reset("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	history, err := s.History("owner", "canvas", 1, 20)
	if err != nil || history.Total != 1 || history.Items[0].Current || history.Items[0].Title != "最早的创作要求" {
		t.Fatalf("history: %+v %v", history, err)
	}
	id := history.Items[0].ID
	preview, err := s.HistorySession("owner", "canvas", id)
	if err != nil || !sameStoredSession(preview, original) {
		t.Fatalf("preview changed context: %+v %v", preview, err)
	}
	current, _ := s.Session("owner", "canvas")
	if len(current.Messages) != 0 {
		t.Fatal("preview switched the active conversation")
	}
	newer := idleSession(Session{ThreadID: "newer-thread", Messages: []Message{{Role: "user", Text: "另一个任务"}}})
	seedCurrent(t, s, "owner", "canvas", newer)
	restored, err := s.RestoreHistory("owner", "canvas", id)
	if err != nil || !sameStoredSession(restored, original) {
		t.Fatalf("restore: %+v %v", restored, err)
	}
	history, err = s.History("owner", "canvas", 1, 20)
	if err != nil || history.Total != 2 || !history.Items[0].Current {
		t.Fatalf("current must replace duplicate archive: %+v %v", history, err)
	}
	if other, err := s.HistorySession("owner", "canvas", history.Items[1].ID); err != nil || !sameStoredSession(other, newer) {
		t.Fatal("switch lost the previous current conversation", err)
	}
	// Reopen from disk, then ask the protocol fixture to report its resumed target.
	s.mu.Lock()
	s.states = map[string]*runState{}
	s.mu.Unlock()
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "inspect-settings", Model: original.Model, ReasoningEffort: original.ReasoningEffort, Access: original.Access, Skills: original.Skills}); err != nil {
		t.Fatal(err)
	}
	continued := settled(t, s)
	var settings struct {
		ThreadMethod  string `json:"threadMethod"`
		ResumedThread string `json:"resumedThread"`
	}
	if len(continued.Messages) != 4 || continued.Messages[0].Text != original.Messages[0].Text || json.Unmarshal([]byte(continued.Messages[3].Text), &settings) != nil || settings.ThreadMethod != "thread/resume" || settings.ResumedThread != original.ThreadID {
		t.Fatalf("continuation lost native context: %+v", continued)
	}
}

func TestHistoryIsolationPaginationAndCorruptRecords(t *testing.T) {
	s := fixture(t)
	key := seedCurrent(t, s, "owner", "canvas", idleSession(Session{ThreadID: "first", Messages: []Message{{Role: "user", Text: "第一条"}}}))
	if _, err := s.Reset("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	seedCurrent(t, s, "owner", "canvas", idleSession(Session{ThreadID: "second", Messages: []Message{{Role: "user", Text: "第二条"}}}))
	badID := key + "-20260101-120000.000000000"
	if err := os.WriteFile(filepath.Join(s.root, badID+".json"), []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	first, err := s.History("owner", "canvas", 1, 1)
	if err != nil || first.Total != 3 || len(first.Items) != 1 || !first.Items[0].Current {
		t.Fatalf("page one: %+v %v", first, err)
	}
	seen := map[string]bool{first.Items[0].ID: true}
	for page := 2; page <= 3; page++ {
		part, err := s.History("owner", "canvas", page, 1)
		if err != nil || len(part.Items) != 1 || seen[part.Items[0].ID] {
			t.Fatalf("page %d: %+v %v", page, part, err)
		}
		seen[part.Items[0].ID] = true
		if part.Items[0].ID == badID && !part.Items[0].Unavailable {
			t.Fatal("corrupt record not identified")
		}
	}
	for _, pair := range [][2]string{{"other", "canvas"}, {"owner", "different"}} {
		list, err := s.History(pair[0], pair[1], 1, 20)
		if err != nil || list.Total != 0 {
			t.Fatal("leaked another scope's history", err)
		}
		if _, err := s.HistorySession(pair[0], pair[1], key); err == nil {
			t.Fatal("cross-scope preview allowed")
		}
		if _, err := s.RestoreHistory(pair[0], pair[1], key); err == nil {
			t.Fatal("cross-scope restore allowed")
		}
	}
	for _, id := range []string{"../" + key, key + "/../" + key, key + "-arbitrary", badID} {
		if _, err := s.HistorySession("owner", "canvas", id); err == nil {
			t.Fatalf("invalid preview allowed: %s", id)
		}
		if _, err := s.RestoreHistory("owner", "canvas", id); err == nil {
			t.Fatalf("invalid restore allowed: %s", id)
		}
	}
	current, _ := s.Session("owner", "canvas")
	if current.ThreadID != "second" {
		t.Fatal("invalid restore changed current conversation")
	}
	if _, err := s.History("owner", "canvas", 1, 51); err == nil {
		t.Fatal("unbounded history page accepted")
	}
}

func TestHistoryRejectsSwitchDuringReplyAndNormalizesOldRuntimeState(t *testing.T) {
	s := fixture(t)
	key := seedCurrent(t, s, "owner", "canvas", Session{ThreadID: "old", Messages: []Message{{Role: "user", Text: "旧消息", Images: []Image{{ID: "reference.png", Name: "参考图"}}}}, Busy: true, CanSteer: true, Progress: "stale", Approvals: []Approval{{ID: "expired"}}})
	archive := key + "-" + time.Now().Format(historyTimestamp)
	if err := s.save(archive, s.states[key]); err != nil {
		t.Fatal(err)
	}
	for _, busy := range []bool{true, false} {
		s.states[key].session.Busy = busy
		s.states[key].steering = !busy
		if _, err := s.RestoreHistory("owner", "canvas", archive); err == nil {
			t.Fatal("switched an active conversation")
		}
	}
	s.states[key].session.Busy, s.states[key].steering = false, false
	result, err := s.RestoreHistory("owner", "canvas", archive)
	if err != nil || result.Busy || result.CanSteer || result.Progress != "" || len(result.Approvals) != 0 || result.Access != defaultAccess || len(result.Messages[0].Images) != 1 {
		t.Fatalf("restored transient state or lost attachments: %+v %v", result, err)
	}
}

func TestFailedHistorySwitchAndResetKeepCurrentInMemoryAndOnDisk(t *testing.T) {
	for _, reset := range []bool{true, false} {
		t.Run(map[bool]string{true: "reset", false: "restore"}[reset], func(t *testing.T) {
			s := fixture(t)
			seedCurrent(t, s, "owner", "canvas", idleSession(Session{ThreadID: "old", Messages: []Message{{Role: "user", Text: "旧记录"}}}))
			if _, err := s.Reset("owner", "canvas"); err != nil {
				t.Fatal(err)
			}
			list, _ := s.History("owner", "canvas", 1, 20)
			key := seedCurrent(t, s, "owner", "canvas", idleSession(Session{ThreadID: "current", Messages: []Message{{Role: "user", Text: "保留当前记录"}}}))
			if err := os.Mkdir(filepath.Join(s.root, key+".tmp"), 0700); err != nil {
				t.Fatal(err)
			}
			var err error
			if reset {
				_, err = s.Reset("owner", "canvas")
			} else {
				_, err = s.RestoreHistory("owner", "canvas", list.Items[0].ID)
			}
			if err == nil {
				t.Fatal("failed write reported success")
			}
			memory, _ := s.Session("owner", "canvas")
			disk, err := s.readHistory(key, key)
			if err != nil || memory.ThreadID != "current" || !sameStoredSession(memory, disk) {
				t.Fatal("failed switch lost the current conversation", err)
			}
		})
	}
}
