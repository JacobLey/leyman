// Package awsemulator starts AWS Emulator for tests, on a free port, and returns its endpoint, credentials and
// certificate authority.
//
// It needs AWS Emulator 1.0.290 or later, installed as AWS describes:
// https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html
package awsemulator

import (
	"bytes"
	"cmp"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const installPage = "https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html"

// minimumVersion is the first release that prints the startup line.
const minimumVersion = "1.0.290"

// versionTimeout is how long --version may take, when a start timed out, before the version counts as unknown.
const versionTimeout = 2 * time.Second

// versionLine is the line of --version that holds the version, such as "Version: 1.0.290".
var versionLine = regexp.MustCompile(`(?m)^Version: (\d+\.\d+\.\d+)$`)

// The defaults of Options.
const (
	DefaultBinary       = "aws-emulator"
	DefaultIdleTimeout  = 10 * time.Minute
	DefaultStartTimeout = 10 * time.Second
	DefaultStopTimeout  = 10 * time.Second
)

// waitDelay is how long the emulator's output is still read once it has exited, before its pipes are closed: a
// process it started could otherwise hold them open, and keep Stop waiting, as long as that process runs.
const waitDelay = time.Second

// Errors, each matched with errors.Is. Their messages include the emulator's output where it has any.
var (
	// ErrNotRun is a binary that couldn't be run: most often it isn't installed, or isn't on PATH.
	ErrNotRun = errors.New("could not run AWS Emulator")
	// ErrExited is an emulator that exited before it printed its startup line, for instance on an option it doesn't
	// know.
	ErrExited = errors.New("AWS Emulator exited before it started")
	// ErrStartTimeout is an emulator that didn't print its startup line within Options.StartTimeout, so it was
	// killed. Either it needs longer, or it is a release before 1.0.290, which prints a different line, so always
	// ends here. The message blames only the cause the installed version (aws-emulator --version) leaves, or gives
	// both when it can't be read.
	ErrStartTimeout = errors.New("AWS Emulator didn't print its startup line in time")
	// ErrFile is a file the startup line named that couldn't be read, or lacks what it should hold (the region, the
	// keys, a certificate), so the emulator was stopped.
	ErrFile = errors.New("could not read a file of AWS Emulator")
	// ErrOption is an option Launch can't pass to the emulator, such as an IdleTimeout that isn't whole seconds, or a
	// negative StartTimeout or StopTimeout. The emulator isn't started.
	ErrOption = errors.New("invalid option for AWS Emulator")
)

// Options are how to start the emulator. The zero value of each field is its default.
type Options struct {
	// Binary is the emulator's executable, a path or a name looked up on PATH: DefaultBinary by default.
	Binary string
	// IdleTimeout is how long the emulator runs without an API call before it exits on its own (--idle-timeout):
	// DefaultIdleTimeout by default. It is stopped when its process ends in any way, so this only matters to one
	// nobody uses while that process runs on. The emulator takes whole seconds, so any other value (or a negative
	// one) is an ErrOption.
	IdleTimeout time.Duration
	// StartTimeout is how long to wait for the startup line, after which the emulator is killed:
	// DefaultStartTimeout by default. A negative one is an ErrOption.
	StartTimeout time.Duration
	// StopTimeout is how long Stop waits for the emulator to exit after SIGTERM, after which it is killed:
	// DefaultStopTimeout by default. A negative one is an ErrOption.
	StopTimeout time.Duration
}

// Credentials are an emulator run's keys, which requests are signed with, since authentication is on.
type Credentials struct {
	AccessKeyID     string
	SecretAccessKey string
}

// Emulator is a running emulator, and what a client needs to reach it.
type Emulator struct {
	// Endpoint is where it serves every AWS API, such as https://127.0.0.1:43085.
	Endpoint string
	// Region is the region of its config file.
	Region      string
	Credentials Credentials
	// CA is its certificate authority, as PEM.
	CA []byte
	// CAFile is the path of the same certificate authority, for a client that only takes a file. It is deleted when
	// the emulator stops.
	CAFile string

	cmd         *exec.Cmd
	exited      <-chan struct{}
	stopTimeout time.Duration
	client      *http.Client
	stopOnce    sync.Once
}

// HTTPClient is a client that trusts the emulator's certificate authority, and no other, to pass to an AWS SDK
// client. Every call returns the same client.
func (e *Emulator) HTTPClient() *http.Client {
	return e.client
}

// Stop stops the emulator (SIGTERM), which deletes its files, and returns once it has exited. One that hasn't exited
// within Options.StopTimeout is killed (SIGKILL), leaving its files behind. Calling it again, or after the emulator
// exited on its own, just waits for that exit.
func (e *Emulator) Stop() {
	e.stopOnce.Do(func() {
		stop(e.cmd, e.exited, e.stopTimeout)
	})
	<-e.exited
	e.client.CloseIdleConnections()
}

// stop sends SIGTERM, and SIGKILL if the process hasn't exited within the timeout, and returns once it has exited.
func stop(cmd *exec.Cmd, exited <-chan struct{}, timeout time.Duration) {
	// Each fails only once it has exited
	_ = cmd.Process.Signal(syscall.SIGTERM)

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case <-exited:
	case <-timer.C:
		_ = cmd.Process.Kill()

		<-exited
	}
}

// startResult is the first of the emulator's startup line or its exit, sent in that order.
type startResult struct {
	line    startupLine
	exitErr error
	exited  bool
}

// Launch starts AWS Emulator on a free port of 127.0.0.1, with authentication on and telemetry off, and waits until
// it serves requests. Cancelling ctx only stops the start: once Launch returns, the emulator runs until Stop, or until
// this process ends, however it ends.
func Launch(ctx context.Context, options Options) (*Emulator, error) {
	binary := cmp.Or(options.Binary, DefaultBinary)
	startTimeout := cmp.Or(options.StartTimeout, DefaultStartTimeout)
	stopTimeout := cmp.Or(options.StopTimeout, DefaultStopTimeout)

	cmd, err := command(binary, options)
	if err != nil {
		return nil, err
	}

	// One send from the output's watcher, one from the exit
	results := make(chan startResult, 2) //nolint:mnd // Counted above
	output := newWatcher(results)
	cmd.Stdout = writerFunc(output.writeStdout)
	cmd.Stderr = writerFunc(output.writeStderr)

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("%w %s: install it (%s), or set Options.Binary to its path: %w",
			ErrNotRun, binary, installPage, err)
	}

	exited := watchExit(cmd, results, stopTimeout)

	kill := func() {
		_ = cmd.Process.Kill()

		<-exited
	}

	timer := time.NewTimer(startTimeout)
	defer timer.Stop()

	select {
	case result := <-results:
		if result.exited {
			return nil, fmt.Errorf("%w: %w; its output:\n%s", ErrExited, result.exitErr, output.text())
		}

		emulator, err := newEmulator(result.line, cmd, exited, stopTimeout)
		if err != nil {
			stop(cmd, exited, stopTimeout)

			return nil, err
		}

		return emulator, nil
	case <-timer.C:
		// It may be stuck, so it isn't asked to stop
		kill()

		return nil, fmt.Errorf("%w (%s), so it was killed: %s; its output:\n%s",
			ErrStartTimeout, startTimeout, startTimeoutCause(ctx, binary, startTimeout), output.text())
	case <-ctx.Done():
		kill()

		return nil, fmt.Errorf("start AWS Emulator: %w", context.Cause(ctx))
	}
}

// watchExit sends the exit of a command that has started, and returns a channel closed once no process of it is left:
// neither the emulator nor its lifeline.
func watchExit(cmd *exec.Cmd, results chan<- startResult, stopTimeout time.Duration) <-chan struct{} {
	releaseLifeline := attachLifeline(cmd.Process.Pid, stopTimeout)
	exited := make(chan struct{})

	go func() {
		// Returns only once the output is written (or waitDelay has passed since the exit), so a startup line it
		// printed is sent first
		err := cmd.Wait()
		results <- startResult{line: noStartupLine, exitErr: err, exited: true}

		releaseLifeline()
		close(exited)
	}()

	return exited
}

// checkTimeouts refuses a negative start or stop timeout, which a timer fires on at once: no time to start, or
// SIGKILL straight after SIGTERM.
func checkTimeouts(options Options) error {
	if options.StartTimeout < 0 {
		return fmt.Errorf("%w: StartTimeout %s is negative", ErrOption, options.StartTimeout)
	}

	if options.StopTimeout < 0 {
		return fmt.Errorf("%w: StopTimeout %s is negative", ErrOption, options.StopTimeout)
	}

	return nil
}

// startTimeoutCause says why the emulator didn't start in time, by its version: a release that prints the startup
// line needed longer than the timeout, an older one needs upgrading, and when the version can't be read it may be
// either.
func startTimeoutCause(ctx context.Context, binary string, startTimeout time.Duration) string {
	raise := fmt.Sprintf("it needs longer than StartTimeout (%s) to start", startTimeout)
	upgrade := fmt.Sprintf("it needs version %s or later (%s)", minimumVersion, installPage)

	version := installedVersion(ctx, binary)

	switch {
	case version == "":
		return fmt.Sprintf("either %s, or %s", raise, upgrade)
	case isSupported(version):
		return fmt.Sprintf("version %s is installed, which prints it, so %s", version, raise)
	default:
		return fmt.Sprintf("version %s is installed, but %s", version, upgrade)
	}
}

// installedVersion asks the binary its version (aws-emulator --version prints "Version: 1.0.290" first). It is ""
// when the binary fails, prints none, or takes longer than versionTimeout.
func installedVersion(ctx context.Context, binary string) string {
	ctx, cancel := context.WithTimeout(ctx, versionTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, binary, "--version")
	cmd.WaitDelay = waitDelay

	stdout, err := cmd.Output()
	if err != nil {
		return ""
	}

	match := versionLine.FindSubmatch(stdout)
	if match == nil {
		return ""
	}

	return string(match[1])
}

// isSupported is whether a version, major.minor.patch, is at least minimumVersion, so prints the startup line.
func isSupported(version string) bool {
	minimum := strings.Split(minimumVersion, ".")

	for i, part := range strings.Split(version, ".") {
		// Only digits, matched by versionLine, so they fail only past the range of an int, which no version reaches
		have, _ := strconv.Atoi(part)
		want, _ := strconv.Atoi(minimum[i])

		if have != want {
			return have > want
		}
	}

	return true
}

// command is the emulator's command, its lifetime Stop's rather than a context's, or the ErrOption of an option it
// can't take.
func command(binary string, options Options) (*exec.Cmd, error) {
	if err := checkTimeouts(options); err != nil {
		return nil, err
	}

	args, err := arguments(options)
	if err != nil {
		return nil, err
	}

	//nolint:gosec,noctx // The binary the caller chose, as a shell would run it
	cmd := exec.Command(binary, args...)
	cmd.WaitDelay = waitDelay

	return cmd, nil
}

// arguments are the emulator's command line arguments: a free port of the address its certificate covers, whatever
// EMULATOR_BIND_ADDRESS says; authentication on; the idle timeout, in the whole seconds the emulator takes; and
// telemetry off, which always wins over EMULATOR_TELEMETRY and the config file, while on can't override them
// (aws-emulator --help).
func arguments(options Options) ([]string, error) {
	idleTimeout := cmp.Or(options.IdleTimeout, DefaultIdleTimeout)
	if idleTimeout < 0 || idleTimeout%time.Second != 0 {
		return nil, fmt.Errorf("%w: IdleTimeout %s isn't a whole number of seconds", ErrOption, idleTimeout)
	}

	idleSeconds := strconv.FormatInt(int64(idleTimeout/time.Second), 10)

	return []string{"-b", "127.0.0.1", "-p", "0", "-a", "on", "--idle-timeout", idleSeconds, "-t", "off"}, nil
}

// newEmulator reads the files a startup line names: the certificate authority, the config, and the keys beside it.
func newEmulator(line startupLine, cmd *exec.Cmd, exited <-chan struct{}, stopTimeout time.Duration) (*Emulator, error) {
	caPEM, err := readFile(line.CAFile)
	if err != nil {
		return nil, err
	}

	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(caPEM) {
		return nil, fmt.Errorf("%w %s: it holds no certificate", ErrFile, line.CAFile)
	}

	region, err := iniValue(line.ConfigFile, "region")
	if err != nil {
		return nil, err
	}

	credentialsFile := filepath.Join(filepath.Dir(line.ConfigFile), "emulator_credentials")

	accessKeyID, err := iniValue(credentialsFile, "aws_access_key_id")
	if err != nil {
		return nil, err
	}

	secretAccessKey, err := iniValue(credentialsFile, "aws_secret_access_key")
	if err != nil {
		return nil, err
	}

	return &Emulator{
		Endpoint:    line.EndpointURL,
		Region:      region,
		Credentials: Credentials{AccessKeyID: accessKeyID, SecretAccessKey: secretAccessKey},
		CA:          caPEM,
		CAFile:      line.CAFile,
		cmd:         cmd,
		exited:      exited,
		stopTimeout: stopTimeout,
		client: &http.Client{ //nolint:exhaustruct_v5 // Options left out are the defaults
			Transport: &http.Transport{ //nolint:exhaustruct_v5 // Options left out are the defaults
				TLSClientConfig: &tls.Config{ //nolint:exhaustruct_v5 // Options left out are the defaults
					RootCAs:    roots,
					MinVersion: tls.VersionTLS12,
				},
				ForceAttemptHTTP2: true,
			},
		},
		stopOnce: sync.Once{},
	}, nil
}

// readFile reads a file the startup line named.
func readFile(path string) ([]byte, error) {
	data, err := os.ReadFile(path) //nolint:gosec // A file the emulator named
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrFile, err)
	}

	return data, nil
}

// iniValue reads one value of an AWS config or credentials file.
func iniValue(path, key string) (string, error) {
	data, err := readFile(path)
	if err != nil {
		return "", err
	}

	value := parseINI(data)[key]
	if value == "" {
		return "", fmt.Errorf("%w %s: it has no %s", ErrFile, path, key)
	}

	return value, nil
}

// writerFunc is a function as an io.Writer.
type writerFunc func(p []byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) {
	return f(p)
}

// watcher reads the emulator's output for its startup line, and keeps it until then, for an error to show. After
// that the output is still read, so the emulator never blocks on a full pipe, but dropped.
type watcher struct {
	mu          sync.Mutex
	output      bytes.Buffer
	partialLine []byte
	// keepStdout and keepStderr are where each stream goes: scanned and kept until the startup line, then dropped
	keepStdout func(p []byte)
	keepStderr func(p []byte)
	results    chan<- startResult
}

func newWatcher(results chan<- startResult) *watcher {
	watching := &watcher{ //nolint:exhaustruct_v5 // Set below, as they refer to it
		results: results,
	}
	watching.keepStdout = watching.scan
	watching.keepStderr = func(chunk []byte) { watching.output.Write(chunk) }

	return watching
}

func (w *watcher) writeStdout(chunk []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	w.keepStdout(chunk)

	return len(chunk), nil
}

func (w *watcher) writeStderr(chunk []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	w.keepStderr(chunk)

	return len(chunk), nil
}

// scan keeps a chunk of standard output, and sends the startup line once it is complete.
func (w *watcher) scan(p []byte) {
	w.output.Write(p)
	w.partialLine = append(w.partialLine, p...)

	for {
		line, rest, found := bytes.Cut(w.partialLine, []byte("\n"))
		if !found {
			return
		}

		w.partialLine = rest

		if startup, ok := parseStartupLine(line); ok {
			drop := func([]byte) {}
			w.keepStdout = drop
			w.keepStderr = drop

			w.results <- startResult{line: startup, exitErr: nil, exited: false}

			return
		}
	}
}

// text is the output kept so far.
func (w *watcher) text() string {
	w.mu.Lock()
	defer w.mu.Unlock()

	return w.output.String()
}
