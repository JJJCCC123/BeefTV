package folderflow

import (
	"path/filepath"
	"strings"

	"infinite-canvas/backend/internal/kernel"
)

type Counts struct {
	Total     int `json:"total"`
	Running   int `json:"running"`
	Pending   int `json:"pending"`
	Completed int `json:"completed"`
	Failed    int `json:"failed"`
}

func (c *Counts) add(item Item) {
	c.Total++
	switch item.Status {
	case "succeeded":
		c.Completed++
	case "failed", "needs_review":
		c.Failed++
	case "running", "dispatching":
		c.Running++
	case "pending":
		c.Pending++
	}
}

type DashboardQuery struct {
	ID          string
	Query       string
	OnlyErrors  bool
	Offset      int
	Limit       int
	Kind        string
	EntryOffset int
}

type DashboardFolder struct {
	Counts
	FlowID      string `json:"flowId"`
	FlowName    string `json:"flowName"`
	FlowStatus  string `json:"flowStatus"`
	CanvasID    string `json:"canvasId"`
	FolderIndex int    `json:"folderIndex"`
	Name        string `json:"name"`
	Rounds      int    `json:"rounds"`
	PerRound    int    `json:"perRound"`
	Current     *Item  `json:"current"`
}

type DashboardEntry struct {
	FlowID     string `json:"flowId"`
	FlowName   string `json:"flowName"`
	FolderName string `json:"folderName"`
	Item       Item   `json:"item"`
}

type DashboardPlan struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

type Dashboard struct {
	Counts
	Plans       []DashboardPlan   `json:"plans"`
	PlanCount   int               `json:"planCount"`
	FolderCount int               `json:"folderCount"`
	Round       int               `json:"round"`
	Rounds      int               `json:"rounds"`
	Rows        []DashboardFolder `json:"rows"`
	RowTotal    int               `json:"rowTotal"`
	Entries     []DashboardEntry  `json:"entries"`
	EntryTotal  int               `json:"entryTotal"`
}

// Prioritize active work, then unresolved failures, then the next source.
func displayPriority(status string) int {
	switch status {
	case "running", "dispatching":
		return 0
	case "failed", "needs_review":
		return 1
	case "pending":
		return 2
	default:
		return 3
	}
}

func (s *Service) Dashboard(owner string, q DashboardQuery) (Dashboard, error) {
	if q.Offset < 0 || q.EntryOffset < 0 || q.Limit < 1 || q.Limit > 100 || (q.Kind != "results" && q.Kind != "activity" && q.Kind != "errors") {
		return Dashboard{}, kernel.BadAuthRequest("总览查询范围无效")
	}
	flows, err := s.List(owner)
	if err != nil {
		return Dashboard{}, err
	}
	view := Dashboard{Plans: []DashboardPlan{}, Rows: []DashboardFolder{}, Entries: []DashboardEntry{}}
	rows := []DashboardFolder{}
	entries := []DashboardEntry{}
	query := strings.ToLower(strings.TrimSpace(q.Query))
	found := q.ID == ""
	for _, flow := range flows {
		view.Plans = append(view.Plans, DashboardPlan{ID: flow.ID, Name: flow.Name, Status: flow.Status, Error: flow.Error})
		if q.ID != "" && flow.ID != q.ID {
			continue
		}
		found = true
		view.PlanCount++
		view.FolderCount += len(flow.Folders)
		folderRows := make([]DashboardFolder, len(flow.Folders))
		folderMatches := make([]bool, len(flow.Folders))
		for i, folder := range flow.Folders {
			folderRows[i] = DashboardFolder{FlowID: flow.ID, FlowName: flow.Name, FlowStatus: flow.Status, CanvasID: folder.CanvasID, FolderIndex: i, Name: folder.Name, Rounds: folder.Rounds, PerRound: folder.PerRound}
			folderMatches[i] = query == "" || strings.Contains(strings.ToLower(flow.Name+" "+folder.Name), query)
			view.Rounds = max(view.Rounds, folder.Rounds)
		}
		for _, item := range flow.Items {
			view.Counts.add(item)
			if item.Status == "pending" || item.Status == "running" || item.Status == "dispatching" {
				if view.Round == 0 || item.Round < view.Round {
					view.Round = item.Round
				}
			}
			if item.FolderIndex < 0 || item.FolderIndex >= len(folderRows) {
				continue // A damaged historical association must not block other plans.
			}
			row := &folderRows[item.FolderIndex]
			row.Counts.add(item)
			if row.Current == nil || displayPriority(item.Status) < displayPriority(row.Current.Status) || (displayPriority(item.Status) == 3 && displayPriority(row.Current.Status) == 3 && item.Round >= row.Current.Round) {
				copy := item
				row.Current = &copy
			}
			matches := query == "" || strings.Contains(strings.ToLower(flow.Name+" "+row.Name+" "+filepath.Base(item.Source)), query)
			folderMatches[item.FolderIndex] = folderMatches[item.FolderIndex] || matches
			failed := item.Status == "failed" || item.Status == "needs_review"
			include := q.Kind == "results" && item.Status == "succeeded" && item.ResultResourceID != "" || q.Kind == "errors" && failed || q.Kind == "activity" && item.Status != "pending"
			if matches && include && (!q.OnlyErrors || failed) {
				entries = append(entries, DashboardEntry{FlowID: flow.ID, FlowName: flow.Name, FolderName: row.Name, Item: item})
			}
		}
		for i, row := range folderRows {
			if folderMatches[i] && (!q.OnlyErrors || row.Failed > 0 || flow.Error != "") {
				rows = append(rows, row)
			}
		}
	}
	if !found {
		return Dashboard{}, kernel.NotFound("制作计划不存在")
	}
	if view.Round == 0 && view.Total > 0 {
		view.Round = view.Rounds
	}
	view.RowTotal, view.EntryTotal = len(rows), len(entries)
	start := min(q.Offset, len(rows))
	view.Rows = rows[start:min(start+q.Limit, len(rows))]
	start = min(q.EntryOffset, len(entries))
	view.Entries = entries[start:min(start+6, len(entries))]
	return view, nil
}
