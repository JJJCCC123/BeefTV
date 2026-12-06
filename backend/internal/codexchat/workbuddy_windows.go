//go:build windows

package codexchat

import (
	"golang.org/x/sys/windows/registry"
	"os"
	"path/filepath"
	"strings"
)

func findWorkBuddyInstall() string {
	for _, root := range []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE} {
		for _, path := range []string{`Software\Microsoft\Windows\CurrentVersion\Uninstall`, `Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall`} {
			parent, err := registry.OpenKey(root, path, registry.READ)
			if err != nil {
				continue
			}
			names, _ := parent.ReadSubKeyNames(-1)
			for _, name := range names {
				key, err := registry.OpenKey(parent, name, registry.READ)
				if err != nil {
					continue
				}
				display, _, _ := key.GetStringValue("DisplayName")
				install, _, _ := key.GetStringValue("InstallLocation")
				icon, _, _ := key.GetStringValue("DisplayIcon")
				key.Close()
				product := strings.ToLower(strings.TrimSpace(display))
				if product != "workbuddy" && !strings.HasPrefix(product, "workbuddy ") {
					continue
				}
				if install == "" {
					install = filepath.Dir(strings.Trim(strings.Split(icon, ",")[0], `"`))
				}
				file := filepath.Join(install, "resources", "app.asar.unpacked", "cli", "bin", "codebuddy")
				if info, err := os.Stat(file); err == nil && info.Mode().IsRegular() {
					parent.Close()
					return file
				}
			}
			parent.Close()
		}
	}
	return ""
}
