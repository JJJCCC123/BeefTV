package taskdelivery

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestRecoveryPollingContinuesWhileDeliveryIsBlocked(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var wakeup RecoveryWakeup
	var calls atomic.Int32
	polledAgain := make(chan struct{})
	deliveryStarted := make(chan struct{})
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		wakeup.RunSplitLoops(ctx, time.Millisecond, time.Hour, nil, func() {
			if calls.Add(1) == 2 {
				close(polledAgain)
			}
		}, func() {
			close(deliveryStarted)
			<-release
		})
	}()
	select {
	case <-deliveryStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("delivery did not start")
	}
	select {
	case <-polledAgain:
	case <-time.After(2 * time.Second):
		t.Fatal("slow delivery blocked provider polling")
	}
	cancel()
	unblock()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("recovery loops did not stop")
	}
	afterStop := calls.Load()
	wakeup.Signal()
	if calls.Load() != afterStop {
		t.Fatal("polling continued after shutdown")
	}
}
