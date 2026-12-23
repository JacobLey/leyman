package awsemulator

import (
	"io"
	"os/exec"
	"strconv"
	"time"
)

// lifelineScript waits for a line, or for its input to end. Only the process that started it holds the other end of
// that input, so it ends when that process does, however it ended. It then stops the process given: SIGTERM, then
// SIGKILL once the seconds given have passed. A line means there's nothing left to stop.
//
// A Ctrl-C reaches every process of the terminal, this one too, which has to outlive the one it watches.
const lifelineScript = `trap '' HUP INT TERM
read -r line && exit
kill -TERM "$1" || exit
waited=0
while [ "$waited" -lt "$2" ]; do
    sleep 1
    kill -0 "$1" || exit
    waited=$((waited + 1))
done
kill -KILL "$1"`

// attachLifeline stops a process when this one ends without having done so, even by a signal nothing can handle
// (SIGKILL, the kernel out of memory). It costs a sleeping /bin/sh until the function it returns is called, once the
// process has exited. Where there's no /bin/sh it does nothing.
func attachLifeline(pid int, stopTimeout time.Duration) func() {
	seconds := (stopTimeout + time.Second - 1) / time.Second

	//nolint:gosec,noctx // Only numbers, and its lifetime is the emulator's
	cmd := exec.Command("/bin/sh", "-c", lifelineScript,
		// Its name in a list of processes
		"aws-emulator-lifeline",
		strconv.Itoa(pid), strconv.FormatInt(int64(seconds), 10))

	// Fails only when Stdin is already set
	stdin, _ := cmd.StdinPipe()
	_ = cmd.Start()

	return func() {
		_, _ = io.WriteString(stdin, "\n")
		_ = cmd.Wait()
	}
}
