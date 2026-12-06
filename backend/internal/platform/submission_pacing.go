package platform

import (
	"context"
	"errors"
	"math/rand/v2"
	"time"
)

const (
	localSubmissionMinInterval = time.Second
	localSubmissionMaxInterval = 5 * time.Second
)

func localSubmissionInterval() time.Duration {
	return localSubmissionMinInterval + time.Duration(rand.Int64N(int64(localSubmissionMaxInterval-localSubmissionMinInterval)+1))
}

// WaitForSubmission spaces desktop generation sends without delaying polls or downloads.
func (s *Service) WaitForSubmission(ctx context.Context) error {
	if !s.localMode {
		return ctx.Err()
	}
	if s.Coordinator == nil {
		return errors.New("运行时协调器未初始化")
	}
	return s.Coordinator.waitForSubmission(ctx, localSubmissionInterval)
}

func (c *Coordinator) waitForSubmission(ctx context.Context, interval func() time.Duration) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		c.localMu.Lock()
		delay := time.Until(c.nextSubmissionAt)
		if delay <= 0 {
			c.nextSubmissionAt = time.Now().Add(interval())
		}
		c.localMu.Unlock()
		if delay <= 0 {
			return nil
		}
		wait := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			wait.Stop()
			return ctx.Err()
		case <-wait.C:
		}
	}
}
