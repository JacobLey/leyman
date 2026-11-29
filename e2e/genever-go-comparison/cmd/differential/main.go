// Command differential runs genever-go for the differential test of e2e/genever-comparison, which runs it beside the
// TypeScript genever on generated schemas.
//
//	differential generate        reads a GenerateCase per line of stdin, and writes a GenerateResult per line
//	differential decode <file>   reads a JSON array of DecodeCases from the file, and writes a JSON array of DecodeResults
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"

	comparison "github.com/JacobLey/leyman/e2e/genever-go-comparison"
)

// exit ends the process, swapped by tests.
var exit = os.Exit //nolint:gochecknoglobals // Swapped by tests

func main() {
	exit(run(context.Background(), os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

var errUsage = errors.New("usage: differential generate | differential decode <file>")

// run runs the command, and returns its exit code.
func run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if err := command(ctx, args, stdin, stdout); err != nil {
		_, _ = fmt.Fprintln(stderr, err)

		return 1
	}

	return 0
}

func command(ctx context.Context, args []string, stdin io.Reader, stdout io.Writer) error {
	switch {
	case len(args) == 1 && args[0] == "generate":
		return comparison.ServeGenerate(stdin, stdout) //nolint:wrapcheck // It says what failed
	case len(args) == 2 && args[0] == "decode":
		data, err := os.ReadFile(args[1]) //nolint:gosec // The file the caller names, as any command line tool reads
		if err != nil {
			return fmt.Errorf("read the cases: %w", err)
		}

		var cases []comparison.DecodeCase
		if err := json.Unmarshal(data, &cases); err != nil {
			return fmt.Errorf("read the cases: %w", err)
		}

		results, err := comparison.DecodeBatch(ctx, cases)
		if err != nil {
			return err //nolint:wrapcheck // It says what failed
		}

		return json.NewEncoder(stdout).Encode(results) //nolint:wrapcheck // Writing to stdout
	default:
		return errUsage
	}
}
