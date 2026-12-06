package folderflow

import "testing"

func TestDashboardCountsAndFolderProgressUseSavedCheckpoints(t *testing.T) {
	s, _, _, cfg := fixture(t, 2, 2)
	cfg.Folders[0].Name, cfg.Folders[1].Name = "领域甲", "领域乙"
	flow, err := s.Plan("owner", cfg)
	if err != nil {
		t.Fatal(err)
	}
	flow.Status = "running"
	flow.Items[0].Status, flow.Items[0].Stage = "failed", "取回成片"
	flow.Items[0].Error = "下载中断"
	flow.Items[1].Status = "running"
	flow.Items[2].Status, flow.Items[2].ResultResourceID = "succeeded", "final-video"
	flow.Items[3].Status = "needs_review"
	if err = s.save(&flow); err != nil {
		t.Fatal(err)
	}
	q := DashboardQuery{Limit: 1, Kind: "results"}
	view, err := s.Dashboard("owner", q)
	if err != nil {
		t.Fatal(err)
	}
	if view.Total != 8 || view.Running != 1 || view.Pending != 4 || view.Completed != 1 || view.Failed != 2 || view.Round != 1 || view.Rounds != 2 || view.FolderCount != 2 || view.RowTotal != 2 {
		t.Fatalf("incorrect saved counts: %+v", view)
	}
	if len(view.Rows) != 1 || view.Rows[0].Current.ID != flow.Items[1].ID || view.Rows[0].Failed != 1 {
		t.Fatalf("active item and earlier failure must both remain visible: %+v", view.Rows)
	}
	if view.EntryTotal != 1 || view.Entries[0].Item.ResultResourceID != "final-video" {
		t.Fatalf("wrong completed output: %+v", view.Entries)
	}
	q.Offset = 1
	second, err := s.Dashboard("owner", q)
	if err != nil || len(second.Rows) != 1 || second.Rows[0].CanvasID != "b" {
		t.Fatalf("second folder: %+v %v", second.Rows, err)
	}
	q.Offset, q.Query, q.Kind, q.OnlyErrors = 0, "领域乙", "errors", true
	filtered, err := s.Dashboard("owner", q)
	if err != nil || filtered.RowTotal != 1 || filtered.Rows[0].CanvasID != "b" || filtered.EntryTotal != 1 || filtered.Entries[0].Item.Status != "needs_review" {
		t.Fatalf("filter before pagination: %+v %v", filtered, err)
	}
	q.Query, q.Kind, q.OnlyErrors = "", "activity", false
	activity, err := s.Dashboard("owner", q)
	if err != nil || activity.EntryTotal != 4 {
		t.Fatalf("checkpoint activity: %+v %v", activity, err)
	}
	q.Query = "片段10.mp4"
	matched, err := s.Dashboard("owner", q)
	if err != nil || matched.RowTotal != 2 {
		t.Fatalf("search must include sources beyond the current row: %+v %v", matched, err)
	}
	q.Query = ""
	q.EntryOffset = 4
	empty, err := s.Dashboard("owner", q)
	if err != nil || len(empty.Entries) != 0 || empty.EntryTotal != 4 {
		t.Fatalf("entry pagination: %+v %v", empty, err)
	}
	if _, err := s.Dashboard("another", q); err == nil {
		t.Fatal("foreign workspace accepted")
	}
	q.ID = "missing"
	if _, err := s.Dashboard("owner", q); err == nil {
		t.Fatal("missing plan accepted")
	}
	flow.Items[4].Status = "succeeded"
	if err := s.save(&flow); err != nil {
		t.Fatal(err)
	}
	active, err := s.Dashboard("owner", DashboardQuery{Limit: 10, Kind: "results"})
	if err != nil || active.Rows[0].Current.ID != flow.Items[1].ID {
		t.Fatalf("a later success must not obscure active work: %+v %v", active.Rows, err)
	}
}

func TestDashboardEmptyAndInvalidRanges(t *testing.T) {
	s, _, _, _ := fixture(t, 1, 1)
	q := DashboardQuery{Limit: 10, Kind: "results"}
	view, err := s.Dashboard("owner", q)
	if err != nil || view.PlanCount != 0 || view.RowTotal != 0 || view.Round != 0 || view.Rows == nil || view.Entries == nil {
		t.Fatalf("empty dashboard: %+v %v", view, err)
	}
	for _, invalid := range []DashboardQuery{{Limit: 0, Kind: "results"}, {Limit: 101, Kind: "results"}, {Limit: 10, Kind: "unknown"}, {Limit: 10, Kind: "errors", EntryOffset: -1}, {Limit: 10, Kind: "results", Offset: -1}} {
		if _, err := s.Dashboard("owner", invalid); err == nil {
			t.Fatalf("invalid query accepted: %+v", invalid)
		}
	}
}
