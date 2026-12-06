package canvas

import (
	"encoding/json"
	"fmt"
	"testing"
)

func TestEditingCanvasLibraryFiltersBeforePaginationAndKeepsPendingSegments(t *testing.T) {
	svc := newCanvasHistoryTestService(t)
	put := func(owner, id string, generated bool) {
		t.Helper()
		metadata := map[string]any{}
		if generated {
			metadata["videoSegmentPlan"] = map[string]any{"sourceVideoNumber": 1}
		}
		raw, _ := json.Marshal(map[string]any{"id": id, "title": id, "revision": 0,
			"nodes": []map[string]any{{"id": "video", "type": "video", "metadata": metadata}}})
		if _, err := svc.UpsertUserCanvasProject(owner, raw); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 14; i++ {
		put("owner", fmt.Sprintf("source-%02d", i), false)
	}
	put("owner", "generated-a", true)
	put("owner", "generated-b", true)
	put("other", "generated-other", true)
	first, err := svc.UserEditingCanvasProjectsPage("owner", 1, 1, "", "name")
	if err != nil || first.Total != 2 || len(first.Projects) != 1 || first.Projects[0].ID != "generated-a" || !first.HasMore {
		t.Fatalf("first filtered page: %+v, %v", first, err)
	}
	second, err := svc.UserEditingCanvasProjectsPage("owner", 2, 1, "", "name")
	if err != nil || len(second.Projects) != 1 || second.Projects[0].ID != "generated-b" || second.HasMore {
		t.Fatalf("second filtered page: %+v, %v", second, err)
	}
	searched, err := svc.UserEditingCanvasProjectsPage("owner", 1, 12, "GENERATED-B", "updated")
	if err != nil || searched.Total != 1 || searched.Projects[0].ID != "generated-b" {
		t.Fatalf("searched page: %+v, %v", searched, err)
	}
	ordinary, err := svc.UserCanvasProjectsPage("owner", 1, 50, "", "", "updated")
	if err != nil || ordinary.Total != 16 {
		t.Fatalf("ordinary canvas library changed: %+v, %v", ordinary, err)
	}
}
