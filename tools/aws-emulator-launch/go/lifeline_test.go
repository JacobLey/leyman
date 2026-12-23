package awsemulator_test

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	awsemulator "github.com/JacobLey/leyman/tools/aws-emulator-launch/go"
)

// launchVariable names the binary this test binary starts when it runs as the process that will be killed.
const launchVariable = "AWS_EMULATOR_LAUNCH_TEST_BINARY"

func TestMain(m *testing.M) {
	if binary := os.Getenv(launchVariable); binary != "" {
		launchAndWait(binary)
	}

	os.Exit(m.Run())
}

// launchAndWait starts an emulator, says so, and never stops it.
func launchAndWait(binary string) {
	orphan := options(binary)
	orphan.StopTimeout = time.Second

	if _, err := awsemulator.Launch(context.Background(), orphan); err != nil {
		panic(err)
	}

	_, _ = fmt.Fprintln(os.Stdout, "started")

	select {}
}

// isAlive is whether the process in a pid file is alive. Unlike isRunning, a zombie counts as dead: one whose parent
// was killed is left to an init process to reap, and a container's may never do so.
func isAlive(t *testing.T, pidFile string) bool {
	t.Helper()

	stat, err := os.ReadFile(filepath.Join("/proc", strings.TrimSpace(readText(t, pidFile)), "stat"))
	if err != nil {
		return false
	}

	// The state follows the command, which is in parentheses
	_, state, _ := strings.Cut(string(stat), ") ")

	return !strings.HasPrefix(state, "Z")
}

// hasLifeline is whether a process watches over the one in a pid file, in case the process that started it ends first.
func hasLifeline(t *testing.T, pidFile string) bool {
	t.Helper()

	commands, err := filepath.Glob("/proc/[0-9]*/cmdline")
	if err != nil {
		t.Fatal(err)
	}

	lifeline := "\x00aws-emulator-lifeline\x00" + strings.TrimSpace(readText(t, pidFile)) + "\x00"

	for _, command := range commands {
		// One that ended since it was listed can't be read, and isn't it
		text, _ := os.ReadFile(command) //nolint:gosec // Listed above
		if strings.Contains(string(text), lifeline) {
			return true
		}
	}

	return false
}

// waitUntil waits for a condition, for less long than the fake emulators sleep.
func waitUntil(t *testing.T, what string, condition func() bool) {
	t.Helper()

	for deadline := time.Now().Add(10 * time.Second); !condition(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("%s: never happened", what)
		}
	}
}

//nolint:paralleltest // See fakes
func TestTheEmulatorEndsWithAProcessThatIsKilled(t *testing.T) {
	for name, onStart := range map[string]string{"stops": ":", "ignores SIGTERM": "trap '' TERM"} {
		t.Run(name, func(t *testing.T) {
			fake := newFakes(t)
			pidFile := filepath.Join(fake.dir, "orphan.pid")
			binary := fake.write("orphan", strings.Join([]string{
				onStart,
				writePid("$$", pidFile),
				"echo " + shellQuote(fake.writeFiles("orphan", nil)),
				"exec sleep 30",
			}, "\n"))

			parent := exec.CommandContext(t.Context(), os.Args[0]) //nolint:gosec // This test binary

			parent.Env = append(os.Environ(), launchVariable+"="+binary)

			stdout, err := parent.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}

			if err := parent.Start(); err != nil {
				t.Fatal(err)
			}

			if line, err := bufio.NewReader(stdout).ReadString('\n'); line != "started\n" {
				t.Fatalf("got %q, %v", line, err)
			}

			if !isAlive(t, pidFile) {
				t.Fatal("not started")
			}

			_ = parent.Process.Kill()
			_ = parent.Wait()

			waitUntil(t, "the emulator ends", func() bool { return !isAlive(t, pidFile) })
			waitUntil(t, "its lifeline ends", func() bool { return !hasLifeline(t, pidFile) })
		})
	}
}

func TestStopLeavesNoProcessBehind(t *testing.T) { //nolint:paralleltest // See fakes
	fake := newFakes(t)
	binary, _, pidFile := fake.serving("clean", fake.writeFiles("clean", nil))

	emulator := launch(t, options(binary))

	if !hasLifeline(t, pidFile) {
		t.Error("nothing watches over it")
	}

	emulator.Stop()

	if hasLifeline(t, pidFile) {
		t.Error("its lifeline still runs")
	}
}
