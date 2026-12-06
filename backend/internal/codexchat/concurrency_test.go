package codexchat

import (
	"testing"
	"time"
)

func waitForScope(t *testing.T, s *Service, scope string, ready func(Session) bool) Session {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		state, err := s.Session("owner", scope)
		if err != nil {
			t.Fatal(err)
		}
		if ready(state) {
			return state
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("session %q did not reach the expected state", scope)
	return Session{}
}

func TestProjectConversationsRunAndStopIndependently(t *testing.T) {
	for _, provider := range []string{"codex", "workbuddy"} {
		t.Run(provider, func(t *testing.T) {
			var s *Service
			if provider == "workbuddy" {
				s = workBuddyFixture(t)
			} else {
				s = fixture(t)
			}
			for _, scope := range []string{"project-a", "project-b"} {
				if _, err := s.Send("owner", Request{Scope: scope, Text: "wait"}); err != nil {
					t.Fatalf("start %s while another project runs: %v", scope, err)
				}
				waitForScope(t, s, scope, func(v Session) bool {
					return v.Busy && v.ThreadID != "" && v.Progress == "正在思考" && (provider == "workbuddy" || v.CanSteer)
				})
			}
			if _, err := s.Send("owner", Request{Scope: "project-a", Text: "duplicate"}); err == nil {
				t.Fatal("same conversation accepted a duplicate active turn")
			}
			if err := s.Stop("owner", "project-a"); err != nil {
				t.Fatal(err)
			}
			stopped := waitForScope(t, s, "project-a", func(v Session) bool { return !v.Busy })
			if stopped.Error != "回复已停止" {
				t.Fatalf("stopped project: %+v", stopped)
			}
			other, err := s.Session("owner", "project-b")
			if err != nil || !other.Busy || other.Error != "" || len(other.Messages) != 2 {
				t.Fatalf("stopping project-a affected project-b: %+v %v", other, err)
			}
			if _, err := s.Send("owner", Request{Scope: "project-a", Text: "continue"}); err != nil {
				t.Fatal(err)
			}
			continued := waitForScope(t, s, "project-a", func(v Session) bool { return !v.Busy })
			if continued.Error != "" || len(continued.Messages) != 4 || continued.Messages[2].Text != "continue" {
				t.Fatalf("project-a did not retain its own history: %+v", continued)
			}
			other, err = s.Session("owner", "project-b")
			if err != nil || !other.Busy || len(other.Messages) != 2 {
				t.Fatalf("resuming project-a affected project-b: %+v %v", other, err)
			}
			if err := s.Stop("owner", "project-b"); err != nil {
				t.Fatal(err)
			}
			waitForScope(t, s, "project-b", func(v Session) bool { return !v.Busy })
		})
	}
}
