package app

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	localtask "infinite-canvas/backend/internal/task"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestPersistRemoteArtifactIsolatesForeignCaller(t *testing.T) {
	svc, db := newGenerationDeliveryMediaService(t, filepath.Join(t.TempDir(), "generation-foreign.db"), t.TempDir())
	defer closeDB(t, db)
	adapter := generationDeliveryMediaAdapter{service: svc}
	identity := "task-foreign:0"
	first, err := adapter.PersistRemoteArtifact("user-1", "image", tinyPNGDataURL, identity)
	if err != nil {
		t.Fatal(err)
	}
	second, err := adapter.PersistRemoteArtifact("user-2", "image", tinyPNGDataURL, identity)
	if err != nil {
		t.Fatal(err)
	}
	if first.ID == second.ID || first.UserID != "user-1" || second.UserID != "user-2" {
		t.Fatalf("foreign persist shared row: %#v %#v", first, second)
	}
	owned, err := svc.repo.Resource(first.ID)
	if err != nil || owned.UserID != "user-1" || owned.Status != model.ResourceStatusReady {
		t.Fatalf("owner row mutated: %#v err=%v", owned, err)
	}
}

func TestPersistRemoteArtifactConcurrentFirstPersistKeepsOneResource(t *testing.T) {
	svc, db := newGenerationDeliveryMediaService(t, filepath.Join(t.TempDir(), "generation-first-concurrent.db"), t.TempDir())
	defer closeDB(t, db)
	adapter := generationDeliveryMediaAdapter{service: svc}
	identity := "task-first-concurrent:0"
	var wg sync.WaitGroup
	results := make([]*model.Resource, 2)
	errs := make([]error, 2)
	wg.Add(2)
	for i := 0; i < 2; i++ {
		go func(index int) {
			defer wg.Done()
			results[index], errs[index] = adapter.PersistRemoteArtifact("user-1", "image", tinyPNGDataURL, identity)
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("caller %d: %v", i, err)
		}
	}
	if results[0] == nil || results[1] == nil || results[0].ID != results[1].ID {
		t.Fatalf("concurrent persist = %#v %#v", results[0], results[1])
	}
	var resources int64
	if err := db.Model(&model.Resource{}).Count(&resources).Error; err != nil || resources != 1 {
		t.Fatalf("resources = %d err=%v", resources, err)
	}
	if !generationArtifactPresent(t, svc, results[0]) {
		t.Fatal("concurrent persist missing local file")
	}
}

func TestCanonicalOutputJSONRoundTripMatchesFrontendContract(t *testing.T) {
	output := localtask.BindOutput(localtask.CanonicalOutput{OutputIndex: 0, MediaType: "image", ResourceID: "res-1"}, "task-1", localtask.TargetBinding{NodeID: "node-1"})
	output.MaterializedAssetID = localtask.MaterializedAssetID("task-1", 0)
	raw, err := json.Marshal(modelTaskOutputs([]localtask.CanonicalOutput{output}))
	if err != nil {
		t.Fatal(err)
	}
	var decoded []map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded) != 1 || decoded[0]["outputIndex"] != float64(0) || decoded[0]["materializedAssetId"] != output.MaterializedAssetID {
		t.Fatalf("json = %s", raw)
	}
}

type deliveryMediaStub struct {
	resource     *model.Resource
	err          error
	persists     atomic.Int64
	lastURL      string
	lastIdentity string
}

func (m *deliveryMediaStub) PersistRemoteArtifact(_, _, artifactURL, identity string) (*model.Resource, error) {
	m.persists.Add(1)
	m.lastURL = artifactURL
	m.lastIdentity = identity
	if m.err != nil {
		return nil, m.err
	}
	return m.resource, nil
}

func (m *deliveryMediaStub) Generate(string) (*model.Resource, error) {
	panic("generation/provider submit must not run during delivery")
}

func newGenerationDeliveryService(t *testing.T, path string) (*Service, *gorm.DB) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(path+"?_journal_mode=WAL&_busy_timeout=5000"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.ConfigurePool(db); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeDB(t, db) })
	if err := db.AutoMigrate(
		&model.SystemSetting{}, &model.UserDailyUploadUsage{}, &model.UserUploadReservation{}, &model.Task{}, &model.TaskLog{}, &model.Result{},
		&model.Asset{}, &model.AssetVersion{}, &model.AssetRepresentation{}, &model.Resource{},
	); err != nil {
		t.Fatal(err)
	}
	return &Service{repo: repository.New(db)}, db
}

func newGenerationDeliveryMediaService(t *testing.T, path, dataDir string) (*Service, *gorm.DB) {
	t.Helper()
	if dataDir == "" {
		dataDir = t.TempDir()
	}
	svc, db := newGenerationDeliveryService(t, path)
	svc.dataDir = dataDir
	svc.mode = serviceModeLocal
	svc.localResourceStorage = true
	return svc, db
}

func seedSucceededImageTask(t *testing.T, db *gorm.DB, id, inputJSON string) model.Task {
	t.Helper()
	now := time.Now()
	task := model.Task{
		ID: id, UserID: "user-1", Type: "canvas_image", Status: model.TaskStatusSucceeded,
		InputJSON: inputJSON, ResultJSON: `{"images":[{"resourceId":"res-shared","storageKey":"resource:res-shared"}]}`,
		CreatedAt: now, UpdatedAt: now, CompletedAt: &now,
	}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	return task
}

func seedSucceededTaskAt(t *testing.T, db *gorm.DB, id, resultJSON string, at time.Time) model.Task {
	t.Helper()
	task := model.Task{
		ID: id, UserID: "user-1", Type: "canvas_image", Status: model.TaskStatusSucceeded,
		ResultJSON: resultJSON, CreatedAt: at, UpdatedAt: at, CompletedAt: &at,
	}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	return task
}

func seedBindExistingTask(t *testing.T, db *gorm.DB, taskID, resourceID string, now time.Time) model.Task {
	t.Helper()
	task := model.Task{
		ID: taskID, UserID: "user-1", Type: "canvas_image", Status: model.TaskStatusSucceeded,
		ResultJSON: `{"images":[{"resourceId":"` + resourceID + `"}]}`, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	assetID := localtask.MaterializedAssetID(taskID, 0)
	versionID := localtask.OutputVersionID(taskID, 0)
	if err := db.Create(&model.Asset{ID: assetID, UserID: "user-1", Kind: "image", Category: model.AssetCategoryMaterial, Status: model.AssetVersionStatusConfirmed, PrimaryVersionID: versionID, Title: "生成图片", PayloadJSON: `{"id":"` + assetID + `"}`, CreatedAt: now, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.AssetVersion{ID: versionID, AssetID: assetID, Version: 1, Status: model.AssetVersionStatusConfirmed, DefinitionJSON: "{}", CreatedAt: now, UpdatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.AssetRepresentation{ID: localtask.OutputRepresentationID(taskID, 0), TaskID: taskID, AssetVersionID: versionID, ResourceID: resourceID, MediaType: "image", Role: "output", CreatedAt: now}).Error; err != nil {
		t.Fatal(err)
	}
	return task
}

func generationOutputCount(t *testing.T, db *gorm.DB, taskID string) int64 {
	t.Helper()
	var count int64
	if err := db.Model(&model.Result{}).Where("task_id = ? AND kind = ?", taskID, localtask.ResultKindGenerationOutput).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	return count
}

func generationOutputPayloads(t *testing.T, db *gorm.DB, taskID string) []string {
	t.Helper()
	var results []model.Result
	if err := db.Where("task_id = ? AND kind = ?", taskID, localtask.ResultKindGenerationOutput).Order("id asc").Find(&results).Error; err != nil {
		t.Fatal(err)
	}
	payloads := make([]string, 0, len(results))
	for _, result := range results {
		payloads = append(payloads, result.Payload)
	}
	return payloads
}

func mustDecodeGenerationOutputs(t *testing.T, svc *Service, taskID string) []localtask.CanonicalOutput {
	t.Helper()
	results, err := svc.repo.GenerationOutputResults(taskID)
	if err != nil {
		t.Fatal(err)
	}
	outputs, err := localtask.DecodeOutputResults(results)
	if err != nil {
		t.Fatalf("task %s payload %#v err=%v", taskID, results, err)
	}
	return outputs
}

func generationOutputsByIndex(t *testing.T, svc *Service, taskID string) map[int]localtask.CanonicalOutput {
	t.Helper()
	byIndex := map[int]localtask.CanonicalOutput{}
	for _, output := range mustDecodeGenerationOutputs(t, svc, taskID) {
		byIndex[output.OutputIndex] = output
	}
	return byIndex
}

func generationArtifactPresent(t *testing.T, svc *Service, resource *model.Resource) bool {
	t.Helper()
	return svc.generationLocalArtifactPresent(resource)
}

func seedLeftoverGenerationArtifact(t *testing.T, svc *Service, resourceID, userID, identity string, status model.ResourceStatus, artifactURL string) *model.Resource {
	t.Helper()
	// NewService releases FAILED leftovers. Initialize the domain while empty.
	_ = svc.resourceDomain()
	kind, data, mimeType, fileName, width, height, durationMs, err := (generationDeliveryMediaAdapter{service: svc}).decodeGenerationArtifact(userID, identity, "image", artifactURL)
	if err != nil {
		t.Fatal(err)
	}
	uploadKey := localasset.NormalizedUploadKey([]string{identity})
	if uploadKey == nil {
		t.Fatal("generation artifact identity is incomplete")
	}
	now := time.Now()
	resource := model.Resource{
		ID: resourceID, UserID: userID, Kind: kind, Status: status, Provider: "local",
		ObjectKey: localasset.ObjectKey(userID, kind, fileName, mimeType, now),
		MimeType:  mimeType, Size: int64(len(data)), Width: width, Height: height, DurationMs: durationMs,
		UploadKey: uploadKey, CreatedAt: now, UpdatedAt: now,
	}
	if status == model.ResourceStatusFailed {
		resource.Error = "simulated persist crash"
	}
	if status == model.ResourceStatusPending {
		resource.Error = "simulated crash after write"
	}
	if err := svc.repo.CreateResource(&resource); err != nil {
		t.Fatal(err)
	}
	if err := localasset.NewFileStore(svc.dataDir).Write(resource.ObjectKey, bytes.NewReader(data)); err != nil {
		t.Fatal(err)
	}
	day := time.Now().UTC().Format("2006-01-02")
	if err := svc.repo.ReserveIdentifiedDailyUpload(userID, day, *uploadKey, resource.Size, 1<<40); err != nil {
		t.Fatal(err)
	}
	return &resource
}

func closeDB(t *testing.T, db *gorm.DB) {
	t.Helper()
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatal(err)
	}
}
