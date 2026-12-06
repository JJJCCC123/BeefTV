//go:build !windows

package pluginruntime

import (
	"os"
	"os/exec"
	"syscall"
)

func configureProcessTree(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} }

func terminateProcessTree(process *os.Process) error {
	return syscall.Kill(-process.Pid, syscall.SIGKILL)
}
