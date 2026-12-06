package codexchat

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

func findExecutable() (string, error) {
	if path, err := exec.LookPath("codex"); err == nil {
		return path, nil
	}
	// The desktop application supplies its CLI even when Explorer's PATH has
	// not been updated. Do not require the user to locate a versioned binary.
	if runtime.GOOS == "windows" {
		base := os.Getenv("LOCALAPPDATA")
		if base != "" {
			files, _ := filepath.Glob(filepath.Join(base, "OpenAI", "Codex", "bin", "*", "codex.exe"))
			newest := ""
			modified := time.Time{}
			for _, path := range files {
				if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() && info.ModTime().After(modified) {
					newest = path
					modified = info.ModTime()
				}
			}
			if newest != "" {
				return newest, nil
			}
		}
	}
	return "", errors.New("未找到本机 Codex CLI")
}
