package characterlibrary

import "sort"

type Count struct {
	Value string `json:"value"`
	Count int    `json:"count"`
}
type Facets struct {
	Groups    []Count `json:"groups"`
	Styles    []Count `json:"styles"`
	Secondary []Count `json:"secondary"`
	Themes    []Count `json:"themes"`
	Sources   []Count `json:"sources"`
}

func matchesClassification(e Entry, q Query) bool {
	return (q.Group == "" || e.Group == q.Group) && (q.Secondary == "" || e.Secondary == q.Secondary) && (q.Theme == "" || contains(e.Themes, q.Theme)) && (q.Source == "" || e.Source == q.Source)
}
func makeFacets(entries []Entry, q Query) Facets {
	groups, styles, secondary, themes, sources := map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}
	for _, e := range entries {
		groups[e.Group]++
		if q.Group != "" && e.Group != q.Group {
			continue
		}
		for _, v := range e.Styles {
			styles[v]++
		}
		if q.Style == "" || contains(e.Styles, q.Style) {
			if e.Secondary != "" {
				secondary[e.Secondary]++
			}
		}
		for _, v := range e.Themes {
			themes[v]++
		}
		if e.Source != "" {
			sources[e.Source]++
		}
	}
	counts := func(values map[string]int) []Count {
		result := []Count{}
		for v, n := range values {
			result = append(result, Count{v, n})
		}
		sort.Slice(result, func(i, j int) bool { return result[i].Value < result[j].Value })
		return result
	}
	return Facets{counts(groups), counts(styles), counts(secondary), counts(themes), counts(sources)}
}
