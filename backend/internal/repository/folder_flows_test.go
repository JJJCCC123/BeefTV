package repository

import (
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
	"path/filepath"
	"testing"
)

func TestFolderFlowSQLiteOwnershipAndRevision(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "flows.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	conn, _ := db.DB()
	defer conn.Close()
	if err := db.AutoMigrate(&model.FolderFlow{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	row := model.FolderFlow{ID: "plan", UserID: "owner", Revision: 1, Status: "draft", Snapshot: `{"items":[]}`}
	if err := repo.SaveFolderFlow(&row, 0); err != nil {
		t.Fatal(err)
	}
	if rows, err := repo.FolderFlows("other"); err != nil || len(rows) != 0 {
		t.Fatal("cross-workspace read", err)
	}
	row.Revision = 2
	row.Status = "running"
	row.Snapshot = `{"items":[{"id":"item","taskIds":["original-task"]}]}`
	if err := repo.SaveFolderFlow(&row, 1); err != nil {
		t.Fatal(err)
	}
	row.Revision = 3
	if err := repo.SaveFolderFlow(&row, 1); err == nil {
		t.Fatal("stale snapshot overwrote queue")
	}
	row.UserID = "other"
	if err := repo.SaveFolderFlow(&row, 2); err == nil {
		t.Fatal("cross-owner write")
	}
	reloaded, err := New(db).FolderFlows("owner")
	if err != nil || len(reloaded) != 1 || reloaded[0].Revision != 2 || reloaded[0].Status != "running" {
		t.Fatal("durable checkpoint lost", reloaded, err)
	}
}
