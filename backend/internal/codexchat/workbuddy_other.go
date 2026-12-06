//go:build !windows

package codexchat

import (
	"os"
	"path/filepath"
)

func findWorkBuddyInstall() string {
	for _, base := range []string{"/Applications/WorkBuddy.app/Contents/Resources", "/opt/WorkBuddy/resources"} {
		file := filepath.Join(base, "app.asar.unpacked", "cli", "bin", "codebuddy")
		if info, err := os.Stat(file); err == nil && info.Mode().IsRegular() {
			return file
		}
	}
	return ""
}
