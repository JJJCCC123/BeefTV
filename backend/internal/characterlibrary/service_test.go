package characterlibrary

import (
	"encoding/json"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLibraryReadsSourceFiltersPagesAndBoundsMedia(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "library.sqlite")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := db.DB()
	t.Cleanup(func() { raw.Close() })
	if err := db.AutoMigrate(&model.SystemSetting{}); err != nil {
		t.Fatal(err)
	}
	s := New(db)
	root := t.TempDir()
	media := filepath.Join(root, "media")
	if err := os.Mkdir(media, 0o755); err != nil {
		t.Fatal(err)
	}
	imageID := strings.Repeat("a", 64)
	image := filepath.Join(media, "sample.png")
	if err := os.WriteFile(image, []byte("image fixture"), 0o644); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "catalog.json")
	data, _ := json.Marshal(catalog{Entries: []Entry{
		{ID: "one", Title: "剑修", Body: "原始提示词", Topics: []string{"人物"}, Styles: []string{"3D"}, Images: []string{"/api/characterLibrary/media?id=" + imageID}},
		{ID: "two", Title: "山川", Body: "山川提示词", Topics: []string{"场景"}},
	}, Schemes: []Entry{{ID: "scheme", Title: "导演方案", Body: "方案原文"}}, Media: map[string]string{imageID: image, strings.Repeat("b", 64): filepath.Join(root, "outside.png")}})
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := s.Configure("owner", path); err != nil {
		t.Fatal(err)
	}
	page, err := s.List("owner", Query{Search: "原始", PageSize: 1})
	if err != nil || page.Total != 1 || len(page.Items) != 1 || page.Items[0].Body != "" || page.Items[0].Images[0] != imageID {
		t.Fatalf("page: %+v %v", page, err)
	}
	item, err := s.Detail("owner", "entries", "one")
	if err != nil || item.Body != "原始提示词" {
		t.Fatalf("detail: %+v %v", item, err)
	}
	page, err = s.List("owner", Query{Topic: "场景"})
	if err != nil || page.Total != 1 || page.Items[0].ID != "two" {
		t.Fatalf("filter: %+v %v", page, err)
	}
	page, err = s.List("owner", Query{Page: 2, PageSize: 1})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != "two" {
		t.Fatalf("pagination: %+v %v", page, err)
	}
	if got, err := s.Media("owner", imageID); err != nil || got != image {
		t.Fatal("media", got, err)
	}
	if err := os.WriteFile(filepath.Join(root, "outside.png"), []byte("outside"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Media("owner", strings.Repeat("b", 64)); err == nil {
		t.Fatal("out of bounds media accepted")
	}
	if _, err := s.List("another", Query{}); err == nil {
		t.Fatal("shared another user's path")
	}
	if got, _ := os.ReadFile(path); string(got) != string(data) {
		t.Fatal("source catalog changed")
	}
}
