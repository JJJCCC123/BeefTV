package modelcatalog

import (
	"encoding/json"
	"testing"
)

func TestResolveTextGenerationModelFollowsNodeWithoutPaidFallback(t *testing.T) {
	var snapshot AssistantConfigSnapshot
	if err := json.Unmarshal([]byte(`{"textModel":"on::default","imageModel":"on::picture","channels":[{"id":"on","legacyIds":["old"],"enabled":true,"models":["default","google","gpt","picture"],"modelProfiles":[{"model":"default","capability":"text"},{"model":"google","capability":"text"},{"model":"gpt","capability":"text"},{"model":"picture","capability":"image"}]},{"id":"off","enabled":false,"models":["gpt"],"modelProfiles":[{"model":"gpt","capability":"text"}]}]}`), &snapshot); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ selected, want string }{
		{"on::google", "on::google"}, {"old::gpt", "on::gpt"}, {"off::gpt", ""}, {"on::missing", ""}, {"on::picture", ""},
	} {
		choice := ResolveAssistantGenerationModel(snapshot, "text", tc.selected)
		if choice.ModelKey != tc.want || (tc.want != "" && !choice.FromNode) {
			t.Fatalf("%s: %+v", tc.selected, choice)
		}
	}
}
