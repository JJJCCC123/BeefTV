package database

import (
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/model"
	"path/filepath"
	"testing"
	"time"
)

func TestV33ChatSchedulesMigrationPersistsAndKeepsOldLedger(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "v32.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sql, _ := db.DB()
	defer sql.Close()
	if err := MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrator().DropTable(&model.LocalChatSchedule{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Where("version >= ?", 33).Delete(&localSchemaMigration{}).Error; err != nil {
		t.Fatal(err)
	}
	var before []localSchemaMigration
	if err := db.Order("version").Find(&before).Error; err != nil {
		t.Fatal(err)
	}
	if err := MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := RequireLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	due := time.Now().UTC().Truncate(time.Second)
	row := model.LocalChatSchedule{ID: "schedule", UserID: "owner", Provider: "codex", Scope: "workspace", Name: "task", Prompt: "instruction", Mode: "message", Model: "fake", Access: "full", SkillsJSON: "[]", Enabled: true, NextRunAt: &due}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	if err := MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	var saved model.LocalChatSchedule
	if err := db.First(&saved, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	if !saved.Enabled || saved.Prompt != row.Prompt || saved.NextRunAt == nil || !saved.NextRunAt.Equal(due) {
		t.Fatalf("stored: %+v", saved)
	}
	var after []localSchemaMigration
	if err := db.Order("version").Find(&after).Error; err != nil {
		t.Fatal(err)
	}
	for i, old := range before {
		if after[i].Name != old.Name || !after[i].AppliedAt.Equal(old.AppliedAt) {
			t.Fatal("released migration changed")
		}
	}
}
