package lamassutest

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// ErrAmbiguousWorld is a memory world that holds two rows, or two values of a row fact, for a key the gate asked for:
// the loader can't tell which is meant, so it fails the load rather than pick one.
var ErrAmbiguousWorld = errors.New("lamassutest: the world is ambiguous")

// MemoryWorld is everything a world held in memory holds: viewer fact values, and per resource its rows and each row
// fact's value by key. A fact the world leaves out has no source, and a key a row fact leaves out is unanswered, which
// fails the gate closed.
type MemoryWorld struct {
	// Facts are the viewer facts' values, by name.
	Facts map[string]any
	// Resources are each resource's rows and row facts, by resource name.
	Resources map[string]MemoryResource
}

// MemoryResource is one resource of a [MemoryWorld].
type MemoryResource struct {
	// Rows are the resource's rows. When nil the resource has no Load, so a world can leave a loader out; an empty
	// list is a Load that finds no row.
	Rows []map[string]any
	// Facts are the row facts' values, by fact name.
	Facts map[string][]MemoryFact
}

// MemoryFact is a row fact's value for one key.
type MemoryFact struct {
	// Key holds the fact's key columns.
	Key   map[string]any
	Value any
}

// LoadLogEntry is one loader call, as the load log records it (SPEC.md section 7.5): a viewer fact (Fact), a batch
// of a row fact's keys (Resource, Fact and Keys), or a batch of rows by key (Resource and Keys). Keys are in the order
// the gate asked for them. It marshals to JSON as the specification writes it.
type LoadLogEntry struct {
	Resource string           `json:"resource,omitempty"`
	Fact     string           `json:"fact,omitempty"`
	Keys     []map[string]any `json:"keys,omitempty"`
}

// MemorySources are loaders over a world held in memory, for tests, examples and the test vectors, with a log of every
// call they answer. A gate's calls may run at the same time, so the log is safe to append to and read from several
// goroutines.
type MemorySources struct {
	// Sources are the loaders, to create gates with. A name the policy doesn't declare is [lamassu.NewGate]'s usage
	// error.
	Sources lamassu.Sources
	mu      sync.Mutex
	log     []LoadLogEntry
}

// NewMemorySources builds loaders over a world. A loader answers a key with the world's one row, or value, matching
// each of the key's columns (values compared as JSON writes them, so an int matches the gate's int64); a row loader
// answers nil for a key no row matches. The world is read when a loader runs, so it must not change while gates use
// it.
func NewMemorySources(world MemoryWorld) *MemorySources {
	memory := &MemorySources{
		Sources: lamassu.Sources{Facts: map[string]lamassu.FactLoader{}, Resources: map[string]lamassu.ResourceSources{}},
		mu:      sync.Mutex{},
		log:     []LoadLogEntry{},
	}

	for name, value := range world.Facts {
		memory.Sources.Facts[name] = func(context.Context, lamassu.LoaderContext) (any, error) {
			memory.record(LoadLogEntry{Resource: "", Fact: name, Keys: nil})

			return value, nil
		}
	}

	for name, resource := range world.Resources {
		sources := lamassu.ResourceSources{Load: nil, Facts: map[string]lamassu.BatchLoader{}}

		for fact, entries := range resource.Facts {
			sources.Facts[fact] = memory.factLoader(name, fact, entries)
		}

		if resource.Rows != nil {
			sources.Load = memory.rowLoader(name, resource.Rows)
		}

		memory.Sources.Resources[name] = sources
	}

	return memory
}

// Log is every loader call so far, in the order they were made.
func (m *MemorySources) Log() []LoadLogEntry {
	m.mu.Lock()
	defer m.mu.Unlock()

	return slices.Clone(m.log)
}

func (m *MemorySources) record(entry LoadLogEntry) {
	m.mu.Lock()
	defer m.mu.Unlock()

	m.log = append(m.log, entry)
}

// cloneKeys copies the gate's keys for the log, so the log never changes with them.
func cloneKeys(keys []map[string]any) []map[string]any {
	out := make([]map[string]any, len(keys))
	for index, key := range keys {
		out[index] = maps.Clone(key)
	}

	return out
}

func (m *MemorySources) factLoader(resource, fact string, entries []MemoryFact) lamassu.BatchLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		m.record(LoadLogEntry{Resource: resource, Fact: fact, Keys: cloneKeys(keys)})

		answers := make([]lamassu.Answer, len(keys))

		for index, key := range keys {
			found := -1

			for entry := range entries {
				if !matches(entries[entry].Key, key) {
					continue
				}

				if found >= 0 {
					return nil, fmt.Errorf("%w: %s.%s has two values for key %s", ErrAmbiguousWorld, resource, fact,
						textOf(key))
				}

				found = entry
			}

			if found >= 0 {
				answers[index] = lamassu.AnswerOf(entries[found].Value)
			}
		}

		return answers, nil
	}
}

func (m *MemorySources) rowLoader(resource string, rows []map[string]any) lamassu.BatchLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		m.record(LoadLogEntry{Resource: resource, Fact: "", Keys: cloneKeys(keys)})

		answers := make([]lamassu.Answer, len(keys))

		for index, key := range keys {
			var found map[string]any

			for _, row := range rows {
				if !matches(row, key) {
					continue
				}

				if found != nil {
					return nil, fmt.Errorf("%w: %s has two rows for key %s", ErrAmbiguousWorld, resource, textOf(key))
				}

				found = row
			}

			// A nil map in an interface isn't nil, and the gate reads only nil as no row
			answers[index] = lamassu.AnswerOf(nil)
			if found != nil {
				answers[index] = lamassu.AnswerOf(found)
			}
		}

		return answers, nil
	}
}

// matches reports whether a world's object holds the key: an equal value in each of the key's columns.
func matches(held, key map[string]any) bool {
	return sameOn(held, key, slices.Collect(maps.Keys(key)))
}
