//go:build windows

package pluginruntime

import (
	"os"
	"os/exec"
	"strconv"

	"infinite-canvas/backend/internal/assistantruntime"
)

func configureProcessTree(*exec.Cmd) {}

func terminateProcessTree(process *os.Process) error {
	cmd := exec.Command("taskkill", "/PID", strconv.Itoa(process.Pid), "/T", "/F")
	assistantruntime.ConfigureHostProcess(cmd)
	if err := cmd.Run(); err != nil {
		return process.Kill()
	}
	return nil
}
