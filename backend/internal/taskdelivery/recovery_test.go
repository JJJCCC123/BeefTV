package taskdelivery

import (
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/model"
)

type recoveryCandidates struct {
	Store
	tasks []model.Task
}

func (s recoveryCandidates) SucceededTasksForDelivery(string, int) ([]model.Task, error) {
	return s.tasks, nil
}

func TestRecoveryBoundsDownloadsAndContinuesAfterIndividualFailure(t *testing.T) {
	tasks := make([]model.Task, recoveryDownloadConcurrency+3)
	for i := range tasks {
		tasks[i] = model.Task{ID: fmt.Sprint(i), Status: model.TaskStatusSucceeded}
	}
	d := New(recoveryCandidates{tasks: tasks}, nil)
	started := make(chan string, len(tasks))
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	var active, peak atomic.Int32
	wantErr := errors.New("one artifact unavailable")
	done := make(chan error, 1)
	go func() {
		done <- d.RecoverIncomplete(64, func(task model.Task) error {
			n := active.Add(1)
			defer active.Add(-1)
			for old := peak.Load(); n > old; old = peak.Load() {
				if peak.CompareAndSwap(old, n) {
					break
				}
			}
			started <- task.ID
			<-release
			if task.ID == "1" {
				return wantErr
			}
			return nil
		})
	}()
	seen := make(map[string]bool)
	for range recoveryDownloadConcurrency {
		select {
		case id := <-started:
			seen[id] = true
		case <-time.After(2 * time.Second):
			t.Fatal("independent downloads did not start")
		}
	}
	select {
	case <-started:
		t.Fatal("recovery exceeded its download limit")
	case <-time.After(20 * time.Millisecond):
	}
	unblock()
	select {
	case err := <-done:
		if !errors.Is(err, wantErr) {
			t.Fatalf("delivery error lost: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("other deliveries did not finish")
	}
	for len(started) > 0 {
		seen[<-started] = true
	}
	if len(seen) != len(tasks) || peak.Load() != recoveryDownloadConcurrency {
		t.Fatalf("delivered=%d peak=%d", len(seen), peak.Load())
	}
}

type failedDeliveryStore struct{ Store }

func (s failedDeliveryStore) GenerationOutputResults(string) ([]model.Result, error) { return nil, nil }
func (s failedDeliveryStore) WithTx(fn func(Store) error) error                      { return fn(s) }
func (s failedDeliveryStore) AssetRepresentationsForTask(string) ([]model.AssetRepresentation, error) {
	return nil, nil
}
func (s failedDeliveryStore) CommitOwned(OwnedDelivery) error { return nil }

type blockedDeliveryMedia struct {
	calls   atomic.Int32
	started chan struct{}
	release chan struct{}
	err     error
}

func (m *blockedDeliveryMedia) PersistRemoteArtifact(string, string, string, string) (*model.Resource, error) {
	if m.calls.Add(1) == 1 {
		close(m.started)
	}
	<-m.release
	return nil, m.err
}

func TestSimultaneousRecoverySharesOriginalDownloadAndFailure(t *testing.T) {
	wantErr := errors.New("download unavailable")
	media := &blockedDeliveryMedia{started: make(chan struct{}), release: make(chan struct{}), err: wantErr}
	d := New(failedDeliveryStore{}, media)
	task := model.Task{ID: "original-task", UserID: "local", Type: "canvas_image", Status: model.TaskStatusSucceeded, ResultJSON: `{"images":[{"url":"https://example.com/artifact.png"}]}`}
	done := make(chan error, 2)
	go func() { done <- d.Deliver(task) }()
	<-media.started
	entered := make(chan struct{})
	go func() { close(entered); done <- d.Deliver(task) }()
	<-entered
	select {
	case <-done:
		t.Fatal("recovery returned while original download was active")
	case <-time.After(20 * time.Millisecond):
	}
	close(media.release)
	for range 2 {
		select {
		case err := <-done:
			if !errors.Is(err, wantErr) {
				t.Fatalf("original failure lost: %v", err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("duplicate recovery did not stop")
		}
	}
	if media.calls.Load() != 1 {
		t.Fatalf("simultaneous downloads=%d", media.calls.Load())
	}
}
