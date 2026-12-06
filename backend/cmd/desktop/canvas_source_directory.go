package main

import (
	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

// ChooseCanvasSourceDirectory selects existing input media without moving workspace data.
func (a *DesktopApp) ChooseCanvasSourceDirectory() (string, error) {
	ctx, err := a.dialogContext()
	if err != nil {
		return "", err
	}
	return wailsruntime.OpenDirectoryDialog(ctx, wailsruntime.OpenDialogOptions{Title: "选择这张画布的本地素材文件夹"})
}
