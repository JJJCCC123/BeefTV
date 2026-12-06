package codexchat

import (
	"encoding/json"
	"errors"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	"path/filepath"
	"testing"
	"time"
)

func scheduleFixture(t *testing.T) (*Service, *repository.Repository) {
	t.Helper()
	s := fixture(t)
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "schedule.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sql.Close() })
	if err := db.AutoMigrate(&model.LocalChatSchedule{}); err != nil {
		t.Fatal(err)
	}
	repo := repository.New(db)
	s.ConfigureSchedules(repo, "owner", "codex", func(owner, scope string) error {
		if owner != "owner" || (scope != "canvas" && scope != "workspace") {
			return errors.New("invalid scope")
		}
		return nil
	})
	return s, repo
}

func scheduleInput(at time.Time) ScheduleInput {
	return ScheduleInput{Scope: "canvas", Name: "test schedule", Prompt: "hello", Mode: "message", Model: "fake", ReasoningEffort: "xhigh", Access: "full", Skills: []string{}, RunAt: at}
}
func tickSchedules(t *testing.T, s *Service, at time.Time) {
	t.Helper()
	m := s.schedules
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.tick(at); err != nil {
		t.Fatal(err)
	}
}

func TestOneShotScheduleClaimsOnceAndRetainsSelectedSettings(t *testing.T) {
	s, repo := scheduleFixture(t)
	due := time.Now().Add(time.Minute)
	input := scheduleInput(due)
	input.Prompt = "inspect-settings"
	input.Model = "picked-model"
	input.Access = "read-only"
	input.Skills = []string{"director"}
	row, err := s.CreateSchedule("owner", input)
	if err != nil {
		t.Fatal(err)
	}
	tickSchedules(t, s, due.Add(-time.Second))
	v, _ := s.Session("owner", "canvas")
	if len(v.Messages) != 0 {
		t.Fatal("ran early")
	}
	tickSchedules(t, s, due)
	v = settled(t, s)
	var payload struct {
		Model, Effort, Sandbox, Approval string
		Input                            []struct{ Type, Name string }
	}
	if err := json.Unmarshal([]byte(v.Messages[1].Text), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Model != "picked-model" || payload.Effort != "xhigh" || payload.Sandbox != "read-only" || payload.Approval != "on-request" || len(payload.Input) != 2 || payload.Input[1].Name != "director" {
		t.Fatalf("settings: %+v", payload)
	}
	tickSchedules(t, s, due.Add(time.Second))
	tickSchedules(t, s, due.Add(time.Hour))
	stored, err := repo.LocalChatSchedule("owner", "codex", row.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Enabled || stored.NextRunAt != nil || stored.LastStatus != "succeeded" {
		t.Fatalf("one shot: %+v", stored)
	}
	v, _ = s.Session("owner", "canvas")
	if len(v.Messages) != 2 {
		t.Fatal("one shot ran more than once")
	}
	if claimed, err := repo.ClaimLocalChatSchedule("other", "codex", row.ID, due); err != nil || claimed {
		t.Fatal("cross owner claimed schedule", err)
	}
}

func TestSchedulesWaitForBusyScopeAndOtherProjectsContinue(t *testing.T) {
	s, repo := scheduleFixture(t)
	due := time.Now().Add(time.Minute)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "wait"}); err != nil {
		t.Fatal(err)
	}
	waitForScope(t, s, "canvas", func(v Session) bool { return v.CanSteer })
	blocked, err := s.CreateSchedule("owner", scheduleInput(due))
	if err != nil {
		t.Fatal(err)
	}
	other := scheduleInput(due)
	other.Scope = "workspace"
	other.Name = "other project"
	if _, err := s.CreateSchedule("owner", other); err != nil {
		t.Fatal(err)
	}
	tickSchedules(t, s, due)
	waitForScope(t, s, "workspace", func(v Session) bool { return !v.Busy && len(v.Messages) == 2 })
	row, _ := repo.LocalChatSchedule("owner", "codex", blocked.ID)
	if row.LastStatus != "waiting" || !row.Enabled {
		t.Fatalf("busy scope not waiting: %+v", row)
	}
	if err := s.Stop("owner", "canvas"); err != nil {
		t.Fatal(err)
	}
	settled(t, s)
	tickSchedules(t, s, due.Add(time.Second))
	v := settled(t, s)
	if len(v.Messages) != 4 || v.Messages[3].Text != "连接成功" {
		t.Fatalf("waited dispatch: %+v", v)
	}
	tickSchedules(t, s, due.Add(2*time.Second))
	row, _ = repo.LocalChatSchedule("owner", "codex", blocked.ID)
	if row.LastStatus != "succeeded" {
		t.Fatal(row.LastStatus)
	}
}

func TestRepeatingScheduleSkipsMissedSlotsAndPausePersists(t *testing.T) {
	s, repo := scheduleFixture(t)
	due := time.Now().Add(time.Minute)
	input := scheduleInput(due)
	input.IntervalMinutes = 5
	created, err := s.CreateSchedule("owner", input)
	if err != nil {
		t.Fatal(err)
	}
	late := due.Add(30*time.Minute + time.Second)
	tickSchedules(t, s, late)
	settled(t, s)
	tickSchedules(t, s, late.Add(time.Second))
	row, _ := repo.LocalChatSchedule("owner", "codex", created.ID)
	if !row.Enabled || row.NextRunAt == nil || !row.NextRunAt.Equal(due.Add(35*time.Minute)) {
		t.Fatalf("next slot: %+v", row)
	}
	tickSchedules(t, s, late.Add(2*time.Second))
	v, _ := s.Session("owner", "canvas")
	if len(v.Messages) != 2 {
		t.Fatal("missed slots replayed in burst")
	}
	if err := s.SetScheduleEnabled("owner", row.ID, false); err != nil {
		t.Fatal(err)
	}
	tickSchedules(t, s, due.Add(time.Hour))
	v, _ = s.Session("owner", "canvas")
	if len(v.Messages) != 2 {
		t.Fatal("paused task ran")
	}
	if err := s.SetScheduleEnabled("owner", row.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteSchedule("other", row.ID); err == nil {
		t.Fatal("cross owner delete allowed")
	}
	if err := s.DeleteSchedule("owner", row.ID); err != nil {
		t.Fatal(err)
	}
	rows, err := s.Schedules("owner", "canvas")
	if err != nil || len(rows) != 0 {
		t.Fatal("delete failed", err)
	}
}

func TestRestartDoesNotReplayUncertainScheduleAndInvalidScopeDoesNotRun(t *testing.T) {
	s, repo := scheduleFixture(t)
	due := time.Now().Add(time.Minute)
	row, err := s.CreateSchedule("owner", scheduleInput(due))
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateLocalChatSchedule("owner", "codex", row.ID, map[string]any{"last_status": "dispatching"}); err != nil {
		t.Fatal(err)
	}
	tickSchedules(t, s, due)
	stored, _ := repo.LocalChatSchedule("owner", "codex", row.ID)
	if stored.Enabled || stored.LastStatus != "interrupted" {
		t.Fatalf("uncertain replay: %+v", stored)
	}
	v, _ := s.Session("owner", "canvas")
	if len(v.Messages) != 0 {
		t.Fatal("uncertain execution replayed")
	}
	if _, err := s.CreateSchedule("other", scheduleInput(due)); err == nil {
		t.Fatal("cross owner create allowed")
	}
	input := scheduleInput(due)
	input.Scope = "missing"
	if _, err := s.CreateSchedule("owner", input); err == nil {
		t.Fatal("invalid scope accepted")
	}
	input = scheduleInput(due)
	input.IntervalMinutes = -1
	if _, err := s.CreateSchedule("owner", input); err == nil {
		t.Fatal("invalid interval accepted")
	}
	input = scheduleInput(due)
	input.RunAt = time.Now().Add(-time.Minute)
	if _, err := s.CreateSchedule("owner", input); err == nil {
		t.Fatal("past time accepted")
	}
}

type failScheduleUpdate struct {
	ScheduleStore
	fail bool
}

func (f *failScheduleUpdate) UpdateLocalChatSchedule(owner, provider, id string, fields map[string]any) error {
	if f.fail {
		f.fail = false
		return errors.New("disk unavailable")
	}
	return f.ScheduleStore.UpdateLocalChatSchedule(owner, provider, id, fields)
}

func TestDispatchPersistenceRetryDoesNotResubmitModel(t *testing.T) {
	s, repo := scheduleFixture(t)
	due := time.Now().Add(time.Minute)
	created, err := s.CreateSchedule("owner", scheduleInput(due))
	if err != nil {
		t.Fatal(err)
	}
	s.schedules.store = &failScheduleUpdate{ScheduleStore: repo, fail: true}
	if err := s.schedules.tick(due); err == nil {
		t.Fatal("save failure swallowed")
	}
	settled(t, s)
	tickSchedules(t, s, due.Add(time.Second))
	tickSchedules(t, s, due.Add(time.Hour))
	row, _ := repo.LocalChatSchedule("owner", "codex", created.ID)
	if row.Enabled || row.NextRunAt != nil || row.LastStatus != "succeeded" {
		t.Fatalf("save retry: %+v", row)
	}
	v, _ := s.Session("owner", "canvas")
	if len(v.Messages) != 2 {
		t.Fatal("persistence failure resubmitted model")
	}
}

func TestSchedulesDispatchNativeGoalsAndWorkBuddyMessages(t *testing.T) {
	t.Run("native goal", func(t *testing.T) {
		s, repo := scheduleFixture(t)
		t.Setenv("BEEFTV_GOAL_TEST_HELPER", "1")
		due := time.Now().Add(time.Minute)
		input := scheduleInput(due)
		input.Mode = "goal"
		input.Prompt = "two rounds"
		created, err := s.CreateSchedule("owner", input)
		if err != nil {
			t.Fatal(err)
		}
		tickSchedules(t, s, due)
		v := settled(t, s)
		if v.Error != "" || v.Goal == nil || v.Goal.Status != "complete" {
			t.Fatalf("scheduled goal: %+v", v)
		}
		tickSchedules(t, s, due.Add(time.Second))
		row, _ := repo.LocalChatSchedule("owner", "codex", created.ID)
		if row.LastStatus != "succeeded" || row.Enabled {
			t.Fatalf("scheduled goal outcome: %+v", row)
		}
	})
	t.Run("WorkBuddy", func(t *testing.T) {
		_, repo := scheduleFixture(t)
		s := workBuddyFixture(t)
		s.ConfigureSchedules(repo, "owner", "workbuddy", func(owner, scope string) error {
			if owner != "owner" || scope != "canvas" {
				return errors.New("invalid scope")
			}
			return nil
		})
		due := time.Now().Add(time.Minute)
		input := scheduleInput(due)
		created, err := s.CreateSchedule("owner", input)
		if err != nil {
			t.Fatal(err)
		}
		tickSchedules(t, s, due)
		v := settled(t, s)
		if v.Error != "" || len(v.Messages) != 2 || v.Messages[1].Text == "" {
			t.Fatalf("scheduled WorkBuddy: %+v", v)
		}
		tickSchedules(t, s, due.Add(time.Second))
		row, _ := repo.LocalChatSchedule("owner", "workbuddy", created.ID)
		if row.LastStatus != "succeeded" || row.Enabled {
			t.Fatalf("scheduled WorkBuddy outcome: %+v", row)
		}
	})
}
