package generation

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

type submissionPacerFunc func(context.Context) error

func (f submissionPacerFunc) WaitForSubmission(ctx context.Context) error { return f(ctx) }

func TestSubmissionPacingOnlyBlocksCreatesBeforeDispatch(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	hits := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		_, _ = w.Write([]byte("ok"))
	}))
	defer server.Close()
	for _, tc := range []struct {
		method, kind string
		pace         bool
	}{
		{http.MethodPost, "", true},
		{http.MethodPost, "create", true},
		{http.MethodGet, "", false},
		{http.MethodGet, "download", false},
		{http.MethodPost, "poll", false},
		{http.MethodPost, "repair", false},
	} {
		t.Run(tc.method+tc.kind, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			paced, admissions := 0, 0
			limits := &dispatchLimits{}
			receipts := &recordingReceipts{}
			ctx = WithRuntime(ctx, Runtime{
				Limits: limits, Receipts: receipts, Call: CallMeta{RequestKind: tc.kind},
				Submissions: submissionPacerFunc(func(ctx context.Context) error {
					paced++
					cancel()
					return ctx.Err()
				}),
			})
			req, _ := http.NewRequestWithContext(ctx, tc.method, server.URL, nil)
			before := hits
			_, _, err := DoBinaryWithDispatchAdmission(req, func() error { admissions++; return nil })
			if tc.pace {
				if !errors.Is(err, context.Canceled) || paced != 1 || hits != before || admissions != 0 {
					t.Fatalf("cancelled send dispatched: paced=%d hits=%d admissions=%d err=%v", paced, hits-before, admissions, err)
				}
			} else if err != nil || paced != 0 || hits != before+1 || admissions != 1 {
				t.Fatalf("read/recovery was paced: paced=%d hits=%d admissions=%d err=%v", paced, hits-before, admissions, err)
			}
			if limits.releases != 1 {
				t.Fatal("waiting leaked a channel slot")
			}
			if observed := receipts.snapshot(); len(observed) != 1 || observed[0].Dispatched == tc.pace {
				t.Fatalf("incorrect dispatch receipt: %+v", observed)
			}
		})
	}
}
