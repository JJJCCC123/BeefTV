package model

import "time"

// FolderFlow is one immutable production plan and its durable execution cursor.
// Credentials and model secrets never belong in the snapshot.
type FolderFlow struct {
	ID        string `gorm:"primaryKey;size:64"`
	UserID    string `gorm:"not null;size:64;index"`
	Status    string `gorm:"not null;size:24;index"`
	Snapshot  string `gorm:"not null;type:text"`
	Revision  int64  `gorm:"not null"`
	CreatedAt time.Time
	UpdatedAt time.Time
}

func (FolderFlow) TableName() string { return "folder_flows" }
