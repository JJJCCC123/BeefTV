package folderflow

import (
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"infinite-canvas/backend/internal/model"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type memoryStore struct {
	rows          []model.FolderFlow
	fail          bool
	failAfterSend bool
}

func (m *memoryStore) FolderFlows(string) ([]model.FolderFlow, error) {
	return append([]model.FolderFlow{}, m.rows...), nil
}
func (m *memoryStore) SaveFolderFlow(row *model.FolderFlow, expected int64) error {
	if m.fail {
		return errors.New("disk unavailable")
	}
	for i := range m.rows {
		if m.rows[i].ID == row.ID {
			if m.rows[i].Revision != expected {
				return errors.New("revision conflict")
			}
			m.rows[i] = *row
			return nil
		}
	}
	if expected != 0 {
		return errors.New("missing row")
	}
	m.rows = append(m.rows, *row)
	return nil
}

type fakeDriver struct {
	states  map[string]ChatState
	tasks   map[string]*model.Task
	sends   []Item
	prompts []string
	store   *memoryStore
}

func (d *fakeDriver) Validate(string, Folder) error { return nil }
func (d *fakeDriver) State(_, canvas, _, dispatch string) (ChatState, error) {
	v := d.states[canvas]
	if dispatch == "" {
		v.HasDispatch = false
	}
	return v, nil
}
func (d *fakeDriver) Send(_ string, folder Folder, item Item, prompt string) error {
	d.sends = append(d.sends, item)
	d.prompts = append(d.prompts, prompt)
	state := d.states[folder.CanvasID]
	state.Busy = true
	state.HasDispatch = true
	d.states[folder.CanvasID] = state
	if d.store.failAfterSend {
		d.store.fail = true
	}
	return nil
}
func (d *fakeDriver) Task(_, id string) (*model.Task, error) {
	if v := d.tasks[id]; v != nil {
		return v, nil
	}
	return nil, errors.New("missing task")
}
func fixture(t *testing.T, perRound, rounds int) (*Service, *fakeDriver, *memoryStore, Config) {
	t.Helper()
	store := &memoryStore{}
	driver := &fakeDriver{states: map[string]ChatState{}, tasks: map[string]*model.Task{}, store: store}
	cfg := Config{ID: uuid.NewString(), Name: "领域轮转", Concurrency: 2}
	for _, canvas := range []string{"a", "b"} {
		dir := t.TempDir()
		for _, name := range []string{"片段10.mp4", "片段2.mp4", "片段1.mp4", "片段11.mp4"} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0600); err != nil {
				t.Fatal(err)
			}
		}
		ref := filepath.Join(dir, "脸.png")
		os.WriteFile(ref, []byte("reference"), 0600)
		cfg.Folders = append(cfg.Folders, Folder{CanvasID: canvas, Name: canvas, Directory: dir, PerRound: perRound, Rounds: rounds, Actors: []Actor{{Role: "主角", Reference: ref}}, Instructions: "按已跑通的分镜步骤制作，保留原声", Skills: []string{"director"}})
		driver.states[canvas] = ChatState{ConversationID: "chat-" + canvas, Access: "full"}
	}
	return New(store, driver, "owner"), driver, store, cfg
}
func planStart(t *testing.T, s *Service, cfg Config) Flow {
	t.Helper()
	flow, err := s.Plan("owner", cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Action("owner", flow.ID, "start", ""); err != nil {
		t.Fatal(err)
	}
	return flow
}
func tick(t *testing.T, s *Service) {
	t.Helper()
	if err := s.Tick(); err != nil {
		t.Fatal(err)
	}
}
func finish(t *testing.T, s *Service, d *fakeDriver, flowID string, item Item) {
	t.Helper()
	id := "task-" + item.ID
	d.tasks[id] = &model.Task{ID: id, UserID: "owner", ProjectID: item.CanvasID, CreatedAt: time.Now(), Outcome: &model.TaskOutcome{Phase: "ready"}, Outputs: []model.TaskOutput{{ResourceID: "video-" + item.ID, MediaType: "video"}}}
	if _, err := s.Report("owner", item.CanvasID, Report{FlowID: flowID, ItemID: item.ID, Stage: "completed", TaskIDs: []string{id}, ResultResourceID: "video-" + item.ID, Review: "已查看成片：人物与当前角色参考一致，内容及原声正确"}); err != nil {
		t.Fatal(err)
	}
	v := d.states[item.CanvasID]
	v.Busy = false
	d.states[item.CanvasID] = v
}

func TestRoundRobinParallelAndRoundBarrier(t *testing.T) {
	s, d, _, cfg := fixture(t, 2, 2)
	flow := planStart(t, s, cfg)
	if !strings.HasSuffix(flow.Items[0].Source, "片段1.mp4") || !strings.HasSuffix(flow.Items[1].Source, "片段2.mp4") {
		t.Fatal("not naturally sorted")
	}
	tick(t, s)
	tick(t, s)
	tick(t, s)
	if len(d.sends) != 2 || d.sends[0].CanvasID != "a" || d.sends[1].CanvasID != "b" {
		t.Fatal("folders did not interleave", d.sends)
	}
	finish(t, s, d, flow.ID, d.sends[0])
	tick(t, s)
	if len(d.sends) != 3 || d.sends[2].CanvasID != "a" || d.sends[2].Round != 1 {
		t.Fatal("per-round quota lost")
	}
	finish(t, s, d, flow.ID, d.sends[2])
	tick(t, s)
	if len(d.sends) != 3 {
		t.Fatal("started round 2 before folder b finished round 1")
	}
	finish(t, s, d, flow.ID, d.sends[1])
	tick(t, s)
	finish(t, s, d, flow.ID, d.sends[3])
	tick(t, s)
	if d.sends[4].Round != 2 || !strings.HasSuffix(d.sends[4].Source, "片段10.mp4") {
		t.Fatal("round cursor lost", d.sends)
	}
	encodedReference, _ := json.Marshal(cfg.Folders[0].Actors[0].Reference)
	if !strings.Contains(d.prompts[0], string(encodedReference)) || !strings.Contains(d.prompts[0], "folder_workflow_checkpoint") {
		t.Fatal("missing rules or identity config")
	}
}

func TestPauseAndRecoveryNeverReplayAcceptedSubmission(t *testing.T) {
	s, d, store, cfg := fixture(t, 1, 1)
	flow := planStart(t, s, cfg)
	store.failAfterSend = true
	if err := s.Tick(); err == nil {
		t.Fatal("write failure hidden")
	}
	if _, err := s.List("owner"); err == nil {
		t.Fatal("scheduler persistence failure hidden from UI")
	}
	store.fail = false
	store.failAfterSend = false
	restarted := New(store, d, "owner")
	tick(t, restarted)
	if len(d.sends) != 2 {
		t.Fatal("expected other canvas, without replay", d.sends)
	}
	if _, err := restarted.Action("owner", flow.ID, "pause", ""); err != nil {
		t.Fatal(err)
	}
	finish(t, restarted, d, flow.ID, d.sends[0])
	tick(t, restarted)
	if len(d.sends) != 2 {
		t.Fatal("pause dispatched more work")
	}
	if _, err := restarted.Action("owner", flow.ID, "resume", ""); err != nil {
		t.Fatal(err)
	}
	finish(t, restarted, d, flow.ID, d.sends[1])
	tick(t, restarted)
	rows, _ := restarted.List("owner")
	if rows[0].Status != "completed" {
		t.Fatal(rows[0].Status)
	}
}

func TestReplyCompletionIsNotVideoCompletionAndFailureIsLocal(t *testing.T) {
	s, d, _, cfg := fixture(t, 1, 1)
	flow := planStart(t, s, cfg)
	tick(t, s)
	v := d.states["a"]
	v.Busy = false
	d.states["a"] = v
	tick(t, s)
	rows, _ := s.List("owner")
	if rows[0].Items[0].Status != "needs_review" || len(d.sends) != 2 {
		t.Fatal("chat falsely completed or blocked other folder", rows)
	}
	finish(t, s, d, flow.ID, d.sends[1])
	tick(t, s)
	rows, _ = s.List("owner")
	if rows[0].Status != "completed_with_errors" {
		t.Fatal("partial failure hidden")
	}
	views, err := s.Summaries("owner")
	if err != nil || views[0].Failed != 1 || views[0].Completed != 1 {
		t.Fatal("wrong production summary", views, err)
	}
	page, err := s.Page("owner", flow.ID, 1, 1)
	if err != nil || len(page.Flow.Items) != 1 || page.Flow.Items[0].CanvasID != "b" || page.Total != 2 {
		t.Fatal("wrong source page", page, err)
	}
}

func TestEvidenceMustBelongToCurrentCanvasAndMaterializedVideo(t *testing.T) {
	s, d, _, cfg := fixture(t, 1, 1)
	flow := planStart(t, s, cfg)
	tick(t, s)
	item := d.sends[0]
	report := Report{FlowID: flow.ID, ItemID: item.ID, Stage: "completed", TaskIDs: []string{"t"}, ResultResourceID: "video", Review: "checked"}
	d.tasks["t"] = &model.Task{ID: "t", UserID: "owner", ProjectID: "b", CreatedAt: time.Now(), Outcome: &model.TaskOutcome{Phase: "ready"}, Outputs: []model.TaskOutput{{ResourceID: "video", MediaType: "video"}}}
	if _, err := s.Report("owner", "a", report); err == nil {
		t.Fatal("cross-canvas task accepted")
	}
	d.tasks["t"].ProjectID = "a"
	if _, err := s.Report("owner", "b", report); err == nil {
		t.Fatal("cross-canvas credential accepted")
	}
	d.tasks["t"].Outcome.Phase = "fetching"
	if _, err := s.Report("owner", "a", report); err == nil {
		t.Fatal("unretrieved output completed")
	}
	d.tasks["t"].Outcome.Phase = "ready"
	d.tasks["t"].CreatedAt = time.Time{}
	if _, err := s.Report("owner", "a", report); err == nil {
		t.Fatal("old video accepted as new result")
	}
	d.tasks["t"].CreatedAt = time.Now()
	if _, err := s.Report("owner", "a", report); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Report("owner", "a", report); err != nil {
		t.Fatal("repeated completion should be idempotent", err)
	}
}

func TestPlanningIsIdempotentAndDoesNotGenerate(t *testing.T) {
	s, d, _, cfg := fixture(t, 1, 1)
	one, err := s.Plan("owner", cfg)
	if err != nil {
		t.Fatal(err)
	}
	two, err := s.Plan("owner", cfg)
	if err != nil || two.Items[0].ID != one.Items[0].ID {
		t.Fatal("plan duplicated", err)
	}
	tick(t, s)
	if len(d.sends) != 0 {
		t.Fatal("draft caused generation")
	}
	cfg.Folders[0].Rounds = 5
	cfg.ID = uuid.NewString()
	if _, err := s.Plan("owner", cfg); err == nil {
		t.Fatal("source repetition was implicit")
	}
	cfg.Folders[0].RepeatSources = true
	if _, err := s.Plan("owner", cfg); err != nil {
		t.Fatal(err)
	}
	if _, err := s.List("other"); err == nil {
		t.Fatal("owner validation missing")
	}
}

func TestMissingAckStopsOnlyItsItemAndKeepsCheckpointOnContinue(t *testing.T) {
	s, d, store, cfg := fixture(t, 1, 1)
	flow := planStart(t, s, cfg)
	tick(t, s)
	item := d.sends[0]
	d.tasks["task"] = &model.Task{ID: "task", UserID: "owner", ProjectID: "a", CreatedAt: time.Now(), Outcome: &model.TaskOutcome{Phase: "retrievable"}}
	if _, err := s.Report("owner", "a", Report{FlowID: flow.ID, ItemID: item.ID, Stage: "取回视频", TaskIDs: []string{"task"}}); err != nil {
		t.Fatal(err)
	}
	v := d.states["a"]
	v.Busy = false
	v.HasDispatch = false
	d.states["a"] = v
	restarted := New(store, d, "owner")
	tick(t, restarted)
	if _, err := restarted.Action("owner", flow.ID, "continue-item", item.ID); err != nil {
		t.Fatal(err)
	}
	tick(t, restarted)
	last := d.sends[len(d.sends)-1]
	if len(last.TaskIDs) != 1 || last.TaskIDs[0] != "task" || last.Attempt != 2 {
		t.Fatal("original task lost", last)
	}
	var snapshot Flow
	if err := json.Unmarshal([]byte(store.rows[0].Snapshot), &snapshot); err != nil {
		t.Fatal(err)
	}
	if snapshot.Items[0].TaskIDs[0] != "task" {
		t.Fatal("checkpoint not durable")
	}
}

func TestCorruptPlanAndChangedSourceDoNotBlockOtherFolders(t *testing.T) {
	s, d, store, cfg := fixture(t, 1, 1)
	flow := planStart(t, s, cfg)
	store.rows = append(store.rows, model.FolderFlow{ID: "damaged", UserID: "owner", Status: "running", Snapshot: "{unreadable", Revision: 1})
	if err := os.WriteFile(flow.Items[0].Source, []byte("source changed since plan"), 0600); err != nil {
		t.Fatal(err)
	}
	tick(t, s)
	if len(d.sends) != 1 || d.sends[0].CanvasID != "b" {
		t.Fatal("one failure blocked other folder", d.sends)
	}
	rows, err := s.List("owner")
	if err != nil || rows[0].Items[0].Status != "failed" || rows[1].Status != "unavailable" {
		t.Fatal("damaged record hidden or caused global failure", rows, err)
	}
	if _, err := s.Action("owner", "damaged", "resume", ""); err == nil {
		t.Fatal("overwrote damaged record")
	}
}

func TestNewConversationRequiresRestoringOriginalBeforeContinue(t *testing.T) {
	s, d, _, cfg := fixture(t, 1, 1)
	flow := planStart(t, s, cfg)
	tick(t, s)
	item := d.sends[0]
	v := d.states["a"]
	v.Busy = false
	d.states["a"] = v
	tick(t, s)
	if _, err := s.Action("owner", flow.ID, "continue-item", item.ID); err != nil {
		t.Fatal(err)
	}
	v.ConversationID = "new-chat"
	d.states["a"] = v
	tick(t, s)
	if len(d.sends) != 2 {
		t.Fatal("recovery sent into a different conversation", d.sends)
	}
	rows, _ := s.List("owner")
	if rows[0].Items[0].Status != "needs_review" {
		t.Fatal("lost original conversation fence")
	}
}
