package database

import (
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
	"path/filepath"
	"testing"
)

func TestV34FolderFlowMigrationPreservesPriorLedger(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "upgrade.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	conn, _ := db.DB()
	defer conn.Close()
	if err := MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrator().DropTable(&model.FolderFlow{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Where("version = ?", 34).Delete(&localSchemaMigration{}).Error; err != nil {
		t.Fatal(err)
	}
	var before []localSchemaMigration
	db.Order("version").Find(&before)
	if err := MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := RequireLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	var after []localSchemaMigration
	db.Order("version").Find(&after)
	for i, row := range before {
		if after[i].Name != row.Name || !after[i].AppliedAt.Equal(row.AppliedAt) {
			t.Fatal("changed released migration")
		}
	}
	if err := db.Create(&model.FolderFlow{ID: "flow", UserID: "owner", Status: "paused", Snapshot: `{"items":[]}`, Revision: 1}).Error; err != nil {
		t.Fatal(err)
	}
	if err := MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	var row model.FolderFlow
	if err := db.First(&row, "id = ?", "flow").Error; err != nil || row.Status != "paused" {
		t.Fatal("plan lost on repeat migration", err)
	}
}
