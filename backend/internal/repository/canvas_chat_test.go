package repository

import (
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
	"path/filepath"
	"testing"
)

func TestLocalChatCanvasSQLFilteringBeforePagination(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "canvas.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.CanvasProject{}); err != nil {
		t.Fatal(err)
	}
	rows := []model.CanvasProject{{ID: "a", UserID: "owner", Title: "Case A"}, {ID: "b", UserID: "owner", Title: "Case B"}, {ID: "c", UserID: "owner", Title: "Other"}, {ID: "d", UserID: "foreign", Title: "Case D"}, {ID: "e", UserID: "owner", Title: "100% case"}}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	r := New(db)
	result, total, err := r.LocalChatCanvases("owner", "CASE", "", 1, 1)
	if err != nil || total != 3 || len(result) != 1 || result[0].ID != "b" {
		t.Fatalf("filter/pagination mismatch: %+v %d %v", result, total, err)
	}
	result, total, err = r.LocalChatCanvases("owner", "%", "", 0, 20)
	if err != nil || total != 1 || len(result) != 1 || result[0].ID != "e" {
		t.Fatalf("query treated as wildcard: %+v %d %v", result, total, err)
	}
	if err := db.Model(&model.CanvasProject{}).Where("id IN ?", []string{"b", "c", "d"}).Updates(map[string]any{"library_folder_id": "category", "revision": 8}).Error; err != nil {
		t.Fatal(err)
	}
	result, total, err = r.LocalChatCanvases("owner", "", "category", 1, 1)
	if err != nil || total != 2 || len(result) != 1 || result[0].ID != "c" || result[0].LibraryFolderID != "category" || result[0].Revision != 8 {
		t.Fatalf("folder filtering must precede pagination: %+v %d %v", result, total, err)
	}
	result, total, err = r.LocalChatCanvases("owner", "case", "category", 0, 8)
	if err != nil || total != 1 || len(result) != 1 || result[0].ID != "b" {
		t.Fatalf("folder and search intersection: %+v %d %v", result, total, err)
	}
	result, total, err = r.LocalChatCanvases("owner", "", "__unfiled__", 0, 8)
	if err != nil || total != 2 || len(result) != 2 {
		t.Fatalf("unfiled canvases: %+v %d %v", result, total, err)
	}
	// Changes to progress metadata never reorder the monitoring grid.
	if err := db.Model(&model.CanvasProject{}).Where("id = ?", "a").Update("updated_at", "2099-01-01T00:00:00Z").Error; err != nil {
		t.Fatal(err)
	}
	result, _, err = r.LocalChatCanvases("owner", "", "", 1, 1)
	if err != nil || len(result) != 1 || result[0].ID != "b" {
		t.Fatalf("progress write reshuffled page: %+v %v", result, err)
	}
}
