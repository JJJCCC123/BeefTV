package folderflow

import (
	_ "embed"
	"infinite-canvas/backend/internal/model"
	"sync"
	"time"
)

//go:embed SKILL.md
var productionRules string

type Actor struct {
	Role      string `json:"role"`
	Reference string `json:"reference"`
}
type Folder struct {
	CanvasID       string   `json:"canvasId"`
	Name           string   `json:"name"`
	Directory      string   `json:"directory"`
	PerRound       int      `json:"perRound"`
	Rounds         int      `json:"rounds"`
	RepeatSources  bool     `json:"repeatSources"`
	Actors         []Actor  `json:"actors"`
	ReferenceAudio string   `json:"referenceAudio,omitempty"`
	Instructions   string   `json:"instructions"`
	Skills         []string `json:"skills"`
}
type Config struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Concurrency int      `json:"concurrency"`
	Folders     []Folder `json:"folders"`
}
type Item struct {
	ID               string    `json:"id"`
	CanvasID         string    `json:"canvasId"`
	FolderIndex      int       `json:"folderIndex"`
	Round            int       `json:"round"`
	Number           int       `json:"number"`
	Source           string    `json:"source"`
	Size             int64     `json:"size"`
	Modified         int64     `json:"modified"`
	Status           string    `json:"status"`
	Stage            string    `json:"stage"`
	ConversationID   string    `json:"conversationId,omitempty"`
	Attempt          int       `json:"attempt"`
	StartedAt        time.Time `json:"startedAt"`
	DispatchID       string    `json:"dispatchId,omitempty"`
	TaskIDs          []string  `json:"taskIds"`
	ResultResourceID string    `json:"resultResourceId,omitempty"`
	Review           string    `json:"review,omitempty"`
	Error            string    `json:"error,omitempty"`
}
type Flow struct {
	Config
	Status   string `json:"status"`
	Items    []Item `json:"items"`
	Error    string `json:"error,omitempty"`
	Revision int64  `json:"revision"`
}
type ChatState struct {
	ConversationID string
	Busy           bool
	HasDispatch    bool
	ReplyError     string
	Access         string
	GoalActive     bool
}
type Driver interface {
	Validate(string, Folder) error
	State(owner, canvas, conversation, dispatch string) (ChatState, error)
	Send(owner string, folder Folder, item Item, prompt string) error
	Task(owner, id string) (*model.Task, error)
}
type Store interface {
	FolderFlows(string) ([]model.FolderFlow, error)
	SaveFolderFlow(*model.FolderFlow, int64) error
}
type Service struct {
	mu      sync.Mutex
	store   Store
	driver  Driver
	owner   string
	lastErr error
}
type Report struct {
	FlowID           string   `json:"flowId"`
	ItemID           string   `json:"itemId"`
	Stage            string   `json:"stage"`
	TaskIDs          []string `json:"taskIds"`
	ResultResourceID string   `json:"resultResourceId"`
	Review           string   `json:"review"`
	Error            string   `json:"error"`
}

func New(store Store, driver Driver, owner string) *Service {
	return &Service{store: store, driver: driver, owner: owner}
}
