package codexchat

import (
	"encoding/json"
	"testing"
)

func TestDefaultFullAccessReachesBothRuntimes(t *testing.T) {
	for _, tc := range []struct {
		name string
		new  func(*testing.T) *Service
	}{
		{"codex", fixture},
		{"workbuddy", workBuddyFixture},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := tc.new(t)
			initial, err := s.Session("owner", "canvas")
			if err != nil || initial.Access != "full" {
				t.Fatalf("initial access: %q, %v", initial.Access, err)
			}
			if _, err := s.Send("owner", Request{Scope: "canvas", Text: "inspect-settings"}); err != nil {
				t.Fatal(err)
			}
			v := settled(t, s)
			var settings struct{ Sandbox, Approval, Mode string }
			if err := json.Unmarshal([]byte(v.Messages[len(v.Messages)-1].Text), &settings); err != nil {
				t.Fatal(err)
			}
			if v.Access != "full" || v.Error != "" {
				t.Fatalf("default turn: %+v", v)
			}
			if tc.name == "codex" && (settings.Sandbox != "danger-full-access" || settings.Approval != "never") {
				t.Fatalf("Codex runtime access: %+v", settings)
			}
			if tc.name == "workbuddy" && settings.Mode != "fullAccess" {
				t.Fatalf("WorkBuddy runtime access: %+v", settings)
			}
		})
	}
}

func TestSavedAccessIsPreservedAndMissingAccessDefaultsToFull(t *testing.T) {
	for _, access := range []string{"", "read-only", "full"} {
		t.Run("saved-"+access, func(t *testing.T) {
			s := fixture(t)
			key, err := sessionKey("owner", "canvas")
			if err != nil {
				t.Fatal(err)
			}
			if err := s.save(key, &runState{session: Session{Access: access}}); err != nil {
				t.Fatal(err)
			}
			v, err := s.Session("owner", "canvas")
			want := access
			if want == "" {
				want = "full"
			}
			if err != nil || v.Access != want {
				t.Fatalf("saved access: got %q, want %q, %v", v.Access, want, err)
			}
		})
	}
}
