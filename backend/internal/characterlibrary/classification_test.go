package characterlibrary

import "testing"

func TestOriginalClassificationCountsAndFilters(t *testing.T) {
	entries := []Entry{
		{ID: "a", Group: "prompts", Styles: []string{"3D"}, Secondary: "国漫", Themes: []string{"仙侠"}, Source: "原包"},
		{ID: "b", Group: "prompts", Styles: []string{"真人"}, Secondary: "影视", Themes: []string{"都市"}, Source: "原包"},
		{ID: "c", Group: "colorcards", Styles: []string{"2D"}, Source: "色卡"},
	}
	q := Query{Group: "prompts", Style: "3D", Secondary: "国漫", Theme: "仙侠", Source: "原包"}
	facets := makeFacets(entries, q)
	if len(facets.Groups) != 2 || len(facets.Styles) != 2 || len(facets.Secondary) != 1 || facets.Secondary[0].Value != "国漫" {
		t.Fatalf("facets: %+v", facets)
	}
	if !matchesClassification(entries[0], q) || matchesClassification(entries[1], q) || matchesClassification(entries[2], q) {
		t.Fatal("classification filters mixed categories")
	}
}
