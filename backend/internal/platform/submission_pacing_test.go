package platform

import (
	"context"
	"errors"
	"testing"
	"time"

	"infinite-canvas/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestLocalChannelQueuesAfterTenAndResumes(t *testing.T) {
	t.Setenv("CANVAS_WORKER_CONCURRENCY", "")
	t.Setenv("CANVAS_CHANNEL_CONCURRENCY", "")
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	s := NewLocal(repository.New(db), NewLocalCoordinator(), nil)
	policy, err := s.RuntimePolicy()
	if err != nil || policy.Task.WorkerConcurrency != 10 || policy.Task.ChannelConcurrency != 10 || policy.Task.ActiveTaskLimit < 30 {
		t.Fatalf("local batch policy = %+v, err=%v", policy.Task, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	releases := make([]func(), 10)
	for i := range releases {
		release, limit, err := s.AcquireChannelSlot(ctx, "", "batch", time.Minute)
		if err != nil || limit != 10 {
			t.Fatalf("slot %d: limit=%d err=%v", i, limit, err)
		}
		releases[i] = release
		defer release()
	}
	done := make(chan error, 1)
	go func() {
		release, _, err := s.AcquireChannelSlot(ctx, "", "batch", time.Minute)
		if err == nil {
			release()
		}
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("eleventh submission bypassed queue: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	releases[0]()
	if err := <-done; err != nil {
		t.Fatalf("queued submission did not resume: %v", err)
	}
}

func TestLocalConcurrencyRespectsDeploymentOverrides(t *testing.T) {
	t.Setenv("CANVAS_WORKER_CONCURRENCY", "4")
	t.Setenv("CANVAS_CHANNEL_CONCURRENCY", "2")
	policy := SelfUseRuntimePolicy()
	if policy.Task.WorkerConcurrency != 4 || policy.Task.ChannelConcurrency != 2 {
		t.Fatalf("deployment overrides ignored: %+v", policy.Task)
	}
}

func TestLocalSubmissionsAreSpacedAndWaitingCanBeCancelled(t *testing.T) {
	c := NewLocalCoordinator()
	intervals := []time.Duration{5 * time.Second, time.Second, time.Second}
	next := func() time.Duration {
		interval := intervals[0]
		intervals = intervals[1:]
		return interval
	}
	if err := c.waitForSubmission(context.Background(), next); err != nil {
		t.Fatal(err)
	}
	first := time.Now()
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := c.waitForSubmission(cancelled, next); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled submission was admitted: %v", err)
	}
	ctx, stop := context.WithTimeout(context.Background(), 12*time.Second)
	defer stop()
	starts := make(chan time.Time, 2)
	for range 2 {
		go func() {
			if err := c.waitForSubmission(ctx, next); err != nil {
				t.Error(err)
			}
			starts <- time.Now()
		}()
	}
	second, third := <-starts, <-starts
	if second.Sub(first) < 5*time.Second-time.Millisecond || third.Sub(second) < time.Second-time.Millisecond {
		t.Fatalf("submission starts were not spaced: %s, %s", second.Sub(first), third.Sub(second))
	}
}

func TestLocalSubmissionIntervalIsBetweenOneAndFiveSeconds(t *testing.T) {
	for range 100 {
		if interval := localSubmissionInterval(); interval < time.Second || interval > 5*time.Second {
			t.Fatalf("submission interval = %s", interval)
		}
	}
}
