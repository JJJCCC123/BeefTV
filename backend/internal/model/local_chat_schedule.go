package model

import "time"

// LocalChatSchedule stores explicit user instructions; never store credentials here.
type LocalChatSchedule struct {
	ID              string     `json:"id" gorm:"primaryKey;size:64"`
	UserID          string     `json:"-" gorm:"size:64;not null;index:idx_chat_schedule_owner"`
	Provider        string     `json:"provider" gorm:"size:24;not null;index:idx_chat_schedule_owner"`
	Scope           string     `json:"scope" gorm:"size:256;not null;index:idx_chat_schedule_owner"`
	Name            string     `json:"name" gorm:"size:160;not null"`
	Prompt          string     `json:"prompt" gorm:"type:text;not null"`
	Mode            string     `json:"mode" gorm:"size:24;not null"`
	Model           string     `json:"model" gorm:"size:160;not null"`
	ReasoningEffort string     `json:"reasoningEffort" gorm:"size:24"`
	Access          string     `json:"access" gorm:"size:24;not null"`
	SkillsJSON      string     `json:"-" gorm:"type:text"`
	TokenBudget     *int64     `json:"tokenBudget"`
	IntervalMinutes int64      `json:"intervalMinutes"`
	Enabled         bool       `json:"enabled" gorm:"not null"`
	NextRunAt       *time.Time `json:"nextRunAt" gorm:"index"`
	LastRunAt       *time.Time `json:"lastRunAt"`
	LastStatus      string     `json:"lastStatus" gorm:"size:24"`
	LastError       string     `json:"lastError" gorm:"type:text"`
	CreatedAt       time.Time  `json:"createdAt"`
	UpdatedAt       time.Time  `json:"updatedAt"`
}

func (LocalChatSchedule) TableName() string { return "local_chat_schedules" }
