package plugins

import (
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"

	"infinite-canvas/backend/internal/assistantruntime"
)

const bundledPluginsSubdir = "bundled-plugins"

// BundledBuiltinPluginNames lists installable built-ins shipped with the desktop.
var BundledBuiltinPluginNames = []string{
	"beeftv-plugin-market",
	"beeftv-plugin-ll2",
	"beeftv-plugin-ysdui",
}

var (
	runtimeExecutable = os.Executable
	runtimeGOOS       = goruntime.GOOS
)

// BundledWorkflowDir resolves host-owned assets, separate from protocol plugins.
func BundledWorkflowDir(name string) (string, bool) {
	if name != "beeftv-plugin-redraw-flow" {
		return "", false
	}
	executable, _ := runtimeExecutable()
	for _, root := range bundledPluginSearchRoots(executable, runtimeGOOS) {
		dir := filepath.Join(root, name)
		if info, err := os.Stat(filepath.Join(dir, "runner.mjs")); err == nil && info.Mode().IsRegular() {
			return dir, true
		}
	}
	return "", false
}

func isBundledBuiltinPlugin(name string) bool {
	for _, builtin := range BundledBuiltinPluginNames {
		if name == builtin {
			return true
		}
	}
	return false
}

// BundledSampleDir resolves an installable built-in protocol plugin package.
func BundledSampleDir(name string) (string, bool) {
	executable, _ := runtimeExecutable()
	return bundledPluginPackageDir(name, executable, runtimeGOOS)
}

func bundledPluginPackageDir(name, executable, goos string) (string, bool) {
	if name == "" || !isBundledBuiltinPlugin(name) || strings.ContainsAny(name, `/\.@`) {
		return "", false
	}
	for _, root := range bundledPluginSearchRoots(executable, goos) {
		dir := filepath.Join(root, name)
		if info, err := os.Stat(filepath.Join(dir, "package.json")); err == nil && info.Mode().IsRegular() {
			return dir, true
		}
	}
	return "", false
}

func bundledPluginSearchRoots(executable, goos string) []string {
	var roots []string
	if cfg := assistantruntime.BundledConfig(executable, goos); len(cfg.HostArgs) > 0 {
		roots = append(roots, filepath.Join(filepath.Dir(cfg.HostArgs[0]), bundledPluginsSubdir))
	}
	if officialDir, err := officialPluginPackageDir(); err == nil && officialDir != "" {
		roots = append(roots, officialDir)
	}
	return roots
}
