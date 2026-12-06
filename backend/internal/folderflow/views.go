package folderflow

import "infinite-canvas/backend/internal/kernel"

type Summary struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Status    string `json:"status"`
	Total     int    `json:"total"`
	Completed int    `json:"completed"`
	Failed    int    `json:"failed"`
	Current   []Item `json:"current"`
	Error     string `json:"error,omitempty"`
}

func (s *Service) Summaries(owner string) ([]Summary, error) {
	flows, err := s.List(owner)
	if err != nil {
		return nil, err
	}
	result := make([]Summary, 0, len(flows))
	for _, flow := range flows {
		view := Summary{ID: flow.ID, Name: flow.Name, Status: flow.Status, Total: len(flow.Items), Current: []Item{}, Error: flow.Error}
		counts := Counts{}
		for _, item := range flow.Items {
			counts.add(item)
			switch item.Status {
			case "failed", "needs_review":
				if len(view.Current) < 100 {
					view.Current = append(view.Current, item)
				}
			case "running", "dispatching":
				if len(view.Current) < 100 {
					view.Current = append(view.Current, item)
				}
			}
		}
		view.Completed, view.Failed = counts.Completed, counts.Failed
		result = append(result, view)
	}
	return result, nil
}

type Page struct {
	Flow   Flow `json:"flow"`
	Total  int  `json:"total"`
	Offset int  `json:"offset"`
	Limit  int  `json:"limit"`
}

func (s *Service) Page(owner, id string, offset, limit int) (Page, error) {
	if offset < 0 || limit < 0 || limit > 100 {
		return Page{}, kernel.BadAuthRequest("素材记录范围无效")
	}
	if limit == 0 {
		limit = 30
	}
	flows, err := s.List(owner)
	if err != nil {
		return Page{}, err
	}
	for _, flow := range flows {
		if flow.ID == id {
			total := len(flow.Items)
			start := min(total, offset)
			flow.Items = flow.Items[start:min(start+limit, total)]
			return Page{Flow: flow, Total: total, Offset: start, Limit: limit}, nil
		}
	}
	return Page{}, kernel.NotFound("制作计划不存在")
}
