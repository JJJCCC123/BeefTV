package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestCanvasExportDirectoriesPersistIndependently(t *testing.T) {
	dataDir, dirA, dirB := t.TempDir(), t.TempDir(), t.TempDir()
	app := newDesktopApp(dataDir)
	app.wailsCtx = context.Background()
	app.chooseSaveDir = func(context.Context) (string, error) { return dirA, nil }
	if _, err := app.ChooseCanvasExportDirectory("a"); err != nil {
		t.Fatal(err)
	}
	app.chooseSaveDir = func(context.Context) (string, error) { return dirB, nil }
	if _, err := app.ChooseCanvasExportDirectory("b"); err != nil {
		t.Fatal(err)
	}
	reloaded := newDesktopApp(dataDir)
	for id, want := range map[string]string{"a": dirA, "b": dirB, "empty": ""} {
		got, err := reloaded.CanvasExportDirectory(id)
		if err != nil || got.Directory != want {
			t.Fatalf("canvas %s: %+v, %v; want %s", id, got, err, want)
		}
	}
	app.chooseSaveDir = func(context.Context) (string, error) { return "", nil }
	if got, err := app.ChooseCanvasExportDirectory("a"); err != nil || !got.Cancelled || got.Directory != dirA {
		t.Fatalf("cancel changed directory: %+v, %v", got, err)
	}
	app.chooseSaveDir = func(context.Context) (string, error) { return dataDir, nil }
	if _, err := app.ChooseCanvasExportDirectory("a"); err == nil {
		t.Fatal("accepted workspace overlap")
	}
}

func TestCanvasExportStreamsOnceAndPreservesExistingFiles(t *testing.T) {
	dataDir, dir := t.TempDir(), t.TempDir()
	app := newDesktopApp(dataDir)
	app.wailsCtx = context.Background()
	app.chooseSaveDir = func(context.Context) (string, error) { return dir, nil }
	if _, err := app.ChooseCanvasExportDirectory("canvas"); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(dir, "film.mp4")
	if err := os.WriteFile(existing, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	copies := 0
	copyMedia := func(id, dest string) error { copies++; return os.WriteFile(dest, []byte("video:"+id), 0600) }
	app.copyOwnedMedia = copyMedia
	first, err := app.SaveCanvasExportMedia("canvas", "resource-a", "film.mp4", dir)
	if err != nil || first.SavedPath == existing {
		t.Fatalf("export: %+v, %v", first, err)
	}
	content, err := os.ReadFile(first.SavedPath)
	if err != nil || string(content) != "video:resource-a" {
		t.Fatalf("actual bytes = %s, %v", content, err)
	}
	reloaded := newDesktopApp(dataDir)
	reloaded.copyOwnedMedia = copyMedia
	again, err := reloaded.SaveCanvasExportMedia("canvas", "resource-a", "film.mp4", dir)
	if err != nil || again.SavedPath != first.SavedPath || copies != 1 {
		t.Fatalf("repeat copied again: %+v, %v; copies %d", again, err, copies)
	}
	second, err := app.SaveCanvasExportMedia("canvas", "resource-b", "film.mp4", dir)
	if err != nil || second.SavedPath == first.SavedPath {
		t.Fatalf("new video overwrote first: %+v, %v", second, err)
	}
	keep, _ := os.ReadFile(existing)
	if string(keep) != "keep" {
		t.Fatal("existing file changed")
	}
	if _, err := app.SaveCanvasExportMedia("other-canvas", "resource-a", "film.mp4", ""); err == nil {
		t.Fatal("used another canvas directory")
	}
}

func TestCanvasExportFailureIsVisibleAndNoSuccessfulReceipt(t *testing.T) {
	app := newDesktopApp(t.TempDir())
	app.wailsCtx = context.Background()
	directory := t.TempDir()
	app.chooseSaveDir = func(context.Context) (string, error) { return directory, nil }
	if _, err := app.ChooseCanvasExportDirectory("canvas"); err != nil {
		t.Fatal(err)
	}
	app.copyOwnedMedia = func(string, string) error { return errors.New("resource missing") }
	if _, err := app.SaveCanvasExportMedia("canvas", "missing", "film.mp4", directory); err == nil {
		t.Fatal("failed copy reported success")
	}
	files, _ := os.ReadDir(directory)
	if len(files) != 0 {
		t.Fatalf("partial file left behind: %v", files)
	}
	if _, err := app.SaveCanvasExportMedia("canvas", "missing", "film.mp4", t.TempDir()); err == nil {
		t.Fatal("accepted a stale destination for a cover/video pair")
	}
	for _, id := range []string{"", "   "} {
		if _, err := app.CanvasExportDirectory(id); err == nil {
			t.Fatal("accepted empty canvas identity")
		}
	}
}
