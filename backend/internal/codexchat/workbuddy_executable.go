package codexchat

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func findWorkBuddy(cwd string) (*exec.Cmd, error) {
	script := strings.TrimSpace(os.Getenv("CANVAS_WORKBUDDY_CLI"))
	if script == "" {
		script = findWorkBuddyInstall()
	}
	if script == "" {
		return nil, errors.New("未找到本机 WorkBuddy")
	}
	var cmd *exec.Cmd
	if strings.EqualFold(filepath.Ext(script), ".exe") {
		cmd = exec.Command(script, "--acp")
	} else {
		node, err := exec.LookPath("node")
		if err != nil {
			return nil, errors.New("WorkBuddy 需要本机 Node.js")
		}
		// WorkBuddy's lite distribution exposes stdio ACP through serve mode.
		cmd = exec.Command(node, script, "--serve", "--acp", "--host", "127.0.0.1", "--port", "0")
		base := filepath.Dir(filepath.Dir(script))
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		cmd.Env = append(os.Environ(), "CODEBUDDY_FORCE_LITE_WB_BUNDLE=1", "CODEBUDDY_HOST=workbuddy-desktop", "CODEBUDDY_CONFIG_DIR="+filepath.Join(home, ".workbuddy"), "ACC_PRODUCT_CONFIG_PATH="+filepath.Join(base, "product.json"))
	}
	cmd.Dir = cwd
	return cmd, nil
}
