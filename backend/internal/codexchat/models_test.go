package codexchat

import (
	"context"
	"encoding/json"
	"testing"
)

func TestConfiguredModelIsUsedInsteadOfCatalogDefault(t *testing.T) {
	s := fixture(t)
	status, err := s.Status(context.Background())
	if err != nil || status.Error != "" || status.DefaultModel != "configured" || status.DefaultReasoningEffort != "xhigh" || len(status.Models) != 1 || status.Models[0].Model != "fake" {
		t.Fatalf("effective model settings: %+v, %v", status, err)
	}
}

func TestModelCatalogReadsRemainingPages(t *testing.T) {
	t.Setenv("BEEFTV_TEST_MODEL_PAGES", "1")
	s := fixture(t)
	status, err := s.Status(context.Background())
	if err != nil || status.Error != "" || len(status.Models) != 2 || status.Models[1].Model != "later" {
		t.Fatalf("model catalog pagination: %+v, %v", status, err)
	}
}

func TestUnconfiguredModelUsesCatalogDefault(t *testing.T) {
	t.Setenv("BEEFTV_TEST_CONFIG_MODEL", "")
	s := fixture(t)
	status, err := s.Status(context.Background())
	if err != nil || status.Error != "" || status.DefaultModel != "fake" {
		t.Fatalf("default model: %+v, %v", status, err)
	}
}

func TestSelectedModelReachesNewAndResumedCodexTurns(t *testing.T) {
	s := fixture(t)
	for i, model := range []string{"first-selection", "second-selection"} {
		effort := []string{"xhigh", "medium"}[i]
		if _, err := s.Send("owner", Request{Scope: "canvas", Text: "inspect-settings", Model: model, ReasoningEffort: effort}); err != nil {
			t.Fatal(err)
		}
		v := settled(t, s)
		var settings struct{ Model, TurnModel, Effort, TurnEffort string }
		if err := json.Unmarshal([]byte(v.Messages[len(v.Messages)-1].Text), &settings); err != nil {
			t.Fatal(err)
		}
		if v.Error != "" || v.Model != model || settings.Model != model || settings.TurnModel != model || v.ReasoningEffort != effort || settings.Effort != effort || settings.TurnEffort != effort {
			t.Fatalf("selected model was not applied: session=%q, runtime=%+v, error=%s", v.Model, settings, v.Error)
		}
		s.mu.Lock()
		s.states = map[string]*runState{}
		s.mu.Unlock()
		restored, err := s.Session("owner", "canvas")
		if err != nil || restored.Model != model || restored.ReasoningEffort != effort {
			t.Fatalf("saved model settings lost: %+v, %v", restored, err)
		}
	}
}

func TestReroutedModelUpdatesSession(t *testing.T) {
	s := fixture(t)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "reroute", Model: "chosen"}); err != nil {
		t.Fatal(err)
	}
	v := settled(t, s)
	if v.Error != "" || v.Model != "rerouted-model" {
		t.Fatalf("effective model: %q, %s", v.Model, v.Error)
	}
}
